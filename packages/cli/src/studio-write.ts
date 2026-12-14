import { assertId, FlowError, isGraphId, parseFlow, schemaVersion } from '@flowagent/core';
import type { Action, Binding, Flow, Layout, Store } from '@flowagent/core';
import { importExamples } from './examples.js';
import type { Pack } from './messages.js';
import type { studioData } from './studio-data.js';

type Body = Record<string, unknown>;
export class StudioRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const invalid = (): never => { throw new FlowError('INVALID_ARGUMENT'); };
export function object(value: unknown): Body {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Body;
  return invalid();
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : invalid();
}
function nonempty(value: unknown): string {
  const result = text(value);
  return result.trim() ? result : invalid();
}
function presetResult({ flow, layout }: { flow: Flow; layout: Layout }) {
  return { flow, layout };
}
export function presetRulesResponse({ rules: { version, text }, etag }: Awaited<ReturnType<Store['readPresetRules']>>) {
  return { status: 200, value: { version, text }, etag };
}
export function requireStudioRevision(value: string | undefined, message: string): string {
  if (value === undefined) throw new StudioRequestError(428, 'PRECONDITION_REQUIRED', message);
  return value;
}
function blankPreset(id: string, name: string, labels: Pack['studio']): Flow {
  const node = { page: 'main', roles: [], owner: false, description: '' };
  return {
    schemaVersion, id, name, pages: [{ id: 'main', name: labels.blankPage }], entries: ['start'],
    nodes: {
      start: { ...node, title: labels.blankStart, kind: 'normal', exits: [{ name: labels.blankExit, to: 'end' }] },
      end: { ...node, title: labels.blankEnd, kind: 'end', exits: [] },
    },
  };
}

export function studioMethods(parts: string[]): string[] {
  if (parts[0] !== 'api') return ['GET'];
  const [, route, id, action] = parts;
  if (parts.length === 2) {
    if (route === 'check') return ['POST'];
    if (route === 'presets' || route === 'conditions') return ['GET', 'POST'];
  } else if (parts.length === 3) {
    if (route === 'examples' && id === 'import') return ['POST'];
    if (route === 'runs') return ['GET', 'DELETE'];
    if (route === 'presets') return ['GET', 'PUT', 'DELETE'];
    if (route === 'roles') return ['PUT', 'DELETE'];
    if (route === 'conditions') return ['PATCH', 'DELETE'];
  } else if (parts.length === 4 && route === 'presets' && action === 'name') {
    return ['PUT'];
  } else if (parts.length === 4 && route === 'presets' && action === 'rules') {
    return ['GET', 'PUT'];
  } else if (parts.length === 4 && route === 'runs') {
    if (action === 'flow' || action === 'title') return ['PUT'];
    if (action === 'next' || action === 'jump' || action === 'undo' || action === 'archive' || action === 'unarchive' || action === 'close') return ['POST'];
  }
  return ['GET'];
}

export async function studioWrite(store: Store, data: ReturnType<typeof studioData>, pack: Pack,
  parts: string[], method: string, body: Body, query: URLSearchParams, ifMatch?: string, rulesRevision?: string) {
  const [, route, id, action] = parts;
  const reply = (value: unknown, status = 200): { status: number; value: unknown; etag?: string } => ({ status, value });
  const requireRevision = () => requireStudioRevision(ifMatch, pack.studio.precondition);
  if (route === 'check') {
    const check = await data.check(body.flow, body.runId === undefined ? undefined : text(body.runId));
    return reply(studioCheck(pack, check));
  }
  if (route === 'examples' && id === 'import') {
    // readBody already requires a JSON object. Only an empty object selects all examples.
    if (Object.keys(body).some(key => key !== 'presets')) return invalid();
    try { return reply(await importExamples(store, Object.hasOwn(body, 'presets') ? body.presets : undefined)); }
    catch (error) {
      if (error instanceof FlowError) {
        const { code, data: details } = error;
        // The sample selection reports bad IDs as INVALID_ARGUMENT, not INVALID_ID.
        if (code === 'INVALID_JSON' || code === 'INVALID_ID') {
          throw new StudioRequestError(422, code, pack.errors[code]);
        }
        if (details.cleanupPendingPaths && (code === 'IO_ERROR' || code === 'LOCK_TIMEOUT')) {
          return reply({ error: { code, message: pack.errors[code], details } }, code === 'LOCK_TIMEOUT' ? 503 : 500);
        }
      }
      throw error;
    }
  }
  if (route === 'presets') {
    if (id !== undefined) {
      const etag = requireRevision();
      assertId(id);
      if (action === 'rules') {
        try { return presetRulesResponse(await store.setPresetRules(id, body.text, etag)); }
        catch (error) {
          if (error instanceof FlowError && error.code === 'INVALID_JSON') {
            throw new StudioRequestError(422, error.code, pack.errors[error.code]);
          }
          throw error;
        }
      }
      if (action === 'name') {
        try { return reply(await store.renamePreset(id, text(body.name), etag)); }
        catch (error) {
          // A damaged file is not a damaged request: answer as reading the preset does.
          if (error instanceof FlowError && error.code === 'INVALID_JSON') {
            throw new StudioRequestError(422, error.code, pack.errors[error.code]);
          }
          throw error;
        }
      }
      if (method === 'DELETE') {
        const result = await store.removePreset(id, etag, requireStudioRevision(rulesRevision, pack.studio.rulesPrecondition));
        return reply(result.cleanupPending ? { id, cleanupPending: true } : { id });
      }
      const flow = parseFlow(body.flow);
      if (flow.id !== id) return invalid();
      const saved = await store.applyPresetWithRevision(flow, object(body.layout), false, etag);
      return { status: 200, value: presetResult(saved.preset), etag: saved.etag };
    }
    const presetId = text(body.id);
    assertId(presetId);
    const name = nonempty(body.name);
    switch (body.mode) {
      case 'blank':
        return reply(presetResult(await store.applyPreset(blankPreset(presetId, name, pack.studio), undefined, true)), 201);
      case 'copy':
        return reply(presetResult(await store.copyPreset(text(body.source), presetId, name)), 201);
      case 'draft':
        return reply(presetResult(await store.applyPreset({ ...object(body.flow), id: presetId, name }, object(body.layout), true)), 201);
      default: return invalid();
    }
  }
  if (route === 'roles' && id !== undefined) {
    const etag = requireRevision();
    if (method === 'DELETE') return reply({ referencedBy: await store.removeRole(id, etag) });
    const role = await store.setRole(id, { name: text(body.name), color: text(body.color),
      binding: object(body.binding) as Binding }, etag);
    return reply({ id, ...role });
  }
  if (route === 'conditions') {
    const etag = requireRevision();
    if (id === undefined) {
      const conditionId = text(body.id);
      const condition = await store.setCondition(conditionId, { name: nonempty(body.name) }, { onlyNew: true, expectedRevision: etag });
      return reply({ id: conditionId, ...condition }, 201);
    }
    if (method === 'DELETE') return reply({ referencedBy: await store.removeCondition(id, etag) });
    const { name, value } = body;
    if ((name === undefined && value === undefined) || (value !== undefined && typeof value !== 'boolean')) return invalid();
    const condition = await store.setCondition(id, {
      ...(name === undefined ? {} : { name: nonempty(name) }), ...(value === undefined ? {} : { value }),
    }, { expectedRevision: etag });
    return reply({ id, ...condition });
  }
  if (route === 'runs' && id !== undefined) {
    let expectedVersion = body.expectedVersion;
    if (method === 'DELETE') {
      const versions = query.getAll('expectedVersion');
      if (versions.length !== 1 || !/^\d+$/u.test(versions[0]!)) return invalid();
      expectedVersion = Number(versions[0]);
    }
    if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return invalid();
    if (method === 'DELETE') {
      const result = await store.deleteRun(id, expectedVersion);
      return reply(result.cleanupPending ? { id, cleanupPending: true } : { id });
    }
    if (action === 'archive' || action === 'unarchive') {
      return reply(await store.setArchived(id, action === 'archive', expectedVersion));
    }
    if (action === 'title') return reply(await store.renameRun(id, text(body.title), expectedVersion));
    let change: Action;
    switch (action) {
      case 'flow': {
        const moves = new Map<string, string>();
        if (body.move !== undefined) {
          const { from, to } = object(body.move);
          if (!isGraphId(from) || !isGraphId(to)) return invalid();
          moves.set(from, to);
        }
        change = { kind: 'edit', flow: parseFlow(body.flow), layout: object(body.layout), moves };
        break;
      }
      case 'next': change = { kind: 'next', via: nonempty(body.via) }; break;
      case 'jump': change = { kind: 'jump', to: nonempty(body.to), reason: text(body.reason) }; break;
      case 'undo': change = { kind: 'undo' }; break;
      case 'close': {
        const { cancel, reason } = body;
        if ((cancel !== undefined && typeof cancel !== 'boolean') || (reason !== undefined && typeof reason !== 'string')) return invalid();
        change = { kind: 'close', cancel, reason };
        break;
      }
      default: throw new FlowError('NOT_FOUND');
    }
    return reply(await store.changeRun(id, change, { actor: 'studio', expectedVersion }));
  }
  throw new FlowError('NOT_FOUND');
}

export function studioCheck(pack: Pack, value: import('@flowagent/core').Check) {
  const issue = ({ code, node, ...context }: import('@flowagent/core').Issue) => ({
    code, message: [pack.issues[code], Object.values(context).join(' · ')].filter(Boolean).join(': '),
    ...(node === undefined ? {} : { nodeId: node }),
  });
  return { errors: value.errors.map(issue), warnings: value.warnings.map(issue) };
}
