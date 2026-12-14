import { describe, expect, it } from 'vitest';
import { checkFlow, parseFlow } from '../packages/core/src/index.js';
import type { Flow, Roles } from '../packages/core/src/index.js';
import { isConflict } from '../packages/studio/src/api.js';
import { prepareCheck, wordIssues } from '../packages/studio/src/check.js';
import {
  addNode, addNodeAt, autoLayout, deleteNode, emptyHistory, idProblem, libraryIdProblem, makeDraft, MAX_STEPS, newConditionId, record, remember, renameNode, toLayout,
} from '../packages/studio/src/editor.js';
import { translator } from '../packages/studio/src/i18n.js';
import { isLong, NH, NW, pageGeometry, route, tagSide } from '../packages/studio/src/route.js';
import type { RoleInfo } from '../packages/studio/src/types.js';
import { edgeGeometry, jumpGeometry, labelArea, NODE_H, NODE_W } from '../packages/studio/src/view.js';

const node = (page: string, exits: { name: string; to: string }[] = [], roles: string[] = []) => ({
  title: 'Step', page, roles, owner: false, description: '', kind: exits.length ? 'normal' as const : 'end' as const, exits,
});
const sample = (): Flow => ({
  schemaVersion: 1, id: 'sample', name: 'Sample', entries: ['a'],
  pages: [{ id: 'main', name: 'Main' }, { id: 'other', name: 'Other' }],
  nodes: {
    a: node('main', [{ name: 'go', to: 'b' }]),
    b: node('main', [{ name: 'back', to: 'a' }, { name: 'done', to: 'c' }]),
    c: node('main'),
    d: node('other'),
  },
});
const draftOf = (flow = sample()) => makeDraft(flow, null, id => ({ x: 0, y: Object.keys(flow.nodes).indexOf(id) * 200 }));

describe('draft editing', () => {
  it('renames a node everywhere it is referenced', () => {
    const d = draftOf();
    renameNode(d, 'a', 'start');
    expect(d.flow.entries).toEqual(['start']);
    expect(d.flow.nodes.b!.exits[0]!.to).toBe('start');
    expect(Object.keys(d.flow.nodes)).toEqual(['start', 'b', 'c', 'd']);
    expect(toLayout(d).positions.start).toEqual({ x: 0, y: 0 });
  });

  it('drops a deleted node from the entries and puts nothing in its place', () => {
    const d = draftOf();
    deleteNode(d, 'a');
    expect(d.flow.entries).toEqual([]);
  });

  it('puts a new node where it does not cover another one', () => {
    const d = draftOf();
    const id = addNode(d, 'main', 'New node', { x: NW / 2, y: NH / 2 });
    expect(id).toBe('n1');
    const ys = ['a', 'b', 'c'].map(k => d.pos[k]!.y);
    for (const y of ys) expect(Math.abs(d.pos[id]!.y - y)).toBeGreaterThanOrEqual(NH + 30);
  });

  it('centres the top of a dropped node on the drop point, in steps of 5', () => {
    const d = draftOf();
    const id = addNodeAt(d, 'other', 'New node', { x: 313, y: 208 });
    expect(d.pos[id]).toEqual({ x: 200, y: 210 });
    expect(d.flow.nodes[id]).toMatchObject({ page: 'other', title: 'New node', exits: [] });
  });

  it('never hands a deleted or still referenced id to a new node', () => {
    const flow = sample();
    flow.nodes.n1 = node('main');
    flow.nodes.a!.exits.push({ name: 'lost', to: 'n2' });
    const d = draftOf(flow);
    const reserved = remember(new Set<string>(), d);
    // `n1` stands for the run's current node: deleting it must still lead to choosing a new position.
    deleteNode(d, 'n1');
    expect(addNode(d, 'main', 'New node', { x: 0, y: 0 }, reserved)).toBe('n3');
    remember(reserved, d);
    deleteNode(d, 'n3');
    expect(addNodeAt(d, 'main', 'New node', { x: 0, y: 0 }, reserved)).toBe('n4');
    expect(d.flow.nodes.n1).toBeUndefined();
    // A dangling exit keeps its id free even without the record.
    expect(addNode(draftOf(flow), 'main', 'New node', { x: 0, y: 0 })).toBe('n3');
  });

  it('makes condition ids that are valid and do not repeat', () => {
    const ids = Array.from({ length: 200 }, () => newConditionId(1_700_000_000_000));
    for (const id of ids) expect(id).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/u);
    expect(new Set(ids).size).toBe(ids.length);
    expect(newConditionId(1, 0)).toBe('cond-1-000000');
  });

  it('lays out one page only', () => {
    const d = draftOf();
    d.pos.d = { x: 999, y: 999 };
    d.pos.b = { x: 700, y: 0 };
    expect(autoLayout(d, 'main')).toBe(true);
    expect(d.pos.d).toEqual({ x: 999, y: 999 });
    expect(d.pos.a!.y).toBeLessThan(d.pos.b!.y);
    expect(d.pos.b!.y).toBeLessThan(d.pos.c!.y);
  });

  it('merges quick typing in one field and keeps at most 100 steps', () => {
    const snap = { d: draftOf(), sel: null, page: 'main' };
    let h = record(emptyHistory(), snap, 'title a', 1000);
    h = record(h, snap, 'title a', 2000);
    expect(h.past).toHaveLength(1);
    h = record(h, snap, 'title a', 4000);
    h = record(h, snap, 'desc a', 4100);
    expect(h.past).toHaveLength(3);
    for (let i = 0; i < MAX_STEPS + 5; i++) h = record(h, snap, undefined, 5000 + i);
    expect(h.past).toHaveLength(MAX_STEPS);
    expect(h.future).toEqual([]);
  });

  it('lets node ids use any letters, as the server does', () => {
    expect([idProblem(' ', false), idProblem('a b', false), idProblem('a', true), idProblem('A_1', false),
      idProblem('新入口', false), idProblem('x'.repeat(65), false)])
      .toEqual(['required', 'idFormat', 'idTaken', null, null, 'idFormat']);
  });

  it('takes only lower-case ids for presets and roles', () => {
    expect(['', 'Builder', '-a', '新', 'a-1_b'].map(id => libraryIdProblem(id, false)))
      .toEqual(['required', 'idFormatLower', 'idFormatLower', 'idFormatLower', null]);
    expect(libraryIdProblem('taken', true)).toBe('idTaken');
  });
});

describe('routing', () => {
  it('turns far or long backward lines into tags', () => {
    expect(isLong({ x: 0, y: 700 }, { x: 0, y: 0 }, true)).toBe(true);
    expect(isLong({ x: 0, y: 500 }, { x: 0, y: 0 }, true)).toBe(false);
    expect(isLong({ x: 0, y: 0 }, { x: 0, y: 901 }, true)).toBe(true);
    expect(isLong({ x: 0, y: 0 }, { x: 0, y: 901 }, false)).toBe(false);
  });

  it('goes around a node standing between two others', () => {
    const blocker = { l: 0, t: 200, r: NW, b: 200 + NH };
    const { pts } = route({ x: 0, y: 0 }, { x: 0, y: 400 }, 0, [blocker], []);
    const inside = pts.slice(1).some((q, i) => {
      const p = pts[i]!;
      return Math.max(p[0], q[0]) > blocker.l && Math.min(p[0], q[0]) < blocker.r &&
        Math.max(p[1], q[1]) > blocker.t && Math.min(p[1], q[1]) < blocker.b;
    });
    expect(inside).toBe(false);
  });

  it('draws short exits, tags far ones, and keeps tags off the used sides', () => {
    const nodes = [
      { id: 'a', x: 0, y: 0, exits: [{ name: 'near', to: 'b' }, { name: 'far', to: 'c' }] },
      { id: 'b', x: 0, y: 200, exits: [] },
      { id: 'c', x: 0, y: 1200, exits: [] },
    ];
    const g = pageGeometry(nodes, true);
    expect(g.edges.map(e => e.name)).toEqual(['near']);
    expect(g.tags.get('a')).toEqual([{ index: 1, name: 'far', to: 'c' }]);
    expect(g.sides.get('a')!.side).toBe('left');
    expect(pageGeometry(nodes, false).edges).toHaveLength(2);
    expect(tagSide({ left: 1 })).toEqual({ side: 'right', off: false });
    expect(tagSide({ left: 1, right: 1, top: 1, bottom: 2 })).toEqual({ side: 'top', off: true });
  });
});

describe('a jump beside an exit', () => {
  const top = { x: 0, y: 0 }, below = { x: 0, y: 170 };
  const exitLabel = () => {
    const g = pageGeometry([{ id: 'a', ...top, exits: [{ name: '提交变更供复核', to: 'b' }] }, { id: 'b', ...below, exits: [] }], true).edges[0]!;
    return labelArea({ x: g.lx, y: g.ly }, g.name);
  };
  const hit = (p: ReturnType<typeof labelArea>, q: ReturnType<typeof labelArea>) =>
    p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;

  it('takes the next lane and slides its label clear, in either direction', () => {
    const cards = [top, below].map(p => ({ x: p.x, y: p.y, w: NODE_W, h: NODE_H }));
    for (const [from, to] of [[top, below], [below, top]] as const) {
      const plain = edgeGeometry(from, to, 0, 1, true);
      const jump = jumpGeometry(from, to, '⚡ 跳步', true, [exitLabel(), ...cards]);
      expect(jump.d).not.toBe(plain.d);
      expect(hit(labelArea({ x: jump.labelX, y: jump.labelY }, '⚡ 跳步'), exitLabel())).toBe(false);
    }
  });

  it('stays attached to both nodes on the next lane', () => {
    const onBorder = (p: { x: number; y: number }, n: { x: number; y: number }) =>
      p.x >= n.x && p.x <= n.x + NODE_W && p.y >= n.y && p.y <= n.y + NODE_H &&
      (p.x === n.x || p.x === n.x + NODE_W || p.y === n.y || p.y === n.y + NODE_H);
    const ends = (d: string) => {
      const v = d.match(/-?[\d.]+/gu)!.map(Number);
      return [{ x: v[0]!, y: v[1]! }, { x: v[6]!, y: v[7]! }] as const;
    };
    // Backward, downward, sideways, a shallow diagonal and a self jump.
    for (const [from, to] of [
      [{ x: 0, y: 180 }, { x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: 0, y: 170 }], [{ x: 0, y: 0 }, { x: 400, y: 0 }],
      [{ x: 0, y: 0 }, { x: 400, y: 300 }], [{ x: 0, y: 0 }, { x: 0, y: 500 }],
    ] as const) {
      const [start, end] = ends(jumpGeometry(from, to, '⚡ 跳步', true, []).d);
      expect(onBorder(start, from), JSON.stringify({ from, to, start })).toBe(true);
      expect(onBorder(end, to), JSON.stringify({ from, to, end })).toBe(true);
    }
    const self = { x: 0, y: 0 };
    for (const p of ends(jumpGeometry(self, self, '⚡ 跳步', true, []).d)) expect(onBorder(p, self)).toBe(true);
  });

  it('is left as it was when no exit joins the two nodes', () => {
    expect(jumpGeometry(top, below, '⚡ 跳步', false, [])).toEqual(edgeGeometry(top, below, 0, 1, true));
  });
});

describe('checking a draft', () => {
  const t = translator('zh-CN');
  const roles: Roles = { schemaVersion: 1, roles: { idle: { name: '待定', color: '#000', binding: { type: 'none' } } } };
  const known = new Map([['idle', { id: 'idle', ...roles.roles.idle!, check: 'na', activeRuns: [] } as RoleInfo]]);
  const worded = (flow: Flow) => {
    const prepared = prepareCheck(flow, t);
    const result = checkFlow(parseFlow(prepared.flow), roles);
    const wire = (issues: typeof result.errors) => issues.map(i => ({ code: i.code, message: i.code, nodeId: i.node }));
    return [...prepared.local, ...wordIssues(
      { errors: wire(result.errors), warnings: wire(result.warnings) }, flow, known, new Set(), t)].map(i => i.text);
  };

  it('reports what is not filled in yet, and still sends a flow the server can read', () => {
    const flow = sample();
    flow.nodes.a!.exits.push({ name: '', to: 'c' }, { name: 'later', to: '' });
    expect(worded(flow)).toEqual(['a 有出口没填名字', 'a 的出口「later」没选目标', 'd 从入口走不到']);
  });

  it('words server issues with names read from the draft', () => {
    const flow = sample();
    flow.nodes.a!.exits.push({ name: 'go', to: 'gone' });
    flow.nodes.c!.roles = ['idle', 'nobody'];
    flow.nodes.d!.kind = 'normal';
    flow.nodes.b!.rules = [{ cond: 'ghost', note: 'x' }];
    expect(worded(flow).sort()).toEqual([
      'a 有重名出口「go」', 'a 的出口「go」指向不存在的 gone', 'b 的条件规则用了不存在的条件',
      'c 用了不存在的岗位 nobody', 'd 从入口走不到', 'd 没有出口，也不是结束节点', '岗位 待定 未绑定',
    ].sort());
  });

  it('reports a second exit to the same node, but not two exits still without a target', () => {
    const flow = sample();
    flow.nodes.b!.exits.push({ name: 'again', to: 'c' }, { name: 'thrice', to: 'c' });
    expect(worded(flow).filter(x => x.includes('多个出口'))).toEqual(['b 有多个出口指向 c']);
    const open = sample();
    open.nodes.a!.exits.push({ name: 'x', to: '' }, { name: 'y', to: '' });
    expect(worded(open).filter(x => x.includes('多个出口'))).toEqual([]);
  });

  it('does not block on the current node being deleted, which saving asks about', () => {
    expect(wordIssues({ errors: [{ code: 'missing_position', message: 'x', nodeId: 'a' }], warnings: [] },
      sample(), known, new Set(), t)).toEqual([]);
  });

  it('treats a stale or missing revision as a conflict', () => {
    for (const code of ['CONFLICT', 'PRECONDITION_REQUIRED']) expect(isConflict({ status: 409, code, message: '' })).toBe(true);
    expect(isConflict({ status: 409, code: 'EXISTS', message: '' })).toBe(false);
  });
});
