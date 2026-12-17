import { emptyConditions, FlowError, own, schemaVersion } from './model.js';
import type { Binding, Condition, Conditions, Flow, FlowNode, HistoryEntry, Layout, Link, PresetRules, Role, Roles, RoutingRule, RunMeta, State } from './model.js';

export type IssueCode =
  | 'missing_target' | 'empty_entries' | 'missing_entry' | 'duplicate_exit' | 'duplicate_target'
  | 'no_exits' | 'missing_page' | 'missing_position' | 'unsupported_kind'
  | 'unreachable' | 'missing_role' | 'unbound_role' | 'duplicate_condition' | 'missing_condition' | 'empty_rule_note';
export type Issue = { code: IssueCode; node?: string; page?: string; role?: string; cond?: string; exit?: string; target?: string; kind?: string };
export type Check = { errors: Issue[]; warnings: Issue[] };

const pathId = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const graphId = /^[\p{L}\p{N}_-]{1,64}$/u;
export function assertId(value: string): void {
  if (typeof value !== 'string' || !pathId.test(value)) throw new FlowError('INVALID_ID', { id: value });
}
const isPathId = (value: unknown): value is string => typeof value === 'string' && pathId.test(value);
export function isGraphId(value: unknown): value is string {
  return typeof value === 'string' && graphId.test(value);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const arrayOf = <T>(v: unknown, test: (value: unknown) => value is T): v is T[] =>
  Array.isArray(v) && v.every(test);
const recordOf = <T>(v: unknown, test: (value: unknown) => value is T): v is Record<string, T> =>
  isObj(v) && Object.values(v).every(test);
function requireData(condition: unknown, field: string): asserts condition {
  if (!condition) throw new FlowError('INVALID_DATA', { field });
}
function versioned(v: unknown): Obj {
  requireData(isObj(v) && Object.hasOwn(v, 'schemaVersion'), 'schemaVersion');
  if (v.schemaVersion !== schemaVersion) throw new FlowError('UNSUPPORTED_SCHEMA', { schemaVersion: v.schemaVersion });
  return v;
}
const optionalString = (v: unknown): v is string | undefined => v === undefined || isString(v);

const presetRulesLimit = 2000;
function rulesTooLong(text: string): boolean {
  let chars = 0;
  for (const _ of text) if (++chars > presetRulesLimit) return true;
  return false;
}
export function normalizePresetRulesText(text: unknown): string {
  if (!isString(text)) throw new FlowError('INVALID_ARGUMENT', { field: 'text' });
  if (rulesTooLong(text)) throw new FlowError('INVALID_ARGUMENT', { reason: 'preset_rules_too_long' });
  return text.trim() ? text : '';
}
export function parsePresetRules(value: unknown): PresetRules {
  const { version, text } = versioned(value);
  requireData(isInt(version) && version > 0, 'rules.version');
  requireData(isString(text) && !rulesTooLong(text), 'rules.text');
  return { schemaVersion, version, text };
}

export function parseFlow(value: unknown): Flow {
  const v = versioned(value);
  requireData(isString(v.id), 'id');
  assertId(v.id);
  requireData(isString(v.name), 'name');
  requireData(optionalString(v.description), 'description');
  requireData(Array.isArray(v.pages), 'pages');
  const pages = v.pages.map((p: unknown) => {
    requireData(isObj(p) && isGraphId(p.id) && isString(p.name), 'pages');
    return { id: p.id, name: p.name };
  });
  requireData(arrayOf(v.entries, isGraphId), 'entries');
  requireData(isObj(v.nodes), 'nodes');
  const nodes = Object.fromEntries(Object.entries(v.nodes).map(([id, n]): [string, FlowNode] => {
    const field = 'nodes.' + id;
    requireData(isGraphId(id) && isObj(n), field);
    const { title, page, roles, owner, description, kind, exits } = n;
    requireData(isString(title) && isGraphId(page) && arrayOf(roles, isString) &&
      typeof owner === 'boolean' && isString(description) && Array.isArray(exits), field);
    requireData(kind === 'normal' || kind === 'end' || kind === 'split' || kind === 'join', field + '.kind');
    roles.forEach(assertId);
    const parsedExits = exits.map((e: unknown) => {
      requireData(isObj(e) && isString(e.name) && isGraphId(e.to), field + '.exits');
      const name = e.name.trim();
      requireData(name.length > 0 && Array.from(name).length <= 64 && !/[\r\n\u0085\u2028\u2029]/u.test(e.name), field + '.exits.name');
      return { name, to: e.to };
    });
    let rules: FlowNode['rules'];
    if (n.rules !== undefined) {
      requireData(Array.isArray(n.rules), field + '.rules');
      rules = n.rules.map((rule: unknown) => {
        requireData(isObj(rule) && isPathId(rule.cond) && isString(rule.note), field + '.rules');
        return { cond: rule.cond, note: rule.note };
      });
    }
    return [id, { title, page, roles: [...roles], owner, description, kind, exits: parsedExits,
      ...(rules === undefined ? {} : { rules }) }];
  }));
  return { schemaVersion, id: v.id, name: v.name, description: v.description, pages, entries: [...v.entries], nodes };
}

export function parseLayout(value: unknown, flow: Flow): Layout {
  const v = versioned(value);
  requireData(isObj(v.positions), 'positions');
  const positions = Object.fromEntries(Object.entries(v.positions).flatMap(([id, p]) => {
    if (!own(flow.nodes, id)) return [];
    requireData(isObj(p) && isFiniteNumber(p.x) && isFiniteNumber(p.y), 'positions.' + id);
    return [[id, { x: p.x, y: p.y }]];
  }));
  return { schemaVersion, positions };
}

function parseBinding(v: unknown): Binding {
  requireData(isObj(v), 'binding');
  if (v.type === 'human' || v.type === 'none') return { type: v.type };
  if (v.type === 'orca-bot' && isString(v.bot) && v.bot.trim()) return { type: v.type, bot: v.bot };
  if (v.type === 'routing') {
    requireData(optionalString(v.text), 'binding.text');
    const text = v.text ?? '';
    let rules: RoutingRule[] | undefined;
    if (v.rules !== undefined) {
      requireData(Array.isArray(v.rules), 'binding.rules');
      const parsed = v.rules.map((rule: unknown): RoutingRule => {
        requireData(isObj(rule) && isString(rule.when) && isString(rule.target) && optionalString(rule.note), 'binding.rules');
        const when = rule.when.trim();
        const target = rule.target.trim();
        requireData(when.length > 0 && target.length > 0, 'binding.rules');
        const note = rule.note?.trim();
        return note ? { when, target, note } : { when, target };
      });
      if (parsed.length > 0) rules = parsed;
    }
    requireData(text.trim().length > 0 || (rules?.length ?? 0) > 0, 'binding');
    return rules ? { type: 'routing', text, rules } : { type: 'routing', text };
  }
  throw new FlowError('INVALID_DATA', { field: 'binding' });
}
export function parseRoles(value: unknown): Roles {
  const v = versioned(value);
  requireData(isObj(v.roles), 'roles');
  const roles = Object.fromEntries(Object.entries(v.roles).map(([id, r]): [string, Role] => {
    assertId(id);
    requireData(isObj(r) && isString(r.name) && isString(r.color), 'roles.' + id);
    return [id, { name: r.name, color: r.color, binding: parseBinding(r.binding) }];
  }));
  return { schemaVersion, roles };
}

export function parseConditions(value: unknown): Conditions {
  const v = versioned(value);
  requireData(isObj(v.conditions), 'conditions');
  const conditions = Object.fromEntries(Object.entries(v.conditions).map(([id, c]): [string, Condition] => {
    assertId(id);
    requireData(isObj(c) && isString(c.name) && c.type === 'bool' && typeof c.value === 'boolean', 'conditions.' + id);
    return [id, { name: c.name, type: c.type, value: c.value }];
  }));
  return { schemaVersion, conditions };
}

function isLink(v: unknown): v is Link {
  return isObj(v) && isString(v.type) && v.type.length > 0 &&
    (typeof v.ref === 'number' ? isInt(v.ref) : isString(v.ref) && v.ref.length > 0);
}
export function parseRunMeta(value: unknown): RunMeta {
  const { archived, archivedAt, title } = versioned(value);
  requireData(title === undefined || (isString(title) && title.length > 0), 'meta.title');
  requireData(typeof archived === 'boolean', 'meta.archived');
  requireData(archivedAt === undefined || (isString(archivedAt) &&
    /^\d{4}-\d{2}-\d{2}T/u.test(archivedAt) && Number.isFinite(Date.parse(archivedAt))), 'meta.archivedAt');
  return { schemaVersion, archived, ...(archivedAt === undefined ? {} : { archivedAt }),
    ...(title === undefined ? {} : { title }) };
}

export function parseState(value: unknown): State {
  const v = versioned(value);
  requireData(isString(v.runId) && isString(v.presetId) && isString(v.presetName) &&
    optionalString(v.title) && isString(v.createdAt) && Number.isFinite(Date.parse(v.createdAt)), 'state');
  assertId(v.runId);
  assertId(v.presetId);
  requireData(v.status === 'active' || v.status === 'done' || v.status === 'cancelled', 'status');
  requireData(isInt(v.version) && v.version > 0, 'version');
  requireData(Array.isArray(v.positions) && v.positions.length > 0, 'positions');
  const positions = v.positions.map((p: unknown) => {
    requireData(isObj(p) && isGraphId(p.id) && isGraphId(p.node), 'positions');
    return { id: p.id, node: p.node };
  });
  requireData(new Set(positions.map(p => p.id)).size === positions.length, 'positions.id');
  requireData(recordOf(v.visits, isInt) && Object.keys(v.visits).every(isGraphId), 'visits');
  requireData(arrayOf(v.links, isLink), 'links');
  return {
    schemaVersion, runId: v.runId, title: v.title, presetId: v.presetId, presetName: v.presetName,
    createdAt: v.createdAt, status: v.status, positions, visits: v.visits,
    links: v.links.map(({ type, ref }) => ({ type, ref })), version: v.version,
  };
}

export function parseHistoryEntry(v: unknown): HistoryEntry {
  requireData(isObj(v) && isInt(v.seq) && v.seq > 0 && isString(v.at) &&
    Number.isFinite(Date.parse(v.at)), 'history');
  const { kind, seq, at, from, to, fromTitle, toTitle, exit, reason, actor, undoes, added, removed, moves, activeConditions } = v;
  requireData(kind === 'init' || kind === 'next' || kind === 'jump' || kind === 'undo' ||
    kind === 'edit' || kind === 'close', 'history.kind');
  requireData((from === undefined || isGraphId(from)) && (to === undefined || isGraphId(to)) &&
    optionalString(fromTitle) && optionalString(toTitle) && optionalString(exit) &&
    optionalString(reason) && optionalString(actor) && (undoes === undefined || isInt(undoes)) &&
    (added === undefined || arrayOf(added, isGraphId)) &&
    (removed === undefined || arrayOf(removed, isGraphId)), 'history');
  requireData(from === undefined || isString(fromTitle), 'history.fromTitle');
  requireData(to === undefined || isString(toTitle), 'history.toTitle');
  if (kind === 'init') requireData(to !== undefined, 'history.init');
  if (kind === 'next' || kind === 'jump' || kind === 'undo') {
    requireData(from !== undefined && to !== undefined, 'history.' + kind);
  }
  if (kind === 'next') requireData(isString(exit) && exit.length > 0, 'history.exit');
  if (kind === 'jump') requireData(isString(reason) && reason.trim().length > 0, 'history.reason');
  if (kind === 'undo') requireData(undoes !== undefined && undoes > 0 && undoes < seq, 'history.undoes');
  if (kind === 'edit') requireData(added !== undefined && removed !== undefined, 'history.edit');
  const parsed: HistoryEntry = { kind, seq, at, from, to, fromTitle, toTitle, exit, reason, actor, undoes, added, removed };
  if (activeConditions !== undefined) {
    requireData(kind === 'next' && arrayOf(activeConditions, isPathId), 'history.activeConditions');
    parsed.activeConditions = activeConditions;
  }
  if (moves !== undefined) {
    requireData(Array.isArray(moves), 'history.moves');
    parsed.moves = moves.map((m: unknown) => {
      requireData(isObj(m) && isGraphId(m.from) && isGraphId(m.to) &&
        isString(m.fromTitle) && isString(m.toTitle), 'history.moves');
      return { from: m.from, to: m.to, fromTitle: m.fromTitle, toTitle: m.toTitle };
    });
  }
  return parsed;
}

/** `runCopy`: entries only matter when a run starts, so a run's copy of the flow is not held to them. */
export function checkFlow(
  flow: Flow, roles: Roles, state?: State, conditions = emptyConditions(), runCopy = state !== undefined,
): Check {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const pages = new Set(flow.pages.map(p => p.id));
  if (!runCopy) {
    if (flow.entries.length === 0) errors.push({ code: 'empty_entries' });
    for (const node of flow.entries) {
      if (!own(flow.nodes, node)) errors.push({ code: 'missing_entry', node });
    }
  }
  const reachable = new Set<string>();
  const pending = [...flow.entries, ...(state?.positions.map(p => p.node) ?? [])];
  while (pending.length > 0) {
    const id = pending.pop()!;
    const n = own(flow.nodes, id);
    if (!n || reachable.has(id)) continue;
    reachable.add(id);
    for (const e of n.exits) pending.push(e.to);
  }
  for (const [node, n] of Object.entries(flow.nodes)) {
    if (!pages.has(n.page)) errors.push({ code: 'missing_page', node, page: n.page });
    if (n.kind === 'split' || n.kind === 'join') errors.push({ code: 'unsupported_kind', node, kind: n.kind });
    if (n.kind !== 'end' && !n.exits.length) errors.push({ code: 'no_exits', node });
    if (!reachable.has(node)) warnings.push({ code: 'unreachable', node });
    const seen = new Set<string>();
    for (const { name: exit, to: target } of n.exits) {
      if (seen.has(exit)) errors.push({ code: 'duplicate_exit', node, exit });
      seen.add(exit);
      if (!own(flow.nodes, target)) errors.push({ code: 'missing_target', node, exit, target });
    }
    const targets = n.exits.map(e => e.to);
    for (const target of new Set(targets.filter((to, i) => targets.indexOf(to) !== i))) {
      errors.push({ code: 'duplicate_target', node, target });
    }
    const seenConditions = new Set<string>();
    for (const { cond, note } of n.rules ?? []) {
      if (seenConditions.has(cond)) errors.push({ code: 'duplicate_condition', node, cond });
      seenConditions.add(cond);
      if (!own(conditions.conditions, cond)) warnings.push({ code: 'missing_condition', node, cond });
      if (!note.trim()) warnings.push({ code: 'empty_rule_note', node, cond });
    }
    for (const role of new Set(n.roles)) {
      const r = own(roles.roles, role);
      if (!r) warnings.push({ code: 'missing_role', node, role });
      else if (r.binding.type === 'none') warnings.push({ code: 'unbound_role', node, role });
    }
  }
  for (const { node } of state?.positions ?? []) {
    if (!own(flow.nodes, node)) errors.push({ code: 'missing_position', node });
  }
  return { errors, warnings };
}

export function requireValidFlow(
  flow: Flow, roles: Roles, state?: State, conditions = emptyConditions(), runCopy = state !== undefined,
): Check {
  const report = checkFlow(flow, roles, state, conditions, runCopy);
  if (report.errors.length > 0) throw new FlowError('CHECK_FAILED', report);
  return report;
}
