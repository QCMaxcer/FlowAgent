/** Write requests: token, JSON body, and the revision headers the server expects. */
export type Reply = { ok: boolean; status: number; body: any; etag?: string };
export type WriteError = {
  status: number; code: string; message: string;
  errors?: { code: string; message: string; nodeId?: string }[]; warnings?: { code: string; message: string; nodeId?: string }[];
};

export function token(): string {
  return document.querySelector('meta[name="flowagent-token"]')?.getAttribute('content') ?? '';
}

export async function send(
  method: string,
  path: string,
  body?: unknown,
  ifMatch?: string,
  extraHeaders?: Record<string, string>,
): Promise<Reply> {
  const headers: Record<string, string> = { 'X-FlowAgent-Token': token(), 'Content-Type': 'application/json' };
  if (ifMatch !== undefined) headers['If-Match'] = ifMatch;
  if (extraHeaders) Object.assign(headers, extraHeaders);
  try {
    const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
    const text = await response.text();
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* Not JSON. */ }
    return { ok: response.ok, status: response.status, body: parsed, etag: response.headers.get('ETag') ?? undefined };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

export function failure(reply: Reply): WriteError {
  const body = reply.body ?? {};
  const err = body.error ?? body;
  return {
    status: reply.status, code: String(err.code ?? 'ERROR'), message: String(err.message ?? reply.status),
    errors: err.errors ?? body.errors, warnings: err.warnings ?? body.warnings,
  };
}

/** A stale revision: 409 CONFLICT, or 428 when the revision was missing. */
export const isConflict = (e: WriteError) => e.code === 'CONFLICT' || e.code === 'VERSION_CONFLICT' || e.code === 'PRECONDITION_REQUIRED';

export const enc = encodeURIComponent;

/** The current revision of a library, or undefined when it cannot be read. */
export async function revisionOf(path: string): Promise<string | undefined> {
  try { return (await fetch(path, { cache: 'no-store' })).headers.get('ETag') ?? undefined; }
  catch { return undefined; }
}
