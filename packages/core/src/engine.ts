import { activeRules, emptyConditions, FlowError, own, schemaVersion } from './model.js';
import type { Flow, HistoryEntry, Layout, Link, Position, Roles, Run, State, WriteOptions } from './model.js';
import { assertId, isGraphId, parseLayout, parseState, requireValidFlow } from './validate.js';

type TimedWrite = WriteOptions & { at: string };
type Init = TimedWrite & { runId: string; entry: string; title?: string; links?: Link[] };
export type Action =
  | { kind: 'next'; via: string; atNode?: string }
  | { kind: 'jump'; to: string; reason?: string }
  | { kind: 'undo' }
  | { kind: 'close'; cancel?: boolean; reason?: string }
  | { kind: 'edit'; flow: Flow; layout?: unknown; moves: ReadonlyMap<string, string> };

export function verifyVersion(actual: number, expected: number | undefined): void {
  if (expected !== undefined && expected !== actual) {
    throw new FlowError('VERSION_CONFLICT', { expected, actual });
  }
}

export function initialize(flow: Flow, layout: Layout, roles: Roles, input: Init, conditions = emptyConditions()): Run {
  verifyVersion(0, input.expectedVersion);
  assertId(input.runId);
  requireValidFlow(flow, roles, undefined, conditions);
  const node = own(flow.nodes, input.entry);
  if (!node || !flow.entries.includes(input.entry)) {
    throw new FlowError('INVALID_ENTRY', { entry: input.entry, entries: flow.entries });
  }
  const state = parseState({
    schemaVersion, runId: input.runId, title: input.title, presetId: flow.id, presetName: flow.name,
    createdAt: input.at, status: 'active', positions: [{ id: 'main', node: input.entry }],
    visits: { [input.entry]: 1 }, links: input.links ?? [], version: 1,
  });
  return {
    flow, layout, state, archived: false,
    history: [{ seq: 1, at: input.at, kind: 'init', to: input.entry, toTitle: node.title, actor: input.actor }],
  };
}

export function effectiveHistory(history: readonly HistoryEntry[]): HistoryEntry[] {
  const undone = new Set(history.filter(h => h.kind === 'undo').map(h => h.undoes));
  return history.filter(h => h.kind !== 'undo' && !undone.has(h.seq));
}

function selectPosition(positions: Position[], atNode?: string): Position {
  if (atNode !== undefined) {
    const matches = positions.filter(p => p.node === atNode);
    if (matches.length === 1) return matches[0]!;
    throw new FlowError('INVALID_POSITION', { node: atNode, positions });
  }
  if (positions.length === 1) return positions[0]!;
  throw new FlowError('POSITION_REQUIRED', { positions });
}

function reasonRequired(reason: string | undefined): string {
  const trimmed = reason?.trim();
  if (!trimmed) throw new FlowError('REASON_REQUIRED');
  return trimmed;
}

function nodeTitle(flow: Flow, id: string): string {
  const node = own(flow.nodes, id);
  if (!node) throw new FlowError('NOT_FOUND', { object: 'node', id });
  return node.title;
}

export function transition(run: Run, roles: Roles, action: Action, options: TimedWrite, conditions = emptyConditions()): Run {
  verifyVersion(run.state.version, options.expectedVersion);
  if (run.state.status !== 'active') throw new FlowError('RUN_INACTIVE', { status: run.state.status });
  const state: State = {
    ...run.state, positions: [...run.state.positions], visits: { ...run.state.visits },
    version: run.state.version + 1,
  };
  let { flow, layout } = run;
  const entry: HistoryEntry = { seq: state.version, at: options.at, kind: action.kind, actor: options.actor };
  const move = (p: Position, target: string, count: boolean): void => {
    state.positions = state.positions.map(other => other.id === p.id ? { ...other, node: target } : other);
    if (count) {
      // Computed properties also preserve legal IDs such as "__proto__".
      state.visits = { ...state.visits, [target]: (own(state.visits, target) ?? 0) + 1 };
    }
  };

  switch (action.kind) {
    case 'next':
    case 'jump': {
      const p = selectPosition(state.positions, action.kind === 'next' ? action.atNode : undefined);
      const from = own(flow.nodes, p.node);
      if (!from) throw new FlowError('NOT_FOUND', { object: 'node', id: p.node });
      let target: string;
      if (action.kind === 'next') {
        const e = from.exits.find(e => e.name === action.via.trim());
        if (!e) throw new FlowError('INVALID_EXIT', { via: action.via, exits: from.exits });
        target = e.to;
        entry.exit = e.name;
        const active = activeRules(from, conditions);
        if (active.length) entry.activeConditions = active.map(rule => rule.cond);
      } else {
        entry.reason = reasonRequired(action.reason);
        target = action.to;
      }
      Object.assign(entry, { from: p.node, to: target, fromTitle: from.title, toTitle: nodeTitle(flow, target) });
      move(p, target, true);
      break;
    }
    case 'undo': {
      const last = effectiveHistory(run.history).at(-1);
      if (!last || (last.kind !== 'next' && last.kind !== 'jump') || last.from === undefined || last.to === undefined) {
        throw new FlowError('UNDO_BLOCKED', { kind: last?.kind ?? 'init' });
      }
      const p = selectPosition(state.positions, last.to);
      const count = own(state.visits, last.to);
      if (!count) throw new FlowError('INVALID_DATA', { field: 'visits.' + last.to });
      if (count === 1) delete state.visits[last.to];
      else state.visits = { ...state.visits, [last.to]: count - 1 };
      move(p, last.from, false);
      Object.assign(entry, {
        from: last.to, to: last.from, fromTitle: nodeTitle(flow, last.to),
        toTitle: nodeTitle(flow, last.from), undoes: last.seq,
      });
      break;
    }
    case 'close': {
      if (action.cancel) {
        entry.reason = reasonRequired(action.reason);
      } else {
        for (const p of state.positions) {
          const node = own(flow.nodes, p.node);
          if (!node) throw new FlowError('NOT_FOUND', { object: 'node', id: p.node });
          if (node.exits.length) throw new FlowError('INVALID_ARGUMENT', { reason: 'node_has_exits', title: node.title });
        }
        entry.reason = action.reason?.trim() || undefined;
      }
      state.status = action.cancel ? 'cancelled' : 'done';
      if (state.positions.length === 1) {
        const p = state.positions[0]!;
        entry.from = p.node;
        entry.fromTitle = nodeTitle(flow, p.node);
      }
      break;
    }
    case 'edit': {
      requireValidFlow(action.flow, roles, undefined, conditions, true);
      const current = new Set(state.positions.map(p => p.node));
      for (const [from, to] of action.moves) {
        if (!isGraphId(from) || !isGraphId(to) || !current.has(from) ||
            own(action.flow.nodes, from) || !own(action.flow.nodes, to)) {
          throw new FlowError('INVALID_MOVE', { from, to });
        }
      }
      const missing = [...current].filter(id => !own(action.flow.nodes, id) && !action.moves.has(id));
      if (missing.length) throw new FlowError('MOVE_REQUIRED', { nodes: missing });
      entry.added = Object.keys(action.flow.nodes).filter(id => !own(flow.nodes, id));
      entry.removed = Object.keys(flow.nodes).filter(id => !own(action.flow.nodes, id));
      entry.moves = [];
      for (const p of state.positions) {
        const to = action.moves.get(p.node);
        if (to !== undefined) {
          entry.moves.push({ from: p.node, to, fromTitle: nodeTitle(flow, p.node), toTitle: nodeTitle(action.flow, to) });
          move(p, to, true);
        }
      }
      if (entry.moves.length === 1) Object.assign(entry, entry.moves[0]);
      if (action.layout !== undefined) layout = parseLayout(action.layout, action.flow);
      flow = action.flow;
      break;
    }
  }
  return { archived: run.archived || action.kind === 'close', state, flow, layout, history: [...run.history, entry] };
}
