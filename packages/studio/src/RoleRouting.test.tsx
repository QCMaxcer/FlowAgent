import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../../tests/home.js';
import type { Binding, Meta, PresetItem, RoleInfo, RunItem } from './types.js';

temporaryHome();

const NOW = Date.parse('2026-01-01T12:00:00Z');
const flow = {
  schemaVersion: 1 as const,
  id: 'solo',
  name: 'Solo workflow',
  entries: ['implement'],
  pages: [{ id: 'main', name: 'Main' }],
  nodes: {
    implement: {
      title: 'Implement',
      page: 'main',
      roles: ['builder'],
      owner: false,
      description: 'Build the change',
      kind: 'end' as const,
      exits: [],
    },
  },
};

type FakeServer = {
  meta: Meta;
  runs: RunItem[];
  presets: PresetItem[];
  roles: RoleInfo[];
  bots: { available: boolean; bots: string[] };
};

let server: FakeServer;
let writes: {
  method: string;
  path: string;
  body?: string;
  answer: (status: number, body: unknown) => void;
}[];

async function fetchStub(path: string, options?: { method?: string; headers?: Record<string, string>; body?: string }) {
  const method = options?.method ?? 'GET';
  if (method !== 'GET') {
    return new Promise<Response>(done => writes.push({
      method,
      path,
      body: options?.body,
      answer: (status, body) => done(new Response(JSON.stringify(body), { status })),
    }));
  }
  if (path === '/api/meta') return new Response(JSON.stringify(server.meta));
  if (path === '/api/runs?all=1') return new Response(JSON.stringify(server.runs));
  if (path === '/api/presets') return new Response(JSON.stringify(server.presets));
  if (path === '/api/roles') return new Response(JSON.stringify(server.roles), { headers: { ETag: '"roles-v1"' } });
  if (path === '/api/conditions') return new Response(JSON.stringify([]), { headers: { ETag: '"conds-v1"' } });
  if (path === '/api/bots') return new Response(JSON.stringify(server.bots));
  if (path === '/api/presets/solo') {
    return new Response(JSON.stringify({ flow, layout: { schemaVersion: 1, positions: { implement: { x: 40, y: 40 } } } }));
  }
  if (path === '/api/presets/solo/rules') {
    return new Response(JSON.stringify({ version: 0, text: '' }));
  }
  return new Response(JSON.stringify([]));
}

let dom: JSDOM;
let unmount: (() => void) | undefined;

beforeEach(() => {
  server = {
    meta: { version: '0', locale: 'en', orca: { available: false } },
    runs: [],
    presets: [{ id: 'solo', name: 'Solo workflow' }],
    roles: [
      {
        id: 'builder',
        name: 'Builder',
        color: '#16866F',
        binding: { type: 'routing', text: 'Legacy line 1\nLegacy line 2' },
        check: 'na',
        activeRuns: [],
        usage: { presets: 1, runs: 0 },
      },
    ],
    bots: { available: false, bots: [] },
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
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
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
const setInput = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof dom.window.HTMLTextAreaElement
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
};

describe('Studio structured routing roles', () => {
  it('opens legacy text-only routing, adds/validates/saves rules, and renders them in Roles and SidePanel', async () => {
    await open();
    await click('.nav-item', 'Roles');

    // Legacy text-only routing displays cleanly in Roles table
    expect(find('.rtext')?.textContent).toBe('Legacy line 1\nLegacy line 2');

    // Open builder role -> legacy text fills Notes textarea
    await click('tbody tr.row', 'Builder');
    const notesTa = find('#r-routing') as HTMLTextAreaElement;
    expect(notesTa.value).toBe('Legacy line 1\nLegacy line 2');

    // Add first rule -> focuses When input
    await click('.rolepanel .btn.sm', 'Add rule');
    let cards = findAll('.rolepanel .rcard');
    expect(cards).toHaveLength(1);
    const firstWhen = cards[0]!.querySelector<HTMLInputElement>('input[placeholder="When"]')!;
    expect(document.activeElement).toBe(firstWhen);

    // Save with empty rule -> blocked with .bad borders and no extra .ferr under rule card
    await click('.rolepanel .pfoot .btn.pri', 'Save');
    expect(writes).toHaveLength(0);
    expect(firstWhen.classList.contains('bad')).toBe(true);
    expect(cards[0]!.querySelector<HTMLInputElement>('input[placeholder="Agent / model"]')!.classList.contains('bad')).toBe(true);
    expect(cards[0]!.querySelector('.ferr')).toBeNull();

    // Fill first rule (with note) and add second rule (without note), clear notes
    await setInput(firstWhen, 'Backend');
    await setInput(cards[0]!.querySelector<HTMLInputElement>('input[placeholder="Agent / model"]')!, 'Model A');
    await setInput(cards[0]!.querySelector<HTMLInputElement>('input[placeholder="Skill or note (optional)"]')!, 'Run tests');

    await click('.rolepanel .btn.sm', 'Add rule');
    cards = findAll('.rolepanel .rcard');
    expect(cards).toHaveLength(2);
    const secondWhen = cards[1]!.querySelector<HTMLInputElement>('input[placeholder="When"]')!;
    expect(document.activeElement).toBe(secondWhen);
    await setInput(secondWhen, 'Docs');
    await setInput(cards[1]!.querySelector<HTMLInputElement>('input[placeholder="Agent / model"]')!, 'Model B');
    await setInput(notesTa, '');

    // Save -> PUT /api/roles/builder with structured rules
    await click('.rolepanel .pfoot .btn.pri', 'Save');
    expect(writes).toHaveLength(1);
    expect(writes[0]!.method).toBe('PUT');
    expect(writes[0]!.path).toBe('/api/roles/builder');
    const payload = JSON.parse(writes[0]!.body!) as { binding: Binding };
    expect(payload.binding).toEqual({
      type: 'routing',
      text: '',
      rules: [
        { when: 'Backend', target: 'Model A', note: 'Run tests' },
        { when: 'Docs', target: 'Model B' },
      ],
    });

    // Simulate server persistence and refresh
    server.roles = [{ ...server.roles[0]!, binding: payload.binding }];
    await act(async () => {
      writes[0]!.answer(200, server.roles[0]!);
    });
    expect(find('.toast')?.textContent).toBe('Saved');

    // Roles table immediately renders structured rules
    const items = findAll('table .ritem').map(el => el.textContent);
    expect(items).toEqual(['Backend → Model ARun tests', 'Docs → Model B']);

    // Switch to preset canvas and inspect SidePanel node detail
    await click('.nav-run', 'Solo workflow');
    const sideItems = findAll('.panel .bind .ritem').map(el => el.textContent);
    expect(sideItems).toEqual(['Backend → Model ARun tests', 'Docs → Model B']);
  });

  it('allows deleting all rules when notes remain, blocks when both are empty, and clears rules on bind type switch', async () => {
    const initialRules = [{ when: 'Default', target: 'Worker A' }];
    server.roles = [{
      id: 'builder',
      name: 'Builder',
      color: '#16866F',
      binding: { type: 'routing', text: 'Keep this note', rules: initialRules },
      check: 'na',
      activeRuns: [],
      usage: { presets: 1, runs: 0 },
    }];

    await open();
    await click('.nav-item', 'Roles');
    await click('tbody tr.row', 'Builder');

    // Remove the only rule while keeping non-empty Notes -> save succeeds without rules key
    await click('.rolepanel .rcard .iconbtn');
    expect(findAll('.rolepanel .rcard')).toHaveLength(0);
    await click('.rolepanel .pfoot .btn.pri', 'Save');
    expect(writes).toHaveLength(1);
    const saved = JSON.parse(writes[0]!.body!) as { binding: Binding };
    expect(saved.binding).toEqual({ type: 'routing', text: 'Keep this note' });
    // Original UiContext rule object was never mutated
    expect(initialRules).toEqual([{ when: 'Default', target: 'Worker A' }]);
    await act(async () => {
      writes[0]!.answer(200, { ...server.roles[0]!, binding: saved.binding });
    });

    // Clear Notes too -> blocked with .bad on textarea
    const notesTa = find('#r-routing') as HTMLTextAreaElement;
    await setInput(notesTa, '   ');
    await click('.rolepanel .pfoot .btn.pri', 'Save');
    expect(writes).toHaveLength(1);
    expect(notesTa.classList.contains('bad')).toBe(true);

    // Add a rule, switch bind type to Human and back to Routing -> rules state cleared
    await click('.rolepanel .btn.sm', 'Add rule');
    expect(findAll('.rolepanel .rcard')).toHaveLength(1);
    await click('.rolepanel .seg button', 'Human');
    await click('.rolepanel .seg button', 'Routing');
    expect(findAll('.rolepanel .rcard')).toHaveLength(0);
  });
});
