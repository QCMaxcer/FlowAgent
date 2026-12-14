import { activeRules, effectiveHistory, emptyConditions, FlowError, own } from '@flowagent/core';
import type { PresetRules, Roles, Run, RunRulesView, State } from '@flowagent/core';
import type { ItemResult } from './orca.js';

export function listRow(state: State, items: ItemResult[]) {
  return items.length ? { ...state, orca: items } : state;
}

export function statusPositions({ flow, state }: Run, library: Roles, conditions = emptyConditions()) {
  return state.positions.map(position => {
    const node = own(flow.nodes, position.node);
    if (!node) throw new FlowError('NOT_FOUND', { object: 'node', id: position.node });
    const page = flow.pages.find(p => p.id === node.page);
    return {
      ...position, title: node.title, page: page ?? { id: node.page, name: node.page },
      roles: node.roles.map(id => ({ id, ...own(library.roles, id) })), owner: node.owner,
      description: node.description, activeRules: activeRules(node, conditions), visits: own(state.visits, position.node) ?? 0,
      exits: node.exits.map(e => ({ ...e, targetTitle: own(flow.nodes, e.to)?.title ?? e.to })),
      atEnd: node.kind === 'end',
    };
  });
}

export function presetRulesResult(rules: PresetRules, fresh: boolean) {
  return { version: rules.version, chars: [...rules.text].length, fresh, ...(fresh ? { text: rules.text } : {}) };
}

export function statusResult(run: Run, positions: ReturnType<typeof statusPositions>, items: ItemResult[], view: RunRulesView) {
  const last = effectiveHistory(run.history).at(-1);
  const jump = last?.kind === 'jump' ? { actor: last.actor, reason: last.reason } : undefined;
  return { state: run.state, archived: run.archived, positions: positions.map(({ activeRules: _activeRules, ...p }) => p),
    activeRules: positions.flatMap(p => p.activeRules), jump, ...(items.length ? { orca: items } : {}),
    ...(view.rules && (view.rules.text || view.fresh) ? { presetRules: presetRulesResult(view.rules, view.fresh) } : {}) };
}
