import type { ReactNode } from 'react';
import { MoreButton, PlusIcon, RunStatus, Switch, useUi } from './common.js';
import { useToggleCondition } from './Conditions.js';
import type { PresetItem, RoleInfo, RunItem } from './types.js';
import { navRuns, readable } from './view.js';

const CAP = 5;
export type NavKey = 'runs' | 'presets' | 'roles' | 'conds';
export type NavFlags = Record<NavKey, boolean>;
export type View =
  | { name: 'overview' } | { name: 'roles' } | { name: 'conds' }
  | { name: 'run'; id: string } | { name: 'preset'; id: string; edit?: boolean };
export type Popover = { kind: 'role' | 'cond'; id: string } | null;

type Fold = { open: NavFlags; all: NavFlags; toggle: (key: NavKey) => void; more: (key: NavKey) => void };
type Props = Fold & {
  view: View; go: (view: View) => void;
  runs: RunItem[]; presets: PresetItem[]; roles: RoleInfo[];
  newPreset: () => void;
  isEmptyPresets?: boolean; importingExamples?: boolean; onImportExamples?: () => void;
  /** Open (or close) the panel beside a role or condition. */
  popover: Popover; openRole: (id: string) => void; openCond: (id: string) => void; selectedRole: string | null;
};

function Group<T>({ id, head, items, item, fold, keep, extra }: {
  id: NavKey; head: ReactNode; items: T[]; item: (value: T) => ReactNode; fold: Fold;
  /** Shown even past the cap. */
  keep?: (value: T) => boolean;
  extra?: ReactNode;
}) {
  const { t } = useUi();
  const open = fold.open[id], all = fold.all[id];
  return <>
    <div className="nav-g">
      <button className="chev" aria-expanded={open} aria-label={t(open ? 'navCollapse' : 'navExpand')} onClick={() => fold.toggle(id)}>
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ transform: `rotate(${open ? 90 : 0}deg)` }}>
          <path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {head}
    </div>
    {open && <div className="nav-sub">
      {(all ? items : items.filter((value, i) => i < CAP || keep?.(value))).map(item)}
      {items.length > CAP && <button className="nav-more" onClick={() => fold.more(id)}>
        {all ? t('navLess') : t('navAll', { n: items.length })}</button>}
      {extra}
    </div>}
  </>;
}

export function Nav(p: Props) {
  const { t, orcaOff, conds, menuKey } = useUi();
  const toggle = useToggleCondition();
  const runs = navRuns(p.runs, !orcaOff);
  const { view, go } = p;
  // The run being looked at stays listed, with its status, after it is archived or ended.
  const current = view.name === 'run' ? view.id : undefined;
  const extra = runs.some(r => r.id === current) ? undefined : readable(p.runs).find(r => r.id === current);
  const listed = extra ? [...runs, extra] : runs;
  const on = (value: boolean) => value ? ' on' : '';
  return <nav className="nav">
    <Group id="runs" fold={p} items={listed} keep={r => r.id === current}
      head={<button className={'nav-item' + on(view.name === 'overview')} onClick={() => go({ name: 'overview' })}>
        {t('navOverview')}<span className="cnt num">{runs.length}</span></button>}
      item={r => <div key={r.id} className={'nav-row' + on(current === r.id) + (menuKey === 'run:' + r.id ? ' open' : '')}>
        <button className={'nav-item nav-run' + on(current === r.id)} title={r.title ?? r.id}
          onClick={() => go({ name: 'run', id: r.id })}>
          <i className={'sdot' + (!orcaOff && r.orca?.status === 'needs-you' ? ' ny' : '')} />
          <span className="t">{r.title ?? r.id}</span>{r === extra && <RunStatus status={r.status} />}</button>
        <MoreButton id={r.id} />
      </div>} />
    <Group id="presets" fold={p} items={p.presets}
      head={<div className="nav-h nav-gh">{t('navPresets')}<span className="cnt num">{p.presets.length}</span>
        <button className="iconbtn navadd" title={t('newPreset')} aria-label={t('newPreset')} onClick={p.newPreset}><PlusIcon /></button></div>}
      extra={p.isEmptyPresets && p.onImportExamples ? (
        <button type="button" className="nav-more" disabled={p.importingExamples} onClick={p.onImportExamples}>
          {t('importExamplesShort')}
        </button>
      ) : undefined}
      item={preset => preset.broken
        // Same wording and colours as a damaged run in the overview; not a link.
        ? <div key={preset.id} className="nav-broken">
          <span className="mono">presets/{preset.id}</span> · {t('readErr')}：{preset.error.message}</div>
        : <div key={preset.id} className={'nav-row' + on(view.name === 'preset' && view.id === preset.id)
          + (menuKey === 'preset:' + preset.id ? ' open' : '')}>
          <button className={'nav-item nav-run' + on(view.name === 'preset' && view.id === preset.id)}
            title={preset.name} onClick={() => go({ name: 'preset', id: preset.id })}>
            <span className="t">{preset.name}</span></button>
          <MoreButton kind="preset" id={preset.id} />
        </div>} />
    <Group id="roles" fold={p} items={p.roles}
      head={<button className={'nav-item' + on(view.name === 'roles')} onClick={() => go({ name: 'roles' })}>
        {t('navRoles')}<span className="cnt num">{p.roles.length}</span></button>}
      item={role => {
        const missing = !orcaOff && role.binding.type === 'orca-bot' && role.check === 'missing';
        const busy = role.activeRuns.length;
        const open = (p.popover?.kind === 'role' && p.popover.id === role.id) || (view.name === 'roles' && p.selectedRole === role.id);
        return <button key={role.id} className={'nav-item nav-run nav-role' + on(open)} title={role.name}
          data-anchor={'role:' + role.id} onClick={() => p.openRole(role.id)}>
          <i className="role-sw" style={{ background: role.color }} /><span className="t">{role.name}</span>
          {missing ? <span className="st bad">{t('chkMissing')}</span>
            : busy ? <span className="st busy num">{t('roleBusy', { n: busy })}</span>
            : <span className="st">{t('idle')}</span>}
        </button>;
      }} />
    <Group id="conds" fold={p} items={conds}
      head={<button className={'nav-item' + on(view.name === 'conds')} onClick={() => go({ name: 'conds' })}>
        {t('navConds')}<span className="cnt num">{conds.length}</span></button>}
      item={c => <div key={c.id} data-anchor={'cond:' + c.id} title={c.name}
        className={'nav-item nav-run nav-role nav-cond' + on(p.popover?.kind === 'cond' && p.popover.id === c.id)}>
        <button className="nav-name t" onClick={() => p.openCond(c.id)}>{c.name}</button>
        <Switch small on={c.value} label={c.name} onClick={() => void toggle(c)} />
      </div>} />
  </nav>;
}
