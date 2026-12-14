/** The structure check of a draft: what is sent to POST /api/check, and how its answer is worded. */
import type { Translate } from './i18n.js';
import type { CheckIssue, CheckResult, DFlow, RoleInfo } from './types.js';

export type Issue = { level: 'err' | 'warn'; text: string; node?: string };

/** Stand-ins for what the user has not filled in yet; the server cannot read a flow without them. */
const NO_TARGET = '__no_target__';
const NO_NAME = '⁣';

/**
 * The flow to send for checking. An exit without a name or a target is reported here, because the
 * server rejects such a flow outright instead of checking it.
 */
export function prepareCheck(flow: DFlow, t: Translate): { flow: DFlow; local: Issue[] } {
  const local: Issue[] = [];
  const nodes = Object.fromEntries(Object.entries(flow.nodes).map(([id, node]) => [id, {
    ...node,
    exits: node.exits.map((e, i) => {
      if (!e.name.trim()) local.push({ level: 'err', node: id, text: t('chkEmptyExit', { node: id }) });
      if (!e.to) local.push({ level: 'err', node: id, text: t('chkNoTarget', { node: id, exit: e.name.trim() || '—' }) });
      // Each placeholder differs, so two unfinished exits are not reported as one target twice.
      return { name: e.name.trim() ? e.name : NO_NAME + i, to: e.to || NO_TARGET + i };
    }),
  }]));
  return { flow: { ...flow, nodes }, local };
}

/**
 * Words the server's issues with the Studio's own copy, in the chosen language. The server only says
 * which node, so names and ids are read back from the draft in the order the check walks it.
 */
export function wordIssues(
  result: CheckResult, flow: DFlow, roles: ReadonlyMap<string, RoleInfo>, conds: ReadonlySet<string>, t: Translate,
): Issue[] {
  const queues = new Map<string, string[]>();
  function next(key: string, make: () => string[]): string | undefined {
    let queue = queues.get(key);
    if (!queue) queues.set(key, queue = make());
    return queue.shift();
  }
  const out: Issue[] = [];
  const unbound = new Set<string>();
  function word(issue: CheckIssue, level: 'err' | 'warn') {
    // A deleted current node is not a mistake in the flow: saving asks where to move instead.
    if (issue.code === 'missing_position') return;
    const id = issue.nodeId;
    const node = id === undefined ? undefined : flow.nodes[id];
    const push = (text: string) => { out.push({ level, text, ...(id === undefined ? {} : { node: id }) }); };
    const key = issue.code + ' ' + id;
    switch (issue.code) {
      case 'empty_entries': return push(t('chkNoEntry'));
      case 'missing_entry': return push(t('chkBadEntry', { id: id ?? '' }));
      case 'no_exits': return push(t('chkNoExit', { node: id ?? '' }));
      case 'unreachable': return push(t('chkUnreach', { node: id ?? '' }));
      case 'missing_condition': {
        if (next(key, () => (node?.rules ?? []).map(r => r.cond).filter(c => !conds.has(c))) === undefined) return;
        return push(t('chkCondMissing', { node: id ?? '' }));
      }
      case 'missing_target': {
        const exit = next(key, () => (node?.exits ?? []).filter(e => !e.to || !flow.nodes[e.to]).map(e => JSON.stringify(e)));
        const e = exit === undefined ? undefined : JSON.parse(exit) as { name: string; to: string };
        // An empty target is already reported by prepareCheck.
        if (e?.to) push(t('chkBadTarget', { node: id ?? '', exit: e.name.trim() || '—', to: e.to }));
        return;
      }
      case 'duplicate_exit': {
        const name = next(key, () => (node?.exits ?? []).map(e => e.name.trim()).filter((n, i, all) => all.indexOf(n) !== i));
        // Two unnamed exits are reported as unnamed, not as duplicates.
        if (name) push(t('chkDupExit', { node: id ?? '', exit: name }));
        return;
      }
      case 'duplicate_target': {
        const to = next(key, () => {
          const all = (node?.exits ?? []).map(e => e.to);
          return [...new Set(all.filter((x, i) => x && all.indexOf(x) !== i))];
        });
        if (to !== undefined) push(t('chkDupTarget', { node: id ?? '', to }));
        return;
      }
      case 'missing_role': {
        const role = next(key, () => [...new Set(node?.roles)].filter(r => !roles.has(r)));
        return push(t('chkRoleMissing', { node: id ?? '', id: role ?? '' }));
      }
      case 'unbound_role': {
        const role = next(key, () => [...new Set(node?.roles)].filter(r => roles.get(r)?.binding.type === 'none'));
        if (role === undefined || unbound.has(role)) return;
        unbound.add(role);
        out.push({ level, text: t('chkRoleUnbound', { name: roles.get(role)!.name }) });
        return;
      }
      default: return push(issue.message);
    }
  }
  result.errors.forEach(i => word(i, 'err'));
  result.warnings.forEach(i => word(i, 'warn'));
  return out;
}
