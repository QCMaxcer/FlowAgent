import type { Link, State } from '@flowagent/core';
import type { createOrcaAdapter, OrcaErrorCode, OrcaItem, OrcaResult } from '@flowagent/orca-adapter';
import type { Pack } from './messages.js';

export type Adapter = ReturnType<typeof createOrcaAdapter>;
export type ItemResult = { ref: Link['ref'] } & OrcaResult<OrcaItem>;
export type LookupBudget = { expired: boolean; deadline: Promise<undefined> };

export async function readOrcaItems(adapter: Adapter, states: State[], budget?: LookupBudget) {
  const linkedRefs = (state: State) => state.links.filter(l => l.type === 'orca-item').map(l => l.ref);
  // Bound the number of simultaneous processes even when listing many runs.
  const refs = [...new Set(states.flatMap(linkedRefs))];
  const results = new Map<Link['ref'], ItemResult>();
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(refs.length, 8) }, async () => {
    while (!budget?.expired && index < refs.length) {
      const ref = refs[index++]!;
      const lookup = adapter.showItem(ref);
      const item = budget ? await Promise.race([lookup, budget.deadline]) : await lookup;
      if (item !== undefined) results.set(ref, { ref, ...item });
    }
  }));
  return (state: State): ItemResult[] => linkedRefs(state).flatMap(ref => {
    const item = results.get(ref);
    return item === undefined ? [] : [item];
  });
}

export function describeItems(pack: Pack, items: ItemResult[], indent = ''): string[] {
  return items.flatMap(item => item.ok
    ? [indent + pack.labels.orcaItem + ' #' + item.result.number + ': ' + item.result.title + ' · ' + item.result.status]
    : []);
}

export function describeOrcaErrors(pack: Pack, items: ItemResult[]): string[] {
  const codes = new Set(items.flatMap(item => item.ok ? [] : [item.error.code]));
  return codes.size ? [pack.labels.orcaDetailsSkipped + ': ' + [...codes].map(c => pack.orcaErrors[c]).join(' · ')] : [];
}

type BotWarning = { code: 'orca_bot_missing'; role: string; bot: string };

export async function checkOrcaBots(adapter: Adapter, bindings: { role: string; bot: string }[]) {
  if (bindings.length === 0) return undefined;
  const roster = await adapter.listBots();
  if (!roster.ok) return roster;
  const names = new Set(roster.result.map(b => b.name.toLowerCase()));
  const warnings = bindings.flatMap((binding): BotWarning[] =>
    names.has(binding.bot.toLowerCase()) ? [] : [{ code: 'orca_bot_missing', ...binding }]);
  return { ok: true, result: warnings } as const;
}

export function describeBotCheck(pack: Pack, check: Awaited<ReturnType<typeof checkOrcaBots>>): string[] {
  if (!check) return [];
  if (!check.ok) return [skipped(pack, check.error.code)];
  return check.result.map(w => pack.labels.warnings + ': ' + pack.labels.orcaBotMissing + ': ' + w.role + ' · ' + w.bot);
}

function skipped(pack: Pack, code: OrcaErrorCode): string {
  return pack.labels.orcaBindingSkipped + ': ' + pack.orcaErrors[code];
}
