import fs, { readFile, readdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  checkFlow, emptyLayout, emptyRoles, initialize, parseFlow, parseLayout, parseRoles, Store, transition,
} from '../packages/core/src/index.js';
import type { Action, Flow, FlowNode, Run, WriteOptions } from '../packages/core/src/index.js';
import { temporaryHome } from './home.js';

temporaryHome();
const a: FlowNode = {
  title: 'First', page: 'home', roles: [], owner: false, description: 'Full description.',
  kind: 'normal', exits: [{ name: 'go', to: 'b' }],
};
const b: FlowNode = { ...a, title: 'Second', page: 'other', exits: [{ name: 'back', to: 'a' }, { name: 'done', to: 'end' }] };
const end: FlowNode = { ...a, title: 'Finish', kind: 'end', exits: [] };
function graph(): Flow {
  return structuredClone({
    schemaVersion: 1, id: 'sample', name: 'Sample', pages: [{ id: 'home', name: 'Home' }, { id: 'other', name: 'Other' }],
    entries: ['a'], nodes: { a, b, end },
  });
}
const at = '2026-12-12T12:00:00.000Z';
const roles = emptyRoles();
const start = () => initialize(graph(), emptyLayout(), roles, { runId: '20261212-test', entry: 'a', at });
const step = (r: Run, action: Action, opts?: WriteOptions) => transition(r, roles, action, { at, ...opts });
const go = (r: Run) => step(r, { kind: 'next', via: 'go' });

it('copies preset rules at version 1 and leaves the source and existing rules untouched on normal apply', async () => {
  const store = new Store();
  await store.applyPreset(graph());
  expect((await store.setPresetRules('sample', 'first')).rules.version).toBe(1);
  const original = await store.setPresetRules('sample', '  next\ntext\n');
  expect(original.rules.version).toBe(2);
  const updated = { ...graph(), name: 'Updated' };
  await store.applyPreset(updated);
  expect(await store.readPresetRules('sample')).toEqual(original);
  await store.copyPreset('sample', 'copy');
  expect((await store.readPresetRules('copy')).rules).toEqual({ ...original.rules, version: 1 });
  expect(await store.readPresetRules('sample')).toEqual(original);
  await store.setPresetRules('sample', '');
  await store.copyPreset('sample', 'empty-copy');
  expect((await store.readPresetRules('empty-copy')).rules).toEqual({ schemaVersion: 1, version: 1, text: '' });
});

const copyLayout = { schemaVersion: 1, positions: { a: { x: 333, y: 444 } } };

it('publishes a copied preset flow only after both sidecars', async () => {
  const store = new Store();
  const dir = join(store.home, 'presets');
  await store.applyPreset(graph(), copyLayout);
  await store.setPresetRules('sample', 'Source text');
  const flowPath = join(dir, 'copy.json');
  const rename = fs.rename;
  let observed: { files: string[]; visible: string[] } | undefined;
  const injected = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to) === flowPath) {
      observed = { files: (await readdir(dir)).filter(name => name.startsWith('copy.') && name.endsWith('.json')).sort(),
        visible: await store.listPresetIds() };
      throw Object.assign(new Error('test flow publication failure'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await expect(store.copyPreset('sample', 'copy')).rejects.toMatchObject({
      code: 'IO_ERROR', data: { path: flowPath, systemCode: 'EBUSY' },
    });
  }
  finally { injected.mockRestore(); syncBuiltinESMExports(); }
  expect(observed).toEqual({ files: ['copy.layout.json', 'copy.rules.json'], visible: ['sample'] });
  expect((await readdir(dir)).filter(name => name.startsWith('copy.'))).toEqual([]);
});

it('cleans sidecars from failed copies and never inherits orphaned coordinates or rules on creation', async () => {
  const store = new Store();
  const dir = join(store.home, 'presets');
  await store.applyPreset(graph(), copyLayout);
  await store.setPresetRules('sample', 'Source text');
  const copyRules = join(dir, 'copy.rules.json');
  const copyLayoutPath = join(dir, 'copy.layout.json');
  const rename = fs.rename;
  let layoutBeforeFailure: string | undefined;
  const injected = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to) === copyRules) {
      layoutBeforeFailure = await readFile(copyLayoutPath, 'utf8');
      throw Object.assign(new Error('test rules publication failure'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await expect(store.copyPreset('sample', 'copy')).rejects.toMatchObject({
      code: 'IO_ERROR', data: { path: copyRules, systemCode: 'EBUSY' },
    });
  } finally { injected.mockRestore(); syncBuiltinESMExports(); }
  expect(JSON.parse(layoutBeforeFailure!)).toEqual(copyLayout);
  expect(await store.listPresetIds()).toEqual(['sample']);
  expect((await readdir(dir)).filter(name => name.startsWith('copy.'))).toEqual([]);
  expect((await store.applyPreset({ ...graph(), id: 'copy' })).layout).toEqual(emptyLayout());
  await store.removePreset('copy');
  // Simulate a process dying after publishing sidecars but before publishing the flow.
  await writeFile(copyLayoutPath, JSON.stringify(copyLayout));
  await writeFile(copyRules, JSON.stringify({ schemaVersion: 1, version: 1, text: 'Orphaned' }));
  expect((await store.applyPreset({ ...graph(), id: 'copy' })).layout).toEqual(emptyLayout());
  expect((await store.readPresetRules('copy')).rules.version).toBe(0);
  await expect(readFile(copyRules)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await store.applyPreset({ ...graph(), name: 'Updated' })).layout).toEqual(copyLayout);
});

it('reports cleanup pending if detaching the backup fails after deletion, and safely recreates the ID', async () => {
  const store = new Store();
  const dir = join(store.home, 'presets');
  const backup = join(dir, '.sample.recovering');
  const recoveryRules = join(backup, 'rules.json');
  await store.applyPreset(graph(), copyLayout);
  await store.setPresetRules('sample', 'Old rules');
  const rename = fs.rename;
  const failedDetach = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(from) === backup) throw Object.assign(new Error('test cleanup detachment failure'), { code: 'EBUSY' });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    expect(await store.removePreset('sample')).toEqual({ id: 'sample', cleanupPending: true, cleanupPath: backup });
  } finally { failedDetach.mockRestore(); syncBuiltinESMExports(); }
  expect(await store.listPresetIds()).toEqual([]);
  await expect(store.readPresetRules('sample')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  const oldRules = await readFile(recoveryRules);
  expect((await store.applyPreset(graph())).layout).toEqual(emptyLayout());
  expect((await store.readPresetRules('sample')).rules).toEqual({ schemaVersion: 1, version: 0, text: '' });
  await expect(readFile(recoveryRules)).rejects.toMatchObject({ code: 'ENOENT' });
  const cleanup = (await readdir(dir)).filter(name => name.endsWith('.deleting'));
  expect(cleanup).toHaveLength(1);
  expect(await readFile(join(dir, cleanup[0]!, 'rules.json'))).toEqual(oldRules);
});

describe('run transitions', () => {
  it('validates init entry and advances across pages, without mutating the input', () => {
    expect(() => initialize(graph(), emptyLayout(), roles, { runId: 'run', entry: 'b', at }))
      .toThrow(expect.objectContaining({ code: 'INVALID_ENTRY' }));
    const r = start();
    const moved = step(r, { kind: 'next', via: 'go', atNode: 'a' }, { actor: 'Builder', expectedVersion: 1 });
    expect(moved.state).toMatchObject({ visits: { a: 1, b: 1 }, version: 2, positions: [{ id: 'main', node: 'b' }] });
    expect(moved.flow.nodes.b?.page).toBe('other');
    expect(moved.history[1]).toMatchObject({
      seq: 2, kind: 'next', from: 'a', to: 'b', fromTitle: 'First', toTitle: 'Second', actor: 'Builder', exit: 'go',
    });
    expect(r.state.visits).toEqual({ a: 1 });
  });
  it('returns legal exits for an invalid advance', () => {
    expect(() => step(start(), { kind: 'next', via: 'bad' })).toThrow(expect.objectContaining({
      code: 'INVALID_EXIT', data: { via: 'bad', exits: [{ name: 'go', to: 'b' }] },
    }));
  });
  it('requires --at for multiple positions and uses the selected node', () => {
    const r = start();
    r.state.positions.push({ id: 'second', node: 'b' });
    expect(() => go(r)).toThrow(expect.objectContaining({ code: 'POSITION_REQUIRED' }));
    expect(() => step(r, { kind: 'next', via: 'done', atNode: 'end' }))
      .toThrow(expect.objectContaining({ code: 'INVALID_POSITION' }));
    expect(step(r, { kind: 'next', via: 'done', atNode: 'b' }).state.positions)
      .toEqual([{ id: 'main', node: 'a' }, { id: 'second', node: 'end' }]);
  });
  it.each([undefined, '', '  \n '])('requires a jump reason (%s)', reason => {
    expect(() => step(start(), { kind: 'jump', to: 'b', reason })).toThrow(expect.objectContaining({ code: 'REASON_REQUIRED' }));
  });
  it('undoes a jump and a next in succession and restores exact counts', () => {
    const jumped = step(go(start()), { kind: 'jump', to: 'a', reason: '  Retry  ' });
    expect(jumped.state.visits).toEqual({ a: 2, b: 1 });
    expect(jumped.history.at(-1)).toMatchObject({ kind: 'jump', reason: 'Retry', fromTitle: 'Second', toTitle: 'First' });
    const undone = step(jumped, { kind: 'undo' });
    expect(undone.state.visits).toEqual({ a: 1, b: 1 });
    expect(undone.history.at(-1)).toMatchObject({ kind: 'undo', undoes: 3, to: 'b' });
    const twice = step(undone, { kind: 'undo' });
    expect(twice.state.visits).toEqual({ a: 1 });
    expect(twice.state.positions[0]?.node).toBe('a');
    expect(twice.history.at(-1)).toMatchObject({ kind: 'undo', undoes: 2, to: 'a' });
    expect(() => step(twice, { kind: 'undo' })).toThrow(expect.objectContaining({
      code: 'UNDO_BLOCKED', data: { kind: 'init' },
    }));
  });
  it('does not implicitly close at end; rejects normal close on nodes with exits; allows cancel anywhere', () => {
    const atStart = start();
    expect(() => step(atStart, { kind: 'close' })).toThrow(expect.objectContaining({
      code: 'INVALID_ARGUMENT', data: { reason: 'node_has_exits', title: 'First' },
    }));
    expect(() => transition(atStart, roles, { kind: 'close' }, { at, expectedVersion: 99 }))
      .toThrow(expect.objectContaining({ code: 'VERSION_CONFLICT' }));
    const missing = { ...atStart, state: { ...atStart.state, positions: [{ id: 'main', node: 'absent' }] } };
    expect(() => step(missing, { kind: 'close' })).toThrow(expect.objectContaining({
      code: 'NOT_FOUND', data: { object: 'node', id: 'absent' },
    }));
    expect(step(atStart, { kind: 'close', cancel: true, reason: ' early stop ' }).state.status).toBe('cancelled');

    const ended = step(go(atStart), { kind: 'next', via: 'done' });
    expect(ended.state.status).toBe('active');
    expect(step(ended, { kind: 'close' }).state.status).toBe('done');
    expect(() => step(ended, { kind: 'close', cancel: true, reason: ' ' }))
      .toThrow(expect.objectContaining({ code: 'REASON_REQUIRED' }));
    const cancelled = step(ended, { kind: 'close', cancel: true, reason: ' stopped ' });
    expect(cancelled.state.status).toBe('cancelled');
    for (const action of [
      { kind: 'undo' }, { kind: 'next', via: 'go' }, { kind: 'jump', to: 'b', reason: 'retry' },
      { kind: 'close' }, { kind: 'edit', flow: graph(), moves: new Map() },
    ] as const) expect(() => step(cancelled, action)).toThrow(expect.objectContaining({ code: 'RUN_INACTIVE' }));
  });
  it('requires migration, records node changes/title snapshots, retains visits and blocks undo at edit', () => {
    const r = start();
    const flow = graph();
    delete flow.nodes.a;
    flow.nodes.c = { ...a, title: 'Replacement' };
    flow.nodes.b!.exits[0]!.to = 'c';
    flow.entries = ['c'];
    expect(() => step(r, { kind: 'edit', flow, moves: new Map() }))
      .toThrow(expect.objectContaining({ code: 'MOVE_REQUIRED', data: { nodes: ['a'] } }));
    expect(() => step(r, { kind: 'edit', flow, moves: new Map([['a', 'unknown']]) }))
      .toThrow(expect.objectContaining({ code: 'INVALID_MOVE' }));
    const edited = step(r, { kind: 'edit', flow, moves: new Map([['a', 'c']]) });
    expect(edited.state).toMatchObject({ positions: [{ id: 'main', node: 'c' }], visits: { a: 1, c: 1 } });
    expect(edited.history.at(-1)).toMatchObject({
      kind: 'edit', added: ['c'], removed: ['a'], from: 'a', fromTitle: 'First', to: 'c', toTitle: 'Replacement',
    });
    expect(() => step(edited, { kind: 'undo' })).toThrow(expect.objectContaining({
      code: 'UNDO_BLOCKED', data: { kind: 'edit' },
    }));
  });
});

describe('schema and checks', () => {
  it.each([
    ['missing_target', (f: Flow) => { f.nodes.a!.exits[0]!.to = 'missing'; }],
    ['empty_entries', (f: Flow) => { f.entries = []; }],
    ['missing_entry', (f: Flow) => { f.entries = ['missing']; }],
    ['duplicate_exit', (f: Flow) => { f.nodes.a!.exits.push({ name: ' go ', to: 'end' }); }],
    ['no_exits', (f: Flow) => { f.nodes.a!.exits = []; }],
    ['missing_page', (f: Flow) => { f.nodes.a!.page = 'missing'; }],
    ['unsupported_kind', (f: Flow) => { f.nodes.a!.kind = 'split'; }],
    ['unsupported_kind', (f: Flow) => { f.nodes.a!.kind = 'join'; }],
  ] as const)('checks %s through parsing and structural validation', (code, mutate) => {
    const f = graph();
    mutate(f);
    expect(checkFlow(parseFlow(f), roles).errors).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
  });
  it('rejects several exits to one node, in a preset and in a run copy alike', () => {
    const f = graph();
    const to = f.nodes.a!.exits[0]!.to;
    f.nodes.a!.exits.push({ name: 'again', to }, { name: 'thrice', to });
    const expected = [{ code: 'duplicate_target', node: 'a', target: to }];
    expect(checkFlow(f, roles).errors).toEqual(expected);
    expect(checkFlow(f, roles, start().state).errors).toEqual(expected);
    expect(checkFlow(f, roles, undefined, undefined, true).errors).toEqual(expected);
  });
  it('checks a current position outside the run copy', () => {
    const r = start();
    r.state.positions[0]!.node = 'absent';
    expect(checkFlow(r.flow, roles, r.state).errors).toEqual([{ code: 'missing_position', node: 'absent' }]);
  });
  it('warns about unreachable nodes and missing or unbound roles without returning errors', () => {
    const f = graph();
    f.nodes.a!.roles = ['missing', 'pending'];
    f.nodes.island = { ...end };
    expect(checkFlow(f, { schemaVersion: 1, roles: { pending: { name: 'Pending', color: '#eee', binding: { type: 'none' } } } }))
      .toEqual({ errors: [], warnings: [
        { code: 'missing_role', node: 'a', role: 'missing' },
        { code: 'unbound_role', node: 'a', role: 'pending' },
        { code: 'unreachable', node: 'island' },
      ] });
  });
  it('allows Unicode IDs and ignores extra layout positions', () => {
    const f = graph();
    f.nodes['审查'] = { ...end };
    f.nodes.a!.exits = [{ name: '  审核  ', to: '审查' }];
    expect(parseFlow(f).nodes.a?.exits).toEqual([{ name: '审核', to: '审查' }]);
    expect(parseLayout({ schemaVersion: 1, positions: { '审查': { x: 1, y: 2 }, nonexistent: null } }, f))
      .toEqual({ schemaVersion: 1, positions: { '审查': { x: 1, y: 2 } } });
  });
  it('keeps legal keys that overlap with object prototype members', () => {
    const f = parseFlow(JSON.parse(JSON.stringify({
      ...graph(), entries: ['__proto__'], nodes: { ['__proto__']: { ...a, exits: [{ name: 'go', to: 'constructor' }] }, constructor: end },
    })));
    const r = initialize(f, emptyLayout(), roles, { runId: 'test', entry: '__proto__', at });
    expect(go(r).state.visits).toEqual({ ['__proto__']: 1, constructor: 1 });
  });
  it('rejects exit names with line breaks', () => {
    const f = graph();
    f.nodes.a!.exits[0]!.name = 'go\n';
    expect(() => parseFlow(f)).toThrow(expect.objectContaining({ code: 'INVALID_DATA' }));
  });
});

describe('disk store', () => {
  it('checks versions and preserves disk contents on conflict', async () => {
    const store = new Store();
    await store.applyPreset(graph());
    await expect(store.initRun({ presetId: 'sample', entry: 'a', expectedVersion: 1 }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT', data: { actual: 0, expected: 1 } });
    const initial = await store.initRun({ presetId: 'sample', entry: 'a', expectedVersion: 0 });
    const id = initial.state.runId;
    const history = join(store.home, 'runs', id, 'history.jsonl');
    const previous = await readFile(history, 'utf8');
    await store.changeRun(id, { kind: 'next', via: 'go' }, { expectedVersion: 1 });
    const after = await readFile(history, 'utf8');
    expect(after.startsWith(previous)).toBe(true);
    await expect(store.changeRun(id, { kind: 'undo' }, { expectedVersion: 1 }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT', data: { actual: 2, expected: 1 } });
    expect(await readFile(history, 'utf8')).toBe(after);
    expect((await store.readRun(id)).state.version).toBe(2);
  });
  it('rejects parent traversal before lookup', async () => {
    const store = new Store();
    for (const op of [
      () => store.readPreset('../x'), () => store.readRun('../x'), () => store.setRole('../x', {}),
      () => store.applyPreset({ ...graph(), id: '../x' }), () => store.changeRun('../x', { kind: 'undo' }),
    ]) await expect(op()).rejects.toMatchObject({ code: 'INVALID_ID' });
  });
  it.each(['{', '{"schemaVersion":2}'])('does not overwrite corrupt or unsupported preset files (%s)', async raw => {
    const store = new Store();
    await store.applyPreset(graph());
    const path = join(store.home, 'presets', 'sample.json');
    await writeFile(path, raw);
    await expect(store.applyPreset(graph())).rejects.toMatchObject({ code: raw === '{' ? 'INVALID_JSON' : 'UNSUPPORTED_SCHEMA' });
    expect(await readFile(path, 'utf8')).toBe(raw);
  });
  it('refuses to write through an interrupted commit with history ahead of state', async () => {
    const store = new Store();
    await store.applyPreset(graph());
    const { state } = await store.initRun({ presetId: 'sample', entry: 'a' });
    const dir = join(store.home, 'runs', state.runId);
    const statePath = join(dir, 'state.json');
    const oldState = await readFile(statePath, 'utf8');
    await store.changeRun(state.runId, { kind: 'next', via: 'go' });
    await writeFile(statePath, oldState);
    const historyPath = join(dir, 'history.jsonl');
    const history = await readFile(historyPath, 'utf8');
    await expect(store.changeRun(state.runId, { kind: 'undo' })).rejects.toMatchObject({
      code: 'INVALID_DATA', data: { field: 'history/version' },
    });
    expect(await readFile(historyPath, 'utf8')).toBe(history);
    expect(await readFile(statePath, 'utf8')).toBe(oldState);
  });
});

describe('structured routing bindings', () => {
  it('supports legacy text-only routing and normalizes structured rules', async () => {
    const legacy = parseRoles({
      schemaVersion: 1,
      roles: {
        builder: { name: 'Builder', color: '#16866F', binding: { type: 'routing', text: 'Legacy text' } },
      },
    });
    expect(legacy.roles.builder?.binding).toEqual({ type: 'routing', text: 'Legacy text' });
    expect('rules' in legacy.roles.builder!.binding).toBe(false);

    const normalized = parseRoles({
      schemaVersion: 1,
      roles: {
        builder: {
          name: 'Builder',
          color: '#16866F',
          binding: {
            type: 'routing',
            rules: [
              { when: '  Backend  ', target: '  Agent A  ', note: '  Run tests  ' },
              { when: 'Docs', target: 'Agent B', note: '   ' },
            ],
          },
        },
        fallback: {
          name: 'Fallback',
          color: '#369',
          binding: { type: 'routing', text: 'General note', rules: [] },
        },
      },
    });
    expect(normalized.roles.builder?.binding).toEqual({
      type: 'routing',
      text: '',
      rules: [
        { when: 'Backend', target: 'Agent A', note: 'Run tests' },
        { when: 'Docs', target: 'Agent B' },
      ],
    });
    expect(normalized.roles.fallback?.binding).toEqual({ type: 'routing', text: 'General note' });
    expect('rules' in normalized.roles.fallback!.binding).toBe(false);

    const store = new Store();
    const saved = await store.setRole('builder', {
      name: 'Builder',
      color: '#16866F',
      binding: { type: 'routing', text: '', rules: [{ when: '  API ', target: ' Worker-1 ', note: '' }] },
    });
    expect(saved.binding).toEqual({ type: 'routing', text: '', rules: [{ when: 'API', target: 'Worker-1' }] });
    expect((await store.readRoles()).roles.builder).toEqual(saved);
  });

  it.each([
    { label: 'empty text and no rules', binding: { type: 'routing', text: '   ' } },
    { label: 'empty text and empty rules', binding: { type: 'routing', text: '', rules: [] } },
    { label: 'non-string text', binding: { type: 'routing', text: 123, rules: [{ when: 'A', target: 'B' }] } },
    { label: 'non-array rules', binding: { type: 'routing', text: 'ok', rules: 'bad' } },
    { label: 'blank when', binding: { type: 'routing', text: 'ok', rules: [{ when: '  ', target: 'B' }] } },
    { label: 'blank target', binding: { type: 'routing', text: 'ok', rules: [{ when: 'A', target: '' }] } },
    { label: 'non-string note', binding: { type: 'routing', text: 'ok', rules: [{ when: 'A', target: 'B', note: 42 }] } },
  ])('rejects invalid routing binding ($label)', ({ binding }) => {
    expect(() => parseRoles({
      schemaVersion: 1,
      roles: { builder: { name: 'Builder', color: '#16866F', binding } },
    })).toThrowError(expect.objectContaining({ code: 'INVALID_DATA' }));
  });
});
