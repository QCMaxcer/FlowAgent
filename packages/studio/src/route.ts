/**
 * Orthogonal edge routing for one page, ported from the prototype's route / tagSide / worldInner.
 * Pure: takes node boxes and exits, returns paths, label spots and which edges became tags.
 */
export const NW = 230;
export const NH = 86;

export type Pt = [number, number];
export type Side = 'left' | 'right' | 'top' | 'bottom';
export type RNode = { id: string; x: number; y: number; exits: { name: string; to: string }[] };
type Box = { id?: string; l: number; t: number; r: number; b: number };
type Cand = { pts: Pt[]; s: Side; t: Side; pen: number; score?: number };
export type Routed = { pts: Pt[]; s: Side; t: Side };

export const boxOf = (n: { x: number; y: number }): Box => ({ l: n.x, t: n.y, r: n.x + NW, b: n.y + NH });

function segHits(p: Pt, q: Pt, o: Box): boolean {
  const m = 8, l = o.l - m, t = o.t - m, r = o.r + m, b = o.b + m;
  if (Math.abs(p[0] - q[0]) < 0.5) {
    const x = p[0], y1 = Math.min(p[1], q[1]), y2 = Math.max(p[1], q[1]);
    return x > l && x < r && y2 > t && y1 < b;
  }
  const y = p[1], x1 = Math.min(p[0], q[0]), x2 = Math.max(p[0], q[0]);
  return y > t && y < b && x2 > l && x1 < r;
}

const vertical = (p: Pt, q: Pt) => Math.abs(p[0] - q[0]) < 0.5;

/** Rules for "far away": backwards and more than 600 away, or more than 900 in any direction. */
export function isLong(a: { x: number; y: number }, b: { x: number; y: number }, enabled: boolean): boolean {
  if (!enabled) return false;
  const dx = Math.abs(b.x - a.x), dy = b.y - a.y, d = dx + Math.abs(dy);
  return (dy < 0 && d > 600) || d > 900;
}

/** Lists several orthogonal ways and picks the one that avoids nodes and overlaps, crosses least, is short and bends little. */
export function route(a: { x: number; y: number }, b: { x: number; y: number }, sp: number, obst: Box[], taken: [Pt, Pt][]): Routed {
  const A = boxOf(a), B = boxOf(b);
  const ax = a.x + NW / 2, ay = a.y + NH / 2, bx = b.x + NW / 2, by = b.y + NH / 2;
  const down = by > ay, right = bx > ax;
  const cands: Cand[] = [];
  const LANES = [0, -18, 18, -36, 36], TO = [0, -14, 14];
  for (const ln of LANES) for (const to of TO) {
    const pen = Math.abs(ln) * 2 + Math.abs(to) * 3;
    if (Math.abs(by - ay) > NH) {
      const sy = down ? A.b : A.t, ty = down ? B.t : B.b, sx = ax + sp, tx = bx + to, my = (sy + ty) / 2 + ln;
      cands.push({
        pts: Math.abs(sx - tx) < 30 && !ln ? [[tx, sy], [tx, ty]] : [[sx, sy], [sx, my], [tx, my], [tx, ty]],
        s: down ? 'bottom' : 'top', t: down ? 'top' : 'bottom', pen,
      });
    }
    if (Math.abs(bx - ax) > NW) {
      const sx = right ? A.r : A.l, tx = right ? B.l : B.r, sy = ay + sp * 0.6, ty = by + to, mx = (sx + tx) / 2 + ln;
      cands.push({
        pts: Math.abs(sy - ty) < 20 && !ln ? [[sx, ty], [tx, ty]] : [[sx, sy], [mx, sy], [mx, ty], [tx, ty]],
        s: right ? 'right' : 'left', t: right ? 'left' : 'right', pen,
      });
    }
    const cr = Math.max(A.r, B.r) + 36 + Math.abs(ln), cl = Math.min(A.l, B.l) - 36 - Math.abs(ln), y0 = ay + sp * 0.6;
    cands.push({ pts: [[A.r, y0], [cr, y0], [cr, by + to], [B.r, by + to]], s: 'right', t: 'right', pen });
    cands.push({ pts: [[A.l, y0], [cl, y0], [cl, by + to], [B.l, by + to]], s: 'left', t: 'left', pen });
    if (!ln && Math.abs(bx - ax) > NW / 2 + 12 && Math.abs(by - ay) > NH / 2 + 12) {
      const sx = right ? A.r : A.l, sy = ay + sp * 0.6, ty = down ? B.t : B.b;
      cands.push({ pts: [[sx, sy], [bx + to, sy], [bx + to, ty]], s: right ? 'right' : 'left', t: down ? 'top' : 'bottom', pen: Math.abs(to) * 3 });
      const sy2 = down ? A.b : A.t, sx2 = ax + sp, tx2 = right ? B.l : B.r;
      cands.push({ pts: [[sx2, sy2], [sx2, by + to], [tx2, by + to]], s: down ? 'bottom' : 'top', t: right ? 'left' : 'right', pen: Math.abs(to) * 3 });
    }
  }
  let best: Cand | null = null;
  for (const k of cands) {
    let hits = 0, ov = 0, cx = 0, len = 0;
    for (let j = 1; j < k.pts.length; j++) {
      const p = k.pts[j - 1]!, q = k.pts[j]!;
      len += Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]);
      for (const o of obst) if (segHits(p, q, o)) hits++;
      for (const [u, w] of taken) {
        const vv = vertical(p, q), tv = vertical(u, w);
        if (vv && tv) {
          if (Math.abs(p[0] - u[0]) < 6 && Math.min(Math.max(p[1], q[1]), Math.max(u[1], w[1])) - Math.max(Math.min(p[1], q[1]), Math.min(u[1], w[1])) > 4) ov++;
        } else if (!vv && !tv) {
          if (Math.abs(p[1] - u[1]) < 6 && Math.min(Math.max(p[0], q[0]), Math.max(u[0], w[0])) - Math.max(Math.min(p[0], q[0]), Math.min(u[0], w[0])) > 4) ov++;
        } else {
          const [h1, h2, v1, v2] = vv ? [u, w, p, q] : [p, q, u, w];
          const y = h1[1], x = v1[0];
          if (x > Math.min(h1[0], h2[0]) && x < Math.max(h1[0], h2[0]) && y > Math.min(v1[1], v2[1]) && y < Math.max(v1[1], v2[1])) cx++;
        }
      }
    }
    k.score = hits * 10000 + ov * 800 + cx * 30 + len + (k.pts.length - 2) * 60 + k.pen;
    if (!best || k.score < best.score!) best = k;
  }
  const chosen = best!;
  for (let j = 1; j < chosen.pts.length; j++) taken.push([chosen.pts[j - 1]!, chosen.pts[j]!]);
  return { pts: chosen.pts, s: chosen.s, t: chosen.t };
}

export type SideUse = Partial<Record<Side, number>>;
/** First free side among left, right, bottom, top; when all are used, below or above (right of the centre line). */
export function tagSide(use: SideUse = {}): { side: Side; off: boolean } {
  const free = (['left', 'right', 'bottom', 'top'] as const).find(s => !use[s]);
  if (free) return { side: free, off: false };
  return { side: (use.bottom ?? 0) <= (use.top ?? 0) ? 'bottom' : 'top', off: true };
}

/** Straight segments with rounded corners; the label sits on the longest segment. */
export function pathOf(pts: Pt[]): { d: string; lx: number; ly: number } {
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  const R = 10;
  for (let k = 1; k < pts.length - 1; k++) {
    const p0 = pts[k - 1]!, p1 = pts[k]!, p2 = pts[k + 1]!;
    const l1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const r = Math.min(R, l1 / 2, l2 / 2);
    const a1 = [p1[0] - (p1[0] - p0[0]) / (l1 || 1) * r, p1[1] - (p1[1] - p0[1]) / (l1 || 1) * r];
    const a2 = [p1[0] + (p2[0] - p1[0]) / (l2 || 1) * r, p1[1] + (p2[1] - p1[1]) / (l2 || 1) * r];
    d += ` L${a1[0]},${a1[1]} Q${p1[0]},${p1[1]} ${a2[0]},${a2[1]}`;
  }
  const z = pts[pts.length - 1]!;
  d += ` L${z[0]},${z[1]}`;
  let bi = 1, bl = -1;
  for (let k = 1; k < pts.length; k++) {
    const l = Math.abs(pts[k]![0] - pts[k - 1]![0]) + Math.abs(pts[k]![1] - pts[k - 1]![1]);
    if (l > bl) { bl = l; bi = k; }
  }
  return { d, lx: (pts[bi]![0] + pts[bi - 1]![0]) / 2, ly: (pts[bi]![1] + pts[bi - 1]![1]) / 2 };
}

export type EdgeGeo = { id: string; source: string; target: string; index: number; name: string; d: string; lx: number; ly: number };
export type PageGeometry = {
  edges: EdgeGeo[];
  /** Exits shown as tags on the source node instead of a drawn line. */
  tags: Map<string, { index: number; name: string; to: string }[]>;
  /** Where each node's tag/portal stack goes. */
  sides: Map<string, { side: Side; off: boolean }>;
};

/** Lays out every in-page exit of `nodes` (the nodes of one page). */
export function pageGeometry(nodes: RNode[], longTags: boolean): PageGeometry {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const boxes = nodes.map(n => ({ id: n.id, ...boxOf(n) }));
  const taken: [Pt, Pt][] = [];
  const used = new Map<string, SideUse>();
  const mark = (id: string, side: Side) => {
    const u = used.get(id) ?? {};
    u[side] = (u[side] ?? 0) + 1;
    used.set(id, u);
  };
  const todo: [RNode, RNode, number][] = [];
  const tags = new Map<string, { index: number; name: string; to: string }[]>();
  for (const n of nodes) n.exits.forEach((e, i) => {
    const t = byId.get(e.to);
    if (!t || t === n) return;
    if (isLong(n, t, longTags)) {
      const list = tags.get(n.id) ?? [];
      list.push({ index: i, name: e.name, to: e.to });
      tags.set(n.id, list);
    } else todo.push([n, t, i]);
  });
  const dist = ([a, b]: [RNode, RNode, number]) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  todo.sort((x, y) => dist(x) - dist(y)); // short lines first
  const routed = new Map<string, Routed>();
  for (const [n, t, i] of todo) {
    const sp = (i - (n.exits.length - 1) / 2) * 18;
    routed.set(n.id + '#' + i, route(n, t, sp, boxes.filter(o => o.id !== n.id && o.id !== t.id), taken));
  }
  // A line running close beside a node also marks that side as used, so tags avoid it.
  for (const [u, w] of taken) {
    const v = Math.abs(u[0] - w[0]) < 0.5;
    for (const o of boxes) {
      if (v) {
        const x = u[0], y1 = Math.min(u[1], w[1]), y2 = Math.max(u[1], w[1]);
        if (y2 < o.t || y1 > o.b) continue;
        if (x < o.l && x > o.l - 70) mark(o.id, 'left');
        if (x > o.r && x < o.r + 70) mark(o.id, 'right');
      } else {
        const y = u[1], x1 = Math.min(u[0], w[0]), x2 = Math.max(u[0], w[0]);
        if (x2 < o.l || x1 > o.r) continue;
        if (y < o.t && y > o.t - 40) mark(o.id, 'top');
        if (y > o.b && y < o.b + 40) mark(o.id, 'bottom');
      }
    }
  }
  const edges: EdgeGeo[] = [];
  for (const n of nodes) {
    n.exits.forEach((e, i) => {
      const t = byId.get(e.to);
      if (!t || (t !== n && isLong(n, t, longTags))) return;
      let g: { d: string; lx: number; ly: number };
      if (t === n) {
        const x = n.x + NW, y = n.y + NH / 2;
        g = pathOf([[x, y - 12], [x + 40, y - 12], [x + 40, y + 12], [x, y + 12]]);
        mark(n.id, 'right');
      } else {
        const k = routed.get(n.id + '#' + i)!;
        g = pathOf(k.pts);
        mark(n.id, k.s);
        mark(t.id, k.t);
      }
      edges.push({ id: `${n.id}#${i}`, source: n.id, target: e.to, index: i, name: e.name, ...g });
    });
  }
  const sides = new Map<string, { side: Side; off: boolean }>();
  for (const n of nodes) sides.set(n.id, tagSide(used.get(n.id)));
  return { edges, tags, sides };
}
