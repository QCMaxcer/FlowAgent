import { fileURLToPath } from 'node:url';
import { FlowError, own, parseFlow, parseLayout, parseRoles, readJson, readText } from '@flowagent/core';
import type { Role, Store } from '@flowagent/core';

const ids = ['linear', 'solo-agent', 'team-review'] as const;
const examples = new URL('../../../examples/', import.meta.url);
const asset = (path: string) => fileURLToPath(new URL(path, examples));

type ImportResult = {
  importedPresets: string[];
  skippedPresets: string[];
  importedRoles: string[];
  skippedRoles: string[];
};

export async function importExamples(store: Store, requested?: unknown): Promise<ImportResult> {
  const selected = new Set<(typeof ids)[number]>();
  if (requested === undefined) {
    for (const id of ids) selected.add(id);
  } else {
    if (!Array.isArray(requested) || !requested.length) {
      throw new FlowError('INVALID_ARGUMENT', { field: 'presets', reason: 'example_selection' });
    }
    for (const value of requested as unknown[]) {
      const id = ids.find(id => id === value);
      if (id === undefined) throw new FlowError('INVALID_ARGUMENT', {
        field: 'presets', reason: 'example_selection', ...(typeof value === 'string' ? { id: value } : {}),
      });
      selected.add(id);
    }
  }

  const presets = await Promise.all([...selected].map(async id => {
    const base = 'presets/' + id;
    const flow = parseFlow(await readJson(asset(base + '.json')));
    if (flow.id !== id) throw new FlowError('INVALID_DATA', { field: 'id', id, actual: flow.id });
    const layout = parseLayout(await readJson(asset(base + '.layout.json')), flow);
    const rules = id === 'linear' ? undefined : await readText(asset(base + '.rules.md'));
    return { flow, layout, rules };
  }));
  const roles = [...new Set(presets.flatMap(({ flow }) => Object.values(flow.nodes).flatMap(node => node.roles)))].sort();
  const library = roles.length ? parseRoles(await readJson(asset('roles.json'))).roles : {};
  const definitions = roles.map(id => {
    const role = own(library, id);
    if (!role) throw new FlowError('INVALID_DATA', { field: 'examples.roles', id });
    return { id, role };
  });

  const result: ImportResult = { importedPresets: [], skippedPresets: [], importedRoles: [], skippedRoles: [] };
  for (const { id, role } of definitions) {
    (await addRole(store, id, role) ? result.importedRoles : result.skippedRoles).push(id);
  }
  for (const { flow, layout, rules } of presets) {
    try {
      await store.importPreset(flow, layout, rules);
      result.importedPresets.push(flow.id);
    } catch (error) {
      if (!(error instanceof FlowError) || error.code !== 'EXISTS') throw error;
      result.skippedPresets.push(flow.id);
    }
  }
  return result;
}

async function addRole(store: Store, id: string, role: Role): Promise<boolean> {
  for (;;) {
    const { library, etag } = await store.readRolesSnapshot();
    if (own(library.roles, id)) return false;
    try {
      await store.setRole(id, role, etag);
      return true;
    } catch (error) {
      if (!(error instanceof FlowError) || error.code !== 'REVISION_CONFLICT') throw error;
    }
  }
}
