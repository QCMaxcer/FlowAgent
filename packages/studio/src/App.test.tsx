import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../../tests/home.js';

temporaryHome();

const NOW = Date.parse('2026-01-01T12:00:00Z');
const node = (title: string, page: string, exits: { name: string; to: string }[] = []) => ({
  title, page, roles: [], owner: false, description: '', kind: exits.length ? 'normal' : 'end', exits,
});
const flow = {
  schemaVersion: 1, id: 'two-page', name: 'Two pages', entries: ['a'],
  pages: [{ id: 'one', name: 'Page one' }, { id: 'two', name: 'Page two' }],
  nodes: { a: node('Alpha', 'one', [{ name: 'go', to: 'b' }]), b: node('Beta', 'two', [{ name: 'on', to: 'c' }]), c: node('Gamma', 'two') },
};
const secondFlow = {
  schemaVersion: 1, id: 'other-preset', name: 'Other preset', entries: ['a'],
  pages: [{ id: 'one', name: 'Page one' }],
  nodes: { a: node('Only', 'one') },
};
const run = (title: string) => ({
  id: 'r1', title, presetId: flow.id, presetName: flow.name, status: server.run ?? 'active', positions: [server.at ?? 'a'],
  archived: server.archived ?? false,
  current: { nodeId: 'a', title: 'Alpha', page: flow.pages[0], roles: [], owner: false, visits: 1 },
  lastAt: new Date(NOW - 60_000).toISOString(), link: null, orca: null,
});
const detail = (title: string) => ({
  run: run(title), flow: server.runFlow ?? flow, layout: { schemaVersion: 1, positions: {} },
  status: { state: { version: server.version ?? 3 } },
  history: server.runHistory ?? [{ seq: 1, at: new Date(NOW).toISOString(), kind: 'init', to: 'a', toTitle: 'Alpha' }],
});

type RulesState = { version: number; text: string; etag: string };
const EMPTY_RULES_ETAG = '"empty-rules-sha256"';

/** What the fake server does next. Responses stay identical unless `title` changes. */
let server: {
  status: number; offline: boolean; title: string; detailStatus?: number; detailOffline?: boolean;
  run?: 'active' | 'done' | 'cancelled'; archived?: boolean; at?: string;
  version?: number; hold?: string; release?: () => void;
  presetFlow?: typeof flow; presetEtag?: string; presetDetailStatus?: number; presetDetailOffline?: boolean;
  runFlow?: typeof flow;
  runHistory?: { seq: number; at: string; kind: string; to?: string; toTitle?: string; from?: string; fromTitle?: string; moves?: { from: string; to: string; toTitle: string }[] }[];
  roles?: { id: string; name: string; color: string; binding: { type: string }; check: string; activeRuns: string[] }[];
  rolesEtag?: string;
  conds?: { id: string; name: string; type: 'bool'; value: boolean; usage: { presets: number; runs: number } }[];
  condsEtag?: string;
  checkMode?: 'ok' | 'fail' | 'hold';
  checkResult?: { errors: { code: string; message: string; nodeId?: string }[]; warnings: { code: string; message: string; nodeId?: string }[] };
  rules: Record<string, RulesState>; rulesGetStatus?: number; rulesGetOffline?: boolean;
};
let visibility: 'visible' | 'hidden';
let checks: { body: unknown; answer: (status: number, body: unknown) => void }[];

/** Writes stay unanswered until the test answers them, to stand for a slow server. */
let writes: {
  method: string; path: string; headers: Record<string, string>; body?: string;
  answer: (status: number, body: unknown, headers?: Record<string, string>) => void;
  disconnect: () => void;
}[];

async function fetchStub(path: string, options?: { method?: string; headers?: Record<string, string>; body?: string }) {
  if (server.offline) throw new TypeError('network down');
  const method = options?.method ?? 'GET';
  if (method === 'GET' && server.hold === path) await new Promise<void>(release => { server.release = release; });
  if (path === '/api/check') {
    if (server.checkMode === 'hold') {
      return new Promise<Response>(done => checks.push({
        body: options?.body ? JSON.parse(options.body) : undefined,
        answer: (status, body) => done(new Response(JSON.stringify(body), { status })),
      }));
    }
    if (server.checkMode === 'fail') {
      return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Check failed.' } }), { status: 500 });
    }
    return new Response(JSON.stringify(server.checkResult ?? { errors: [], warnings: [] }));
  }
  if (method !== 'GET') {
    return new Promise<Response>((done, reject) => writes.push({
      method, path, headers: { ...(options?.headers ?? {}) }, body: options?.body,
      answer: (status, body, headers) => done(new Response(JSON.stringify(body), { status, headers })),
      disconnect: () => reject(new TypeError('network down')),
    }));
  }
  const rulesMatch = /^\/api\/presets\/([^/]+)\/rules$/u.exec(path);
  if (rulesMatch) {
    if (server.rulesGetOffline) throw new TypeError('rules read failed');
    const id = decodeURIComponent(rulesMatch[1]!);
    const rulesStatus = server.rulesGetStatus ?? server.status;
    if (rulesStatus !== 200) {
      return new Response(JSON.stringify({ error: { code: 'LOCK_TIMEOUT', message: 'Busy, try again.' } }), { status: rulesStatus });
    }
    const entry = server.rules[id];
    const body = entry ? { version: entry.version, text: entry.text } : { version: 0, text: '' };
    return new Response(JSON.stringify(body), { status: 200, headers: { ETag: entry?.etag ?? EMPTY_RULES_ETAG } });
  }
  const presetMatch = /^\/api\/presets\/([^/]+)$/u.exec(path);
  if (presetMatch) {
    if (server.presetDetailOffline) throw new TypeError('preset read failed');
    const pStatus = server.presetDetailStatus ?? server.status;
    if (pStatus !== 200) {
      return new Response(JSON.stringify({ error: { code: 'LOCK_TIMEOUT', message: 'Busy, try again.' } }), { status: pStatus });
    }
    const id = decodeURIComponent(presetMatch[1]!);
    const entry = server.rules[id];
    const matchedFlow = id === secondFlow.id ? secondFlow : (server.presetFlow ?? flow);
    const etag = id === secondFlow.id ? `"preset-${id}"` : (server.presetEtag ?? `"preset-${id}"`);
    return new Response(JSON.stringify({ flow: matchedFlow, layout: null, rulesRevision: entry?.etag ?? 'none' }), {
      status: 200, headers: { ETag: etag },
    });
  }
  if (path === '/api/runs/r1' && server.detailOffline) throw new TypeError('run read failed');
  if (path === '/api/roles') {
    return new Response(JSON.stringify(server.roles ?? []), {
      status: server.status, headers: server.rolesEtag ? { ETag: server.rolesEtag } : undefined,
    });
  }
  if (path === '/api/conditions') {
    return new Response(JSON.stringify(server.conds ?? []), {
      status: server.status, headers: server.condsEtag ? { ETag: server.condsEtag } : undefined,
    });
  }
  const status = path === '/api/runs/r1' ? server.detailStatus ?? server.status : server.status;
  const body = status !== 200 ? { error: { code: 'LOCK_TIMEOUT', message: 'Busy, try again.' } }
    : path === '/api/meta' ? { version: '0', locale: 'en', orca: { available: false } }
    : path === '/api/runs?all=1' ? [run(server.title)]
    : path === '/api/runs/r1' ? detail(server.title)
    : path === '/api/presets' ? [{ id: 'broken', broken: true, error: { code: 'INVALID_JSON', message: 'Malformed JSON.' } },
      { id: flow.id, name: flow.name, layout: null }, { id: secondFlow.id, name: secondFlow.name, layout: null }]
    : path.startsWith('/api/presets/') ? { flow, layout: null, rulesRevision: 'none' }
    : [];
  return new Response(JSON.stringify(body), { status });
}

let dom: JSDOM;
let unmount: (() => void) | undefined;
let darkPref: boolean;
let reducedMotion: boolean;
let darkListeners: Set<(e: { matches: boolean; media: string }) => void>;

function setSystemDark(next: boolean) {
  darkPref = next;
  const event = { matches: next, media: '(prefers-color-scheme: dark)' };
  for (const listener of [...darkListeners]) listener(event);
}

beforeEach(() => {
  server = { status: 200, offline: false, title: 'Ship it', rules: {} };
  writes = [];
  checks = [];
  visibility = 'visible';
  darkPref = false;
  reducedMotion = false;
  darkListeners = new Set();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  // d3-timer caches `performance` at first import; spy on `now` so it stays in sync with fake Date across tests.
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - NOW);
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1:4318/', pretendToBeVisual: true });
  const { window } = dom;
  Object.defineProperty(window.document, 'visibilityState', { get: () => visibility });
  Object.defineProperty(window.document, 'elementFromPoint', { configurable: true, writable: true, value: () => null });
  const matchMedia = (query: string) => {
    const isDark = query === '(prefers-color-scheme: dark)';
    const isReduced = query === '(prefers-reduced-motion: reduce)';
    return {
      media: query,
      get matches() { return isDark ? darkPref : isReduced ? reducedMotion : false; },
      onchange: null,
      addEventListener: (_type: string, cb: (e: { matches: boolean; media: string }) => void) => {
        if (isDark) darkListeners.add(cb);
      },
      removeEventListener: (_type: string, cb: (e: { matches: boolean; media: string }) => void) => {
        if (isDark) darkListeners.delete(cb);
      },
      addListener: (cb: (e: { matches: boolean; media: string }) => void) => {
        if (isDark) darkListeners.add(cb);
      },
      removeListener: (cb: (e: { matches: boolean; media: string }) => void) => {
        if (isDark) darkListeners.delete(cb);
      },
      dispatchEvent: () => true,
    };
  };
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: matchMedia });
  // Give canvas, node, and handle elements realistic boxes so d3-zoom smooth interpolation,
  // edge rendering, and handle connection dragging work in jsdom.
  const origRect = window.Element.prototype.getBoundingClientRect;
  window.Element.prototype.getBoundingClientRect = function () {
    const cl = this.classList;
    if (cl?.contains('canvas') || cl?.contains('react-flow') || cl?.contains('react-flow__renderer')) {
      return { x: 0, y: 0, top: 0, left: 0, width: 800, height: 600, right: 800, bottom: 600, toJSON() { return this; } };
    }
    if (cl?.contains('react-flow__node')) {
      return { x: 0, y: 0, top: 0, left: 0, width: 230, height: 86, right: 230, bottom: 86, toJSON() { return this; } };
    }
    if (cl?.contains('react-flow__handle')) {
      return { x: 108, y: 79, top: 79, left: 108, width: 14, height: 14, right: 122, bottom: 93, toJSON() { return this; } };
    }
    return origRect.call(this);
  };
  const boxSize = (el: HTMLElement, axis: 'w' | 'h') => {
    const cl = el.classList;
    if (cl?.contains('canvas') || cl?.contains('react-flow')) return axis === 'w' ? 800 : 600;
    if (cl?.contains('react-flow__node')) return axis === 'w' ? 230 : 86;
    if (cl?.contains('react-flow__handle')) return 14;
    return 0;
  };
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return boxSize(this, 'w'); } });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return boxSize(this, 'h'); } });
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return boxSize(this, 'w'); } });
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return boxSize(this, 'h'); } });
  // The browser APIs React Flow needs that jsdom lacks.
  class ResizeObserver {
    #cb: (entries: { target: Element }[]) => void;
    #active = true;
    constructor(cb: (entries: { target: Element }[]) => void) { this.#cb = cb; }
    observe(target: Element) { queueMicrotask(() => { if (this.#active) this.#cb([{ target }]); }); }
    unobserve() {}
    disconnect() { this.#active = false; }
  }
  class DOMMatrixReadOnly { m22 = 1; }
  for (const [name, value] of Object.entries({
    window, document: window.document, navigator: window.navigator, localStorage: window.localStorage,
    HTMLElement: window.HTMLElement, Element: window.Element, SVGElement: window.SVGElement, Node: window.Node,
    MouseEvent: window.MouseEvent, getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16),
    cancelAnimationFrame: clearTimeout, ResizeObserver, DOMMatrixReadOnly, fetch: fetchStub,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) vi.stubGlobal(name, value);
  Object.assign(window, { ResizeObserver, DOMMatrixReadOnly });
});

afterEach(async () => {
  await act(async () => unmount?.());
  unmount = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  dom.window.close();
});

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const find = (selector: string, text = '') =>
  [...dom.window.document.querySelectorAll(selector)].find(e => e.textContent?.includes(text));
async function click(selector: string, text = '') {
  const target = find(selector, text);
  if (!target) throw new Error(`no ${selector} with "${text}"`);
  await act(async () => { target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never })); });
  await wait(50);
}
async function open() {
  // React DOM inspects the environment when first imported, so load it after the globals exist.
  const { createRoot } = await import('react-dom/client');
  const { App } = await import('./App.js');
  const root = createRoot(dom.window.document.getElementById('root')!);
  unmount = () => root.unmount();
  await act(async () => root.render(createElement(App)));
  await wait(100);
}

describe('a failed automatic refresh', () => {
  const view = () => ({
    heading: find('h1')?.textContent,
    page: find('.tab.on')?.textContent,
    selected: find('.node.sel')?.getAttribute('data-id'),
    panelTab: find('.ptab.on')?.textContent,
    viewport: (find('.react-flow__viewport') as HTMLElement | undefined)?.style.transform,
  });

  it('keeps the run view as it is and updates it in place once the server answers again', async () => {
    await open();
    await click('.nav-run', 'Ship it');
    await click('.tab', 'Page two');
    await click('.node', 'Gamma');
    await click('.ptab', 'Trail');
    const fitted = view().viewport;
    await click('.ctrls button', '+');
    await wait(500);
    const before = view();
    expect(before).toMatchObject({ heading: 'Ship it', page: 'Page two', selected: 'c', panelTab: 'Trail' });
    expect(before.viewport).not.toBe(fitted);
    const canvas = find('.react-flow');

    for (const failure of [{ status: 503 }, { status: 500 }, { offline: true }]) {
      Object.assign(server, { status: 200, offline: false }, failure);
      await wait(10_000);
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
      await wait(100);
      expect(view()).toEqual(before);
      expect(find('.react-flow')).toBe(canvas);
      expect(find('.nav-run', 'Ship it')).toBeDefined();
    }

    Object.assign(server, { status: 200, offline: false, title: 'Shipped' });
    await wait(10_000);
    expect(view()).toEqual({ ...before, heading: 'Shipped' });
    expect(find('.react-flow')).toBe(canvas);
  });

  it.each([404, 422, 400])('switches to the error page when the record answers %i, and back once it reads', async status => {
    await open();
    await click('.nav-run', 'Ship it');
    expect(find('.react-flow')).toBeDefined();

    server.detailStatus = status;
    await wait(10_000);
    expect(find('.main .empty')?.textContent).toBe('Failed to read：Busy, try again.');
    expect(find('.react-flow')).toBeUndefined();

    // A temporary failure afterwards says nothing about the record.
    server.detailStatus = 503;
    await wait(10_000);
    expect(find('.react-flow')).toBeUndefined();

    server.detailStatus = 200;
    await wait(10_000);
    expect(find('h1')?.textContent).toBe('Ship it');
    expect(find('.react-flow')).toBeDefined();
  });

  it('keeps the lists when a list request is refused', async () => {
    await open();
    server.status = 422;
    await wait(10_000);
    expect(find('.nav-run', 'Ship it')).toBeDefined();
    expect(find('td.stay')).toBeDefined();
  });

  it('still shows the error page when the first load fails', async () => {
    await open();
    server.status = 503;
    await click('.nav-run', 'Ship it');
    expect(find('.main .empty')?.textContent).toBe('Failed to read：Busy, try again.');
    expect(find('.react-flow')).toBeUndefined();

    server.status = 200;
    await wait(10_000);
    expect(find('.react-flow')).toBeDefined();
  });
});

describe('a preset without a usable layout', () => {
  it('opens from the nav beside a damaged one, with its nodes placed for display', async () => {
    await open();
    expect(find('.nav-broken')?.textContent).toBe('presets/broken · Failed to read：Malformed JSON.');
    await click('.nav-run', 'Two pages');
    expect(find('h1')?.textContent).toBe('Two pages');
    expect(find('.node', 'Alpha')).toBeDefined();
    await click('.tab', 'Page two');
    const placed = [...dom.window.document.querySelectorAll<HTMLElement>('.react-flow__node')].map(n => n.style.transform);
    expect(placed).toEqual(['translate(0px,0px)', 'translate(0px,180px)']);
  });
});

describe('time in the current node', () => {
  const stay = () => find('td.stay')?.textContent;

  it('follows the clock while the responses stay the same', async () => {
    await open();
    expect(stay()).toBe('1 min');
    await wait(600_000);
    expect(stay()).toBe('11 min');
  });

  it('pauses while the page is hidden and catches up as soon as it is visible', async () => {
    await open();
    const change = async (value: typeof visibility) => {
      visibility = value;
      await act(async () => { dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange')); });
    };
    await change('hidden');
    await wait(600_000);
    expect(stay()).toBe('1 min');
    await change('visible');
    expect(stay()).toBe('11 min');
  });
});

/** Types into a field the way React notices it. */
async function type(selector: string, value: string) {
  const field = find(selector) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  await act(async () => { field.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
  await wait(400); // past the check delay
}
/** Whether closing the tab would ask first. */
function guarded(): boolean {
  const event = new dom.window.Event('beforeunload', { cancelable: true });
  dom.window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('blocking leave and re-lock while a save is in flight', () => {
  it('freezes editing and ignores navigation or re-lock until the save finishes in place', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await type('#f-name', 'First draft');
    await click('.head .acts .btn.pri', 'Save');
    expect(writes.map(w => w.method + ' ' + w.path)).toEqual(['PUT /api/presets/two-page']);

    // While saving is in flight, navigation and re-lock are blocked.
    await click('.nav-item', 'Overview');
    expect(find('.dlg')).toBeUndefined();
    expect(find('h1')?.textContent).toBe('First draft');
    expect((find('.head .acts .btn.on', 'Unlocked') as HTMLButtonElement).disabled).toBe(true);

    // Save completes in place: stays unlocked, clean, and updates ETag for the next save.
    const savedFlow = { ...flow, name: 'First draft' };
    await act(async () => writes[0]!.answer(200, { flow: savedFlow, layout: { schemaVersion: 1, positions: {} } }, { ETag: '"preset-two-page-v2"' }));
    await wait(200);
    expect(find('.head .acts .btn.on', 'Unlocked')).toBeDefined();
    expect(guarded()).toBe(false);
    expect((find('.head .acts .btn.pri', 'Save') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('a new preset on its way to the server', () => {
  it('cannot be closed until the answer is in, then opens', async () => {
    await open();
    await click('.navadd');
    await type('#d-name', 'Fresh');
    await type('#d-id', 'fresh');
    await click('.dlg .btn.pri');
    expect(writes.map(w => w.method + ' ' + w.path)).toEqual(['POST /api/presets']);

    await click('.dlg .btn:not(.pri)');
    expect(find('.dlg')).toBeDefined();
    await act(async () => {
      find('.dlg')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(find('.dlg')).toBeDefined();
    await act(async () => { find('.mask')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
    expect(find('.dlg')).toBeDefined();
    expect(find('h1')?.textContent).not.toBe('Two pages');

    await act(async () => writes[0]!.answer(201, { flow, layout: { schemaVersion: 1, positions: {} } }));
    await wait(200);
    expect(find('.dlg')).toBeUndefined();
    expect(find('h1')?.textContent).toBe('Two pages');
    expect(find('.head .acts .btn.on', 'Unlocked')).toBeDefined();
  });
});

describe('archiving and deleting a run', () => {
  const buttons = () => [...dom.window.document.querySelectorAll('.head .acts .btn')].map(b => b.textContent);
  const toast = () => find('.toast')?.textContent;
  const sent = () => writes.map(w => w.method + ' ' + w.path);
  async function answer(status: number, body: unknown = {}) {
    await act(async () => writes.at(-1)!.answer(status, body));
    await wait(200);
  }
  async function openRun() {
    await open();
    await click('.nav-run', 'Ship it');
  }

  it('archives, moves the run out of the nav, and restores it', async () => {
    await openRun();
    expect(buttons().map(s => s?.trim())).toEqual(['↺ Undo last step', 'Archive', 'Delete', 'Locked']);
    await click('.head .btn', 'Archive');
    expect(sent()).toEqual(['POST /api/runs/r1/archive']);
    server.archived = true;
    await answer(200);
    expect(toast()).toBe('Archived');
    expect(find('.head .pill', 'Archived')).toBeDefined();
    // The open run stays in the nav with its status, without being counted as active.
    expect(find('.nav-row .pill', 'Active')).toBeDefined();
    expect(find('.nav-g .cnt')?.textContent).toBe('0');
    expect(buttons().map(s => s?.trim())).toEqual(['↺ Undo last step', 'Restore', 'Delete', 'Locked']);

    await click('.nav-item', 'Overview');
    expect(find('.nav-run', 'Ship it')).toBeUndefined();
    expect(find('td', 'Ship it')).toBeUndefined();
    await click('.head .seg button', 'Archived');
    await click('tr.row', 'Ship it');
    await click('.head .btn', 'Restore');
    server.archived = false;
    await answer(200);
    expect(toast()).toBe('Restored');
    expect(find('.head .pill', 'Archived')).toBeUndefined();
    expect(find('.nav-run', 'Ship it')).toBeDefined();
  });

  it.each(['done', 'cancelled'] as const)('offers only delete on a clean %s run (no restore, no unlock, no pass badge)', async status => {
    Object.assign(server, { run: status, archived: true });
    await open();
    await click('.head .seg button', 'Archived');
    await click('tr.row', 'Ship it');
    expect(buttons().map(s => s?.trim())).toEqual(['Delete']);
    expect(find('.head .acts .chkbtn')).toBeUndefined();
    expect(find('.head .pill', status === 'done' ? 'Done' : 'Cancelled')).toBeDefined();
    expect(find('.head .pill', 'Archived')).toBeDefined();
  });

  it('deletes only after the confirmation, then returns to the overview', async () => {
    await openRun();
    await click('.head .btn.danger', 'Delete');
    expect(find('.dlg h3')?.textContent).toBe('Delete run "Ship it"?');
    await click('.dlg .btn', 'Cancel');
    expect(sent()).toEqual([]);

    await click('.head .btn.danger', 'Delete');
    await click('.dlg .btn.danger');
    expect(sent()).toEqual(['DELETE /api/runs/r1?expectedVersion=3']);
    await answer(200, { id: 'r1' });
    expect(find('h1')?.textContent).toBe('Overview');
    expect(toast()).toBe('Deleted');
  });

  it('stays on the run and says it was refreshed after a conflict', async () => {
    await openRun();
    await click('.head .btn.danger', 'Delete');
    await click('.dlg .btn.danger');
    await answer(409, { error: { code: 'CONFLICT', message: 'Version conflict.' } });
    expect(toast()).toBe('Changed elsewhere. Refreshed.');
    expect(find('h1')?.textContent).toBe('Ship it');
  });
});

describe('finishing and the run menu', () => {
  const sent = () => writes.map(w => w.method + ' ' + w.path);
  const items = () => [...dom.window.document.querySelectorAll('.float.menu .mg')]
    .map(g => [...g.querySelectorAll('.mi')].map(b => b.textContent));
  const press = async (selector: string, key: string) => {
    await act(async () => { find(selector)!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true })); });
    await wait(50);
  };
  async function answer(status: number, body: unknown = {}) {
    await act(async () => writes.at(-1)!.answer(status, body));
    await wait(200);
  }

  it('offers finishing only on a step without exits, and asks beside the button', async () => {
    await open();
    await click('.nav-run', 'Ship it');
    expect(find('.panel .btn', 'Finish run')).toBeUndefined();
    server.at = 'c';
    await wait(10_000);
    await click('.tab', 'Page two');
    await click('.node', 'Gamma');
    await click('.panel .btn', 'Finish run');
    expect(find('.float b')?.textContent).toBe('Finish this run?');
    await press('.float', 'Escape');
    expect(find('.float')).toBeUndefined();
    await click('.panel .btn', 'Finish run');
    await click('.float .btn.pri', 'Finish');
    expect(sent()).toEqual(['POST /api/runs/r1/close']);
    Object.assign(server, { run: 'done', archived: true });
    await answer(200);
    expect(find('.toast')?.textContent).toBe('Finished');
    expect(find('.head .pill', 'Done')).toBeDefined();
    expect(find('.head .pill', 'Archived')).toBeDefined();
    expect(find('.panel .btn', 'Finish run')).toBeUndefined();
  });

  it('groups the menu by what the run allows', async () => {
    await open();
    await click('.nav-row .more');
    expect(items()).toEqual([['Rename', 'Copy run ID'], ['Save as preset'], ['Cancel run'], ['Archive'], ['Delete']]);
    await press('.float', 'Escape');
    expect(find('.float')).toBeUndefined();

    Object.assign(server, { at: 'c', archived: true });
    await wait(10_000);
    await click('.head .seg button', 'Archived');
    await click('tr .more');
    expect(items()).toEqual([['Rename', 'Copy run ID'], ['Save as preset'], ['Finish run', 'Cancel run'], ['Restore'], ['Delete']]);
    await click('tr .more');
    expect(find('.float')).toBeUndefined();

    server.run = 'done';
    await wait(10_000);
    await click('tr .more');
    expect(items()).toEqual([['Rename', 'Copy run ID'], ['Save as preset'], ['Delete']]);
  });

  it('renames on Enter and will not cancel without a reason', async () => {
    await open();
    await click('.nav-row .more');
    await click('.mi', 'Rename');
    expect((find('.float input') as HTMLInputElement).value).toBe('Ship it');
    await type('.float input', '  ');
    await press('.float input', 'Enter');
    expect(sent()).toEqual([]);
    await type('.float input', 'Shipped');
    await press('.float input', 'Enter');
    expect(sent()).toEqual(['PUT /api/runs/r1/title']);
    server.title = 'Shipped';
    await answer(200);
    expect(find('.toast')?.textContent).toBe('Renamed');
    expect(find('.nav-run', 'Shipped')).toBeDefined();

    await click('.nav-row .more');
    await click('.mi', 'Cancel run');
    await press('.float input', 'Enter');
    expect(sent()).toHaveLength(1);
    await type('.float input', 'Not needed');
    await press('.float input', 'Enter');
    expect(sent()[1]).toBe('POST /api/runs/r1/close');
    await answer(409, { error: { code: 'CONFLICT', message: 'Version conflict.' } });
    expect(find('.toast')?.textContent).toBe('Changed elsewhere. Refreshed.');
  });
});

describe('the menu of a row', () => {
  const sent = () => writes.map(w => w.method + ' ' + w.path);
  const items = () => [...dom.window.document.querySelectorAll('.float.menu .mg')]
    .map(g => [...g.querySelectorAll('.mi')].map(b => b.textContent));
  const press = async (selector: string, key: string) => {
    await act(async () => { find(selector)!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true })); });
    await wait(50);
  };
  async function answer(status: number, body: unknown = {}) {
    await act(async () => writes.at(-1)!.answer(status, body));
    await wait(200);
  }
  const presetRow = () => find('.nav-row', 'Two pages')!;
  const presetMore = '.nav-row .more[data-more="two-page"]';

  it('sits inside its row, keeps it highlighted while open, and does not open the row', async () => {
    await open();
    const more = find(presetMore)!;
    expect(more.closest('.nav-row')).toBe(presetRow());
    await click(presetMore);
    expect(presetRow().classList.contains('open')).toBe(true);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(find('h1')?.textContent).toBe('Overview');
    await press('.float', 'Escape');
    expect(presetRow().classList.contains('open')).toBe(false);

    await click('tr .more');
    expect(find('tr.row', 'Ship it')!.classList.contains('open')).toBe(true);
    expect(find('h1')?.textContent).toBe('Overview');
  });

  it('renames, copies and deletes a preset', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click(presetMore);
    expect(items()).toEqual([['Rename', 'Duplicate preset', 'Copy preset ID'], ['Delete preset']]);
    await click('.mi', 'Rename');
    expect((find('.float input') as HTMLInputElement).value).toBe('Two pages');
    await type('.float input', '  ');
    await press('.float input', 'Enter');
    expect(sent()).toEqual([]);
    await type('.float input', 'Renamed');
    await press('.float input', 'Enter');
    expect(sent()).toEqual(['PUT /api/presets/two-page/name']);
    await answer(409, { error: { code: 'CONFLICT', message: 'Version conflict.' } });
    expect(find('.toast')?.textContent).toBe('Changed elsewhere. Refreshed.');

    await click(presetMore);
    await click('.mi', 'Duplicate preset');
    expect((find('#d-name') as HTMLInputElement).value).toBe('Two pages copy');
    await click('.dlg .btn.pri');
    expect(sent()[1]).toBe('POST /api/presets');
    await answer(201, { flow, layout: { schemaVersion: 1, positions: {} } });
    expect(find('.toast')?.textContent).toBe('Copied');

    await click('.nav-run', 'Two pages');
    await click(presetMore);
    await click('.mi', 'Delete preset');
    expect(find('.float b')?.textContent).toBe('Delete preset?');
    expect(find('.float .t-sub')?.textContent).toBe('Delete preset "Two pages"? Runs already created from it are not affected.');
    await click('.float .btn', 'Cancel');
    expect(sent()).toHaveLength(2);
    await click(presetMore);
    await click('.mi', 'Delete preset');
    await click('.float .btn.danger', 'Delete');
    expect(sent()[2]).toBe('DELETE /api/presets/two-page');
    await answer(200, { id: 'two-page' });
    expect(find('.toast')?.textContent).toBe('Deleted');
    expect(find('h1')?.textContent).toBe('Overview');
  });
});

describe('confirming what was asked', () => {
  const sent = () => writes.map(w => w.method + ' ' + w.path);
  const floats = () => [...dom.window.document.querySelectorAll('.float, .dlg, .pop')].map(e => e.getAttribute('aria-label') ?? e.querySelector('h3')?.textContent);
  const press = async (selector: string, key: string) => {
    await act(async () => { find(selector)!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true })); });
    await wait(50);
  };
  async function answer(status: number, body: unknown = {}) {
    await act(async () => writes.at(-1)!.answer(status, body));
    await wait(200);
  }
  /** Someone else moves the run on, and this window gets the focus back. */
  async function changedElsewhere() {
    server.version = 4;
    server.title = 'Moved on';
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    await wait(200);
    expect(find('h1')?.textContent).toBe('Moved on');
  }

  it('deletes with the version and title of the moment it asked, and keeps the run after a conflict', async () => {
    await open();
    await click('.nav-run', 'Ship it');
    await click('.head .btn.danger', 'Delete');
    await changedElsewhere();
    expect(find('.dlg h3')?.textContent).toBe('Delete run "Ship it"?');
    await click('.dlg .btn.danger');
    expect(sent()).toEqual(['DELETE /api/runs/r1?expectedVersion=3']);
    await answer(409, { error: { code: 'CONFLICT', message: 'Version conflict.' } });
    expect(find('.dlg')).toBeUndefined();
    expect(find('.toast')?.textContent).toBe('Changed elsewhere. Refreshed.');
    expect(find('h1')?.textContent).toBe('Moved on');
  });

  it('keeps only one floating box open', async () => {
    server.at = 'c';
    await open();
    await click('.nav-run', 'Ship it');
    await click('.panel .btn', 'Finish run');
    expect(floats()).toEqual(['Finish this run?']);
    await click('.nav-row .more[data-more="r1"]');
    expect(floats()).toEqual(['More']);
    await click('.panel .btn', 'Finish run');
    expect(floats()).toEqual(['Finish this run?']);
    await click('.head .btn.danger', 'Delete');
    expect(floats()).toEqual(['Delete run "Ship it"?']);
    await click('.nav-row .more[data-more="two-page"]');
    expect(floats()).toEqual(['More']);
    // Only its own button is spared by a press outside: another "⋯" closes it too.
    await act(async () => {
      find('.nav-row .more[data-more="r1"]')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
    });
    await wait(50);
    expect(floats()).toEqual([]);
  });

  it.each(['run', 'preset'])('counts a %s title in code points, as the server does', async kind => {
    await open();
    await click(kind === 'run' ? '.nav-row .more[data-more="r1"]' : '.nav-row .more[data-more="two-page"]');
    await click('.mi', 'Rename');
    await type('.float input', '🚀'.repeat(81));
    expect(find('.float input')!.classList.contains('bad')).toBe(true);
    await press('.float input', 'Enter');
    expect(sent()).toEqual([]);
    await type('.float input', '🚀'.repeat(80));
    expect(find('.float input')!.classList.contains('bad')).toBe(false);
    await press('.float input', 'Enter');
    expect(sent()).toHaveLength(1);
  });
});

describe('a menu whose request comes back late', () => {
  it.each([
    ['run', '.nav-row .more[data-more="r1"]', '/api/runs/r1'],
    ['preset', '.nav-row .more[data-more="two-page"]', '/api/presets/two-page'],
  ])('leaves the new preset dialog and its draft alone (%s menu)', async (_kind, more, path) => {
    await open();
    server.hold = path;
    await click(more);
    await click('.navadd');
    await type('#d-name', 'Draft');
    server.hold = undefined;
    await act(async () => server.release!());
    await wait(200);
    expect(find('.dlg')).toBeDefined();
    expect((find('#d-name') as HTMLInputElement).value).toBe('Draft');
    expect(find('.float')).toBeUndefined();
  });

  it.each(['Escape', 'a press outside'])('is dropped after %s', async way => {
    await open();
    server.hold = '/api/runs/r1';
    await click('.nav-row .more[data-more="r1"]');
    await act(async () => {
      const event = way === 'Escape' ? new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        : new dom.window.MouseEvent('mousedown', { bubbles: true });
      find('.main')!.dispatchEvent(event);
    });
    await wait(50);
    server.hold = undefined;
    await act(async () => server.release!());
    await wait(200);
    expect(find('.float')).toBeUndefined();
    expect(find('.toast')).toBeUndefined();
  });
});

describe('preset rules', () => {
  async function typeArea(value: string) {
    const field = find('.float.rules-pop textarea') as HTMLTextAreaElement;
    if (!field) throw new Error('no rules textarea');
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    await act(async () => { field.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
    await wait(50);
  }
  async function answer(status: number, body: unknown = {}, headers?: Record<string, string>) {
    await act(async () => writes.at(-1)!.answer(status, body, headers));
    await wait(200);
  }
  const rulesBtn = () => find('.head .acts .btn', 'Rules')!;
  const saveBtn = () => find('.float.rules-pop .btn.pri') as HTMLButtonElement;
  const cancelBtn = () => find('.float.rules-pop .btn:not(.pri)') as HTMLButtonElement;
  const area = () => find('.float.rules-pop textarea') as HTMLTextAreaElement;

  it('shows version badge only when rules exist, focuses at end, and hides button in edit mode', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    expect(rulesBtn().querySelector('.n')).toBeNull();
    expect(rulesBtn().classList.contains('on')).toBe(false);

    await click('.head .acts .btn', 'Rules');
    expect(rulesBtn().classList.contains('on')).toBe(true);
    expect(find('.float.rules-pop h2 .ver')).toBeUndefined();
    expect(dom.window.document.activeElement).toBe(area());
    expect(saveBtn().disabled).toBe(true);
    await click('.float.rules-pop .btn:not(.pri)');

    server.rules['two-page'] = { version: 3, text: 'Always check logs.', etag: '"r3"' };
    await wait(10_000);
    expect(rulesBtn().querySelector('.n')?.textContent).toBe('v3');

    await click('.head .acts .btn', 'Rules');
    expect(find('.float.rules-pop h2 .ver')?.textContent).toBe('Version 3');
    expect(dom.window.document.activeElement).toBe(area());
    expect(area().selectionStart).toBe('Always check logs.'.length);
    expect(area().selectionEnd).toBe('Always check logs.'.length);
    expect(saveBtn().disabled).toBe(true);

    // Unlocked mode header must not show the Rules button.
    await click('.head .acts .btn', 'Locked');
    expect(find('.head .acts .btn', 'Rules')).toBeUndefined();
  });

  it('saves on Ctrl+Enter and Cmd+Enter, and ignores IME composing', async () => {
    server.rules['two-page'] = { version: 1, text: 'Old', etag: '"r1"' };
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');
    await typeArea('New rule');
    expect(saveBtn().disabled).toBe(false);

    // Composing must not submit.
    await act(async () => {
      const ev = new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true });
      Object.defineProperty(ev, 'isComposing', { value: true });
      area().dispatchEvent(ev);
    });
    await wait(50);
    expect(writes).toHaveLength(0);

    // Ctrl+Enter submits with the original If-Match.
    await act(async () => {
      area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    await wait(50);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.method).toBe('PUT');
    expect(writes[0]!.path).toBe('/api/presets/two-page/rules');
    expect(writes[0]!.headers['If-Match']).toBe('"r1"');
    expect(JSON.parse(writes[0]!.body!)).toEqual({ text: 'New rule' });

    server.rules['two-page'] = { version: 2, text: 'New rule', etag: '"r2"' };
    await answer(200, { version: 2, text: 'New rule' }, { ETag: '"r2"' });
    expect(find('.float.rules-pop')).toBeUndefined();
    expect(find('.toast')?.textContent).toBe('Rules saved (version 2)');
    expect(rulesBtn().querySelector('.n')?.textContent).toBe('v2');

    // Cmd+Enter also submits.
    await click('.head .acts .btn', 'Rules');
    await typeArea('Updated via Cmd');
    await act(async () => {
      area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    });
    await wait(50);
    expect(writes).toHaveLength(2);
    expect(writes[1]!.headers['If-Match']).toBe('"r2"');
  });

  it('enforces the 2000 Unicode code point limit with red border and no inline error text', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');

    await typeArea('🚀'.repeat(2001));
    expect(area().classList.contains('bad')).toBe(true);
    expect(find('.float.rules-pop .cnt')?.classList.contains('bad')).toBe(true);
    expect(find('.float.rules-pop .cnt')?.textContent).toBe('2001 / 2000 chars');
    expect(find('.float.rules-pop .ferr')).toBeUndefined();
    expect(saveBtn().disabled).toBe(true);

    await typeArea('🚀'.repeat(2000));
    expect(area().classList.contains('bad')).toBe(false);
    expect(find('.float.rules-pop .cnt')?.classList.contains('bad')).toBe(false);
    expect(find('.float.rules-pop .cnt')?.textContent).toBe('2000 / 2000 chars');
    expect(saveBtn().disabled).toBe(false);
    await click('.float.rules-pop .btn.pri');
    expect(writes).toHaveLength(1);
    expect(writes[0]!.headers['If-Match']).toBe(EMPTY_RULES_ETAG);
  });

  it('preserves draft across Esc, outside click, and A->B->A switch without rebinding ETag, and discards on Cancel', async () => {
    server.rules['two-page'] = { version: 1, text: 'Base', etag: '"e1"' };
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');
    await typeArea('Draft A');

    // Esc closes and preserves draft.
    await act(async () => {
      area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await wait(50);
    expect(find('.float.rules-pop')).toBeUndefined();

    // Outside click also preserves draft.
    await click('.head .acts .btn', 'Rules');
    expect(area().value).toBe('Draft A');
    await typeArea('Draft A2');
    await act(async () => {
      find('.main')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
    });
    await wait(50);
    expect(find('.float.rules-pop')).toBeUndefined();

    // Switch A -> B -> A while server updates to v2 ("e2").
    await click('.nav-run', 'Other preset');
    server.rules['two-page'] = { version: 2, text: 'Server v2', etag: '"e2"' };
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');
    expect(area().value).toBe('Draft A2');

    // Saving must still send the original ETag "e1", NOT rebound to "e2".
    await click('.float.rules-pop .btn.pri');
    expect(writes).toHaveLength(1);
    expect(writes[0]!.headers['If-Match']).toBe('"e1"');

    // Finish the in-flight save as 409 so the popover unlocks, then Cancel discards the draft.
    await answer(409, { error: { code: 'CONFLICT', message: 'Conflict' } });
    await act(async () => { cancelBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    await wait(50);
    expect(find('.float.rules-pop')).toBeUndefined();
    await click('.head .acts .btn', 'Rules');
    expect(area().value).toBe('Server v2');
  });

  it('locks the popover while saving and still attributes the result to the original preset after switching', async () => {
    server.rules['two-page'] = { version: 1, text: 'V1', etag: '"e1"' };
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');
    await typeArea('Pending save');
    await click('.float.rules-pop .btn.pri');
    expect(writes).toHaveLength(1);

    // Locked while in flight: readOnly textarea, disabled buttons, Esc/outside/trigger clicks ignored.
    expect(area().readOnly).toBe(true);
    expect(saveBtn().disabled).toBe(true);
    expect(cancelBtn().disabled).toBe(true);
    await typeArea('Should not apply');
    expect(area().value).toBe('Pending save');
    await act(async () => {
      area().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      find('.main')!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
      cancelBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      rulesBtn().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    await wait(50);
    expect(find('.float.rules-pop')).toBeDefined();
    expect(area().value).toBe('Pending save');

    // Switch to another preset while save is still in flight; result still lands on "two-page".
    await click('.nav-run', 'Other preset');
    expect(find('h1')?.textContent).toBe('Other preset');
    server.rules['two-page'] = { version: 2, text: 'Pending save', etag: '"e2"' };
    await answer(200, { version: 2, text: 'Pending save' }, { ETag: '"e2"' });
    expect(find('.toast')?.textContent).toBe('Rules saved (version 2)');
    expect(find('.head .acts .btn .n')).toBeUndefined();

    await click('.nav-run', 'Two pages');
    expect(rulesBtn().querySelector('.n')?.textContent).toBe('v2');
    await click('.head .acts .btn', 'Rules');
    expect(area().value).toBe('Pending save');
  });

  it.each([
    ['network failure', () => { server.rulesGetOffline = true; }],
    ['503 error', () => { server.rulesGetStatus = 503; }],
  ])('keeps the PUT snapshot and ETag when the follow-up GET fails (%s)', async (_label, breakGet) => {
    server.rules['two-page'] = { version: 1, text: 'Old text', etag: '"e1"' };
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');
    await typeArea('New saved text');
    await click('.float.rules-pop .btn.pri');

    breakGet();
    await answer(200, { version: 2, text: 'New saved text' }, { ETag: '"e2"' });
    expect(find('.float.rules-pop')).toBeUndefined();
    expect(find('.toast')?.textContent).toBe('Rules saved (version 2)');
    expect(rulesBtn().querySelector('.n')?.textContent).toBe('v2');

    // Immediately reopen while GET is still failing: shows v2 text/version and sends PUT's ETag next.
    await click('.head .acts .btn', 'Rules');
    expect(find('.float.rules-pop h2 .ver')?.textContent).toBe('Version 2');
    expect(area().value).toBe('New saved text');
    await typeArea('Third text');
    await click('.float.rules-pop .btn.pri');
    expect(writes).toHaveLength(2);
    expect(writes[1]!.headers['If-Match']).toBe('"e2"');
  });

  it('persists polled newer version into App snapshot so switching back during a GET 503 does not roll back', async () => {
    server.rules['two-page'] = { version: 1, text: 'V1', etag: '"e1"' };
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');
    await typeArea('First draft');
    await click('.float.rules-pop .btn.pri');
    server.rules['two-page'] = { version: 2, text: 'First draft', etag: '"e2"' };
    await answer(200, { version: 2, text: 'First draft' }, { ETag: '"e2"' });
    expect(rulesBtn().querySelector('.n')?.textContent).toBe('v2');

    // Someone else writes v3; background poll succeeds and updates the button to v3.
    server.rules['two-page'] = { version: 3, text: 'Other user', etag: '"e3"' };
    await wait(10_000);
    expect(rulesBtn().querySelector('.n')?.textContent).toBe('v3');

    // Switch to B, then back to A while A's GET /rules returns 503.
    await click('.nav-run', 'Other preset');
    server.rulesGetStatus = 503;
    await click('.nav-run', 'Two pages');
    expect(rulesBtn().querySelector('.n')?.textContent).toBe('v3');

    await click('.head .acts .btn', 'Rules');
    expect(find('.float.rules-pop h2 .ver')?.textContent).toBe('Version 3');
    expect(area().value).toBe('Other user');
    await typeArea('Follow-up edit');
    await click('.float.rules-pop .btn.pri');
    expect(writes).toHaveLength(2);
    expect(writes[1]!.headers['If-Match']).toBe('"e3"');
  });

  it('handles 409 conflict with reread success (rulesConflict) and reread failure (rulesConflictRetry), keeping draft for retry', async () => {
    server.rules['two-page'] = { version: 1, text: 'Initial', etag: '"e1"' };
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Rules');
    await typeArea('My edits');

    // First 409: reread fails -> rulesConflictRetry, draft preserved.
    await click('.float.rules-pop .btn.pri');
    server.rulesGetOffline = true;
    await answer(409, { error: { code: 'CONFLICT', message: 'Conflict' } });
    expect(find('.toast')?.textContent).toBe(
      'Could not save rules: they were changed elsewhere and the latest version could not be loaded. Your edits are still in the box; try saving again later',
    );
    expect(area().value).toBe('My edits');
    expect(saveBtn().disabled).toBe(false);

    // Second 409: reread succeeds -> rulesConflict, version updates, draft preserved, retry succeeds with new ETag.
    server.rulesGetOffline = false;
    server.rules['two-page'] = { version: 2, text: 'Remote edit', etag: '"e2"' };
    await click('.float.rules-pop .btn.pri');
    await answer(409, { error: { code: 'CONFLICT', message: 'Conflict' } });
    expect(find('.toast')?.textContent).toBe(
      'Could not save rules: they were changed elsewhere. Latest version loaded; your edits are still in the box',
    );
    expect(find('.float.rules-pop h2 .ver')?.textContent).toBe('Version 2');
    expect(area().value).toBe('My edits');

    await click('.float.rules-pop .btn.pri');
    expect(writes.at(-1)!.headers['If-Match']).toBe('"e2"');
    server.rules['two-page'] = { version: 3, text: 'My edits', etag: '"e3"' };
    await answer(200, { version: 3, text: 'My edits' }, { ETag: '"e3"' });
    expect(find('.float.rules-pop')).toBeUndefined();
    expect(find('.toast')?.textContent).toBe('Rules saved (version 3)');
  });

  it('sends X-FlowAgent-Rules-Revision when deleting a preset (none and quoted ETag) and handles 409', async () => {
    const presetMore = '.nav-row .more[data-more="two-page"]';
    await open();

    // Without rules: literal "none".
    await click(presetMore);
    await click('.mi', 'Delete preset');
    await click('.float .btn.danger', 'Delete');
    expect(writes).toHaveLength(1);
    expect(writes[0]!.method).toBe('DELETE');
    expect(writes[0]!.path).toBe('/api/presets/two-page');
    expect(writes[0]!.headers['If-Match']).toBe('"preset-two-page"');
    expect(writes[0]!.headers['X-FlowAgent-Rules-Revision']).toBe('none');
    await answer(409, { error: { code: 'CONFLICT', message: 'Conflict' } });
    expect(find('.toast')?.textContent).toBe('Changed elsewhere. Refreshed.');

    // With rules: exact rulesRevision ETag.
    server.rules['two-page'] = { version: 1, text: 'Keep it', etag: '"sha256-abc"' };
    await click(presetMore);
    await click('.mi', 'Delete preset');
    await click('.float .btn.danger', 'Delete');
    expect(writes).toHaveLength(2);
    expect(writes[1]!.headers['X-FlowAgent-Rules-Revision']).toBe('"sha256-abc"');
    await answer(200, { id: 'two-page' });
    expect(find('.toast')?.textContent).toBe('Deleted');
  });
});

function viewportTransform(): string {
  return (find('.react-flow__viewport') as HTMLElement | undefined)?.style.transform ?? '';
}

function parseViewport(transform: string): { x: number; y: number; zoom: number } {
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/u.exec(transform);
  if (!m) throw new Error(`unexpected viewport transform: "${transform}"`);
  return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
}

describe('single-canvas lock/unlock and zero-reset in-place save', () => {
  it('keeps the same ReactFlow instance, viewport, page, selection, and panel state across lock, unlock, and save', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    const rfInstance = find('.react-flow')!;
    // Locked mode hides the check badge when validation passes.
    expect(find('.head .acts .chkbtn')).toBeUndefined();

    // Switch to Page two, select Gamma, close right panel, and zoom in twice.
    await click('.tab', 'Page two');
    await click('.node', 'Gamma');
    await click('.panel .pclose');
    expect(find('.detail.no-panel')).toBeDefined();
    await click('.ctrls button', '+');
    await wait(300);
    await click('.ctrls button', '+');
    await wait(300);
    const snapBeforeUnlock = viewportTransform();
    expect(parseViewport(snapBeforeUnlock).zoom).not.toBe(1);

    // Unlock: same ReactFlow instance, viewport/page/selection/closed-panel all preserved; Check passed badge appears.
    await click('.head .acts .btn', 'Locked');
    expect(find('.react-flow')).toBe(rfInstance);
    expect(find('.canvas.editing')).toBeDefined();
    expect(find('.head .acts .chkbtn.ok')?.textContent).toContain('Check passed');
    expect(viewportTransform()).toBe(snapBeforeUnlock);
    expect(find('.tab.on')?.textContent).toBe('Page two');
    expect(find('.node.sel')?.getAttribute('data-id')).toBe('c');
    expect(find('.detail.no-panel')).toBeDefined();
    expect([...dom.window.document.querySelectorAll('.etools button')].map(b => b.textContent?.trim())).toEqual(['Node', 'Auto layout']);

    // Reopen panel, edit title, press Ctrl+S -> saves in place without resetting anything.
    await click('.reopen');
    expect(find('.detail.no-panel')).toBeUndefined();
    await type('#f-title', 'Gamma updated');
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await wait(50);
    expect(writes).toHaveLength(1);
    const savedFlow = { ...flow, nodes: { ...flow.nodes, c: { ...flow.nodes.c, title: 'Gamma updated' } } };
    await act(async () => writes[0]!.answer(200, { flow: savedFlow, layout: { schemaVersion: 1, positions: {} } }, { ETag: '"preset-two-page-v2"' }));
    await wait(100);

    expect(find('.react-flow')).toBe(rfInstance);
    expect(find('.head .acts .btn.on', 'Unlocked')).toBeDefined();
    expect(viewportTransform()).toBe(snapBeforeUnlock);
    expect(find('.tab.on')?.textContent).toBe('Page two');
    expect(find('.node.sel')?.getAttribute('data-id')).toBe('c');
    expect(find('.panel')).toBeDefined();

    // Lock back: same ReactFlow instance, viewport/page/selection still preserved; Check passed badge hides again.
    await click('.head .acts .btn.on', 'Unlocked');
    expect(find('.react-flow')).toBe(rfInstance);
    expect(find('.canvas.editing')).toBeUndefined();
    expect(find('.head .acts .chkbtn')).toBeUndefined();
    expect(viewportTransform()).toBe(snapBeforeUnlock);
    expect(find('.tab.on')?.textContent).toBe('Page two');
    expect(find('.node.sel')?.getAttribute('data-id')).toBe('c');
  });

  it('keeps the same ReactFlow instance and viewport when unlocking a run, and shows Trail tab in unlocked mode', async () => {
    await open();
    await click('.nav-run', 'Ship it');
    const rfInstance = find('.react-flow')!;
    await click('.ctrls button', '+');
    await wait(300);
    const runSnap = viewportTransform();
    await click('.head .acts .btn', 'Locked');
    expect(find('.react-flow')).toBe(rfInstance);
    expect(find('.canvas.editing')).toBeDefined();
    expect(viewportTransform()).toBe(runSnap);
    await click('.ptab', 'Trail');
    expect(find('.trail li')).toBeDefined();
  });

  it('reveals check badge in locked mode only on warnings/errors, allows jumping, and closes popover when cleared', async () => {
    // 1. Locked mode with check failure (unchecked): no badge rendered.
    server.checkMode = 'fail';
    await open();
    await click('.nav-run', 'Two pages');
    expect(find('.head .acts .chkbtn')).toBeUndefined();

    // 2. Locked mode with warning: badge appears, opens popover, and jumps to the warned node.
    server.checkMode = 'ok';
    server.checkResult = { errors: [], warnings: [{ code: 'unreachable', message: 'Unreachable', nodeId: 'c' }] };
    server.rolesEtag = '"roles-warn"';
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    await wait(100);
    expect(find('.head .acts .chkbtn.warn')?.textContent).toContain('1 warnings');
    await click('.head .acts .chkbtn.warn');
    expect(find('.chkpop')).toBeDefined();
    await click('.chkpop .ci');
    expect(find('.tab.on')?.textContent).toBe('Page two');
    expect(find('.node.sel')?.getAttribute('data-id')).toBe('c');

    // 3. Reopen popover, then clear warnings via roles update: badge hides and popover closes.
    await click('.head .acts .chkbtn.warn');
    expect(find('.chkpop')).toBeDefined();
    server.checkResult = { errors: [], warnings: [] };
    server.rolesEtag = '"roles-clean"';
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    await wait(100);
    expect(find('.head .acts .chkbtn')).toBeUndefined();
    expect(find('.chkpop')).toBeUndefined();

    // 4. Unlocking reveals Check passed badge.
    await click('.head .acts .btn', 'Locked');
    expect(find('.head .acts .chkbtn.ok')?.textContent).toContain('Check passed');
  });
});

describe('canvas easing, cross-page fallback, gesture interruption, and reduced motion', () => {
  it('animates same-canvas zoom/fit/auto-layout/add-node and snaps immediately on page switch', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    const start = viewportTransform();

    // Zoom in animates over 200ms (intermediate frame at ~64ms, settled after 250ms).
    await act(async () => {
      find('.ctrls button', '+')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(64);
    const midZoom = viewportTransform();
    expect(midZoom).not.toBe(start);
    expect(midZoom).not.toContain('NaN');
    await wait(250);
    const endZoom = viewportTransform();
    expect(endZoom).not.toBe(midZoom);

    // Page switch settles immediately (duration: 0), no further movement after 400ms.
    await act(async () => {
      find('.tab', 'Page two')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(0);
    const afterSwitch = viewportTransform();
    await wait(450);
    expect(viewportTransform()).toBe(afterSwitch);

    // Same-canvas Fit animates over 360ms.
    await click('.ctrls button', '+');
    await wait(300);
    const beforeFit = viewportTransform();
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(96);
    const midFit = viewportTransform();
    expect(midFit).not.toBe(beforeFit);
    await wait(350);
    const endFit = viewportTransform();
    expect(endFit).not.toBe(midFit);

    // In unlocked mode, Auto layout and Add node animate over 360ms.
    await click('.head .acts .btn', 'Locked');
    await click('.ctrls button', '+');
    await wait(300);
    const beforeLayout = viewportTransform();
    await act(async () => {
      find('.etools button', 'Auto layout')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(96);
    const midLayout = viewportTransform();
    expect(midLayout).not.toBe(beforeLayout);
    await wait(350);
    expect(viewportTransform()).not.toBe(midLayout);
  });

  it('cancels in-flight transition on cross-page undo/redo and empty-page deletion with zero drift after 360ms', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');

    // Switch to Page two and add a node so Undo jumps back to Page one.
    await click('.tab', 'Page two');
    await click('.etools button', 'Node');
    await wait(450);

    // Start a 360ms Fit animation, then mid-flight press Undo (cross-page back to Page two/one).
    await click('.ctrls button', '+');
    await wait(300);
    await click('.tab', 'Page one');
    // Add a node on Page one, then switch to Page two and trigger Fit, then Undo -> returns to Page one!
    await click('.etools button', 'Node');
    await wait(450);
    await click('.tab', 'Page two');
    await click('.ctrls button', '+');
    await wait(300);

    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(80);

    // Undo jumps back to Page one where the last node was added.
    await act(async () => {
      find('.head .acts button', 'Undo')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(0);
    expect(find('.tab.on')?.textContent).toBe('Page one');
    const afterUndo = viewportTransform();
    await wait(500);
    expect(viewportTransform()).toBe(afterUndo);

    // Redo back: stay on Page one, trigger animation, redo back to Page two -> zero drift.
    await click('.ctrls button', '+');
    await wait(300);
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(80);
    await act(async () => {
      find('.head .acts button', 'Redo')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(0);
    expect(find('.tab.on')?.textContent).toBe('Page two');
    const afterRedo = viewportTransform();
    await wait(500);
    expect(viewportTransform()).toBe(afterRedo);

    // Create a new empty page, start a transition, then delete that empty page -> falls back to Page one with zero drift.
    await click('.tab.add', 'New page');
    await click('.ctrls button', '+');
    await wait(300);
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(80);
    const deleteBtns = [...dom.window.document.querySelectorAll<HTMLButtonElement>('.prow .iconbtn')];
    const enabledDelete = deleteBtns.find(b => !b.disabled)!;
    await act(async () => {
      enabledDelete.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(0);
    expect(find('.tab.on')?.textContent).toBe('Page one');
    const afterDeletePage = viewportTransform();
    await wait(500);
    expect(viewportTransform()).toBe(afterDeletePage);
  });

  it('interrupts in-flight transitions on node drag start, connect start, pane drag, wheel, and rapid clicks', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');

    // 1. Interrupt via onConnectStart (mousedown + mousemove past dragThreshold on source handle).
    await click('.ctrls button', '+');
    await wait(300);
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(96);
    const handle = find('.react-flow__handle.hdl')!;
    await act(async () => {
      handle.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 100, clientY: 100, view: dom.window as never }));
      dom.window.document.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 115, clientY: 115, view: dom.window as never }));
    });
    expect(find('.canvas.linking')).toBeDefined();
    const atConnect = viewportTransform();
    await wait(500);
    expect(viewportTransform()).toBe(atConnect);
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, clientX: 115, clientY: 115, view: dom.window as never }));
    });

    // 2. Interrupt via onNodeDragStart (mousedown + mousemove past nodeDragThreshold on node).
    await click('.ctrls button', '+');
    await wait(300);
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(96);
    const rfNode = find('.react-flow__node')!;
    await act(async () => {
      rfNode.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 100, clientY: 100, view: dom.window as never }));
      dom.window.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 120, clientY: 120, view: dom.window as never }));
    });
    const atDrag = viewportTransform();
    await wait(500);
    expect(viewportTransform()).toBe(atDrag);
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 120, view: dom.window as never }));
    });

    // 3. Interrupt via pane drag (mousedown -> mousemove -> mouseup on pane).
    await click('.ctrls button', '+');
    await wait(300);
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(64);
    const pane = find('.react-flow__pane')!;
    const beforePaneDrag = parseViewport(viewportTransform());
    await act(async () => {
      pane.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 200, clientY: 200, view: dom.window as never }));
      dom.window.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 280, clientY: 250, view: dom.window as never }));
      dom.window.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, clientX: 280, clientY: 250, view: dom.window as never }));
    });
    const afterPaneDragTransform = viewportTransform();
    const afterPaneDrag = parseViewport(afterPaneDragTransform);
    expect(afterPaneDrag.x).toBeGreaterThan(beforePaneDrag.x + 20);
    expect(afterPaneDrag.y).toBeGreaterThan(beforePaneDrag.y + 20);
    await wait(500);
    expect(viewportTransform()).toBe(afterPaneDragTransform);

    // 4. Interrupt via wheel zoom on pane.
    await click('.ctrls button', '+');
    await wait(300);
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(64);
    const beforeWheel = viewportTransform();
    await act(async () => {
      pane.dispatchEvent(new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: 200, clientY: 200, view: dom.window as never }));
    });
    const afterWheel = viewportTransform();
    expect(afterWheel).not.toBe(beforeWheel);
    await wait(500);
    expect(viewportTransform()).toBe(afterWheel);

    // 5. Interrupt via rapid clicks: start Fit (toward zoom=1), then mid-flight click + -> settles at higher zoom and does not drift back to Fit.
    await click('.ctrls button', '+');
    await wait(300);
    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(48);
    const midFitZoom = parseViewport(viewportTransform()).zoom;
    await act(async () => {
      find('.ctrls button', '+')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(450);
    const afterSecondClick = viewportTransform();
    expect(afterSecondClick).not.toContain('NaN');
    expect(parseViewport(afterSecondClick).zoom).toBeGreaterThan(midFitZoom);
    expect(parseViewport(afterSecondClick).zoom).toBeGreaterThan(1.05);
    await wait(200);
    expect(viewportTransform()).toBe(afterSecondClick);
  });

  it('degrades all programmatic viewport transitions to duration 0 under prefers-reduced-motion: reduce', async () => {
    reducedMotion = true;
    await open();
    await click('.nav-run', 'Two pages');
    const before = viewportTransform();

    await act(async () => {
      find('.ctrls button', '+')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(0);
    const immediatelyAfterZoom = viewportTransform();
    expect(immediatelyAfterZoom).not.toBe(before);
    await wait(400);
    expect(viewportTransform()).toBe(immediatelyAfterZoom);

    await act(async () => {
      find('.ctrls button[aria-label="Fit"]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, view: dom.window as never }));
    });
    await wait(0);
    const immediatelyAfterFit = viewportTransform();
    expect(immediatelyAfterFit).not.toBe(immediatelyAfterZoom);
    await wait(400);
    expect(viewportTransform()).toBe(immediatelyAfterFit);
  });
});

describe('theme initialization, persistence, and in-place canvas synchronization', () => {
  const lightBtn = () => find('.theme-seg button[aria-label="Light mode"]') as HTMLButtonElement;
  const darkBtn = () => find('.theme-seg button[aria-label="Dark mode"]') as HTMLButtonElement;

  it('follows system dark/light when unchosen, reacts to system changes, and falls back on invalid or throwing storage', async () => {
    darkPref = true;
    dom.window.localStorage.setItem('flowagent-studio-theme', 'invalid-value');
    await open();
    expect(dom.window.document.documentElement.dataset.theme).toBe('dark');
    expect(dom.window.document.documentElement.style.colorScheme).toBe('dark');
    expect(darkBtn().getAttribute('aria-pressed')).toBe('true');

    // Still unchosen (invalid stored value ignored), so system change updates theme live.
    await act(async () => { setSystemDark(false); });
    expect(dom.window.document.documentElement.dataset.theme).toBe('light');
    expect(lightBtn().getAttribute('aria-pressed')).toBe('true');

    await act(async () => unmount?.());
    unmount = undefined;

    // Storage getItem throwing falls back to system preference.
    darkPref = true;
    vi.spyOn(dom.window.Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    await open();
    expect(dom.window.document.documentElement.dataset.theme).toBe('dark');
    vi.restoreAllMocks();
  });

  it('persists manual choice, keeps manual choice if setItem throws, and syncs canvas colors in place without remounting or moving viewport', async () => {
    await open();
    await click('.nav-run', 'Ship it');
    await click('.tab', 'Page two');
    await click('.ctrls button', '+');
    await wait(300);

    const rfBefore = find('.react-flow')!;
    const vpBefore = viewportTransform();
    const bgBefore = (find('.react-flow__background') as HTMLElement | undefined)?.getAttribute('style') ?? '';
    const edgeBefore = (find('.react-flow__edge-path') as SVGPathElement | undefined)?.style.stroke;
    const markerBefore = (find('.react-flow marker polyline') as SVGElement | undefined)?.style.fill;
    expect(dom.window.document.documentElement.dataset.theme).toBe('light');
    expect(rfBefore.classList.contains('dark')).toBe(false);
    expect(bgBefore).toContain('#D5D2C8');
    expect(edgeBefore).toBeTruthy();
    expect(markerBefore).toBe('#BCB8AD');

    // Switch to dark in place.
    await click('.theme-seg button[aria-label="Dark mode"]');
    expect(dom.window.document.documentElement.dataset.theme).toBe('dark');
    expect(dom.window.document.documentElement.style.colorScheme).toBe('dark');
    expect(dom.window.localStorage.getItem('flowagent-studio-theme')).toBe('dark');
    expect(find('.react-flow')).toBe(rfBefore);
    expect(rfBefore.classList.contains('dark')).toBe(true);
    expect(viewportTransform()).toBe(vpBefore);
    expect((find('.react-flow__background') as HTMLElement | undefined)?.getAttribute('style') ?? '').toContain('#363530');
    expect((find('.react-flow__edge-path') as SVGPathElement | undefined)?.style.stroke).not.toBe(edgeBefore);
    expect((find('.react-flow marker polyline') as SVGElement | undefined)?.style.fill).toBe('#615E56');

    // System theme change no longer overrides manual choice.
    await act(async () => { setSystemDark(false); });
    expect(dom.window.document.documentElement.dataset.theme).toBe('dark');

    // If setItem throws on manual switch, session still keeps manual choice and ignores system changes.
    await act(async () => unmount?.());
    unmount = undefined;
    dom.window.localStorage.removeItem('flowagent-studio-theme');
    darkPref = false;
    await open();
    vi.spyOn(dom.window.Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await click('.theme-seg button[aria-label="Dark mode"]');
    expect(dom.window.document.documentElement.dataset.theme).toBe('dark');
    await act(async () => { setSystemDark(false); });
    expect(dom.window.document.documentElement.dataset.theme).toBe('dark');
    vi.restoreAllMocks();
  });

  it('index.html inline theme script matches the same fallback rule before first paint', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const match = /<script>([\s\S]*?)<\/script>/u.exec(html);
    expect(match).not.toBeNull();
    const run = (stored: string | null, dark: boolean, throwStorage = false) => {
      const page = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
        url: 'http://127.0.0.1:4318/', runScripts: 'outside-only',
      });
      if (throwStorage) {
        Object.defineProperty(page.window, 'localStorage', { get() { throw new Error('denied'); } });
      } else if (stored !== null) {
        page.window.localStorage.setItem('flowagent-studio-theme', stored);
      }
      Object.defineProperty(page.window, 'matchMedia', {
        value: (q: string) => ({ matches: q === '(prefers-color-scheme: dark)' && dark }),
      });
      page.window.eval(match![1]!);
      const out = { theme: page.window.document.documentElement.dataset.theme, cs: page.window.document.documentElement.style.colorScheme };
      page.window.close();
      return out;
    };
    expect(run('dark', false)).toEqual({ theme: 'dark', cs: 'dark' });
    expect(run('light', true)).toEqual({ theme: 'light', cs: 'light' });
    expect(run('bogus', true)).toEqual({ theme: 'dark', cs: 'dark' });
    expect(run(null, false)).toEqual({ theme: 'light', cs: 'light' });
    expect(run(null, true, true)).toEqual({ theme: 'dark', cs: 'dark' });
  });
});

describe('in-place Ctrl+S save, authority snapshots, check invalidation, and 3-way unsaved dialog', () => {
  async function pressCtrlS(target?: EventTarget) {
    let prevented = false;
    await act(async () => {
      const ev = new dom.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
      (target ?? dom.window.document).dispatchEvent(ev);
      prevented = ev.defaultPrevented;
    });
    await wait(50);
    return prevented;
  }

  it('deletes current node A moving to B, then deletes B in place with move.from === "b" and updates Trail immediately', async () => {
    await open();
    await click('.nav-run', 'Ship it');
    await click('.head .acts .btn', 'Locked');

    // Select A (current) and delete it.
    await click('.node', 'Alpha');
    await click('.panel .pfoot .btn.danger', 'Delete node');
    await wait(400);
    await click('.head .acts .btn.pri', 'Save');
    expect(find('.dlg h3')?.textContent).toBe('Current node was deleted');

    // Confirm move to B (first remaining node).
    const select = find('.dlg select') as HTMLSelectElement;
    expect(select.value).toBe('b');
    await click('.dlg .btn.pri', 'Save and move');
    expect(writes).toHaveLength(1);
    const body1 = JSON.parse(writes[0]!.body!);
    expect(body1.expectedVersion).toBe(3);
    expect(body1.move).toEqual({ from: 'a', to: 'b' });

    const history2 = [
      { seq: 1, at: new Date(NOW).toISOString(), kind: 'init', to: 'a', toTitle: 'Alpha' },
      { seq: 2, at: new Date(NOW + 1000).toISOString(), kind: 'edit', moves: [{ from: 'a', to: 'b', toTitle: 'Beta' }] },
    ];
    await act(async () => writes[0]!.answer(200, {
      archived: false,
      state: { version: 4, status: 'active', positions: [{ node: 'b' }] },
      flow: body1.flow,
      layout: body1.layout,
      history: history2,
    }));
    await wait(150);

    // Trail tab immediately shows the new edit entry while staying unlocked.
    await click('.ptab', 'Trail');
    expect(find('.trail')?.textContent).toContain('Flow edited');
    expect(find('.trail')?.textContent).toContain('Moved to Beta');

    // Now delete B in place -> second save must send expectedVersion=4 and move.from === 'b'.
    await click('.tab', 'Page two');
    await click('.node', 'Beta');
    await click('.panel .pfoot .btn.danger', 'Delete node');
    await wait(400);
    await pressCtrlS();
    expect(find('.dlg h3')?.textContent).toBe('Current node was deleted');
    await click('.dlg .btn.pri', 'Save and move');
    expect(writes).toHaveLength(2);
    const body2 = JSON.parse(writes[1]!.body!);
    expect(body2.expectedVersion).toBe(4);
    expect(body2.move).toEqual({ from: 'b', to: 'c' });
  });

  it('discards stale GET v1 after PUT v2 and immediate lock, and preserves conflict draft on failed reload', async () => {
    server.presetEtag = '"v1"';
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');

    // Start a slow background GET v1 via focus while unlocked.
    server.hold = '/api/presets/two-page';
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    await wait(50);

    // Edit and save PUT v2 while GET v1 is still in flight.
    await type('#f-name', 'Version two');
    await pressCtrlS();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.headers['If-Match']).toBe('"v1"');
    const v2Flow = { ...flow, name: 'Version two' };
    await act(async () => writes[0]!.answer(200, { flow: v2Flow, layout: { schemaVersion: 1, positions: {} } }, { ETag: '"v2"' }));
    await wait(100);

    // Immediately lock back, then release the stale GET v1.
    await click('.head .acts .btn.on', 'Unlocked');
    expect(find('h1')?.textContent).toBe('Version two');
    server.hold = undefined;
    await act(async () => server.release!());
    await wait(150);

    // Stale GET v1 was discarded by monotonic generation: title stays v2 and next unlock sends If-Match "v2".
    expect(find('h1')?.textContent).toBe('Version two');
    await click('.head .acts .btn', 'Locked');
    await type('#f-name', 'Version three');
    await pressCtrlS();
    expect(writes).toHaveLength(2);
    expect(writes[1]!.headers['If-Match']).toBe('"v2"');

    // Simulate 409 conflict, then failed conflict reloads (503 and offline) must keep banner and draft.
    await act(async () => writes[1]!.answer(409, { error: { code: 'CONFLICT', message: 'Conflict' } }));
    await wait(100);
    expect(find('.banner')).toBeDefined();

    server.presetDetailStatus = 503;
    await click('.banner .btn', 'Reload');
    await wait(100);
    expect(find('.banner')).toBeDefined();
    expect((find('#f-name') as HTMLInputElement).value).toBe('Version three');

    server.presetDetailStatus = 200;
    server.presetDetailOffline = true;
    await click('.banner .btn', 'Reload');
    await wait(100);
    expect(find('.banner')).toBeDefined();
    expect((find('#f-name') as HTMLInputElement).value).toBe('Version three');
    expect(find('.toast.err')?.textContent).toBe('Failed to read');

    // Real 200 reload clears conflict and resets draft to server's latest.
    server.presetDetailOffline = false;
    server.presetFlow = { ...flow, name: 'Server latest' };
    server.presetEtag = '"v9"';
    await click('.banner .btn', 'Reload');
    await wait(150);
    expect(find('.banner')).toBeUndefined();
    expect((find('#f-name') as HTMLInputElement).value).toBe('Server latest');
  });

  it('isolates unlocked draft and base revision from 10s and focus polls so external edits still hit 409', async () => {
    server.presetEtag = '"e1"';
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await type('#f-name', 'Local edit');

    // External change on server; both 10s timer and focus poll run while unlocked.
    server.presetFlow = { ...flow, name: 'Remote edit' };
    server.presetEtag = '"e2"';
    await wait(10_000);
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    await wait(100);

    expect((find('#f-name') as HTMLInputElement).value).toBe('Local edit');
    await pressCtrlS();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.headers['If-Match']).toBe('"e1"');
    await act(async () => writes[0]!.answer(409, { error: { code: 'CONFLICT', message: 'Conflict' } }));
    await wait(100);
    expect(find('.banner')).toBeDefined();
  });

  it('blocks Ctrl+S when check is pending/failed/invalidated or Node ID is invalid, and commits valid uncommitted Node ID', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');

    // 1. Check held (pending): Ctrl+S prevents browser default but does NOT send PUT.
    server.checkMode = 'hold';
    await type('#f-name', 'Pending check');
    expect(checks.length).toBeGreaterThan(0);
    const prevented = await pressCtrlS(find('#f-name')!);
    expect(prevented).toBe(true);
    expect(writes).toHaveLength(0);

    // Answer check -> now valid, then change rolesEtag so cached check is invalidated!
    await act(async () => checks.at(-1)!.answer(200, { errors: [], warnings: [] }));
    await wait(50);
    server.rolesEtag = '"roles-v2"';
    server.roles = [{ id: 'dev', name: 'Dev', color: '#444', binding: { type: 'none' }, check: 'na', activeRuns: [] }];
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    await wait(100);
    // Check for new roles is held -> Ctrl+S must be blocked.
    await pressCtrlS();
    expect(writes).toHaveLength(0);
    await act(async () => checks.at(-1)!.answer(200, { errors: [], warnings: [] }));
    await wait(50);

    // 2. Uncommitted invalid Node ID: blocks Ctrl+S and marks #f-id with .bad.
    server.checkMode = 'ok';
    await click('.node', 'Alpha');
    await type('#f-id', 'bad id!');
    expect(find('#f-id')!.classList.contains('bad')).toBe(true);
    await pressCtrlS(find('#f-id')!);
    expect(writes).toHaveLength(0);

    // 3. Uncommitted valid Node ID (no blur): Ctrl+S commits rename and sends renamed node in PUT.
    await type('#f-id', 'alpha_new');
    expect(find('#f-id')!.classList.contains('bad')).toBe(false);
    await pressCtrlS(find('#f-id')!);
    await wait(100);
    expect(writes).toHaveLength(1);
    const sentBody = JSON.parse(writes[0]!.body!);
    expect(sentBody.flow.nodes.alpha_new).toBeDefined();
    expect(sentBody.flow.nodes.a).toBeUndefined();
  });

  it('keeps the cached validation for the dirty draft restored by undo when a later check returns', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await type('#f-name', 'Checked draft B');
    const save = find('.head .acts .btn.pri', 'Save') as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    server.checkMode = 'hold';
    await click('.node', 'Alpha');
    await type('#f-title', 'Pending draft C');
    expect(checks.map(c => c.body)).toEqual([expect.objectContaining({
      flow: expect.objectContaining({ nodes: expect.objectContaining({
        a: expect.objectContaining({ title: 'Pending draft C' }),
      }) }),
    })]);
    expect(save.disabled).toBe(true);

    await click('.head .acts .btn', 'Undo');
    expect((find('#f-title') as HTMLInputElement).value).toBe('Alpha');
    expect(find('h1')?.textContent).toBe('Checked draft B');
    expect(save.disabled).toBe(false);
    await act(async () => checks[0]!.answer(200, { errors: [], warnings: [] }));
    expect(save.disabled).toBe(false);
    await wait(11_000);
    expect(save.disabled).toBe(false);
    expect(checks).toHaveLength(1);
  });

  it('deduplicates the immediate ID check and aborts that save if a role refresh invalidates it', async () => {
    server.rolesEtag = '"roles-v1"';
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await click('.node', 'Alpha');
    const id = find('#f-id') as HTMLInputElement;
    await act(async () => id.focus());
    await type('#f-id', 'alpha_new');
    expect(dom.window.document.activeElement).toBe(id);

    server.checkMode = 'hold';
    await pressCtrlS(id);
    const panelFields = () => find('.panel fieldset') as HTMLFieldSetElement;
    expect(panelFields().disabled).toBe(true);
    expect(checks).toHaveLength(1);
    expect(checks[0]!.body).toMatchObject({ flow: { entries: ['alpha_new'] } });
    await wait(350);
    const oldChecks = [...checks];

    server.rolesEtag = '"roles-v2"';
    await act(async () => dom.window.dispatchEvent(new dom.window.Event('focus')));
    await wait(350);
    expect(checks).toHaveLength(oldChecks.length + 1);
    expect(checks.at(-1)!.body).toEqual(checks[0]!.body);

    await act(async () => checks[0]!.answer(200, { errors: [], warnings: [] }));
    expect(writes.filter(write => write.method === 'PUT')).toHaveLength(0);
    expect(panelFields().disabled).toBe(false);
    expect((find('.head .acts .btn.pri', 'Save') as HTMLButtonElement).disabled).toBe(true);
    expect(oldChecks).toHaveLength(1);

    await act(async () => checks[1]!.answer(200, { errors: [], warnings: [] }));
    expect(writes).toHaveLength(0); // An aborted shortcut never resumes on its own.
    await pressCtrlS();
    expect(writes.map(write => [write.method, write.path])).toEqual([['PUT', '/api/presets/two-page']]);
    expect(JSON.parse(writes[0]!.body!).flow.entries).toEqual(['alpha_new']);
  });

  it('unfreezes when an immediate ID check is superseded and ignores its late reply during the next save', async () => {
    server.rolesEtag = '"roles-v1"';
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await click('.node', 'Alpha');
    const id = find('#f-id') as HTMLInputElement;
    await act(async () => id.focus());
    await type('#f-id', 'alpha_new');
    expect(dom.window.document.activeElement).toBe(id);

    const controls = () => ({
      form: (find('.panel fieldset') as HTMLFieldSetElement).disabled,
      save: (find('.head .acts .btn.pri', 'Save') as HTMLButtonElement).disabled,
      lock: (find('.head .acts .btn.on', 'Unlocked') as HTMLButtonElement).disabled,
    });
    server.checkMode = 'hold';
    expect(await pressCtrlS(id)).toBe(true);
    expect(checks).toHaveLength(1);
    expect(controls()).toEqual({ form: true, save: true, lock: true });

    server.rolesEtag = '"roles-v2"';
    await act(async () => dom.window.dispatchEvent(new dom.window.Event('focus')));
    const formFrozenAfterRefresh = controls().form;
    await wait(350);
    expect(checks).toHaveLength(2);
    const [oldCheck, newCheck] = checks;
    expect(newCheck!.body).toEqual(oldCheck!.body);
    await act(async () => newCheck!.answer(200, { errors: [], warnings: [] }));
    await wait(11_000);
    expect(find('.chkbtn.ok')).toBeDefined();
    expect(writes).toHaveLength(0);
    expect(controls()).toEqual({ form: false, save: false, lock: false });
    expect(formFrozenAfterRefresh).toBe(false);
    expect((find('#f-id') as HTMLInputElement).value).toBe('alpha_new');
    expect(guarded()).toBe(true);
    await click('.nav-item', 'Overview');
    expect(find('.dlg h3')?.textContent).toBe('Unsaved changes');
    await click('.dlg .btn', 'Cancel');
    expect(find('h1')?.textContent).toBe('Two pages');

    // A is still on the wire: the second shortcut uses B and acquires its own save lock.
    expect(await pressCtrlS()).toBe(true);
    expect(writes.map(write => [write.method, write.path])).toEqual([['PUT', '/api/presets/two-page']]);
    const body = JSON.parse(writes[0]!.body!);
    expect(body.flow.entries).toEqual(['alpha_new']);
    expect(controls()).toEqual({ form: true, save: true, lock: true });
    await act(async () => oldCheck!.answer(200, {
      errors: [{ code: 'empty_entries', message: 'Obsolete check' }], warnings: [],
    }));
    expect(writes).toHaveLength(1);
    expect(find('.chkbtn.ok')).toBeDefined();
    expect(controls()).toEqual({ form: true, save: true, lock: true });
    await click('.nav-item', 'Overview');
    expect(find('.dlg')).toBeUndefined();
    expect(find('h1')?.textContent).toBe('Two pages');

    await act(async () => writes[0]!.answer(200, body, { ETag: '"preset-v2"' }));
    expect(writes).toHaveLength(1);
    expect(controls()).toEqual({ form: false, save: true, lock: false });
    expect(guarded()).toBe(false);
  });

  it('resets invalid same-node ID input on discard and on a successful conflict reload', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await click('.node', 'Alpha');
    const canvas = find('.react-flow');
    expect(canvas).toBeDefined();
    await type('#f-title', 'Discarded title');
    await type('#f-id', 'bad id!');
    expect(find('#f-id')?.classList.contains('bad')).toBe(true);

    await click('.navadd');
    expect(find('.dlg h3')?.textContent).toBe('Unsaved changes');
    await click('.dlg .btn.danger', "Don't save");
    expect(find('.dlg h3')?.textContent).toBe('New preset');
    await click('.dlg .btn', 'Cancel');
    expect(find('.react-flow')).toBe(canvas);
    expect((find('#f-id') as HTMLInputElement).value).toBe('a');
    expect(find('#f-id')?.classList.contains('bad')).toBe(false);
    expect(find('.panel .ferr')).toBeUndefined();

    await type('#f-title', 'Saved title');
    await pressCtrlS();
    expect(writes.map(write => [write.method, write.path])).toEqual([['PUT', '/api/presets/two-page']]);
    expect(JSON.parse(writes[0]!.body!).flow.nodes.a.title).toBe('Saved title');

    await act(async () => writes[0]!.answer(409, { error: { code: 'CONFLICT', message: 'Conflict' } }));
    await type('#f-id', 'still invalid!');
    expect(find('#f-id')?.classList.contains('bad')).toBe(true);
    await click('.banner .btn', 'Reload');
    expect(find('.banner')).toBeUndefined();
    expect(find('.react-flow')).toBe(canvas);
    expect((find('#f-id') as HTMLInputElement).value).toBe('a');
    expect(find('.panel .ferr')).toBeUndefined();
  });

  it.each([
    { status: 'cancelled', title: 'Cancelled', poll: true },
    { status: 'done', title: 'Done', poll: false },
  ] as const)('locks a dirty run in place on conflict reload ($status, background poll: $poll)', async ({ status, title, poll }) => {
    await open();
    await click('.nav-run', 'Ship it');
    const canvas = find('.react-flow');
    expect(canvas).toBeDefined();
    await click('.head .acts .btn', 'Locked');
    await click('.node', 'Alpha');
    await type('#f-title', 'Local run title');

    server.run = status;
    server.version = 4;
    if (poll) await wait(10_000);
    expect(find('.head', title) !== undefined).toBe(poll);
    expect(find('.canvas.editing')).toBeDefined();
    expect((find('#f-title') as HTMLInputElement).value).toBe('Local run title');
    expect(guarded()).toBe(true);
    await pressCtrlS();
    expect(writes.map(write => [write.method, write.path])).toEqual([['PUT', '/api/runs/r1/flow']]);
    expect(JSON.parse(writes[0]!.body!).expectedVersion).toBe(3);
    await act(async () => writes[0]!.answer(409, { error: { code: 'VERSION_CONFLICT', message: 'Conflict' } }));
    expect(find('.banner')).toBeDefined();

    await click('.banner .btn', 'Reload');
    expect(find('.banner')).toBeUndefined();
    expect(find('.react-flow')).toBe(canvas);
    expect(find('.head', title)).toBeDefined();
    expect(find('.canvas.editing')).toBeUndefined();
    expect(find('.head .acts button[aria-pressed]')).toBeUndefined();
    expect(find('#f-title')).toBeUndefined();
    expect(guarded()).toBe(false);
  });

  it('aligns server-trimmed exit names after save and breaks the 1.5s undo merge window on save', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');

    // Edit exit name with surrounding spaces; server returns trimmed "go".
    await click('.node', 'Alpha');
    await type('#ex-0', '  go  ');
    await pressCtrlS();
    expect(writes).toHaveLength(1);
    await act(async () => writes[0]!.answer(200, { flow, layout: { schemaVersion: 1, positions: {} } }, { ETag: '"e2"' }));
    await wait(100);
    expect((find('#ex-0') as HTMLInputElement).value).toBe('go');
    expect(guarded()).toBe(false);

    // A -> B -> Save -> within 1.5s edit same field to C -> Undo to B is clean -> Undo to A is dirty.
    await type('#f-title', 'BetaTitle'); // B
    await pressCtrlS();
    const bFlow = { ...flow, nodes: { ...flow.nodes, a: { ...flow.nodes.a, title: 'BetaTitle' } } };
    await act(async () => writes[1]!.answer(200, { flow: bFlow, layout: { schemaVersion: 1, positions: {} } }, { ETag: '"e3"' }));
    await wait(50);
    expect(guarded()).toBe(false);

    // Quick edit same field within 1.5s (400ms < 1500ms).
    await type('#f-title', 'GammaTitle'); // C
    expect(guarded()).toBe(true);

    // First Undo -> returns to B (clean!).
    await click('.head .acts button', 'Undo');
    expect((find('#f-title') as HTMLInputElement).value).toBe('BetaTitle');
    expect(guarded()).toBe(false);

    // Second Undo -> returns to A (dirty!).
    await click('.head .acts button', 'Undo');
    expect((find('#f-title') as HTMLInputElement).value).toBe('Alpha');
    expect(guarded()).toBe(true);
  });

  it('3-way unsaved dialog: Dont save rolls back baseline across re-lock and NewPreset cancel; Save and continue handles errors and move cancel', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await type('#f-name', 'Dirty name');
    expect(guarded()).toBe(true);

    // Clicking + New preset while dirty opens 3-way dialog -> Don't save rolls back draft to baseline!
    await click('.navadd');
    expect(find('.dlg h3')?.textContent).toBe('Unsaved changes');
    expect(find('.dlg .btn.pri')?.textContent).toBe('Save and leave');
    await click('.dlg .btn.danger', "Don't save");
    expect(find('.dlg h3')?.textContent).toBe('New preset');
    // Cancel NewPreset -> underlying canvas is rolled back, dirty === false, beforeunload === false!
    await click('.dlg .btn', 'Cancel');
    expect((find('#f-name') as HTMLInputElement).value).toBe('Two pages');
    expect(guarded()).toBe(false);
    // Navigating away now asks nothing.
    await click('.nav-item', 'Overview');
    expect(find('h1')?.textContent).toBe('Overview');

    // Re-open preset, unlock, create validation error -> Save and lock is disabled in 3-way dialog.
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await click('.node', 'Alpha');
    await type('#ex-0', '   '); // empty exit name -> local error
    await click('.head .acts .btn.on', 'Unlocked');
    expect(find('.dlg h3')?.textContent).toBe('Unsaved changes');
    expect((find('.dlg .btn.pri', 'Save and lock') as HTMLButtonElement).disabled).toBe(true);
    expect(find('.dlg .muted.warn')?.textContent).toBe('Fix the errors to save');
    await click('.dlg .btn', 'Cancel');

    // Fix exit name, trigger Save and lock, simulate 422 -> stays unlocked!
    await type('#ex-0', 'go2');
    await click('.head .acts .btn.on', 'Unlocked');
    await click('.dlg .btn.pri', 'Save and lock');
    expect(writes).toHaveLength(1);
    await act(async () => writes[0]!.answer(422, { error: { code: 'CHECK_FAILED', message: 'Invalid', errors: [{ code: 'empty_entries', message: 'No entry' }] } }));
    await wait(100);
    expect(find('.head .acts .btn.on', 'Unlocked')).toBeDefined();

    // Run: delete current node, click Unlocked -> Save and lock -> moveT dialog -> Cancel aborts lock!
    await click('.dlg .btn', 'Cancel').catch(() => undefined);
    await click('.nav-run', 'Ship it');
    await click('.dlg .btn.danger', "Don't save");
    await click('.head .acts .btn', 'Locked');
    await click('.node', 'Alpha');
    await click('.panel .pfoot .btn.danger', 'Delete node');
    await wait(400);
    await click('.head .acts .btn.on', 'Unlocked');
    await click('.dlg .btn.pri', 'Save and lock');
    expect(find('.dlg h3')?.textContent).toBe('Current node was deleted');
    await click('.dlg .btn', 'Cancel');
    // Cancelled move -> stays unlocked!
    expect(find('.head .acts .btn.on', 'Unlocked')).toBeDefined();

    // Try Save and lock again -> Confirm move -> PUT succeeds -> locks back!
    await click('.head .acts .btn.on', 'Unlocked');
    await click('.dlg .btn.pri', 'Save and lock');
    await click('.dlg .btn.pri', 'Save and move');
    expect(writes).toHaveLength(2);
    const body = JSON.parse(writes[1]!.body!);
    await act(async () => writes[1]!.answer(200, {
      archived: false,
      state: { version: 4, status: 'active', positions: [{ node: 'b' }] },
      flow: body.flow,
      layout: body.layout,
      history: [{ seq: 1, at: new Date(NOW).toISOString(), kind: 'init', to: 'a', toTitle: 'Alpha' }],
    }));
    await wait(150);
    expect(find('.head .acts .btn', 'Locked')).toBeDefined();
    expect(find('.canvas.editing')).toBeUndefined();
  });

  it('restores the leave guard and beforeunload after discarding a draft and cancelling Duplicate preset', async () => {
    await open();
    await click('.nav-run', 'Two pages');
    await click('.head .acts .btn', 'Locked');
    await type('#f-name', 'Discard this preset name');
    expect(guarded()).toBe(true);

    await click('.nav-row .more[data-more="two-page"]');
    await click('.mi', 'Duplicate preset');
    expect(find('.dlg h3')?.textContent).toBe('Unsaved changes');
    await click('.dlg .btn.danger', "Don't save");
    expect((find('#d-name') as HTMLInputElement).value).toBe('Two pages copy');
    await click('.dlg .btn', 'Cancel');
    expect(writes).toHaveLength(0);
    expect((find('#f-name') as HTMLInputElement).value).toBe('Two pages');
    expect(guarded()).toBe(false);

    await type('#f-name', 'Keep this draft');
    expect(guarded()).toBe(true);
    await click('.nav-item', 'Overview');
    expect(find('.dlg h3')?.textContent).toBe('Unsaved changes');
    expect(find('h1')?.textContent).toBe('Keep this draft');
  });

  it('does not resume Save and leave on a later manual save after the move PUT loses its connection', async () => {
    await open();
    await click('.nav-run', 'Ship it');
    await click('.head .acts .btn', 'Locked');
    await click('.node', 'Alpha');
    await click('.panel .pfoot .btn.danger', 'Delete node');
    await wait(400);

    await click('.nav-item', 'Overview');
    expect(find('.dlg h3')?.textContent).toBe('Unsaved changes');
    await click('.dlg .btn.pri', 'Save and leave');
    expect(find('.dlg h3')?.textContent).toBe('Current node was deleted');
    await click('.dlg .btn.pri', 'Save and move');
    expect(writes.map(write => [write.method, write.path])).toEqual([['PUT', '/api/runs/r1/flow']]);
    await act(async () => writes[0]!.disconnect());
    expect(find('.toast.err')?.textContent).toBe('Failed to read');
    expect(find('.dlg')).toBeUndefined();
    expect(guarded()).toBe(true);

    await pressCtrlS();
    expect(find('.dlg h3')?.textContent).toBe('Current node was deleted');
    await click('.dlg .btn.pri', 'Save and move');
    expect(writes).toHaveLength(2);
    const body = JSON.parse(writes[1]!.body!);
    expect(body.move).toEqual({ from: 'a', to: 'b' });
    await act(async () => writes[1]!.answer(200, {
      flow: body.flow, layout: body.layout,
      state: { version: 4, status: 'active', positions: [{ node: 'b' }] },
    }));
    expect(find('h1')?.textContent).toBe('Ship it');
    expect(find('.canvas.editing')).toBeDefined();
    expect(guarded()).toBe(false);
  });
});
