#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  assertId, checkFlow, exitCodes, FlowError, isGraphId, own,
  parseFlow, readJson, readText, Store,
} from '@flowagent/core';
import type { Action, Binding, Check, Flow, Issue, Link, Role, State, WriteOptions } from '@flowagent/core';
import { createOrcaAdapter } from '@flowagent/orca-adapter';
import { importExamples } from './examples.js';
import { errorMessage, packs } from './messages.js';
import type { Language, Pack } from './messages.js';
import { checkOrcaBots, describeBotCheck, describeItems, describeOrcaErrors, readOrcaItems } from './orca.js';
import { listRow, presetRulesResult, statusPositions, statusResult } from './read-model.js';
import { createStudioServer, listenStudio, openStudioBrowser } from './studio.js';

const argv = process.argv.slice(2);
const string = { type: 'string' } as const;
const boolean = { type: 'boolean' } as const;
const repeat = { type: 'string', multiple: true } as const;
const options = {
  lang: string, json: boolean, help: { ...boolean, short: 'h' }, 'no-orca': boolean,
  preset: string, entry: string, title: string, link: repeat,
  via: string, at: string, to: string, reason: string, cancel: boolean,
  move: repeat, as: string, 'expected-version': string, all: boolean, yes: boolean,
  file: string, name: string, layout: string, color: string, bind: string, 'bind-file': string, value: string,
  port: string, 'no-open': boolean,
};

const globals = ['lang', 'json', 'help', 'no-orca'];
const writes = ['as', 'expected-version'];
const strictParse = () => parseArgs({ args: argv, options, allowPositionals: true, tokens: true, strict: true });
function fail(data: Record<string, unknown> = {}): never { throw new FlowError('INVALID_ARGUMENT', data); }
function language(value?: string): Language {
  const selected = value || process.env.FLOWAGENT_LANG || Intl.DateTimeFormat().resolvedOptions().locale;
  return selected.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}
let pack: Pack = packs[language()];
let machine = false;

function formatBinding(binding: Binding, indent: string): { summary: string; details: string[] } {
  const label = pack.labels[binding.type];
  if (binding.type === 'orca-bot') return { summary: label + ': ' + binding.bot, details: [] };
  if (binding.type === 'routing') {
    const rules = binding.rules ?? [];
    if (rules.length > 0) {
      const details = rules.map(rule =>
        indent + '· ' + rule.when + ' → ' + rule.target + (rule.note ? ' (' + rule.note + ')' : ''));
      if (binding.text.trim()) {
        details.push(...binding.text.split(/\r?\n/u).map(line => indent + line));
      }
      return { summary: label, details };
    }
    if (/\r?\n/u.test(binding.text)) {
      return { summary: label, details: binding.text.split(/\r?\n/u).map(line => indent + line) };
    }
    return { summary: label + ': ' + binding.text, details: [] };
  }
  return { summary: label, details: [] };
}
async function readStdinJson(): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(raw.replace(/^\uFEFF/u, '')); }
  catch { throw new FlowError('INVALID_JSON', { path: '-' }); }
}
function parseBinding(value: string): Binding {
  if (value === 'none' || value === 'human') return { type: value };
  const separator = value.indexOf(':');
  const content = value.slice(separator + 1).trim();
  if (separator > 0 && content) {
    const type = value.slice(0, separator);
    if (type === 'orca-bot') return { type, bot: content };
    if (type === 'routing') return { type, text: content };
  }
  return fail({ option: '--bind' });
}
function parseLinks(values: string[]): Link[] {
  return values.map(value => {
    const separator = value.indexOf(':');
    if (separator <= 0 || separator === value.length - 1) return fail({ option: '--link' });
    const type = value.slice(0, separator);
    const ref = value.slice(separator + 1);
    if (type !== 'orca-item') return { type, ref };
    const number = Number(ref);
    if (!/^\d+$/u.test(ref) || !Number.isSafeInteger(number)) return fail({ option: '--link' });
    return { type, ref: number };
  });
}
function parseMoves(values: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const value of values) {
    const [from, to, extra] = value.split('=');
    if (extra !== undefined || !isGraphId(from) || !isGraphId(to) || map.has(from)) fail({ option: '--move', value });
    map.set(from, to);
  }
  return map;
}
function required(value: string | undefined, option: string): string {
  if (!value) return fail({ option });
  return value;
}
function stateLine(state: State): string {
  return [state.runId, state.title, state.presetName, pack.labels[state.status]].filter(Boolean).join(' · ');
}
function issueText(issue: Issue): string {
  const { code, ...context } = issue;
  return [pack.issues[code], Object.values(context).join(' · ')].filter(Boolean).join(': ');
}
function reportText(result: Check): string {
  const { labels: l } = pack;
  const errors = result.errors.length ? [l.errors + ':', ...result.errors.map(i => '  ' + issueText(i))] : [l.checkOk];
  const warnings = result.warnings.length ? [l.warnings + ':', ...result.warnings.map(i => '  ' + issueText(i))] : [];
  return [...errors, ...warnings].join('\n');
}
function flowText(flow: Flow): string {
  const l = pack.labels;
  return [flow.id + ' · ' + flow.name, flow.description,
    ...flow.pages.flatMap(p => [
      l.page + ': ' + p.name + ' (' + p.id + ')',
      ...Object.entries(flow.nodes).filter(([, n]) => n.page === p.id).map(([id, n]) =>
        '  ' + id + ' · ' + n.title),
    ]),
  ].filter(Boolean).join('\n');
}

type Output = { result: unknown; text: string; onPrinted?: () => void };
const output = (result: unknown, text: string): Output => ({ result, text });
async function command(): Promise<Output> {
  let parsed: ReturnType<typeof strictParse>;
  try { parsed = strictParse(); }
  catch {
    // Recover global formatting flags for argument errors without exposing Node's English parser text.
    const preliminary = parseArgs({ args: argv, options, allowPositionals: true, strict: false, tokens: true });
    const tokens = preliminary.tokens.filter(t => t.kind === 'option');
    const lang = tokens.filter(t => t.name === 'lang').at(-1)?.value;
    if (lang === undefined || lang === 'en' || lang === 'zh-CN') pack = packs[language(lang)];
    machine = tokens.some(t => t.name === 'json');
    return fail();
  }
  const { values: v, positionals: [cmd, first, second, third, ...rest] } = parsed;
  machine = v.json ?? false;
  if (v.lang !== undefined && v.lang !== 'en' && v.lang !== 'zh-CN') return fail({ option: '--lang' });
  const locale = language(v.lang);
  pack = packs[locale];
  const l = pack.labels;
  if (v.help || cmd === undefined) {
    if (!v.help && parsed.tokens.some(t => t.kind === 'option' && !globals.includes(t.name))) return fail();
    return output({ help: l.help }, l.help);
  }
  const store = new Store();
  const orca = createOrcaAdapter({ disabled: v['no-orca'] });

  function shape(count: number, ...allowed: string[]): void {
    const actual = [cmd, first, second, third, ...rest].filter(p => p !== undefined).length;
    if (actual !== count) fail({ command: cmd });
    const seen = new Set<string>();
    for (const t of parsed.tokens) {
      if (t.kind !== 'option') continue;
      if ((!globals.includes(t.name) && !allowed.includes(t.name)) ||
          (seen.has(t.name) && t.name !== 'move' && t.name !== 'link')) fail({ option: t.rawName });
      seen.add(t.name);
    }
  }
  function writeOptions(): WriteOptions {
    const raw = v['expected-version'];
    const n = Number(raw);
    if (raw !== undefined && (!/^\d+$/u.test(raw) || !Number.isSafeInteger(n))) {
      fail({ option: '--expected-version' });
    }
    return { expectedVersion: raw === undefined ? undefined : n, actor: v.as ?? process.env.FLOWAGENT_ACTOR };
  }
  async function change(id: string, action: Action): Promise<Output> {
    const { state, history, archived } = await store.changeRun(id, action, writeOptions());
    return output({ state, archived, entry: history.at(-1) }, stateLine(state));
  }
  switch (cmd) {
    case 'init': {
      shape(1, 'preset');
      const result = await importExamples(store, v.preset === undefined ? undefined : [v.preset]);
      const line = (label: string, ids: string[]) => label + ': ' + (ids.join(', ') || l.noResults);
      return output(result, [
        line(l.importedPresets, result.importedPresets), line(l.skippedPresets, result.skippedPresets),
        line(l.importedRoles, result.importedRoles), line(l.skippedRoles, result.skippedRoles),
      ].join('\n'));
    }
    case 'studio': {
      shape(1, 'port', 'no-open');
      const port = v.port === undefined ? 4318 : Number(v.port);
      if ((v.port !== undefined && !/^\d+$/u.test(v.port)) || port < 1 || port > 65535) return fail({ option: '--port' });
      const server = createStudioServer({ store, orca, locale });
      const address = await listenStudio(server, port);
      const stop = () => {
        server.close();
        server.closeAllConnections();
      };
      process.on('SIGINT', stop);
      server.once('close', () => process.off('SIGINT', stop));
      const url = 'http://127.0.0.1' + (address.port === 80 ? '' : ':' + address.port);
      return {
        ...output({ url }, pack.studio.listening + ' ' + url),
        onPrinted: v['no-open'] ? undefined : () => openStudioBrowser(url, pack),
      };
    }
    case 'run':
      if (first === 'init') {
        shape(2, 'preset', 'entry', 'title', 'link', ...writes);
        const { state, archived, presetRules } = await store.initRun({
          presetId: required(v.preset, '--preset'), entry: required(v.entry, '--entry'),
          title: v.title, links: parseLinks(v.link ?? []), ...writeOptions(), showPresetRules: true,
        });
        return output({
          runId: state.runId, state, archived, ...(presetRules ? { presetRules: presetRulesResult(presetRules, true) } : {}),
        }, presetRules ? [state.runId, l.cliRulesNew(presetRules.version), presetRules.text].join('\n') : state.runId);
      }
      if (first === 'archive' || first === 'unarchive') {
        shape(3, 'expected-version');
        const { state, archived } = await store.setArchived(second!, first === 'archive', writeOptions().expectedVersion);
        return output({ state, archived }, state.runId + ' · ' + l.archived + ': ' + (archived ? l.yes : l.no));
      }
      if (first === 'rename') {
        shape(4, 'expected-version');
        const { state, archived } = await store.renameRun(second!, third!, writeOptions().expectedVersion);
        return output({ state, archived }, stateLine(state));
      }
      if (first === 'delete') {
        shape(3, 'yes', 'expected-version');
        if (!v.yes) throw new FlowError('DELETE_CONFIRMATION_REQUIRED');
        const result = await store.deleteRun(second!, writeOptions().expectedVersion);
        const warning = result.cleanupPending ? '\n' + l.cleanupPending + ': ' + result.cleanupPath : '';
        return output(result, l.deleted + ': ' + second + warning);
      }
      if (first === 'apply-flow') {
        shape(4, 'move', 'layout', ...writes);
        assertId(second!);
        return change(second!, { kind: 'edit', flow: parseFlow(await readJson(third!)), layout: v.layout === undefined ? undefined : await readJson(v.layout), moves: parseMoves(v.move ?? []) });
      }
      return fail({ command: cmd });
    case 'next':
      shape(2, 'via', 'at', ...writes);
      return change(first!, { kind: 'next', via: required(v.via, '--via'), atNode: v.at });
    case 'jump':
      shape(2, 'to', 'reason', ...writes);
      return change(first!, { kind: 'jump', to: required(v.to, '--to'), reason: v.reason });
    case 'undo':
      shape(2, ...writes);
      return change(first!, { kind: 'undo' });
    case 'close':
      shape(2, 'cancel', 'reason', ...writes);
      return change(first!, { kind: 'close', cancel: v.cancel, reason: v.reason });
    case 'list': {
      shape(1, 'all');
      const all = await store.listRuns(v.all);
      const itemsFor = await readOrcaItems(orca, all);
      const rows = all.map(state => ({ state, items: itemsFor(state) }));
      const lines = rows.flatMap(({ state, items }) => [stateLine(state) + (state.archived ? ' · ' + l.archived : ''), ...describeItems(pack, items, '  ')]);
      lines.push(...describeOrcaErrors(pack, rows.flatMap(r => r.items)));
      return output(rows.map(({ state, items }) => listRow(state, items)),
        lines.join('\n') || l.noResults);
    }
    case 'status': {
      shape(2);
      let positions: ReturnType<typeof statusPositions> = [];
      const { run, presetRules } = await store.readRunWithRules(first!, { markSeen: true, async prepare(run) {
        positions = statusPositions(run, await store.readRoles(), await store.readConditions());
      } });
      const { state } = run;
      const itemsFor = await readOrcaItems(orca, [state]);
      const items = itemsFor(state);
      const result = statusResult(run, positions, items, presetRules);
      const { jump, presetRules: rules } = result;
      const text = [
        l.run + ': ' + (state.title === undefined ? state.runId : state.title + ' (' + state.runId + ')'),
        l.preset + ': ' + state.presetName, l.status + ': ' + l[state.status],
        l.archived + ': ' + (run.archived ? l.yes : l.no), l.version + ': ' + state.version,
        ...describeItems(pack, items),
        ...describeOrcaErrors(pack, items),
        ...(rules === undefined ? [] : !rules.fresh ? [l.cliRulesLine(rules.version, rules.chars, state.runId)]
          : rules.text ? [l.cliRulesNew(rules.version), rules.text] : [l.cliRulesCleared(rules.version)]),
        ...positions.flatMap(p => [
          '', l.node + ': ' + p.title + ' (' + p.node + ')', l.page + ': ' + p.page.name + ' (' + p.page.id + ')',
          ...(p.roles.length === 0 ? [l.roles + ': ' + l.noResults] : [
            l.roles + ':',
            ...p.roles.flatMap(r => {
              const name = r.name ?? r.id;
              if (!r.binding) return ['  - ' + name + ' (' + l.missingRole + ')'];
              const { summary, details } = formatBinding(r.binding, '      ');
              return ['  - ' + name + ' (' + summary + ')', ...details];
            }),
          ]),
          l.owner + ': ' + (p.owner ? l.yes : l.no), l.description + ':', p.description,
          ...(p.activeRules.length ? [l.activeRules + ':', ...p.activeRules.map(r => '  ' + r.name + ': ' + r.note)] : []),
          l.visits + ': ' + p.visits, l.exits + ': ' + (p.exits.map(e => e.name + ' → ' + e.targetTitle).join(', ') || l.noResults),
          ...(p.atEnd && state.status === 'active' ? [l.atEndHint] : []),
        ]),
        ...(jump ? [l.jump + ': ' + (jump.actor ?? l.unknownActor) + ' — ' + jump.reason] : []),
      ].join('\n');
      return output(result, text);
    }
    case 'rules': {
      shape(2);
      const { presetRules: { rules, presetDeleted } } = await store.readRunWithRules(first!, { markSeen: true });
      const text = presetDeleted
        ? rules ? [l.cliRulesGone, rules.text || l.cliRulesCleared(rules.version)].join('\n') : l.cliRulesGoneNone
        : rules ? rules.text || l.cliRulesCleared(rules.version) : l.cliRulesNone;
      return output(rules ? { version: rules.version, text: rules.text } : { version: 0, text: '' }, text);
    }
    case 'check': {
      shape(v.file === undefined ? 2 : 1, 'file');
      const { flow, state } = v.file === undefined ? await store.readCheckTarget(first!)
        : { flow: parseFlow(await readJson(v.file)), state: undefined };
      const library = await store.readRoles();
      const result = checkFlow(flow, library, state, await store.readConditions());
      if (result.errors.length) throw new FlowError('CHECK_FAILED', result);
      const roleIds = new Set(Object.values(flow.nodes).flatMap(n => n.roles));
      const bots = await checkOrcaBots(orca, [...roleIds].flatMap(role => {
        const binding = own(library.roles, role)?.binding;
        return binding?.type === 'orca-bot' ? [{ role, bot: binding.bot }] : [];
      }));
      const warnings = [...result.warnings, ...(bots?.ok ? bots.result : [])];
      return output({ ...result, warnings, orca: bots?.ok === false ? bots : undefined },
        [reportText(result), ...describeBotCheck(pack, bots)].join('\n'));
    }
    case 'preset':
      switch (first) {
        case 'list': {
          shape(2);
          const list = (await store.listPresets()).map(({ id, name, description }) => ({ id, name, description }));
          return output(list, list.map(f => f.id + ' · ' + f.name).join('\n') || l.noResults);
        }
        case 'show': {
          shape(3);
          const preset = await store.readPreset(second!);
          return output(preset, flowText(preset.flow));
        }
        case 'apply': {
          shape(3, 'layout');
          const result = await store.applyPreset(await readJson(second!), v.layout === undefined ? undefined : await readJson(v.layout));
          return output(result, l.saved + ': ' + result.flow.id + '\n' + reportText(result));
        }
        case 'remove': {
          shape(3, 'yes');
          if (!v.yes) throw new FlowError('DELETE_CONFIRMATION_REQUIRED');
          const result = await store.removePreset(second!);
          const warning = result.cleanupPending ? '\n' + l.cleanupPending + ': ' + result.cleanupPath : '';
          return output(result, l.removed + ': ' + second + warning);
        }
        case 'copy': {
          shape(4, 'name');
          const result = await store.copyPreset(second!, third!, v.name);
          return output(result, l.saved + ': ' + result.flow.id + '\n' + reportText(result));
        }
        case 'rules': {
          shape(3, 'file');
          assertId(second!);
          const { rules: { version, text } } = v.file === undefined ? await store.readPresetRules(second!)
            : await store.setPresetRules(second!, await readText(v.file));
          return output({ version, text }, version === 0 ? l.cliRulesNone
            : v.file !== undefined ? l.rulesSaved(version) : text || l.cliRulesCleared(version));
        }
      }
      return fail({ command: cmd });
    case 'cond':
      switch (first) {
        case 'list': {
          shape(2);
          const library = await store.readConditions();
          const lines = Object.entries(library.conditions).map(([id, c]) =>
            [id, c.name, c.value ? l.yes : l.no].join(' · '));
          return output(library, lines.join('\n') || l.noResults);
        }
        case 'add':
        case 'set': {
          const onlyNew = first === 'add';
          shape(3, 'name', ...(onlyNew ? [] : ['value']));
          if (!onlyNew && v.name === undefined && v.value === undefined) return fail();
          const name = onlyNew || v.name !== undefined ? required(v.name, '--name') : undefined;
          if (name !== undefined && !name.trim()) return fail({ option: '--name' });
          if (v.value !== undefined && v.value !== 'yes' && v.value !== 'no') return fail({ option: '--value' });
          const condition = await store.setCondition(second!, {
            ...(name === undefined ? {} : { name }),
            ...(v.value === undefined ? {} : { value: v.value === 'yes' }),
          }, { onlyNew });
          return output({ id: second, condition }, l.saved + ': ' + second + ' · ' + condition.name);
        }
        case 'remove': {
          shape(3);
          const referencedBy = await store.removeCondition(second!);
          return output({ id: second, referencedBy }, [l.removed + ': ' + second,
            ...(referencedBy.presets.length ? [l.stillReferenced + ': ' + referencedBy.presets.join(', ')] : []),
            ...(referencedBy.runs.length ? [l.referencedRuns + ': ' + referencedBy.runs.join(', ')] : []),
          ].join('\n'));
        }
      }
      return fail({ command: cmd });
    case 'role':
      switch (first) {
        case 'list': {
          shape(2);
          const roles = await store.readRoles();
          const display = Object.entries(roles.roles).flatMap(([id, r]) => {
            const { summary, details } = formatBinding(r.binding, '  ');
            return [[id, r.name, r.color, summary].join(' · '), ...details];
          });
          return output(roles, display.join('\n') || l.noResults);
        }
        case 'set': {
          shape(3, 'name', 'color', 'bind', 'bind-file');
          if (v.bind !== undefined && v['bind-file'] !== undefined) return fail({ option: '--bind-file' });
          if (v['bind-file'] !== undefined && !v['bind-file']) return fail({ option: '--bind-file' });
          const patch: Partial<Role> = {};
          if (v.name !== undefined) patch.name = v.name;
          if (v.color !== undefined) patch.color = v.color;
          if (v.bind !== undefined) patch.binding = parseBinding(v.bind);
          else if (v['bind-file'] !== undefined) {
            patch.binding = (v['bind-file'] === '-' ? await readStdinJson() : await readJson(v['bind-file'])) as Binding;
          }
          const role = await store.setRole(second!, patch);
          const bots = (v.bind !== undefined || v['bind-file'] !== undefined) && role.binding.type === 'orca-bot'
            ? await checkOrcaBots(orca, [{ role: second!, bot: role.binding.bot }])
            : undefined;
          return output({
            id: second, role,
            warnings: bots?.ok && bots.result.length ? bots.result : undefined,
            orca: bots?.ok === false ? bots : undefined,
          }, [l.saved + ': ' + second + ' · ' + role.name, ...describeBotCheck(pack, bots)].join('\n'));
        }
        case 'remove': {
          shape(3);
          const referencedBy = await store.removeRole(second!);
          return output({ id: second, referencedBy }, l.removed + ': ' + second +
            (referencedBy.length ? '\n' + l.warnings + ': ' + l.stillReferenced + ': ' + referencedBy.join(', ') : ''));
        }
      }
      return fail({ command: cmd });
  }
  return fail({ command: cmd });
}

function errorDetail(error: FlowError): string {
  if (error.code === 'CHECK_FAILED') return '\n' + reportText(error.data as Check);
  if (error.code === 'INVALID_EXIT') {
    const exits = error.data.exits as { name: string; to: string }[];
    return '\n' + pack.labels.exits + ': ' + (exits.map(e => e.name + ' → ' + e.to).join(', ') || pack.labels.noResults);
  }
  const details = [error.data.path, error.data.field, error.data.id, error.data.option, error.data.line,
    error.data.schemaVersion, error.data.systemCode, error.data.entries, error.data.nodes]
    .filter(d => d !== undefined);
  return details.length ? ' (' + details.join(' · ') + ')' : '';
}

try {
  const { result, text, onPrinted } = await command();
  process.stdout.write((machine ? JSON.stringify({ ok: true, result }) : text) + '\n');
  onPrinted?.();
} catch (e) {
  const error = e instanceof FlowError ? e : new FlowError('IO_ERROR', {
    systemCode: (e as NodeJS.ErrnoException | undefined)?.code,
  });
  const message = errorMessage(pack, error.code, error.data);
  const payload = { ok: false, error: { code: error.code, message, data: error.data } };
  if (machine) process.stdout.write(JSON.stringify(payload) + '\n');
  else process.stderr.write(message + errorDetail(error) + '\n');
  process.exitCode = exitCodes[error.code];
}
