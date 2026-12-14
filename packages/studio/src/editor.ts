/** Pure draft editing: operations on a flow + positions, and the undo history. */
import dagre from '@dagrejs/dagre';
import type { Layout } from './types.js';
import type { DFlow, DNode } from './types.js';
import { NH, NW } from './route.js';

export type Draft = { flow: DFlow; pos: Record<string, { x: number; y: number }> };
export type Snap = { d: Draft; sel: string | null; page: string };
export type History = { past: Snap[]; future: Snap[]; lastKey: string | null; lastAt: number };

export const MERGE_MS = 1500;
export const MAX_STEPS = 100;
export const emptyHistory = (): History => ({ past: [], future: [], lastKey: null, lastAt: 0 });
/** Break the typing merge window without clearing the undo/redo stacks (used after saving). */
export const sealHistory = (h: History): History => ({ ...h, lastKey: null, lastAt: 0 });
export const cloneDraft = (d: Draft): Draft => JSON.parse(JSON.stringify(d)) as Draft;

export function makeDraft(flow: DFlow, layout: Layout | null, place: (id: string) => { x: number; y: number }): Draft {
  const f = JSON.parse(JSON.stringify(flow)) as DFlow;
  const pos: Draft['pos'] = {};
  for (const id of Object.keys(f.nodes)) {
    const p = layout && Object.hasOwn(layout.positions, id) ? layout.positions[id]! : place(id);
    pos[id] = { x: p.x, y: p.y };
  }
  return { flow: f, pos };
}

export const toLayout = (d: Draft): Layout => ({
  schemaVersion: 1,
  positions: Object.fromEntries(Object.keys(d.flow.nodes).map(id => [id, d.pos[id] ?? { x: 0, y: 0 }])),
});

/**
 * Records a snapshot before a change. Typing in the same field (same `key`) within 1.5 s is one step;
 * returns the new history (never mutates).
 */
export function record(h: History, snap: Snap, key: string | undefined, now: number): History {
  if (key && key === h.lastKey && now - h.lastAt < MERGE_MS) return { ...h, lastAt: now };
  const past = [...h.past, snap];
  if (past.length > MAX_STEPS) past.shift();
  return { past, future: [], lastKey: key ?? null, lastAt: now };
}

export function uid(prefix: string, taken: (id: string) => boolean): string {
  let i = 1;
  while (taken(prefix + i)) i++;
  return prefix + i;
}

/** Node ids, as the server reads them: letters of any script, either case. */
export const ID_FORMAT = /^[\p{L}\p{N}_-]{1,64}$/u;
export function idProblem(value: string, taken: boolean): 'required' | 'idFormat' | 'idTaken' | null {
  if (!value.trim()) return 'required';
  if (!ID_FORMAT.test(value)) return 'idFormat';
  return taken ? 'idTaken' : null;
}

/** The server only takes lower-case ids for roles and presets. */
const SERVER_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
export function libraryIdProblem(id: string, taken: boolean): 'required' | 'idFormatLower' | 'idTaken' | null {
  if (!id.trim()) return 'required';
  if (!SERVER_ID.test(id)) return 'idFormatLower';
  return taken ? 'idTaken' : null;
}

/**
 * An id no condition has had before: rules keep pointing at a deleted condition's id, so reusing
 * one would silently switch those rules on again.
 */
export const newConditionId = (now = Date.now(), random = Math.random()): string =>
  `cond-${now.toString(36)}-${random.toString(36).slice(2, 8).padEnd(6, '0')}`;

/** Renames a node and every exit and entry that points to it. */
export function renameNode(d: Draft, from: string, to: string): void {
  const nodes: Record<string, DNode> = {};
  for (const [id, n] of Object.entries(d.flow.nodes)) nodes[id === from ? to : id] = n;
  d.flow.nodes = nodes;
  for (const n of Object.values(nodes)) for (const e of n.exits) if (e.to === from) e.to = to;
  d.flow.entries = d.flow.entries.map(e => e === from ? to : e);
  d.pos[to] = d.pos[from]!;
  delete d.pos[from];
}

export function deleteNode(d: Draft, id: string): void {
  delete d.flow.nodes[id];
  delete d.pos[id];
  d.flow.entries = d.flow.entries.filter(e => e !== id);
}

const snap5 = (n: number) => Math.round(n / 5) * 5;

/** Adds every node id the draft uses or still points at. An id once seen is not handed out again. */
export function remember(ids: Set<string>, d: Draft): Set<string> {
  for (const [id, node] of Object.entries(d.flow.nodes)) {
    ids.add(id);
    for (const e of node.exits) ids.add(e.to);
  }
  for (const id of d.flow.entries) ids.add(id);
  return ids;
}

/** Adds a node at the centre point given (world coordinates), pushed down until it does not sit on another node. */
export function addNode(
  d: Draft, page: string, title: string, center: { x: number; y: number }, reserved: ReadonlySet<string> = new Set(),
): string {
  const x = snap5(center.x - NW / 2);
  let y = snap5(center.y - NH / 2);
  const ids = Object.keys(d.flow.nodes).filter(k => d.flow.nodes[k]!.page === page);
  const hit = () => ids.some(k => Math.abs(d.pos[k]!.x - x) < NW + 20 && Math.abs(d.pos[k]!.y - y) < NH + 30);
  while (hit()) y += NH + 40;
  return insertNode(d, page, title, { x, y }, reserved);
}

/** Adds a node whose top edge is centred on `point`, where an exit was dropped. */
export function addNodeAt(
  d: Draft, page: string, title: string, point: { x: number; y: number }, reserved: ReadonlySet<string> = new Set(),
): string {
  return insertNode(d, page, title, { x: snap5(point.x - NW / 2), y: snap5(point.y) }, reserved);
}

function insertNode(d: Draft, page: string, title: string, at: { x: number; y: number }, reserved: ReadonlySet<string>): string {
  const taken = remember(new Set(reserved), d);
  const id = uid('n', k => taken.has(k));
  d.flow.nodes[id] = { title, page, roles: [], owner: false, description: '', kind: 'normal', exits: [] };
  d.pos[id] = at;
  return id;
}

export function addPage(d: Draft, name: string): string {
  const id = uid('page', k => d.flow.pages.some(p => p.id === k));
  d.flow.pages.push({ id, name });
  return id;
}

/** Re-lays out only the nodes of `page` with dagre, keeping the top-left corner where it was. */
export function autoLayout(d: Draft, page: string): boolean {
  const ids = Object.keys(d.flow.nodes).filter(id => d.flow.nodes[id]!.page === page);
  if (!ids.length) return false;
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 70, ranksep: 80, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  ids.forEach(id => g.setNode(id, { width: NW, height: NH }));
  ids.forEach(id => d.flow.nodes[id]!.exits.forEach(e => {
    const t = d.flow.nodes[e.to];
    if (t && t.page === page && e.to !== id) g.setEdge(id, e.to);
  }));
  dagre.layout(g);
  const x0 = Math.min(...ids.map(id => d.pos[id]!.x)), y0 = Math.min(...ids.map(id => d.pos[id]!.y));
  for (const id of ids) {
    const q = g.node(id);
    d.pos[id] = { x: snap5(q.x - NW / 2 + x0), y: snap5(q.y - NH / 2 + y0) };
  }
  return true;
}

export function same(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
