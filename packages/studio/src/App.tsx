import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { enc, failure, isConflict, revisionOf, send } from './api.js';
import { Dialog, UiContext } from './common.js';
import type { GuardController, GuardState, RulesDraft, RulesSnapshot, SaveRulesResult, Theme, Ui } from './common.js';
import { CondPanel, Conditions } from './Conditions.js';
import { uid } from './editor.js';
import { PresetView, RunView } from './Detail.js';
import type { Chrome } from './Detail.js';
import { languageOf, translator } from './i18n.js';
import type { Lang } from './i18n.js';
import { Nav } from './Nav.js';
import type { NavFlags, NavKey, Popover, View } from './Nav.js';
import { NavPop } from './NavPop.js';
import { NewPreset } from './NewPreset.js';
import type { NewPresetInit } from './NewPreset.js';
import { isEmptyPresetsState, shouldShowOrca } from './orcaVisibility.js';
import { Overview } from './Overview.js';
import type { Filter } from './Overview.js';
import { anchorOf } from './Float.js';
import { RolePanel } from './RolePanel.js';
import { Roles } from './Roles.js';
import { RunMenu } from './RunMenu.js';
import type { MenuTarget } from './RunMenu.js';
import { PresetMenu } from './PresetMenu.js';
import type { Bots, Condition, Meta, PresetItem, PresetRules, RoleInfo, RunItem } from './types.js';
import { useApi } from './useApi.js';
import { activeRuns } from './view.js';

const LANG_KEY = 'flowagent-studio-lang';
const THEME_KEY = 'flowagent-studio-theme';
function storedLanguage(): Lang | null {
  try {
    const value = localStorage.getItem(LANG_KEY);
    return value === 'en' || value === 'zh-CN' ? value : null;
  } catch { return null; }
}
function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch { return null; }
}
function systemThemeOf(): Theme {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch { return 'light'; }
}

const NO_BOTS: Bots = { available: false, bots: [] };

async function rereadPresetRules(path: string): Promise<RulesSnapshot | null> {
  try {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) return null;
    const body = await response.json() as Partial<PresetRules>;
    const etag = response.headers.get('ETag') ?? undefined;
    if (!etag || typeof body?.version !== 'number' || typeof body?.text !== 'string') return null;
    return { rules: { version: body.version, text: body.text }, etag };
  } catch {
    return null;
  }
}

export function App() {
  const meta = useApi<Meta>('/api/meta').data;
  const runsRes = useApi<RunItem[]>('/api/runs?all=1');
  const presetsRes = useApi<PresetItem[]>('/api/presets');
  const rolesRes = useApi<RoleInfo[]>('/api/roles');
  const condsRes = useApi<Condition[]>('/api/conditions');
  const bots = useApi<Bots>('/api/bots').data ?? NO_BOTS;
  const runsData = runsRes.data, presets = presetsRes.data, rolesData = rolesRes.data;
  const conds = condsRes.data;

  const [chosen, setChosen] = useState(storedLanguage);
  const lang = chosen ?? languageOf(meta?.locale ?? navigator.language);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  function setLanguage(value: Lang) {
    setChosen(value);
    try { localStorage.setItem(LANG_KEY, value); } catch { /* Remembering the choice is optional. */ }
  }

  const [chosenTheme, setChosenTheme] = useState<Theme | null>(storedTheme);
  const [systemTheme, setSystemTheme] = useState<Theme>(systemThemeOf);
  const theme: Theme = chosenTheme ?? systemTheme;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  useEffect(() => {
    if (chosenTheme !== null) return;
    let mq: MediaQueryList | undefined;
    try { mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined; } catch { return; }
    if (!mq) return;
    setSystemTheme(mq.matches ? 'dark' : 'light');
    const onChange = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? 'dark' : 'light');
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(onChange);
      return () => mq.removeListener(onChange);
    }
  }, [chosenTheme]);
  function setTheme(value: Theme) {
    setChosenTheme(value);
    try { localStorage.setItem(THEME_KEY, value); } catch { /* Remembering the choice is optional. */ }
  }

  // `seq` remounts a detail view when it is opened again, resetting page, selection and camera.
  const [{ view, seq }, setRoute] = useState<{ view: View; seq: number }>({ view: { name: 'overview' }, seq: 0 });
  const [popover, setPopover] = useState<Popover>(null);
  const [roleSel, setRoleSel] = useState<string | true | null>(null);
  const [newPreset, setNewPreset] = useState<NewPresetInit | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean; n: number } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2400);
    return () => clearTimeout(timer);
  }, [notice]);
  const toast = useCallback((text: string, error = false) => setNotice(old => ({ text, error, n: (old?.n ?? 0) + 1 })), []);

  // Unsaved changes: in-app navigation and re-locking ask with our 3-way dialog, closing the tab with the browser's.
  const editorRef = useRef<GuardController | null>(null);
  const [guardState, setGuardState] = useState<GuardState>({ dirty: false, saving: false, blockReason: null, kind: 'preset' });
  const [leaving, setLeaving] = useState<{ mode: 'leave' | 'lock'; then: () => void } | null>(null);
  const setGuard = useCallback((ctrl: GuardController | null, state?: GuardState) => {
    editorRef.current = ctrl;
    setGuardState(state ?? { dirty: false, saving: false, blockReason: null, kind: 'preset' });
  }, []);
  const guard = useCallback((then: () => void, mode: 'leave' | 'lock' = 'leave') => {
    const ctrl = editorRef.current;
    if (ctrl?.isSaving()) return;
    if (ctrl?.isDirty()) setLeaving({ mode, then });
    else then();
  }, []);
  useEffect(() => {
    if (!guardState.dirty) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [guardState.dirty]);

  const navigate = useCallback((next: View) => {
    setPopover(null);
    setRoleSel(null);
    setRoute(old => ({ view: next, seq: old.seq + 1 }));
  }, []);
  const go = useCallback((next: View) => guard(() => navigate(next)), [guard, navigate]);
  const openRun = useCallback((id: string) => go({ name: 'run', id }), [go]);
  // Kept here so folding, filters and panels survive page switches.
  const [open, setOpen] = useState<NavFlags>({ runs: true, presets: true, roles: true, conds: true });
  const [all, setAll] = useState<NavFlags>({ runs: false, presets: false, roles: false, conds: false });
  const [filter, setFilter] = useState<Filter>('active');
  const [panelOpen, setPanelOpen] = useState(true);
  const [legendOpen, setLegendOpen] = useState(false);

  const reloadAll = useCallback(async () => {
    await Promise.all([runsRes.reload(), presetsRes.reload(), rolesRes.reload(), condsRes.reload()]);
  }, [runsRes.reload, presetsRes.reload, rolesRes.reload, condsRes.reload]);

  // Condition writes are chained, each with the revision the one before it left behind.
  const condsTag = useRef<string | undefined>(undefined);
  useEffect(() => { condsTag.current = condsRes.etag; }, [condsRes.etag]);
  const condQueue = useRef<Promise<unknown>>(Promise.resolve());
  const writeCond = useCallback<Ui['writeCond']>((method, path, body, ifMatch) => {
    const result = condQueue.current.then(async () => {
      const reply = await send(method, path, body, ifMatch ?? condsTag.current);
      condsTag.current = await revisionOf('/api/conditions');
      await condsRes.reload();
      return reply;
    });
    condQueue.current = result.catch(() => undefined);
    return result;
  }, [condsRes.reload]);

  const t = useMemo(() => translator(lang), [lang]);
  const tRef = useRef(t);
  tRef.current = t;

  // Preset rules writes are chained per app and locked per preset while in flight.
  const rulesQueue = useRef<Promise<unknown>>(Promise.resolve());
  const rulesDrafts = useRef(new Map<string, RulesDraft>());
  const [rulesSnapshots, setRulesSnapshots] = useState<ReadonlyMap<string, RulesSnapshot>>(() => new Map());
  const savingRulesRef = useRef(new Set<string>());
  const [savingRules, setSavingRules] = useState<ReadonlySet<string>>(() => new Set());
  const getRulesDraft = useCallback<Ui['getRulesDraft']>(id => rulesDrafts.current.get(id), []);
  const setRulesDraft = useCallback<Ui['setRulesDraft']>((id, draft) => {
    if (draft) rulesDrafts.current.set(id, draft);
    else rulesDrafts.current.delete(id);
  }, []);
  const putSnapshot = useCallback((id: string, snap: RulesSnapshot) => {
    setRulesSnapshots(old => {
      const next = new Map(old);
      next.set(id, snap);
      return next;
    });
  }, []);
  const syncRulesSnapshot = useCallback<Ui['syncRulesSnapshot']>((id, snap) => {
    setRulesSnapshots(old => {
      const prev = old.get(id);
      if (prev && snap.rules.version < prev.rules.version) return old;
      const merged: RulesSnapshot = prev && snap.rules.version === prev.rules.version && !snap.etag && prev.etag
        ? { rules: snap.rules, etag: prev.etag }
        : snap;
      if (prev && prev.rules.version === merged.rules.version && prev.rules.text === merged.rules.text && prev.etag === merged.etag) {
        return old;
      }
      const next = new Map(old);
      next.set(id, merged);
      return next;
    });
  }, []);
  const saveRules = useCallback<Ui['saveRules']>((id, text, ifMatch) => {
    if (savingRulesRef.current.has(id)) return Promise.resolve<SaveRulesResult>({ ok: false });
    savingRulesRef.current.add(id);
    setSavingRules(new Set(savingRulesRef.current));
    const path = `/api/presets/${enc(id)}/rules`;
    const run = rulesQueue.current.then(async (): Promise<SaveRulesResult> => {
      try {
        const reply = await send('PUT', path, { text }, ifMatch);
        if (reply.ok) {
          const saved = reply.body as PresetRules;
          putSnapshot(id, { rules: saved, etag: reply.etag });
          rulesDrafts.current.delete(id);
          toast(tRef.current('rulesSaved', { n: saved.version }));
          return { ok: true, rules: saved, etag: reply.etag };
        }
        const failed = failure(reply);
        if (reply.status === 409 || isConflict(failed)) {
          const fresh = await rereadPresetRules(path);
          if (fresh) {
            putSnapshot(id, fresh);
            const draft = rulesDrafts.current.get(id);
            if (draft) rulesDrafts.current.set(id, { ...draft, etag: fresh.etag });
            toast(tRef.current('rulesConflict'), true);
            return { ok: false, fresh };
          }
          toast(tRef.current('rulesConflictRetry'), true);
          return { ok: false };
        }
        toast(failed.status === 0 ? tRef.current('readErr') : failed.message, true);
        return { ok: false };
      } finally {
        savingRulesRef.current.delete(id);
        setSavingRules(new Set(savingRulesRef.current));
      }
    });
    rulesQueue.current = run.catch(() => undefined);
    return run;
  }, [putSnapshot, toast]);

  // Counts writes made by the "⋯" menu, so an open run reads itself again.
  const [stamp, setStamp] = useState(0);
  const runsChanged = useCallback(async () => { setStamp(n => n + 1); await reloadAll(); }, [reloadAll]);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const openMenu = useCallback<Ui['openMenu']>((kind, id, broken, button) => {
    const anchor = anchorOf(button);
    setPopover(null);
    setMenu(old => old?.kind === kind && old.id === id ? null : { kind, id, broken, anchor });
  }, []);
  const menuKey = menu ? menu.kind + ':' + menu.id : undefined;
  const closeMenu = useCallback(() => setMenu(null), []);
  const shownView = useRef(view);
  shownView.current = view;
  const deleted = useCallback((kind: 'run' | 'preset', id: string) => {
    if (kind === 'preset') {
      rulesDrafts.current.delete(id);
      setRulesSnapshots(old => {
        if (!old.has(id)) return old;
        const next = new Map(old);
        next.delete(id);
        return next;
      });
    }
    // Unsaved edits of what was deleted have nowhere to go, so there is nothing to ask.
    if (shownView.current.name === kind && shownView.current.id === id) navigate({ name: 'overview' });
  }, [navigate]);

  const orcaOff = meta ? !meta.orca.available : false;
  const showOrca = useMemo(() => shouldShowOrca(meta, runsData, rolesData), [meta, runsData, rolesData]);
  const isEmptyPresets = useMemo(
    () => presetsRes.lastOk && isEmptyPresetsState(presets, presetsRes.error),
    [presetsRes.lastOk, presets, presetsRes.error],
  );
  const importingExamplesRef = useRef(false);
  const [importingExamples, setImportingExamples] = useState(false);
  const importExamples = useCallback(async () => {
    if (importingExamplesRef.current) return;
    importingExamplesRef.current = true;
    setImportingExamples(true);
    try {
      const reply = await send('POST', '/api/examples/import', {});
      if (reply.ok) {
        presetsRes.invalidateOk();
        const body = reply.body as {
          importedPresets?: unknown[];
          skippedPresets?: unknown[];
          importedRoles?: unknown[];
          skippedRoles?: unknown[];
        } | null;
        const importedPresets = Array.isArray(body?.importedPresets) ? body.importedPresets.length : 0;
        const importedRoles = Array.isArray(body?.importedRoles) ? body.importedRoles.length : 0;
        await reloadAll();
        if (importedPresets > 0 || importedRoles > 0) {
          toast(tRef.current('importExamplesDone', { presets: importedPresets, roles: importedRoles }));
        } else {
          toast(tRef.current('importExamplesAllSkipped'));
        }
        return;
      }
      const failed = failure(reply);
      toast(failed.status === 0 ? tRef.current('readErr') : failed.message, true);
      await reloadAll();
    } finally {
      importingExamplesRef.current = false;
      setImportingExamples(false);
    }
  }, [presetsRes.invalidateOk, reloadAll, toast]);
  const roles = useMemo(() => new Map((rolesData ?? []).map(r => [r.id, r])), [rolesData]);
  const condList = useMemo(() => conds ?? [], [conds]);
  const openPreset = useCallback((id: string, edit = false) => go({ name: 'preset', id, edit }), [go]);
  const freeId = useCallback((base: string) => uid(base + '-', id => (presets ?? []).some(p => p.id === id)), [presets]);
  const copyName = useCallback((name: string) => name + ' ' + translator(lang)('presetCopySuffix'), [lang]);
  const saveAsNew = useCallback<Ui['saveAsNew']>(draft => setNewPreset({
    mode: 'copy', dup: true, draft, name: copyName(draft.flow.name), id: freeId(draft.flow.id),
  }), [copyName, freeId]);
  const ui = useMemo((): Ui => ({
    t, lang, theme, orcaOff, showOrca, roles, rolesEtag: rolesRes.etag, bots, conds: condList, condsEtag: condsRes.etag, writeCond,
    rulesSnapshots, syncRulesSnapshot, savingRules, saveRules, getRulesDraft, setRulesDraft, toast, reloadAll, runsChanged, openMenu, menuKey,
    setGuard, guard, openPreset, saveAsNew,
  }), [t, lang, theme, orcaOff, showOrca, roles, rolesRes.etag, bots, condList, condsRes.etag, writeCond, rulesSnapshots, syncRulesSnapshot, savingRules, saveRules, getRulesDraft, setRulesDraft, toast, reloadAll, runsChanged, openMenu, menuKey, setGuard, guard, openPreset, saveAsNew]);
  const runs = runsData ?? [];
  const chrome: Chrome = {
    panelOpen, setPanelOpen, legendOpen, toggleLegend: () => setLegendOpen(v => !v), locale: lang === 'en' ? 'en-US' : lang,
  };
  const flip = (set: typeof setOpen) => (key: NavKey) => set(old => ({ ...old, [key]: !old[key] }));
  const togglePop = (kind: 'role' | 'cond') => (id: string) =>
    setPopover(old => old?.kind === kind && old.id === id ? null : { kind, id });
  const closePop = useCallback(() => setPopover(null), []);

  return <UiContext.Provider value={ui}>
    <div className="app">
      <header className="top">
        <span className="brand">{t('brand')}</span><span className="sp" />
        {condList.filter(c => c.value).map(c =>
          <button className="cond-on" key={c.id} onClick={() => go({ name: 'conds' })}><i />{c.name}</button>)}
        {meta && showOrca && <span className="orca-dot"><span className={'dot' + (orcaOff ? ' off' : '')} />{t(orcaOff ? 'orcaOff' : 'orcaOn')}</span>}
        <span className="seg theme-seg" role="group" aria-label={t('themeSwitch')}>
          <button type="button" className={theme === 'light' ? 'on' : ''} aria-pressed={theme === 'light'}
            aria-label={t('themeLight')} title={t('themeLight')} onClick={() => setTheme('light')}>☀</button>
          <button type="button" className={theme === 'dark' ? 'on' : ''} aria-pressed={theme === 'dark'}
            aria-label={t('themeDark')} title={t('themeDark')} onClick={() => setTheme('dark')}>☾</button>
        </span>
        <span className="seg">
          <button className={lang === 'zh-CN' ? 'on' : ''} aria-pressed={lang === 'zh-CN'} onClick={() => setLanguage('zh-CN')}>中文</button>
          <button className={lang === 'en' ? 'on' : ''} aria-pressed={lang === 'en'} onClick={() => setLanguage('en')}>EN</button>
        </span>
      </header>
      <Nav view={view} go={go} open={open} all={all} toggle={flip(setOpen)} more={flip(setAll)}
        runs={runs} presets={presets ?? []} roles={rolesData ?? []}
        isEmptyPresets={isEmptyPresets} importingExamples={importingExamples} onImportExamples={() => void importExamples()}
        popover={popover} selectedRole={typeof roleSel === 'string' ? roleSel : null}
        openRole={view.name === 'roles' ? setRoleSel : togglePop('role')} openCond={togglePop('cond')}
        newPreset={() => guard(() => setNewPreset({ mode: 'blank', name: '', id: '' }))} />
      <main className="main">
        {view.name === 'overview' ? <Overview runs={runsData} filter={filter} setFilter={setFilter} openRun={openRun}
          isEmptyPresets={isEmptyPresets} importingExamples={importingExamples} onImportExamples={() => void importExamples()} />
          : view.name === 'run' ? <RunView key={seq} id={view.id} chrome={chrome} back={() => go({ name: 'overview' })} stamp={stamp} />
          : view.name === 'preset' ? <PresetView key={seq} id={view.id} chrome={chrome} autoEdit={view.edit === true} stamp={stamp}
            used={activeRuns(runs).filter(r => r.presetId === view.id).length}
            duplicate={name => guard(() => setNewPreset({ mode: 'copy', dup: true, source: view.id, name: copyName(name), id: freeId(view.id) }))} />
          : view.name === 'conds' ? <Conditions />
          : <Roles roles={rolesData} runs={runs} openRun={openRun} selected={roleSel} select={setRoleSel} />}
      </main>
      {popover && <NavPop anchor={popover.kind + ':' + popover.id} close={closePop}>
        {popover.kind === 'role'
          ? <RolePanel key={popover.id} id={popover.id} saved={() => undefined} close={closePop} />
          : <CondPanel key={popover.id} id={popover.id} close={closePop} />}
      </NavPop>}
      {menu?.kind === 'run' && <RunMenu key={menuKey} target={menu} close={closeMenu} deleted={id => deleted('run', id)}
        saveAsPreset={(run, draft) => setNewPreset({
          mode: 'copy', draft, after: 'stay', name: run.title ?? run.id, id: freeId(run.presetId),
        })} />}
      {menu?.kind === 'preset' && <PresetMenu key={menuKey} target={menu} close={closeMenu} deleted={id => deleted('preset', id)}
        duplicate={name => guard(() => setNewPreset({
          mode: 'copy', dup: true, after: 'copied', source: menu.id, name: copyName(name), id: freeId(menu.id),
        }))} />}
      {newPreset && <NewPreset init={newPreset} presets={presets ?? []} close={() => setNewPreset(null)}
        created={(id, mode) => {
          setNewPreset(null);
          void reloadAll();
          if (newPreset.after === 'stay') return toast(t('savedAsPreset'));
          // Already asked, or the draft was just saved as this preset: go without asking again.
          navigate({ name: 'preset', id, edit: mode === 'blank' });
          toast(t(newPreset.after === 'copied' ? 'copied' : 'saved'));
        }} />}
      {leaving && <Dialog title={t('unsavedT')} close={() => setLeaving(null)} footer={<>
        <button className="btn" onClick={() => setLeaving(null)}>{t('cancel')}</button>
        <button className="btn danger" onClick={() => {
          const action = leaving;
          setLeaving(null);
          editorRef.current?.revert();
          setGuardState(s => ({ ...s, dirty: false }));
          action.then();
        }}>{t('dontSave')}</button>
        <button className="btn pri" disabled={guardState.saving || guardState.blockReason !== null} onClick={() => {
          const action = leaving;
          setLeaving(null);
          void editorRef.current?.saveThen(action.then);
        }}>{t(leaving.mode === 'lock' ? 'saveAndLock' : 'saveAndLeave')}</button>
      </>}>
        {guardState.blockReason !== null && <p className="muted warn">{t(
          guardState.blockReason === 'conflict'
            ? (guardState.kind === 'preset' ? 'conflictPreset' : 'conflictRun')
            : guardState.blockReason === 'errors' ? 'chkBlocked' : 'chkNone',
        )}</p>}
      </Dialog>}
      {notice && <div className={'toast' + (notice.error ? ' err' : '')} role="status">{notice.text}</div>}
    </div>
  </UiContext.Provider>;
}
