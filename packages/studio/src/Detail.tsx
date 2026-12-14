import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { enc, failure, isConflict, send } from './api.js';
import { OrcaCell, RunStatus, useOnlyOverlay, useUi } from './common.js';
import { FlowWorkspace } from './EditScreen.js';
import type { FreshSnapshot } from './EditScreen.js';
import { anchorOf } from './Float.js';
import type { Anchor } from './Float.js';
import { RulesPop } from './RulesPop.js';
import { DeleteRunDialog } from './RunMenu.js';
import type { RunActions } from './SidePanel.js';
import type { DFlow, HistoryEntry, PresetDetail, PresetRules, RunDetail } from './types.js';
import { useApi } from './useApi.js';
import { lastUndoable } from './view.js';

export type Chrome = {
  panelOpen: boolean; setPanelOpen: (open: boolean) => void;
  legendOpen: boolean; toggleLegend: () => void; locale: string;
};

function Failure({ children, message }: { children: ReactNode; message: string }) {
  const { t } = useUi();
  return <><div className="head">{children}</div><div className="empty">{t('readErr')}：{message}</div></>;
}

/** The small confirmation under "Undo last step"; Esc and a click elsewhere close it. */
function UndoPop({ step, flow, confirm, close }: { step: HistoryEntry; flow: DFlow; confirm: () => void; close: () => void }) {
  const { t } = useUi();
  const box = useRef<HTMLDivElement>(null);
  useOnlyOverlay(close);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('.btn.pri')?.focus();
    const outside = (e: MouseEvent) => { if (!(e.target as Element).closest('.pop,.undo-btn')) close(); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const name = (id: string, title?: string) => flow.nodes[id]?.title ?? title ?? id;
  return <div className="pop" ref={box} role="dialog" aria-label={t('undoT')}><b>{t('undoT')}</b>
    <div className="path"><span className="mono t-sub">#{step.seq}</span><span>{name(step.from!, step.fromTitle)}</span>
      <span className="t-sub">→</span><span>{name(step.to!, step.toTitle)}</span>
      {step.kind === 'jump' && <span className="pill st-needs-you">⚡ {t('kJump')}</span>}</div>
    <div className="row"><button className="btn" onClick={close}>{t('cancel')}</button>
      <button className="btn pri" onClick={confirm}>{t('kUndo')}</button></div>
  </div>;
}

export function RunView({ id, chrome, back, stamp }: { id: string; chrome: Chrome; back: () => void; stamp: number }) {
  const ui = useUi();
  const { t } = ui;
  const { data, error, reload, fetchFresh, commit } = useApi<RunDetail>('/api/runs/' + encodeURIComponent(id));
  // Written from the "⋯" menu: read it again now.
  useEffect(() => { if (stamp) void reload(); }, [stamp]);
  // Questions keep what was shown when they were asked; a refresh must not change what is confirmed.
  const [undoing, setUndoing] = useState<{ step: HistoryEntry; version: number | undefined }>();
  const [deleting, setDeleting] = useState<{ id: string; title: string; version: number | undefined; hasOrcaLink: boolean }>();
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);
  const [busy, setBusy] = useState(false);
  const [follow, setFollow] = useState(0);
  const [unlocked, setUnlocked] = useState(false);
  const crumb = <><button className="crumb" onClick={back}>{t('navOverview')}</button><span className="t-sub">/</span></>;

  if (error !== undefined && !unlocked) return <Failure message={error}>{crumb}<span className="mono">{id}</span></Failure>;
  if (!data) return null;
  if (data.run.broken && !unlocked) return <Failure message={data.run.error.message}>{crumb}<span className="mono">{id}</span></Failure>;
  if (data.run.broken) return null;
  const run = data.run;
  const version = data.status?.state.version;
  const active = run.status === 'active';
  const undoable = active ? lastUndoable(data.history) : undefined;
  const titleOf = (node: string) => data.flow.nodes[node]?.title ?? node;
  const current = run.positions[0];

  async function act(action: 'next' | 'jump' | 'undo' | 'archive' | 'unarchive' | 'close', body: object, message: string, read = version) {
    setBusy(true);
    const reply = await send('POST', `/api/runs/${enc(id)}/${action}`, { ...body, expectedVersion: read });
    await reload();
    setBusy(false);
    if (reply.ok) {
      // Archiving moves nothing, so the view stays where it is.
      if (action === 'next' || action === 'jump' || action === 'undo') setFollow(n => n + 1);
      ui.toast(message);
      void ui.reloadAll();
      return;
    }
    const failed = failure(reply);
    ui.toast(isConflict(failed) ? t('reloaded') : failed.message, true);
  }
  async function remove(asked: { id: string; version: number | undefined }) {
    setDeleting(undefined);
    setBusy(true);
    const reply = await send('DELETE', `/api/runs/${enc(asked.id)}?expectedVersion=${asked.version}`);
    if (reply.ok) {
      // The lists first, so the overview never shows the deleted run.
      await ui.reloadAll();
      // Someone who has already gone elsewhere is not pulled back.
      if (shown.current) back();
      ui.toast(t('deletedDone'));
      return;
    }
    await reload();
    setBusy(false);
    const failed = failure(reply);
    ui.toast(isConflict(failed) ? t('reloaded') : failed.message, true);
  }
  const actions: RunActions | undefined = active ? {
    currentId: current, busy,
    next: exit => {
      const to = data.flow.nodes[current!]?.exits.find(e => e.name === exit)?.to;
      void act('next', { via: exit }, t('nextDone', { t: to === undefined ? exit : titleOf(to) }));
    },
    jump: (to, reason) => void act('jump', { to, reason }, t('jumpDone', { t: titleOf(to) })),
    version, finish: read => void act('close', {}, t('finishedDone'), read),
  } : undefined;

  async function reloadFresh(): Promise<FreshSnapshot> {
    const res = await fetchFresh();
    if (!res.ok) return res;
    if (res.data.run.broken) return { ok: false, status: 422, error: res.data.run.error.message };
    return {
      ok: true,
      flow: res.data.flow,
      layout: res.data.layout,
      version: res.data.status?.state.version,
      positions: res.data.run.positions,
      history: res.data.history,
      runStatus: res.data.run.status,
    };
  }

  return <>
    <FlowWorkspace
      target={{ kind: 'run', id, version, positions: run.positions, history: data.history, canUnlock: active }}
      flow={data.flow}
      layout={data.layout}
      chrome={chrome}
      actions={actions}
      follow={follow}
      busy={busy}
      onUnlock={() => setUndoing(undefined)}
      onUnlockedChange={setUnlocked}
      onSavedRun={saved => {
        commit({
          ...data,
          flow: saved.flow,
          layout: saved.layout,
          history: saved.history,
          status: saved.version !== undefined ? { state: { version: saved.version } } : data.status,
          run: {
            ...run,
            positions: saved.positions,
            archived: saved.archived ?? run.archived,
            status: saved.status ?? run.status,
          },
        });
      }}
      reloadFresh={reloadFresh}
      lead={() => <>
        {crumb}<h1>{run.title ?? run.id}</h1>
        <RunStatus status={run.status} />
        {run.archived && <span className="pill st-waiting">{t('archivedTag')}</span>}
        {run.link && <span className="orca"><OrcaCell run={run} /></span>}
        <span className="chip">{run.presetName}</span><span className="mono t-sub">{run.id}</span>
      </>}
      lockedActions={(badge, lockBtn) => active ? <>
        <button className="btn undo-btn" disabled={!undoable || busy} aria-expanded={undoing !== undefined}
          onClick={() => setUndoing(undoing || !undoable ? undefined : { step: undoable, version })}>↺ {t('undo')}</button>
        {run.archived
          ? <button className="btn" disabled={busy} onClick={() => void act('unarchive', {}, t('restoredDone'))}>{t('unarchive')}</button>
          : <button className="btn" disabled={busy} onClick={() => void act('archive', {}, t('archivedDone'))}>{t('archive')}</button>}
        <button className="btn danger" disabled={busy} onClick={() => { setUndoing(undefined); setDeleting({ id, title: run.title ?? run.id, version, hasOrcaLink: run.link?.type === 'orca-item' }); }}>{t('delRun')}</button>
        {badge}
        {lockBtn}
      </> : <>
        {badge}
        <button className="btn danger" disabled={busy} onClick={() => { setUndoing(undefined); setDeleting({ id, title: run.title ?? run.id, version, hasOrcaLink: run.link?.type === 'orca-item' }); }}>{t('delRun')}</button>
      </>}
      headExtra={undoing && active ? <UndoPop step={undoing.step} flow={data.flow} close={() => setUndoing(undefined)}
        confirm={() => { setUndoing(undefined); void act('undo', {}, t('undoDone'), undoing.version); }} /> : undefined}
    />
    {deleting && <DeleteRunDialog title={deleting.title} hasOrcaLink={deleting.hasOrcaLink} close={() => setDeleting(undefined)} confirm={() => void remove(deleting)} />}
  </>;
}

export function PresetView({ id, used, chrome, autoEdit, stamp, duplicate }: {
  id: string; used: number; chrome: Chrome; autoEdit: boolean; stamp: number; duplicate: (name: string) => void;
}) {
  const ui = useUi();
  const { t } = ui;
  const presetPath = '/api/presets/' + encodeURIComponent(id);
  const { data, error, etag, reload, fetchFresh, commit } = useApi<PresetDetail>(presetPath);
  const rulesRes = useApi<PresetRules>(presetPath + '/rules');
  useEffect(() => {
    if (rulesRes.data) ui.syncRulesSnapshot(id, { rules: rulesRes.data, etag: rulesRes.etag });
  }, [id, rulesRes.data, rulesRes.etag, ui.syncRulesSnapshot]);
  // Renamed from the "⋯" menu: read it again now.
  useEffect(() => { if (stamp) { void reload(); void rulesRes.reload(); } }, [stamp]);
  const [rulesAnchor, setRulesAnchor] = useState<Anchor | null>(null);
  const [unlocked, setUnlocked] = useState(autoEdit);

  if (error !== undefined && !unlocked) return <Failure message={error}><span className="mono">{id}</span></Failure>;
  if (!data) return null;
  const fetchedRules = rulesRes.data ? { rules: rulesRes.data, etag: rulesRes.etag } : undefined;
  const savedRules = ui.rulesSnapshots.get(id);
  const effectiveRules = !savedRules ? fetchedRules
    : !fetchedRules || fetchedRules.rules.version < savedRules.rules.version ? savedRules
    : fetchedRules.rules.version === savedRules.rules.version && !fetchedRules.etag && savedRules.etag
      ? { rules: fetchedRules.rules, etag: savedRules.etag }
      : fetchedRules;
  const rules = effectiveRules?.rules;
  const rulesSaving = ui.savingRules.has(id);

  async function reloadFresh(): Promise<FreshSnapshot> {
    const res = await fetchFresh();
    if (!res.ok) return res;
    return { ok: true, flow: res.data.flow, layout: res.data.layout, etag: res.etag };
  }

  return <>
    <FlowWorkspace
      target={{ kind: 'preset', id, etag, canUnlock: true }}
      flow={data.flow}
      layout={data.layout}
      defaultUnlocked={autoEdit}
      chrome={chrome}
      onUnlock={() => setRulesAnchor(null)}
      onUnlockedChange={setUnlocked}
      onSavedPreset={saved => {
        commit({ ...data, flow: saved.flow, layout: saved.layout }, saved.etag);
      }}
      reloadFresh={reloadFresh}
      lead={shownFlow => <>
        <h1>{shownFlow.name}</h1><span className="mono t-sub">{id}</span>
        <span className="chip">{t('usedBy', { n: used })}</span>
      </>}
      lockedActions={(badge, lockBtn) => <>
        <button className={'btn' + (rulesAnchor ? ' on' : '')} aria-expanded={rulesAnchor !== null}
          onClick={e => {
            if (rulesSaving && rulesAnchor) return;
            const next = anchorOf(e.currentTarget);
            setRulesAnchor(old => old ? null : next);
          }}>
          <span>{t('rulesBtn')}</span>
          {rules?.text ? <span className="n">{t('rulesVer', { n: rules.version })}</span> : null}
        </button>
        <button className="btn" onClick={() => duplicate(data.flow.name)}>{t('dup')}</button>
        {badge}
        {lockBtn}
      </>}
    />
    {rulesAnchor && <RulesPop id={id} anchor={rulesAnchor} serverRules={rules} serverEtag={effectiveRules?.etag}
      reload={rulesRes.reload} close={() => setRulesAnchor(null)} />}
  </>;
}
