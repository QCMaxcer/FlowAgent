/** Pure view logic: placement, path highlighting and edge geometry. */
import type { Key } from './i18n.js';
import type { Flow, HistoryEntry, Layout, Run, RunItem } from './types.js';

export const NODE_W = 230;
export const NODE_H = 86;
const ROW_STEP = 180;

export type Point = { x: number; y: number };

/**
 * Coordinates for one page. Stored positions are used as they are; nodes without one are
 * listed in flow order in a column to the right of the positioned nodes. Display only.
 */
export function pagePositions(flow: Flow, layout: Layout | null, page: string): Map<string, Point> {
  const ids = Object.keys(flow.nodes).filter(id => flow.nodes[id]!.page === page);
  const placed = new Map<string, Point>();
  for (const id of ids) {
    if (layout && Object.hasOwn(layout.positions, id)) placed.set(id, layout.positions[id]!);
  }
  const points = [...placed.values()];
  const x = points.length ? Math.max(...points.map(p => p.x)) + NODE_W * 2 : 0;
  let y = points.length ? Math.min(...points.map(p => p.y)) : 0;
  for (const id of ids) {
    if (placed.has(id)) continue;
    placed.set(id, { x, y });
    y += ROW_STEP;
  }
  return placed;
}

/** History without undo records and the entries they reverted (same rule as the engine). */
export function effective(history: readonly HistoryEntry[]): HistoryEntry[] {
  const undone = new Set(history.filter(h => h.kind === 'undo').map(h => h.undoes));
  return history.filter(h => h.kind !== 'undo' && !undone.has(h.seq));
}

/** The API reports arrivals only for the current node, so rebuild them as the engine counts them. */
export function visitCounts(history: readonly HistoryEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (id: string | undefined) => { if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1); };
  for (const h of effective(history)) {
    if (h.kind === 'init' || h.kind === 'next' || h.kind === 'jump') add(h.to);
    else if (h.kind === 'edit') {
      if (h.moves) h.moves.forEach(m => add(m.to));
      else add(h.to);
    }
  }
  return counts;
}

export const exitKey = (from: string, exit: string, to: string): string => JSON.stringify([from, exit, to]);

export function travelled(history: readonly HistoryEntry[]) {
  const exits = new Set<string>();
  const jumps = new Map<string, { from: string; to: string }>();
  for (const { kind, from, to, exit } of effective(history)) {
    if (from === undefined || to === undefined) continue;
    if (kind === 'next' && exit !== undefined) exits.add(exitKey(from, exit, to));
    if (kind === 'jump') jumps.set(JSON.stringify([from, to]), { from, to });
  }
  return { exits, jumps: [...jumps.values()] };
}

/** Path and label position for one edge, routed as in the confirmed prototype. */
function curve(a: Point, b: Point, index: number, count: number, jump: boolean, self: boolean): [Point, Point, Point, Point] {
  const ax = a.x + NODE_W / 2, ay = a.y + NODE_H / 2, bx = b.x + NODE_W / 2, by = b.y + NODE_H / 2;
  const spread = (index - (count - 1) / 2) * 24;
  let sx: number, sy: number, tx: number, ty: number, c1x: number, c1y: number, c2x: number, c2y: number;
  if (self) { // small loop on the right side
    sx = tx = a.x + NODE_W; sy = ay - 16; ty = ay + 16;
    c1x = c2x = sx + 70; c1y = sy - 24; c2y = ty + 24;
  } else if (by > ay && Math.abs(bx - ax) < 60 && by - ay > 300) { // same column, far below: arc on the left
    sx = a.x; sy = ay + spread * 0.4; tx = b.x; ty = by;
    const off = -(70 + (by - ay) * 0.04); c1x = sx + off; c1y = sy; c2x = tx + off; c2y = ty;
  } else if (Math.abs(by - ay) >= Math.abs(bx - ax) * 0.6 && by > ay) { // downwards
    sx = ax + spread; sy = a.y + NODE_H; tx = bx; ty = b.y;
    const m = (ty - sy) / 2; c1x = sx; c1y = sy + m; c2x = tx; c2y = ty - m;
  } else if (by < ay - 10) { // back flow: arc on the side
    const side = bx >= ax ? 1 : jump ? -1 : 1;
    sx = a.x + (side > 0 ? NODE_W : 0); sy = ay + spread * 0.5; tx = b.x + (side > 0 ? NODE_W : 0); ty = by;
    const off = side * (90 + Math.abs(ay - by) * 0.08); c1x = sx + off; c1y = sy; c2x = tx + off; c2y = ty;
  } else { // sideways
    const dir = bx > ax ? 1 : -1;
    sx = dir > 0 ? a.x + NODE_W : a.x; sy = ay + spread * 0.4; tx = dir > 0 ? b.x : b.x + NODE_W; ty = by;
    const m = (tx - sx) / 2; c1x = sx + m; c1y = sy; c2x = tx - m; c2y = ty;
  }
  return [{ x: sx, y: sy }, { x: c1x, y: c1y }, { x: c2x, y: c2y }, { x: tx, y: ty }];
}

function along([a, b, c, d]: [Point, Point, Point, Point], t: number): Point {
  const u = 1 - t;
  const mix = (p: number, q: number, r: number, s: number) => u * u * u * p + 3 * u * u * t * q + 3 * u * t * t * r + t * t * t * s;
  return { x: mix(a.x, b.x, c.x, d.x), y: mix(a.y, b.y, c.y, d.y) };
}
const pathData = ([a, b, c, d]: [Point, Point, Point, Point]) => `M${a.x},${a.y} C${b.x},${b.y} ${c.x},${c.y} ${d.x},${d.y}`;

export function edgeGeometry(a: Point, b: Point, index: number, count: number, jump = false, self = false) {
  const points = curve(a, b, index, count, jump, self);
  const label = along(points, 0.5);
  return { d: pathData(points), labelX: label.x, labelY: label.y };
}

/** One routing lane, as in route.ts. */
const LANE = 18;
export type Area = { x: number; y: number; w: number; h: number };
const overlaps = (p: Area, q: Area) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
/** Where a label centred on `at` sits; the size is estimated from the 11px label font. */
export function labelArea(at: Point, text: string): Area {
  const w = [...text].reduce((sum, ch) => sum + (ch.codePointAt(0)! > 0x2000 ? 11.5 : 6.5), 12);
  return { x: at.x - w / 2, y: at.y - 9, w, h: 18 };
}

/** Shifts a curve one lane over, sliding each end along the edge it sits on so that it stays attached. */
function nextLane([p0, c1, c2, p3]: [Point, Point, Point, Point], a: Point, b: Point): [Point, Point, Point, Point] {
  const slide = (p: Point, node: Point) =>
    Math.abs(p.x - node.x) < 0.5 || Math.abs(p.x - node.x - NODE_W) < 0.5 ? { x: 0, y: LANE } : { x: LANE, y: 0 };
  const from = slide(p0, a), to = slide(p3, b);
  // A curve bulging off two side edges also bulges one lane further.
  const bulge = from.y && to.y && Math.sign(c1.x - p0.x) === Math.sign(c2.x - p3.x) ? Math.sign(c1.x - p0.x) * LANE : 0;
  const add = (p: Point, by: Point, out = 0) => ({ x: p.x + by.x + out, y: p.y + by.y });
  return [add(p0, from), add(c1, from, bulge), add(c2, to, bulge), add(p3, to)];
}

/**
 * The dashed line of a jump. With `shared` (an exit is drawn between the same two nodes, either way)
 * it runs one lane to the side, and its label slides along it until it is clear of `taken`.
 */
export function jumpGeometry(a: Point, b: Point, text: string, shared: boolean, taken: readonly Area[]) {
  let points = curve(a, b, 0, 1, true, a === b);
  if (shared) points = nextLane(points, a, b);
  const spots = shared ? [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.14, 0.86, 0.08, 0.92] : [0.5];
  const at = spots.map(t => along(points, t)).find(p => !taken.some(other => overlaps(labelArea(p, text), other)))
    ?? along(points, 0.5);
  return { d: pathData(points), labelX: at.x, labelY: at.y };
}

/** The prototype's "fit": never above 100%, centred horizontally, anchored to the top. */
export function fitViewport(points: readonly Point[], width: number, height: number) {
  if (!points.length) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...points.map(p => p.x)) - 120;
  const top = Math.min(...points.map(p => p.y));
  const right = Math.max(...points.map(p => p.x)) + NODE_W + 140;
  const bottom = Math.max(...points.map(p => p.y)) + NODE_H + 60;
  const zoom = Math.min(1, Math.max(0.25, Math.min((width - 40) / (right - left), (height - 40) / (bottom - top))));
  return { x: 20 - left * zoom + ((width - 40) - (right - left) * zoom) / 2, y: 20 - top * zoom, zoom };
}

export function ago(lastAt: string, now: number): { key: Key; n: number } {
  const minutes = Math.max(1, Math.round((now - Date.parse(lastAt)) / 60_000));
  if (minutes < 60) return { key: 'ago_m', n: minutes };
  const hours = Math.round(minutes / 60);
  return hours < 48 ? { key: 'ago_h', n: hours } : { key: 'ago_d', n: Math.round(hours / 24) };
}

const orcaStatuses: Record<string, [Key, string]> = {
  'in-progress': ['sIn', 'st-in-progress'], 'needs-you': ['sNeeds', 'st-needs-you'],
  waiting: ['sWait', 'st-waiting'], done: ['sDone', 'st-done'], canceled: ['sCancel', 'st-canceled'],
  planned: ['sPlanned', 'st-waiting'],
};
export const orcaStatus = (status: string): [Key, string] | undefined =>
  Object.hasOwn(orcaStatuses, status) ? orcaStatuses[status] : undefined;

export const readable = (runs: readonly RunItem[]): Run[] => runs.filter((r): r is Run => !r.broken);
export const activeRuns = (runs: readonly RunItem[]): Run[] => readable(runs).filter(r => r.status === 'active');

/** The overview's two lists: "active" is neither ended nor archived, "archived" is either. */
export const liveRuns = (runs: readonly RunItem[]): Run[] => activeRuns(runs).filter(r => !r.archived);
export const archivedRuns = (runs: readonly RunItem[]): Run[] => readable(runs).filter(r => r.archived || r.status !== 'active');

/** Runs waiting for the owner come first; otherwise the server order is kept. */
export function navRuns(runs: readonly RunItem[], orcaAvailable: boolean): Run[] {
  const needsYou = (r: Run) => orcaAvailable && r.orca?.status === 'needs-you' ? 1 : 0;
  return liveRuns(runs).sort((a, b) => needsYou(b) - needsYou(a));
}

/** The last step "undo" can take back: the newest effective entry, if it is a move. */
export function lastUndoable(history: readonly HistoryEntry[]): HistoryEntry | undefined {
  const last = effective(history).at(-1);
  return last && (last.kind === 'next' || last.kind === 'jump') && last.from !== undefined && last.to !== undefined ? last : undefined;
}
