import { useEffect, useRef, useState } from 'react';
import { bindingLabel, bindingValue, RoleIdChips, RoutingView, useUi } from './common.js';
import { anchorOf, FinishPop } from './Float.js';
import type { Anchor } from './Float.js';
import type { DFlow, HistoryEntry } from './types.js';

export type Tab = 'node' | 'trail';
/** What can be done to the run shown: take an exit, or jump. Only set for an active run. */
export type RunActions = {
  currentId: string | undefined;
  next: (exit: string) => void;
  jump: (to: string, reason: string) => void;
  /** Close the run as done, with the version read when the question was opened. */
  finish: (version: number | undefined) => void;
  version: number | undefined;
  busy: boolean;
};

/** Takes the place of "End node" on the step a run can be finished from. */
function Finish({ actions }: { actions: RunActions }) {
  const { t } = useUi();
  const [asked, setAsked] = useState<{ anchor: Anchor; version: number | undefined }>();
  return <><button className="btn pri" disabled={actions.busy}
    onClick={e => setAsked(asked ? undefined : { anchor: anchorOf(e.currentTarget), version: actions.version })}>{t('finishRun')}</button>
    {asked && <FinishPop anchor={asked.anchor} close={() => setAsked(undefined)}
      confirm={() => { setAsked(undefined); actions.finish(asked.version); }} />}
  </>;
}

function JumpBox({ flow, from, to, jump, busy }: { flow: DFlow; from: string; to: string; jump: (reason: string) => void; busy: boolean }) {
  const { t } = useUi();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  useEffect(() => { setOpen(false); setReason(''); }, [to]);
  if (!open) return <div className="jumpbox"><button className="btn" onClick={() => setOpen(true)}>⚡ {t('jumpHere')}</button></div>;
  const submit = () => { if (reason.trim() && !busy) jump(reason.trim()); };
  return <div className="jumpbox"><div className="jumpform">
    <div className="path"><span>{flow.nodes[from]?.title ?? from}</span><span className="t-sub">→</span><b>{flow.nodes[to]?.title ?? to}</b></div>
    <input className="in" ref={input} placeholder={t('phReason')} value={reason} onChange={e => setReason(e.target.value)}
      onKeyDown={e => {
        // An Enter that confirms an input-method candidate does not count.
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); }
        if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
      }} />
    <div className="row"><button className="btn" onClick={() => setOpen(false)}>{t('cancel')}</button>
      <button className="btn pri" disabled={!reason.trim() || busy} onClick={submit}>⚡ {t('jumpT')}</button></div>
  </div></div>;
}

function NodeDetail({ flow, id, isCurrent, visits, jumpTo, actions }: {
  flow: DFlow; id: string; isCurrent: boolean; visits?: number; jumpTo: (id: string) => void; actions?: RunActions;
}) {
  const { t, roles, orcaOff, conds } = useUi();
  const node = flow.nodes[id]!;
  const pageName = (page: string) => flow.pages.find(p => p.id === page)?.name ?? page;
  const condOf = (cond: string) => conds.find(c => c.id === cond);
  return <>
    <div className="pb-h">{node.title}</div>
    <div><span className="mono t-sub">{id}</span> {isCurrent && <span className="pill st-in-progress">{t('current')}</span>}</div>
    <div className="kv">
      <span className="k">{t('kPage')}</span><span>{pageName(node.page)}</span>
      <span className="k">{t('kRoles')}</span><span>{node.roles.length ? node.roles.map(roleId => {
        const role = roles.get(roleId);
        const value = role && bindingValue(role.binding);
        return <div key={roleId}><RoleIdChips ids={[roleId]} />
          <div className="bind">{role ? <>
            {t(bindingLabel(role.binding))}{role.binding.type !== 'routing' && value && ' · ' + value}
            {!orcaOff && role.binding.type === 'orca-bot' && role.check === 'missing' &&
              <> <span className="pill st-needs-you">{t('chkMissing')}</span></>}
            {role.binding.type === 'routing' && <RoutingView binding={role.binding} />}
          </> : t('unknownRole')}</div></div>;
      }) : '—'}</span>
      <span className="k">{t('kOwner')}</span><span>{t(node.owner ? 'ownerYes' : 'ownerNo')}</span>
      {visits !== undefined && <><span className="k">{t('kVisits')}</span><span className="num">{t('times', { n: visits })}</span></>}
    </div>
    {node.description && <><div className="sec">{t('secDesc')}</div><div className="desc">{node.description}</div></>}
    {(node.rules?.length ?? 0) > 0 && <>
      <div className="sec">{t('secRules')}</div>
      {node.rules!.map(rule => {
        const c = condOf(rule.cond);
        const live = !!c?.value;
        return <div className={'rule ' + (live ? 'live' : 'off')} key={rule.cond}>
          <div className="rh"><b>{c ? t('ruleWhen', { c: c.name }) : t('condMissing')}</b>
            {live && <><span className="pill st-in-progress">{t('ruleLive')}</span><span className="prio">{t('rulePrio')}</span></>}</div>
          <div className="rn">{rule.note}</div>
        </div>;
      })}
    </>}
    <div className="sec">{t('secExits')}</div>
    {node.exits.length ? node.exits.map((e, i) => {
      const target = flow.nodes[e.to];
      return <div className="exit" key={i} role="button" tabIndex={0}
        onClick={() => jumpTo(e.to)} onKeyDown={ev => { if (ev.target === ev.currentTarget && ev.key === 'Enter') jumpTo(e.to); }}>
        <span className="en">{e.name}</span>
        <span className="et">{target?.title ?? e.to}
          {target && target.page !== node.page && <span className="t-sub">{pageName(target.page)}</span>}</span>
        {actions && isCurrent && target && <button className="btn sm go" disabled={actions.busy}
          onClick={ev => { ev.stopPropagation(); actions.next(e.name); }}>{t('goExit')}</button>}
      </div>;
    }) : actions && isCurrent ? <Finish key={id} actions={actions} /> : <div className="t-sub">{t('noExits')}</div>}
    {actions && !isCurrent && actions.currentId !== undefined &&
      <JumpBox flow={flow} from={actions.currentId} to={id} busy={actions.busy} jump={reason => actions.jump(id, reason)} />}
  </>;
}

const icons = { init: '●', next: '↓', jump: '⚡', undo: '↺', edit: '✎', close: '■' };

export function Trail({ flow, history, locale, jumpTo }: {
  flow: DFlow; history: HistoryEntry[]; locale: string; jumpTo: (id: string) => void;
}) {
  const { t, conds } = useUi();
  const undone = new Set(history.filter(h => h.kind === 'undo').map(h => h.undoes));
  // Titles are the snapshots taken when the step happened.
  const name = (title: string | undefined, id: string | undefined) => title ?? (id && flow.nodes[id]?.title) ?? id;
  function line(h: HistoryEntry) {
    const move = `${name(h.fromTitle, h.from)} → ${name(h.toTitle, h.to)}`;
    if (h.kind === 'init') return `${t('kInit')} · ${name(h.toTitle, h.to)}`;
    if (h.kind === 'close') return t('kClose');
    if (h.kind === 'undo') return `${t('kUndo')} · ${move}`;
    if (h.kind === 'edit') return [t('kEdit'), ...(h.moves ?? []).map(m => t('movedTo', { t: m.toTitle }))].join(' · ');
    return move;
  }
  const condName = (id: string) => conds.find(c => c.id === id)?.name ?? id;
  return <ul className="trail">{[...history].reverse().map(h => {
    const at = new Date(h.at).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    return <li key={h.seq}>
      <button className={h.kind + (undone.has(h.seq) ? ' undone' : '')} onClick={() => { if (h.to) jumpTo(h.to); }}>
        <span className="ic">{icons[h.kind]}</span>
        <span className="tl">
          <span className="ln">{line(h)}</span>
          {h.kind === 'next' && <span className="t-sub">{h.exit}{h.activeConditions?.map(c => ' · ' + t('byCond', { c: condName(c) })).join('')}</span>}
          {h.reason && <span className="why">{h.reason}</span>}
          <span className="tm num">#{h.seq} · {at}{h.actor && ' · ' + (h.actor === 'studio' ? t('actorOwner') : h.actor)}</span>
        </span>
      </button>
    </li>;
  })}</ul>;
}

export function SidePanel(props: {
  flow: DFlow; nodeId: string | undefined; isCurrent: boolean; visits?: number; history?: HistoryEntry[];
  locale: string; tab: Tab; setTab: (tab: Tab) => void; close: () => void; jumpTo: (id: string) => void;
  actions?: RunActions;
}) {
  const { t } = useUi();
  const { flow, history, jumpTo } = props;
  const tab = history ? props.tab : 'node';
  const button = (key: Tab) => <button className={'ptab' + (tab === key ? ' on' : '')} aria-pressed={tab === key}
    onClick={() => props.setTab(key)}>{t(key === 'node' ? 'tabNode' : 'tabTrail')}</button>;
  return <aside className="panel">
    <div className="ptabs">{button('node')}{history && button('trail')}<button className="pclose" onClick={props.close}>✕</button></div>
    <div className="pbody">{tab === 'trail' && history
      ? <Trail flow={flow} history={history} locale={props.locale} jumpTo={jumpTo} />
      : props.nodeId !== undefined && <NodeDetail flow={flow} id={props.nodeId} isCurrent={props.isCurrent}
        visits={props.visits} jumpTo={jumpTo} actions={props.actions} />}</div>
  </aside>;
}
