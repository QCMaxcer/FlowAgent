/** Wire shapes of the read-only `fa studio` API. */
import type { Binding, Flow, FlowNode, HistoryEntry as CoreHistoryEntry, Layout, RoutingRule } from '@flowagent/core';

export type { Binding, Flow, FlowNode, Layout, RoutingRule };
/** Stage 4a adds `activeConditions` to a step taken while a condition rule was active. */
export type HistoryEntry = CoreHistoryEntry & { activeConditions?: string[] };

export type Meta = { version: string; locale: string; orca: { available: boolean } };
export type Status = 'active' | 'done' | 'cancelled';
export type CurrentRole = { id: string; name?: string; color?: string };
export type Run = {
  id: string;
  broken?: false;
  title?: string;
  presetId: string;
  presetName: string;
  status: Status;
  /** Hidden from the lists; ending a run sets it too. */
  archived: boolean;
  positions: string[];
  current: {
    nodeId: string; title: string; page: { id: string; name: string };
    roles: CurrentRole[]; owner: boolean; visits: number;
  };
  lastAt: string;
  link: { type: string; n: number } | null;
  orca: { title: string; status: string } | null;
};
/** A record the server could not read. */
export type Broken = { id: string; broken: true; error: { code: string; message: string } };
export type BrokenRun = Broken;
export type RunItem = Run | BrokenRun;
/** `status.state.version` is what run writes send as expectedVersion. */
export type RunDetail = { run: RunItem; flow: Flow; layout: Layout; history: HistoryEntry[]; status?: { state: { version: number } } };
export type PresetSummary = { id: string; name: string; broken?: false };
export type PresetItem = PresetSummary | Broken;
/** `layout` is null when the preset has no usable layout file. */
export type PresetDetail = { flow: Flow; layout: Layout | null; rulesRevision?: string };
export type PresetRules = { version: number; text: string };
export type Usage = { presets: number; runs: number };
export type RoleInfo = {
  id: string; name: string; color: string; binding: Binding;
  check: 'ok' | 'missing' | 'na'; activeRuns: string[]; usage?: Usage;
};
export type Condition = { id: string; name: string; type: 'bool'; value: boolean; usage: Usage };
export type Bots = { available: boolean; bots: string[] };

/** A condition rule on a node (added by stage 4a). */
export type Rule = { cond: string; note: string };
export type DNode = FlowNode & { rules?: Rule[] };
export type DFlow = Omit<Flow, 'nodes'> & { nodes: Record<string, DNode> };
export type CheckIssue = { code: string; message: string; nodeId?: string };
export type CheckResult = { errors: CheckIssue[]; warnings: CheckIssue[] };
