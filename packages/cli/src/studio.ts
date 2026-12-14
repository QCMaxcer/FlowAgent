import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlowError } from '@flowagent/core';
import type { Store } from '@flowagent/core';
import { errorMessage, packs } from './messages.js';
import type { Language, Pack } from './messages.js';
import type { Adapter } from './orca.js';
import { errno, flowError, studioData } from './studio-data.js';
import { object, presetRulesResponse, requireStudioRevision, StudioRequestError, studioCheck, studioMethods, studioWrite } from './studio-write.js';
import type { Check } from '@flowagent/core';

const loopback = '127.0.0.1';
const defaultDist = fileURLToPath(new URL('../../studio/dist/', import.meta.url));
const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.webp', 'image/webp'], ['.jpg', 'image/jpeg'],
  ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'],
]);

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function headerValue(req: IncomingMessage, name: string): string | undefined {
  const values = req.headersDistinct[name];
  // A repeated validator cannot match a single strong tag.
  return values?.length === 1 ? values[0] : values?.join(', ');
}

export function validStudioHost(hosts: readonly string[] | undefined, port: number | undefined): boolean {
  if (hosts?.length !== 1) return false;
  const authority = hosts[0]?.toLowerCase().match(/^(?:127\.0\.0\.1|localhost)(?::([0-9]+))?$/u);
  return !!authority && Number(authority[1] ?? 80) === port;
}

// Validate before URL normalization can erase traversal segments. In
// particular, a decoded component must never introduce a path separator.
function pathParts(path: string) {
  if (!path.startsWith('/') || path.startsWith('//')) return undefined;
  try {
    const parts = path.slice(1).split('/').map(decodeURIComponent);
    if (parts.some(part => part.endsWith('.') || part.endsWith(' ') ||
        /[\\/:<>|"\x00-\x1f?*]/u.test(part))) return undefined;
    if (parts.at(-1) === '') parts.pop();
    if (parts.includes('')) return undefined;
    return parts;
  } catch { return undefined; }
}

function injectToken(html: string, token: string) {
  const meta = '<meta name="flowagent-token" content="' + token + '">';
  return /<head\b[^>]*>/iu.test(html) ? html.replace(/<head\b[^>]*>/iu, '$&' + meta) : meta + html;
}

async function staticFile(dist: string, parts: string[], locale: Language, pack: Pack, res: ServerResponse, token: string) {
  let root: string;
  try { root = await realpath(dist); }
  catch (error) {
    if (errno(error) !== 'ENOENT') throw error;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(injectToken(`<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>Studio</title></head><body><p>${pack.studio.notBuilt}</p></body></html>`, token));
    return;
  }
  try {
    const target = await realpath(join(root, ...(parts.length ? parts : ['index.html'])));
    const rel = relative(root, target);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
      json(res, 403, { error: { code: 'FORBIDDEN', message: pack.studio.forbidden } });
      return;
    }
    if (!(await stat(target)).isFile()) throw new FlowError('NOT_FOUND');
    const contents = await readFile(target);
    const index = parts.length === 0 || (parts.length === 1 && parts[0]!.toLowerCase() === 'index.html');
    res.writeHead(200, { 'Content-Type': types.get(extname(target).toLowerCase()) ?? 'application/octet-stream',
      ...(index ? { 'Cache-Control': 'no-store' } : {}) });
    res.end(index ? injectToken(contents.toString('utf8'), token) : contents);
  } catch (error) {
    if (errno(error) === 'ENOENT' || errno(error) === 'ENOTDIR') throw new FlowError('NOT_FOUND');
    throw error;
  }
}

const bodyLimit = 1024 * 1024;
function writeAuthorized(req: IncomingMessage, token: string) {
  const { origin, 'content-type': contentType, 'x-flowagent-token': supplied } = req.headersDistinct;
  const port = req.socket.localPort;
  return supplied?.length === 1 && supplied[0] === token && contentType?.length === 1 &&
    contentType[0]?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json' &&
    (origin === undefined || (origin.length === 1 && (origin[0] === 'http://127.0.0.1:' + port || origin[0] === 'http://localhost:' + port)));
}

async function readBody(req: IncomingMessage, pack: Pack) {
  const tooLarge = () => new StudioRequestError(413, 'PAYLOAD_TOO_LARGE', pack.studio.payloadTooLarge);
  if (Number(req.headers['content-length']) > bodyLimit) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  // Keep the socket usable long enough to send 413 for an oversized chunked body.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > bodyLimit) throw tooLarge();
    chunks.push(chunk as Buffer);
  }
  if (size === 0 && req.method === 'DELETE') return {};
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new FlowError('INVALID_JSON'); }
  return object(value);
}

type StudioOptions = { store: Store; orca: Adapter; locale: Language; dist?: string };
export function createStudioServer({ store, orca, locale, dist = defaultDist }: StudioOptions): Server {
  const pack = packs[locale];
  const data = studioData(store, orca, pack);
  const token = randomBytes(32).toString('hex');
  let version: Promise<string> | undefined;
  const forbidden = { error: { code: 'FORBIDDEN', message: pack.studio.forbidden } };
  const methodNotAllowed = { error: { code: 'METHOD_NOT_ALLOWED', message: pack.studio.methodNotAllowed } };
  // Let the Studio Host check return its localized 403 even when Host is missing.
  const server = createServer({ requireHostHeader: false }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!validStudioHost(req.headersDistinct.host, req.socket.localPort)) {
      json(res, 403, forbidden);
      return;
    }
    const target = req.url ?? '';
    const queryAt = target.indexOf('?');
    const parts = pathParts(queryAt === -1 ? target : target.slice(0, queryAt));
    if (parts === undefined) {
      json(res, 403, forbidden);
      return;
    }
    const query = new URLSearchParams(queryAt === -1 ? '' : target.slice(queryAt + 1));
    const allow = studioMethods(parts);
    const method = req.method ?? '';
    if (!allow.includes(method)) {
      res.setHeader('Allow', allow.join(', '));
      json(res, 405, allow.length === 1 && allow[0] === 'GET' ? methodNotAllowed : {
        error: { code: 'METHOD_NOT_ALLOWED', message: pack.studio.allowedMethods },
      });
      return;
    }
    const [, route, id, action] = parts;
    const presetRulesRoute = parts[0] === 'api' && route === 'presets' && parts.length === 4 && action === 'rules';
    try {
      if (method !== 'GET') {
        if (!writeAuthorized(req, token)) return json(res, 403, forbidden);
        const ifMatch = headerValue(req, 'if-match');
        const rulesRevision = headerValue(req, 'x-flowagent-rules-revision');
        const deletePreset = parts[0] === 'api' && route === 'presets' && parts.length === 3 && method === 'DELETE';
        if (presetRulesRoute || deletePreset) requireStudioRevision(ifMatch, pack.studio.precondition);
        if (deletePreset) requireStudioRevision(rulesRevision, pack.studio.rulesPrecondition);
        const body = await readBody(req, pack);
        const result = await studioWrite(store, data, pack, parts, method, body, query, ifMatch, rulesRevision);
        if (result.etag !== undefined) res.setHeader('ETag', result.etag);
        return json(res, result.status, result.value);
      }
      if (parts[0] !== 'api') return await staticFile(dist, parts, locale, pack, res, token);
      if (presetRulesRoute && id !== undefined) {
        const { status, value, etag } = presetRulesResponse(await store.readPresetRules(id));
        res.setHeader('ETag', etag);
        return json(res, status, value);
      }
      if (parts.length === 2) {
        if (route === 'meta') {
          const [currentVersion, available] = await Promise.all([
            version ??= readFile(new URL('../package.json', import.meta.url), 'utf8').then(text => (JSON.parse(text) as { version: string }).version),
            data.available(),
          ]);
          return json(res, 200, { version: currentVersion, locale, orca: { available } });
        }
        if (route === 'runs') {
          const all = query.get('all') === '1';
          return json(res, 200, await data.runs(all));
        }
        if (route === 'presets') return json(res, 200, await data.presets());
        if (route === 'bots') return json(res, 200, await data.bots());
        if (route === 'roles' || route === 'conditions') {
          const { etag, rows } = route === 'roles' ? await data.roles() : await data.conditions();
          res.setHeader('ETag', etag);
          return json(res, 200, rows);
        }
      }
      if (parts.length === 3 && id !== undefined) {
        if (route === 'runs') return json(res, 200, await data.run(id));
        if (route === 'presets') {
          const { etag, preset, rulesRevision } = await data.preset(id);
          res.setHeader('ETag', etag);
          return json(res, 200, { ...preset, rulesRevision });
        }
      }
      throw new FlowError('NOT_FOUND');
    } catch (error) {
      if (error instanceof StudioRequestError) {
        if (error.status === 413) res.setHeader('Connection', 'close');
        return json(res, error.status, { error: { code: error.code, message: error.message } });
      }
      const { code, data: details } = flowError(error);
      if (method !== 'GET') {
        if (code === 'VERSION_CONFLICT' || code === 'REVISION_CONFLICT') {
          return json(res, 409, { error: { code: 'CONFLICT', message: pack.studio.conflict } });
        }
        if (code === 'EXISTS') return json(res, 409, { error: { code, message: pack.errors[code] } });
        if (code === 'CHECK_FAILED') {
          return json(res, 422, { error: { code, message: pack.errors[code], ...studioCheck(pack, details as Check) } });
        }
        if (code === 'INVALID_JSON' || code === 'REASON_REQUIRED') {
          return json(res, 400, { error: { code, message: pack.errors[code] } });
        }
      }
      const isRecord = presetRulesRoute || (parts.length === 3 && parts[0] === 'api' && (route === 'runs' || route === 'presets'));
      const status = code === 'NOT_FOUND' ? 404
        : code === 'INVALID_ID' || code === 'INVALID_ARGUMENT' ? 400
        : code === 'LOCK_TIMEOUT' ? 503
        : code !== 'IO_ERROR' || isRecord ? 422
        : 500;
      json(res, status, { error: { code, message: errorMessage(pack, code, details) } });
    }
  });
  // Node routes CONNECT outside the regular request event. Never establish a tunnel.
  server.on('connect', (req, socket) => {
    const allowedHost = validStudioHost(req.headersDistinct.host, req.socket.localPort);
    const body = JSON.stringify(allowedHost ? methodNotAllowed : forbidden);
    const parts = pathParts((req.url ?? '').split('?', 1)[0]!);
    const allow = studioMethods(parts ?? []).join(', ');
    const status = allowedHost ? '405 Method Not Allowed\r\nAllow: ' + allow : '403 Forbidden';
    socket.end('HTTP/1.1 ' + status + '\r\nContent-Type: application/json; charset=utf-8\r\n' +
      'Connection: close\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  });
  return server;
}

export function listenStudio(server: Server, port: number): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    const error = (cause: NodeJS.ErrnoException) => reject(new FlowError('IO_ERROR', {
      systemCode: cause.code,
      ...(cause.code === 'EADDRINUSE' ? { reason: 'studio_port_in_use' } : {}),
    }));
    server.once('error', error);
    server.listen(port, loopback, () => {
      server.off('error', error);
      resolve(server.address() as AddressInfo);
    });
  });
}

export function openStudioBrowser(url: string, pack: Pack) {
  const [bin, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url];
  const child = spawn(bin!, args, { shell: false, stdio: 'ignore', windowsHide: true });
  const warn = () => process.stderr.write(pack.studio.openFailed + '\n');
  child.once('error', warn);
  child.once('exit', (code, signal) => { if (code !== 0 || signal !== null) warn(); });
  child.unref();
}
