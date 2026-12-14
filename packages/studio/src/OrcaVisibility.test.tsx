import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../../tests/home.js';
import { isEmptyPresetsState, shouldShowOrca } from './orcaVisibility.js';
import type { Meta, PresetItem, RoleInfo, RunItem } from './types.js';

temporaryHome();

const NOW = Date.parse('2026-01-01T12:00:00Z');
const flow = {
  schemaVersion: 1,
  id: 'linear',
  name: 'Linear workflow',
  entries: ['start'],
  pages: [{ id: 'main', name: 'Main' }],
  nodes: {
    start: { title: 'Start', page: 'main', roles: [], owner: false, description: '', kind: 'end', exits: [] },
  },
};

function makeRun(overrides: Partial<Extract<RunItem, { broken?: false }>> = {}): Extract<RunItem, { broken?: false }> {
  return {
    id: 'r1',
    title: 'Plain run',
    presetId: 'linear',
    presetName: 'Linear workflow',
    status: 'active',
    archived: false,
    positions: ['start'],
    current: { nodeId: 'start', title: 'Start', page: { id: 'main', name: 'Main' }, roles: [], owner: false, visits: 1 },
    lastAt: new Date(NOW - 60_000).toISOString(),
    link: null,
    orca: null,
    ...overrides,
  };
}

function makeBrokenRun(id = 'bad-run'): Extract<RunItem, { broken: true }> {
  return { id, broken: true, error: { code: 'INVALID_JSON', message: 'Malformed JSON.' } };
}

function makeRole(overrides: Partial<RoleInfo> = {}): RoleInfo {
  return {
    id: 'builder',
    name: 'Builder',
    color: '#2563eb',
    binding: { type: 'routing', text: 'Assign to coding agent' },
    check: 'na',
    activeRuns: [],
    usage: { presets: 0, runs: 0 },
    ...overrides,
  };
}

type FakeServer = {
  meta: Meta;
  runs: RunItem[];
  presets: PresetItem[];
  roles: RoleInfo[];
  bots: { available: boolean; bots: string[] };
  presetsStatus?: number;
  presetsOffline?: boolean;
  presetsHold?: boolean;
  releasePresets?: () => void;
  presetsQueue?: { answer: (status: number, body: unknown) => void; disconnect: () => void }[];
  getCount: Record<string, number>;
};

let server: FakeServer;
let writes: {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
  answer: (status: number, body: unknown, headers?: Record<string, string>) => void;
}[];

async function fetchStub(path: string, options?: { method?: string; headers?: Record<string, string>; body?: string }) {
  const method = options?.method ?? 'GET';
  if (method !== 'GET') {
    return new Promise<Response>(done => writes.push({
      method,
      path,
      headers: { ...(options?.headers ?? {}) },
      body: options?.body,
      answer: (status, body, headers) => done(new Response(JSON.stringify(body), { status, headers })),
    }));
  }
  server.getCount[path] = (server.getCount[path] ?? 0) + 1;
  if (path === '/api/presets' && server.presetsQueue) {
    return new Promise<Response>((resolve, reject) => server.presetsQueue!.push({
      answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })),
      disconnect: () => reject(new TypeError('network down')),
    }));
  }
  if (path === '/api/presets' && server.presetsHold) {
    await new Promise<void>(resolve => { server.releasePresets = resolve; });
  }
  if (path === '/api/presets' && server.presetsOffline) {
    throw new TypeError('network down');
  }
  if (path === '/api/presets' && server.presetsStatus && server.presetsStatus !== 200) {
    return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Presets failed.' } }), { status: server.presetsStatus });
  }
  if (path === '/api/meta') return new Response(JSON.stringify(server.meta));
  if (path === '/api/runs?all=1') return new Response(JSON.stringify(server.runs));
  if (path === '/api/presets') return new Response(JSON.stringify(server.presets));
  if (path === '/api/roles') return new Response(JSON.stringify(server.roles), { headers: { ETag: '"roles-v1"' } });
  if (path === '/api/conditions') return new Response(JSON.stringify([]), { headers: { ETag: '"conds-v1"' } });
  if (path === '/api/bots') return new Response(JSON.stringify(server.bots));
  const runMatch = /^\/api\/runs\/([^/]+)$/u.exec(path);
  if (runMatch) {
    const id = decodeURIComponent(runMatch[1]!);
    const matched = server.runs.find(r => r.id === id);
    if (!matched) return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }), { status: 404 });
    return new Response(JSON.stringify({
      run: matched,
      flow,
      layout: { schemaVersion: 1, positions: {} },
      status: { state: { version: 2 } },
      history: [{ seq: 1, at: new Date(NOW).toISOString(), kind: 'init', to: 'start', toTitle: 'Start' }],
    }));
  }
  return new Response(JSON.stringify([]));
}

let dom: JSDOM;
let unmount: (() => void) | undefined;

beforeEach(() => {
  server = {
    meta: { version: '0', locale: 'en', orca: { available: false } },
    runs: [],
    presets: [],
    roles: [],
    bots: { available: false, bots: [] },
    getCount: {},
  };
  writes = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  dom = new JSDOM('<!doctype html><head><meta name="flowagent-token" content="tok"></head><body><div id="root"></div></body>', {
    url: 'http://127.0.0.1:4311/',
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    SVGElement: dom.window.SVGElement,
    DOMRect: dom.window.DOMRect,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    KeyboardEvent: dom.window.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    fetch: fetchStub,
  });
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  Object.defineProperty(dom.window.document, 'visibilityState', { value: 'visible', configurable: true });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 100, 30);
});

afterEach(() => {
  act(() => { unmount?.(); });
  unmount = undefined;
  dom.window.close();
  vi.useRealTimers();
});

async function open() {
  const { createRoot } = await import('react-dom/client');
  const { App } = await import('./App.js');
  const root = createRoot(document.getElementById('root')!);
  unmount = () => root.unmount();
  await act(async () => { root.render(createElement(App)); });
  await act(async () => { await Promise.resolve(); });
}

const find = (selector: string, text?: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(el => text === undefined || el.textContent?.includes(text));
const findAll = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const click = async (selector: string, text?: string) => {
  const target = find(selector, text);
  if (!target) throw new Error(`Missing element: ${selector} ${text ?? ''}`);
  await act(async () => { target.click(); });
};

describe('orcaVisibility pure helpers', () => {
  it('detects showOrca from meta, readable active/archived runs, or role bindings', () => {
    const off: Meta = { version: '0', locale: 'en', orca: { available: false } };
    const on: Meta = { version: '0', locale: 'en', orca: { available: true } };
    expect(shouldShowOrca(off, [makeRun(), makeBrokenRun()], [makeRole()])).toBe(false);
    expect(shouldShowOrca(on, [], [])).toBe(true);
    expect(shouldShowOrca(off, [makeRun({ archived: true, link: { type: 'orca-item', n: 42 } })], [])).toBe(true);
    expect(shouldShowOrca(off, [], [makeRole({ binding: { type: 'orca-bot', bot: 'worker-a' } })])).toBe(true);
  });

  it('requires loaded, error-free, zero normal and zero broken presets for isEmptyPresetsState', () => {
    expect(isEmptyPresetsState(undefined, undefined)).toBe(false);
    expect(isEmptyPresetsState([], 'Failed')).toBe(false);
    expect(isEmptyPresetsState([{ id: 'b', broken: true, error: { code: 'INVALID_JSON', message: 'bad' } }], undefined)).toBe(false);
    expect(isEmptyPresetsState([{ id: 'linear', name: 'Linear' }], undefined)).toBe(false);
    expect(isEmptyPresetsState([], undefined)).toBe(true);
  });
});

describe('Studio Orca visibility on demand', () => {
  it('hides Orca UI when offline with no Orca-linked runs or roles, and adjusts broken row colSpan', async () => {
    server.runs = [makeRun(), makeBrokenRun('bad-1')];
    server.presets = [{ id: 'linear', name: 'Linear workflow' }];
    server.roles = [makeRole()];

    await open();

    expect(find('.orca-dot')).toBeUndefined();
    const overviewHeaders = findAll('table thead th').map(th => th.textContent);
    expect(overviewHeaders).not.toContain('Orca item');
    expect(overviewHeaders).toHaveLength(6);
    const brokenCell = find('tr.err-row td') as HTMLTableCellElement | undefined;
    expect(brokenCell?.colSpan).toBe(5);

    await click('.nav-item', 'Roles');
    const roleHeaders = findAll('table thead th').map(th => th.textContent);
    expect(roleHeaders).not.toContain('Orca check');
    expect(roleHeaders).toHaveLength(3);

    await click('.head .btn', 'New role');
    const bindButtons = findAll('.rolepanel .seg button').map(b => b.textContent);
    expect(bindButtons).toEqual(['Routing', 'Human', 'Unbound']);
  });

  it('shows Orca UI when offline if an archived run links to an orca-item', async () => {
    server.runs = [
      makeRun({ id: 'r-active', title: 'Active plain' }),
      makeBrokenRun('bad-2'),
      makeRun({ id: 'r-arch', title: 'Archived linked', archived: true, link: { type: 'orca-item', n: 17 } }),
    ];
    server.presets = [{ id: 'linear', name: 'Linear workflow' }];
    server.roles = [makeRole()];

    await open();

    expect(find('.orca-dot')?.textContent).toContain('Orca unavailable');
    const overviewHeaders = findAll('table thead th').map(th => th.textContent);
    expect(overviewHeaders).toContain('Orca item');
    expect(overviewHeaders).toHaveLength(7);
    expect((find('tr.err-row td') as HTMLTableCellElement | undefined)?.colSpan).toBe(6);

    await click('.nav-item', 'Roles');
    expect(findAll('table thead th').map(th => th.textContent)).toContain('Orca check');
    await click('.head .btn', 'New role');
    expect(findAll('.rolepanel .seg button').map(b => b.textContent)).toContain('Orca bot');
  });

  it('shows Orca UI when offline if any role binds to an orca-bot, and keeps Orca bot editable in RolePanel', async () => {
    server.runs = [makeRun()];
    server.presets = [{ id: 'linear', name: 'Linear workflow' }];
    server.roles = [makeRole({ id: 'bot-role', name: 'Bot role', binding: { type: 'orca-bot', bot: 'alpha' } })];

    await open();

    expect(find('.orca-dot')?.textContent).toContain('Orca unavailable');
    expect(findAll('table thead th').map(th => th.textContent)).toContain('Orca item');

    await click('.nav-item', 'Roles');
    expect(findAll('table thead th').map(th => th.textContent)).toContain('Orca check');
    await click('tbody tr.row', 'Bot role');
    expect(findAll('.rolepanel .seg button').map(b => b.textContent)).toContain('Orca bot');
    expect((find('#r-bot') as HTMLInputElement | undefined)?.value).toBe('alpha');
  });
});

describe('DeleteRunDialog copy for linked vs plain runs', () => {
  it('uses delRunBody for orca-item runs and delRunBodyPlain for plain runs in both RunMenu and Detail under Orca', async () => {
    server.meta = { version: '0', locale: 'en', orca: { available: true } };
    server.runs = [
      makeRun({ id: 'r-orca', title: 'Linked run', link: { type: 'orca-item', n: 9 }, orca: { title: 'Item 9', status: 'in-progress' } }),
      makeRun({ id: 'r-plain', title: 'Plain run', link: null, orca: null }),
    ];
    server.presets = [{ id: 'linear', name: 'Linear workflow' }];

    await open();

    // 1. RunMenu on linked run -> delRunBody
    await click('.table-wrap .more[data-more="r-orca"]');
    await click('.mi.danger', 'Delete');
    expect(find('.dlg .db')?.textContent).toBe('All records of this run will be deleted for good. The linked Orca item is not affected.');
    await click('.dlg .btn', 'Cancel');

    // 2. RunMenu on plain run -> delRunBodyPlain
    await click('.table-wrap .more[data-more="r-plain"]');
    await click('.mi.danger', 'Delete');
    expect(find('.dlg .db')?.textContent).toBe('This permanently deletes the FlowAgent run and its history.');
    await click('.dlg .btn', 'Cancel');

    // 3. Detail view on linked run -> delRunBody
    await click('tbody tr.row', 'Linked run');
    await click('.head .btn.danger', 'Delete');
    expect(find('.dlg .db')?.textContent).toBe('All records of this run will be deleted for good. The linked Orca item is not affected.');
    await click('.dlg .btn', 'Cancel');

    // 4. Detail view on plain run -> delRunBodyPlain
    await click('.nav-item', 'Overview');
    await click('tbody tr.row', 'Plain run');
    await click('.head .btn.danger', 'Delete');
    expect(find('.dlg .db')?.textContent).toBe('This permanently deletes the FlowAgent run and its history.');
    await click('.dlg .btn', 'Cancel');
  });
});

describe('Empty presets starter import entry points', () => {
  it('hides import buttons while loading, on read error, with only broken presets, and on archived or filtered empty views', async () => {
    // 1. Loading
    server.presetsHold = true;
    await open();
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    await act(async () => { server.releasePresets?.(); await Promise.resolve(); });
    // Now loaded empty -> visible in both Overview and Nav
    expect(find('.empty button', 'Import starter presets')).toBeDefined();
    expect(find('.nav button', 'Import examples')).toBeDefined();

    // Archived view hides Overview import button (Nav still shows it)
    await click('.head .seg button', 'Archived');
    expect(find('.empty button', 'Import starter presets')).toBeUndefined();
    expect(find('.nav button', 'Import examples')).toBeDefined();
    act(() => { unmount?.(); });
    unmount = undefined;

    // 2. Read error
    server.presetsHold = false;
    server.presetsStatus = 500;
    await open();
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    act(() => { unmount?.(); });
    unmount = undefined;

    // 3. Only broken preset
    server.presetsStatus = 200;
    server.presets = [{ id: 'broken', broken: true, error: { code: 'INVALID_JSON', message: 'bad' } }];
    await open();
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    act(() => { unmount?.(); });
    unmount = undefined;

    // 4. Filtered empty active view (archived run exists)
    server.presets = [];
    server.runs = [makeRun({ id: 'r-arch', archived: true })];
    await open();
    expect(find('.empty button', 'Import starter presets')).toBeUndefined();
    expect(find('.nav button', 'Import examples')).toBeDefined();
  });

  it('imports examples via POST /api/examples/import, prevents double-click, refreshes and hides buttons on success', async () => {
    await open();
    const overviewBtn = find('.empty button', 'Import starter presets') as HTMLButtonElement | undefined;
    const navBtn = find('.nav button', 'Import examples') as HTMLButtonElement | undefined;
    expect(overviewBtn).toBeDefined();
    expect(navBtn).toBeDefined();

    await act(async () => {
      overviewBtn!.click();
      navBtn!.click();
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]!.method).toBe('POST');
    expect(writes[0]!.path).toBe('/api/examples/import');
    expect(writes[0]!.body).toBe('{}');
    expect(writes[0]!.headers['X-FlowAgent-Token']).toBe('tok');
    expect(writes[0]!.headers['Content-Type']).toBe('application/json');
    expect(writes[0]!.headers['If-Match']).toBeUndefined();
    expect((find('.empty button', 'Import starter presets') as HTMLButtonElement).disabled).toBe(true);
    expect((find('.nav button', 'Import examples') as HTMLButtonElement).disabled).toBe(true);

    server.presets = [
      { id: 'linear', name: 'Linear workflow' },
      { id: 'solo-agent', name: 'Solo agent workflow' },
      { id: 'team-review', name: 'Team review workflow' },
    ];
    server.roles = [
      makeRole({ id: 'builder', name: 'Builder' }),
      makeRole({ id: 'reviewer', name: 'Reviewer' }),
      makeRole({ id: 'operator', name: 'Operator' }),
    ];

    await act(async () => {
      writes[0]!.answer(200, {
        importedPresets: ['linear', 'solo-agent', 'team-review'],
        skippedPresets: [],
        importedRoles: ['builder', 'reviewer', 'operator'],
        skippedRoles: [],
      });
    });

    expect(find('.toast')?.textContent).toBe('Imported 3 presets, 3 roles.');
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    expect(find('.nav-run', 'Linear workflow')).toBeDefined();
    expect(find('.nav-role', 'Builder')).toBeDefined();
    expect(find('.nav-role', 'Reviewer')).toBeDefined();
    expect(find('.nav-role', 'Operator')).toBeDefined();

    await click('.nav-item', 'Roles');
    const roleRows = findAll('tbody tr.row').map(r => r.textContent ?? '');
    expect(roleRows).toHaveLength(3);
    expect(roleRows.some(text => text.includes('Builder'))).toBe(true);
    expect(roleRows.some(text => text.includes('Reviewer'))).toBe(true);
    expect(roleRows.some(text => text.includes('Operator'))).toBe(true);
  });

  it.each([
    ['5xx refresh failure', () => { server.presetsStatus = 500; }, () => { server.presetsStatus = 200; }],
    ['network refresh failure', () => { server.presetsOffline = true; }, () => { server.presetsOffline = false; }],
  ] as const)('keeps import buttons hidden after 200 import on %s and renders presets once refresh recovers', async (_label, breakPresets, restorePresets) => {
    await open();
    expect(find('.empty button', 'Import starter presets')).toBeDefined();
    expect(find('.nav button', 'Import examples')).toBeDefined();

    await click('.empty button', 'Import starter presets');
    expect(writes).toHaveLength(1);

    breakPresets();
    await act(async () => {
      writes[0]!.answer(200, {
        importedPresets: ['linear', 'solo-agent', 'team-review'],
        skippedPresets: [],
        importedRoles: ['builder', 'reviewer', 'operator'],
        skippedRoles: [],
      });
    });

    expect(find('.toast')?.textContent).toBe('Imported 3 presets, 3 roles.');
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    expect(writes).toHaveLength(1);

    restorePresets();
    server.presets = [
      { id: 'linear', name: 'Linear workflow' },
      { id: 'solo-agent', name: 'Solo agent workflow' },
      { id: 'team-review', name: 'Team review workflow' },
    ];
    await act(async () => {
      window.dispatchEvent(new dom.window.Event('focus'));
      await Promise.resolve();
    });

    expect(find('.nav-run', 'Linear workflow')).toBeDefined();
    expect(find('.nav-run', 'Solo agent workflow')).toBeDefined();
    expect(find('.nav-run', 'Team review workflow')).toBeDefined();
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    expect(writes).toHaveLength(1);
  });

  it.each([
    ['B fails then retry succeeds', true],
    ['B succeeds directly', false],
  ] as const)('keeps import buttons hidden when interleaved refresh B supersedes A (%s)', async (_label, bFails) => {
    server.runs = [makeRun({ id: 'r1', title: 'Active run' })];
    await open();
    expect(find('.nav button', 'Import examples')).toBeDefined();

    // Start import POST, then queue preset GETs so GET A and GET B can be released out of order.
    await click('.nav button', 'Import examples');
    expect(writes.filter(w => w.path === '/api/examples/import')).toHaveLength(1);
    server.presetsQueue = [];

    // Answer import POST 200 -> invalidates old empty state and starts preset GET A.
    await act(async () => {
      writes[0]!.answer(200, {
        importedPresets: ['linear', 'solo-agent', 'team-review'],
        skippedPresets: [],
        importedRoles: ['builder', 'reviewer', 'operator'],
        skippedRoles: [],
      });
    });
    expect(server.presetsQueue).toHaveLength(1); // GET A pending

    // Archive r1 -> triggers runsChanged() -> starts preset GET B (superseding A).
    await click('.table-wrap .more[data-more="r1"]');
    await click('.mi', 'Archive');
    const archiveWrite = writes.find(w => w.path === '/api/runs/r1/archive');
    expect(archiveWrite).toBeDefined();
    server.runs = [makeRun({ id: 'r1', title: 'Active run', archived: true })];
    await act(async () => {
      archiveWrite!.answer(200, { archived: true });
    });
    expect(server.presetsQueue).toHaveLength(2); // GET A and GET B pending

    // Release GET A first (stale generation, discarded) while GET B is still pending.
    await act(async () => {
      server.presetsQueue![0]!.answer(200, []);
    });
    expect(find('.toast')?.textContent).toBe('Imported 3 presets, 3 roles.');
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    expect(writes.filter(w => w.path === '/api/examples/import')).toHaveLength(1);

    const importedPresets: PresetItem[] = [
      { id: 'linear', name: 'Linear workflow' },
      { id: 'solo-agent', name: 'Solo agent workflow' },
      { id: 'team-review', name: 'Team review workflow' },
    ];

    if (bFails) {
      await act(async () => {
        server.presetsQueue![1]!.answer(500, { error: { code: 'INTERNAL', message: 'Temporary failure' } });
        await Promise.resolve();
      });
      expect(find('button', 'Import starter presets')).toBeUndefined();
      expect(find('button', 'Import examples')).toBeUndefined();
      expect(writes.filter(w => w.path === '/api/examples/import')).toHaveLength(1);

      // Subsequent recovery refresh brings in the 3 presets.
      server.presetsQueue = undefined;
      server.presets = importedPresets;
      await act(async () => {
        window.dispatchEvent(new dom.window.Event('focus'));
        await Promise.resolve();
      });
    } else {
      await act(async () => {
        server.presetsQueue![1]!.answer(200, importedPresets);
        await Promise.resolve();
      });
    }

    expect(find('.nav-run', 'Linear workflow')).toBeDefined();
    expect(find('.nav-run', 'Solo agent workflow')).toBeDefined();
    expect(find('.nav-run', 'Team review workflow')).toBeDefined();
    expect(find('button', 'Import starter presets')).toBeUndefined();
    expect(find('button', 'Import examples')).toBeUndefined();
    expect(writes.filter(w => w.path === '/api/examples/import')).toHaveLength(1);
  });

  it('restores import buttons when a fresh post-import 200 GET still returns an identical empty array', async () => {
    await open();
    await click('.empty button', 'Import starter presets');
    expect(writes).toHaveLength(1);

    // Server still returns 200 [] on the fresh post-import refresh.
    server.presets = [];
    await act(async () => {
      writes[0]!.answer(200, {
        importedPresets: [],
        skippedPresets: [],
        importedRoles: [],
        skippedRoles: [],
      });
    });

    expect(find('.toast')?.textContent).toBe('Starter presets are already present.');
    expect(find('.empty button', 'Import starter presets')).toBeDefined();
    expect(find('.nav button', 'Import examples')).toBeDefined();
  });

  it('shows all-skipped toast when 200 reports zero newly imported items', async () => {
    await open();
    await click('.nav button', 'Import examples');
    expect(writes).toHaveLength(1);
    server.presets = [{ id: 'linear', name: 'Linear workflow' }];
    await act(async () => {
      writes[0]!.answer(200, {
        importedPresets: [],
        skippedPresets: ['linear', 'solo-agent', 'team-review'],
        importedRoles: [],
        skippedRoles: ['builder', 'reviewer', 'operator'],
      });
    });
    expect(find('.toast')?.textContent).toBe('Starter presets are already present.');
    expect(find('button', 'Import examples')).toBeUndefined();
  });

  it('shows error toast, re-enables buttons, and refreshes data when import fails', async () => {
    await open();
    const presetsBefore = server.getCount['/api/presets'] ?? 0;
    const rolesBefore = server.getCount['/api/roles'] ?? 0;

    await click('.empty button', 'Import starter presets');
    expect(writes).toHaveLength(1);

    await act(async () => {
      writes[0]!.answer(409, { error: { code: 'CONFLICT', message: 'Residual file conflict.' } });
    });

    expect(find('.toast.err')?.textContent).toBe('Residual file conflict.');
    expect(server.getCount['/api/presets']).toBeGreaterThan(presetsBefore);
    expect(server.getCount['/api/roles']).toBeGreaterThan(rolesBefore);
    expect((find('.empty button', 'Import starter presets') as HTMLButtonElement).disabled).toBe(false);
    expect((find('.nav button', 'Import examples') as HTMLButtonElement).disabled).toBe(false);
  });
});
