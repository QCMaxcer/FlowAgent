export const schemaVersion = 1 as const;
export type Schema = { schemaVersion: typeof schemaVersion };

export type RoutingRule = { when: string; target: string; note?: string };
export type Binding =
  | { type: 'orca-bot'; bot: string }
  | { type: 'routing'; text: string; rules?: RoutingRule[] }
  | { type: 'human' }
  | { type: 'none' };
export type Role = { name: string; color: string; binding: Binding };
export type Roles = Schema & { roles: Record<string, Role> };

export type Condition = { name: string; type: 'bool'; value: boolean };
export type Conditions = Schema & { conditions: Record<string, Condition> };
export type References = { presets: string[]; runs: string[] };
export type Rule = { cond: string; note: string };
export type PresetRules = Schema & { version: number; text: string };
export type RunRulesView = { presetDeleted: boolean; rules?: PresetRules; fresh: boolean };

export type Exit = { name: string; to: string };
export type FlowNode = {
  title: string;
  page: string;
  roles: string[];
  owner: boolean;
  description: string;
  kind: 'normal' | 'end' | 'split' | 'join';
  exits: Exit[];
  rules?: Rule[];
};
export type Flow = Schema & {
  id: string;
  name: string;
  description?: string;
  pages: { id: string; name: string }[];
  entries: string[];
  nodes: Record<string, FlowNode>;
};
export type Layout = Schema & { positions: Record<string, { x: number; y: number }> };

export type Position = { id: string; node: string };
export type Link = { type: string; ref: string | number };
export type State = Schema & {
  runId: string;
  title?: string;
  presetId: string;
  presetName: string;
  createdAt: string;
  status: 'active' | 'done' | 'cancelled';
  positions: Position[];
  visits: Record<string, number>;
  links: Link[];
  version: number;
};
export type HistoryEntry = {
  seq: number;
  at: string;
  kind: 'init' | 'next' | 'jump' | 'undo' | 'edit' | 'close';
  from?: string;
  to?: string;
  fromTitle?: string;
  toTitle?: string;
  exit?: string;
  reason?: string;
  actor?: string;
  activeConditions?: string[];
  undoes?: number;
  added?: string[];
  removed?: string[];
  moves?: { from: string; to: string; fromTitle: string; toTitle: string }[];
};
/** `title`, when set by a rename, replaces the title the run was created with. */
export type RunMeta = Schema & { archived: boolean; archivedAt?: string; title?: string };
export type Run = { flow: Flow; layout: Layout; state: State; history: HistoryEntry[]; archived: boolean };
export type WriteOptions = { actor?: string; expectedVersion?: number };

export const exitCodes = {
  INVALID_ARGUMENT: 1, INVALID_ID: 1, INVALID_DATA: 1, INVALID_JSON: 1,
  UNSUPPORTED_SCHEMA: 1, CHECK_FAILED: 1, INVALID_ENTRY: 1, REASON_REQUIRED: 1,
  INVALID_MOVE: 1, IO_ERROR: 1,
  DELETE_CONFIRMATION_REQUIRED: 1, PRESET_RECOVERY_REQUIRED: 1,
  INVALID_EXIT: 2, RUN_INACTIVE: 2, POSITION_REQUIRED: 2, INVALID_POSITION: 2,
  UNDO_BLOCKED: 2, MOVE_REQUIRED: 2, UNARCHIVE_INACTIVE: 2,
  VERSION_CONFLICT: 3, REVISION_CONFLICT: 3, LOCK_TIMEOUT: 3, EXISTS: 2,
  NOT_FOUND: 4,
} as const;
export type ErrorCode = keyof typeof exitCodes;
export class FlowError extends Error {
  constructor(readonly code: ErrorCode, readonly data: Record<string, unknown> = {}) {
    super(code);
  }
}

export function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}
export function emptyRoles(): Roles {
  return { schemaVersion, roles: {} };
}
export function emptyConditions(): Conditions {
  return { schemaVersion, conditions: {} };
}
export function activeRules(node: FlowNode, library: Conditions) {
  return (node.rules ?? []).flatMap(rule => {
    const condition = own(library.conditions, rule.cond);
    return condition?.value ? [{ ...rule, name: condition.name }] : [];
  });
}
export function emptyLayout(): Layout {
  return { schemaVersion, positions: {} };
}
