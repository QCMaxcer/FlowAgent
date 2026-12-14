import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { initialize, transition } from '../packages/core/src/index.js';
import type { Action, Flow, Run as EngineRun } from '../packages/core/src/index.js';
import { languageOf, packs, translator } from '../packages/studio/src/i18n.js';
import type { RunItem } from '../packages/studio/src/types.js';
import {
  ago, archivedRuns, edgeGeometry, exitKey, fitViewport, liveRuns, navRuns, NODE_W, orcaStatus, pagePositions, travelled, visitCounts,
} from '../packages/studio/src/view.js';
import { temporaryHome } from './home.js';

temporaryHome();

const node = (page: string, exits: { name: string; to: string }[] = []) => ({
  title: 'Step', page, roles: [], owner: false, description: '', kind: exits.length ? 'normal' as const : 'end' as const, exits,
});
const flow: Flow = {
  schemaVersion: 1, id: 'loop', name: 'Loop', pages: [{ id: 'main', name: 'Main' }], entries: ['a'],
  nodes: {
    a: node('main', [{ name: 'go', to: 'b' }]),
    b: node('main', [{ name: 'back', to: 'a' }, { name: 'done', to: 'c' }]),
    c: node('main'),
  },
};
const roles = { schemaVersion: 1 as const, roles: {} };
const layout = { schemaVersion: 1 as const, positions: {} };

function play(...actions: Action[]): EngineRun {
  const at = '2026-01-01T00:00:00.000Z';
  let run = initialize(flow, layout, roles, { runId: 'r1', entry: 'a', at });
  for (const action of actions) run = transition(run, roles, action, { at });
  return run;
}

describe('copy table', () => {
  it('has the same nonempty keys, strings and placeholders in both languages', () => {
    const keys = Object.keys(packs.en).sort() as (keyof typeof packs.en)[];
    expect(keys.length).toBeGreaterThan(70);
    expect(Object.keys(packs['zh-CN']).sort()).toEqual(keys);
    for (const key of keys) {
      const en = packs.en[key], zh = packs['zh-CN'][key];
      expect(en.trim(), key).not.toBe('');
      expect(zh.trim(), key).not.toBe('');
      expect(zh.match(/\{\w+\}/gu)?.sort(), key).toEqual(en.match(/\{\w+\}/gu)?.sort());
    }
  });

  it('preserves the exact copy for every key in both languages', () => {
    const expected: Record<string, { en: string; 'zh-CN': string }> = JSON.parse(
      readFileSync(new URL('./fixtures/studio-i18n-expected.json', import.meta.url), 'utf8'),
    );
    const keys = Object.keys(expected).sort();
    for (const lang of ['en', 'zh-CN'] as const) {
      const pack: Record<string, string> = packs[lang];
      expect(Object.keys(pack).sort(), lang).toEqual(keys);
      for (const [key, copy] of Object.entries(expected)) {
        expect(pack[key], `${lang}.${key}`).toBe(copy[lang]);
      }
    }
  });

  it('fills placeholders and follows the server locale', () => {
    expect(translator('en')('navAll', { n: 7 })).toBe('All (7)');
    expect(translator('zh-CN')('times', { n: 2 })).toBe('2 次');
    expect([languageOf('zh-TW'), languageOf('de-DE')]).toEqual(['zh-CN', 'en']);
  });
});

describe('node placement', () => {
  it('keeps stored coordinates and stacks the rest to their right', () => {
    const positions = pagePositions(flow, { schemaVersion: 1, positions: { b: { x: 100, y: 300 } } }, 'main');
    expect(positions.get('b')).toEqual({ x: 100, y: 300 });
    const x = 100 + NODE_W * 2; // one node width clear of the positioned node
    expect(positions.get('a')).toEqual({ x, y: 300 });
    expect(positions.get('c')).toEqual({ x, y: 480 });
  });

  it('starts at the origin in flow order when a page has no coordinates', () => {
    expect([...pagePositions(flow, layout, 'main')]).toEqual([
      ['a', { x: 0, y: 0 }], ['b', { x: 0, y: 180 }], ['c', { x: 0, y: 360 }],
    ]);
  });
});

describe('run path', () => {
  const cases: [string, Action[]][] = [
    ['next and jump', [{ kind: 'next', via: 'go' }, { kind: 'jump', to: 'c', reason: 'skip' }]],
    ['undone steps', [{ kind: 'next', via: 'go' }, { kind: 'next', via: 'back' }, { kind: 'undo' }, { kind: 'undo' }]],
    ['flow edit that moves the position', [{ kind: 'edit', moves: new Map([['a', 'd']]), flow: {
      ...flow, entries: ['d'], nodes: { d: node('main', [{ name: 'go', to: 'b' }]), b: node('main', [{ name: 'back', to: 'd' }, { name: 'done', to: 'c' }]), c: flow.nodes.c! },
    } }]],
  ];

  it.each(cases)('counts arrivals as the engine does: %s', (_name, actions) => {
    const run = play(...actions);
    for (const [id, count] of Object.entries(run.state.visits)) {
      expect(visitCounts(run.history).get(id)).toBe(count);
    }
    expect([...visitCounts(run.history).keys()].filter(id => !(id in run.state.visits) && id in run.flow.nodes)).toEqual([]);
  });

  it('highlights only steps still in effect and keeps jumps apart', () => {
    const run = play({ kind: 'next', via: 'go' }, { kind: 'next', via: 'done' }, { kind: 'undo' },
      { kind: 'jump', to: 'c', reason: 'skip' });
    const path = travelled(run.history);
    expect([...path.exits]).toEqual([exitKey('a', 'go', 'b')]);
    expect(path.jumps).toEqual([{ from: 'b', to: 'c' }]);
  });
});

describe('presentation', () => {
  const run = (id: string, status: 'active' | 'done', orca?: string) => ({
    id, status, orca: orca ? { title: id, status: orca } : null,
  }) as RunItem;
  const runs = [run('a', 'active'), run('b', 'done', 'needs-you'), run('c', 'active', 'needs-you'),
    { id: 'broken', broken: true, error: { code: 'INVALID_JSON', message: 'bad' } } as RunItem];

  it('lists runs waiting for the owner first, only while Orca is available', () => {
    expect(navRuns(runs, true).map(r => r.id)).toEqual(['c', 'a']);
    expect(navRuns(runs, false).map(r => r.id)).toEqual(['a', 'c']);
  });

  it('splits runs into active and archived; ended ones are archived either way', () => {
    const list = [run('a', 'active'), { ...run('b', 'active'), archived: true } as RunItem, run('c', 'done'), runs[3]!];
    expect(liveRuns(list).map(r => r.id)).toEqual(['a']);
    expect(archivedRuns(list).map(r => r.id)).toEqual(['b', 'c']);
    expect(navRuns(list, true).map(r => r.id)).toEqual(['a']);
  });

  it('formats the stay duration and Orca statuses', () => {
    const now = Date.parse('2026-01-10T00:00:00Z');
    expect(ago('2026-01-10T00:00:00Z', now)).toEqual({ key: 'ago_m', n: 1 });
    expect(ago('2026-01-09T21:00:00Z', now)).toEqual({ key: 'ago_h', n: 3 });
    expect(ago('2026-01-01T00:00:00Z', now)).toEqual({ key: 'ago_d', n: 9 });
    expect(orcaStatus('needs-you')?.[0]).toBe('sNeeds');
    expect(orcaStatus('toString')).toBeUndefined();
  });

  it('routes self exits outside the node and never zooms past 100%', () => {
    const at = { x: 0, y: 0 };
    expect(edgeGeometry(at, at, 0, 1, false, true).labelX).toBeGreaterThan(NODE_W);
    expect(fitViewport([at], 2000, 2000).zoom).toBe(1);
    expect(fitViewport([at, { x: 4000, y: 4000 }], 800, 600).zoom).toBe(0.25);
  });
});
