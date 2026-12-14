import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { assertId, checkFlow, FlowError, parseFlow } from '@flowagent/core';
import type { Conditions, Flow, References, Roles, Run, State, Store } from '@flowagent/core';
import { checkOrcaBots, readOrcaItems } from './orca.js';
import type { Adapter, ItemResult, LookupBudget } from './orca.js';
import { listRow, statusPositions, statusResult } from './read-model.js';
import type { Pack } from './messages.js';

export const errno = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
export function flowError(error: unknown) {
  return error instanceof FlowError ? error : new FlowError('IO_ERROR');
}

// Give optional enrichment a small response budget. Started calls keep their
// adapter timeout and populate its cache for later refreshes.
async function withBudget<T>(read: (budget: LookupBudget) => Promise<T>): Promise<T> {
  let expire!: (value: undefined) => void;
  const budget: LookupBudget = {
    expired: false,
    deadline: new Promise<undefined>(resolve => { expire = resolve; }),
  };
  const timer = setTimeout(() => { budget.expired = true; expire(undefined); }, 500);
  try { return await read(budget); }
  finally { clearTimeout(timer); }
}

function requireStructure(flow: Flow, roles: Roles, state?: State, conditions?: Conditions): void {
  const result = checkFlow(flow, roles, state, conditions);
  if (result.errors.length) throw new FlowError('CHECK_FAILED', result);
}

function runSummary(run: Run, positions: ReturnType<typeof statusPositions>, items: ItemResult[], available: boolean) {
  const row = listRow(run.state, items);
  const link = row.links.find(x => x.type === 'orca-item' &&
    (typeof x.ref === 'number' || /^\d+$/u.test(x.ref)) &&
    Number.isSafeInteger(Number(x.ref)) && Number(x.ref) > 0);
  const item = available && link && 'orca' in row ? row.orca.find(x => x.ref === link.ref) : undefined;
  const current = positions[0]!;
  return {
    id: row.runId, title: row.title ?? row.runId, presetId: row.presetId, presetName: row.presetName, status: row.status, archived: run.archived,
    positions: row.positions.map(p => p.node),
    current: {
      nodeId: current.node, title: current.title, page: current.page,
      roles: current.roles.map(({ id, name, color }) => ({ id, name: name ?? id, color: color ?? '#808080' })),
      owner: current.owner, visits: current.visits,
    },
    lastAt: run.history.at(-1)!.at,
    link: link ? { type: 'orca-item' as const, n: Number(link.ref) } : null,
    orca: item?.ok ? { title: item.result.title, status: item.result.status } : null,
  };
}

async function runIds(store: Store) {
  // Store.listRuns is intentionally fail-fast. Discover IDs here so each
  // record can still use the core's locked reader and fail independently.
  return readdir(join(store.home, 'runs'), { withFileTypes: true }).then(entries =>
    entries.filter(entry => {
      if (!entry.isDirectory()) return false;
      try { assertId(entry.name); return true; }
      catch { return false; }
    }).map(entry => entry.name).sort(), (error: unknown) => {
    if (errno(error) === 'ENOENT') return [];
    throw error;
  });
}

export function studioData(store: Store, orca: Adapter, pack: Pack) {
  async function available(budget: LookupBudget) {
    const result = await Promise.race([orca.listBots(), budget.deadline]);
    return result?.ok === true;
  }

  async function runs(library: Roles, filter: 'all' | 'active' | 'visible') {
    const result: (
      { run: Run; positions: ReturnType<typeof statusPositions> }
      | { id: string; broken: true; error: { code: FlowError['code']; message: string } }
    )[] = [];
    for (const id of await runIds(store)) {
      try {
        const run = await store.readListedRun(id);
        if (!run) continue;
        requireStructure(run.flow, library, run.state);
        if (filter !== 'all' && run.state.status !== 'active') continue;
        if (filter === 'visible' && run.archived) continue;
        result.push({ run, positions: statusPositions(run, library) });
      } catch (error) {
        const { code } = flowError(error);
        result.push({ id, broken: true, error: { code, message: pack.errors[code] } });
      }
    }
    return result;
  }

  async function readPreset(id: string, library?: Roles, includeRulesRevision = false) {
    assertId(id);
    const snapshot = await store.readPresetSnapshot(id, true, includeRulesRevision).catch((error: unknown) => {
      // The URL ID has already passed validation; an invalid stored ID is corrupt data (422).
      if (error instanceof FlowError && error.code === 'INVALID_ID') throw new FlowError('INVALID_DATA');
      throw error;
    });
    requireStructure(snapshot.preset.flow, library ?? await store.readRoles(), undefined, await store.readConditions());
    return snapshot;
  }

  const usage = (ref?: References) => ({ presets: ref?.presets.length ?? 0, runs: ref?.runs.length ?? 0 });
  return {
    async check(value: unknown, runId?: string) {
      const flow = parseFlow(value);
      const [roles, conditions, run] = await Promise.all([
        store.readRoles(), store.readConditions(), runId === undefined ? undefined : store.readRun(runId),
      ]);
      return checkFlow(flow, roles, run?.state, conditions);
    },
    bots: () => withBudget(async budget => {
      const result = await Promise.race([orca.listBots(), budget.deadline]);
      return result?.ok ? { available: true, bots: result.result.map(bot => bot.name) } : { available: false, bots: [] };
    }),
    async conditions() {
      const { library, etag } = await store.readConditionsSnapshot();
      const refs = await store.readReferences('conditions', undefined, true);
      return { etag, rows: Object.entries(library.conditions).map(([id, condition]) => ({
        id, ...condition, usage: usage(refs.get(id)),
      })) };
    },
    available: () => withBudget(available),
    async runs(all: boolean) {
      const results = await runs(await store.readRoles(), all ? 'all' : 'visible');
      const states = results.flatMap(row => 'run' in row ? [row.run.state] : []);
      const itemsFor = await withBudget(async budget => {
        if (!states.some(s => s.links.some(link => link.type === 'orca-item')) || !await available(budget)) return undefined;
        return readOrcaItems(orca, states, budget);
      });
      return results.map(row => 'run' in row
        ? runSummary(row.run, row.positions, itemsFor?.(row.run.state) ?? [], itemsFor !== undefined)
        : row);
    },
    async run(id: string) {
      const { run, presetRules } = await store.readRunWithRules(id);
      const library = await store.readRoles();
      const conditions = await store.readConditions();
      requireStructure(run.flow, library, run.state, conditions);
      const positions = statusPositions(run, library, conditions);
      // Here the nested status must remain identical to the CLI, including Orca diagnostics.
      const [itemsFor, hasOrca] = await Promise.all([
        readOrcaItems(orca, [run.state]),
        run.state.links.some(link => link.type === 'orca-item') ? withBudget(available) : false,
      ]);
      const items = itemsFor(run.state);
      const status = statusResult(run, positions, items, presetRules);
      return {
        run: runSummary(run, positions, items, hasOrca),
        flow: run.flow, layout: run.layout, history: run.history, status,
      };
    },
    async presets() {
      const library = await store.readRoles();
      const rows = [];
      for (const id of await store.listPresetIds()) {
        try {
          const { preset: { flow: { name, pages, entries, nodes }, layout } } = await readPreset(id, library);
          rows.push({ id, name, pages, entries, nodeCount: Object.keys(nodes).length,
            ...(layout === null ? { layout: null } : {}) });
        } catch (error) {
          const { code } = flowError(error);
          rows.push({ id, broken: true as const, error: { code, message: pack.errors[code] } });
        }
      }
      return rows;
    },
    preset: (id: string) => readPreset(id, undefined, true),
    async roles() {
      const { library, etag } = await store.readRolesSnapshot();
      const roles = Object.entries(library.roles);
      const bindings = roles.flatMap(([role, { binding }]) =>
        binding.type === 'orca-bot' ? [{ role, bot: binding.bot }] : []);
      const [active, refs, bots] = await Promise.all([
        runs(library, 'active'),
        store.readReferences('roles', undefined, true),
        withBudget(budget => Promise.race([checkOrcaBots(orca, bindings), budget.deadline])),
      ]);
      const activeByRole = new Map<string, Set<string>>();
      for (const row of active) {
        if (!('run' in row)) continue;
        for (const { roles } of row.positions) {
          for (const { id } of roles) {
            const ids = activeByRole.get(id) ?? new Set<string>();
            ids.add(row.run.state.runId);
            activeByRole.set(id, ids);
          }
        }
      }
      const missing = new Set(bots?.ok ? bots.result.map(result => result.role) : []);
      return { etag, rows: roles.map(([id, role]) => ({
        id, ...role, usage: usage(refs.get(id)),
        check: role.binding.type === 'orca-bot' && bots?.ok ? (missing.has(id) ? 'missing' : 'ok') : 'na',
        activeRuns: [...(activeByRole.get(id) ?? [])],
      })) };
    },
  };
}
