import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Reply } from './api.js';
import type { Translate } from './i18n.js';
import type { Binding, Bots, Condition, DFlow, Layout, PresetRules, RoleInfo, Run, Status } from './types.js';
import { orcaStatus } from './view.js';

export type MenuKind = 'run' | 'preset';
export type Theme = 'light' | 'dark';
export type RulesSnapshot = { rules: PresetRules; etag?: string };
export type RulesDraft = { text: string; etag: string | undefined };
export type SaveRulesResult = { ok: true; rules: PresetRules; etag?: string } | { ok: false; fresh?: RulesSnapshot };
export type GuardBlockReason = 'conflict' | 'errors' | 'unchecked' | null;
export type GuardState = {
  dirty: boolean;
  saving: boolean;
  blockReason: GuardBlockReason;
  kind: 'preset' | 'run';
};
export type GuardController = {
  isDirty: () => boolean;
  isSaving: () => boolean;
  revert: () => void;
  saveThen: (after: () => void) => Promise<void>;
};
export type Ui = {
  t: Translate; lang: string; theme: Theme; orcaOff: boolean; showOrca: boolean; roles: ReadonlyMap<string, RoleInfo>; bots: Bots;
  /** Revision of the role library, for If-Match on writes. */
  rolesEtag?: string;
  conds: Condition[];
  /** Revision `conds` was read at. */
  condsEtag?: string;
  /** A write to the condition library, sent with its current revision. Writes run one after another. */
  writeCond: (method: string, path: string, body?: unknown, ifMatch?: string) => Promise<Reply>;
  /** Saved preset rules snapshots (updated from GET, PUT and 409 reread so failed GETs never roll back). */
  rulesSnapshots: ReadonlyMap<string, RulesSnapshot>;
  /** Record a GET /rules result into the App snapshot when its version is not older than the stored snapshot. */
  syncRulesSnapshot: (id: string, snap: RulesSnapshot) => void;
  /** Preset IDs with a rules save currently in flight. */
  savingRules: ReadonlySet<string>;
  /** Queued preset rules save with locking, snapshot update, and 409 reread. */
  saveRules: (id: string, text: string, ifMatch?: string) => Promise<SaveRulesResult>;
  /** Unsaved preset rules drafts kept across preset switches until Cancel, save, or page reload. */
  getRulesDraft: (id: string) => RulesDraft | undefined;
  setRulesDraft: (id: string, draft: RulesDraft | null) => void;
  toast: (text: string, error?: boolean) => void;
  /** Reload everything the page lists (presets, runs, roles, conditions). */
  reloadAll: () => Promise<void>;
  /** A run was written outside its own page: reload the lists and the run shown. */
  runsChanged: () => Promise<void>;
  /** Open (or close) the "⋯" menu of a run or preset beside `button`. */
  openMenu: (kind: MenuKind, id: string, broken: boolean, button: Element) => void;
  /** "kind:id" of the row whose menu is open, so it stays highlighted. */
  menuKey?: string;
  /** Register the active flow editor so the 3-way unsaved dialog can revert or save-and-continue. */
  setGuard: (ctrl: GuardController | null, state?: GuardState) => void;
  /** Leave for another view (or re-lock), asking first when something is unsaved. */
  guard: (then: () => void, mode?: 'leave' | 'lock') => void;
  openPreset: (id: string, edit?: boolean) => void;
  /** Keep a draft that lost a conflict by creating a new preset from it. */
  saveAsNew: (draft: { flow: DFlow; layout: Layout }) => void;
};
export const UiContext = createContext<Ui | null>(null);
export const useUi = (): Ui => useContext(UiContext)!;

const bindingLabels = { 'orca-bot': 'bOrca', routing: 'bRouting', human: 'bHuman', none: 'bNone' } as const;
export const bindingLabel = (binding: Binding) => bindingLabels[binding.type];
export const bindingValue = (binding: Binding): string | undefined =>
  binding.type === 'orca-bot' ? binding.bot : binding.type === 'routing' ? (binding.text.trim() ? binding.text : undefined) : undefined;

export function RoutingView({ binding }: { binding: Extract<Binding, { type: 'routing' }> }) {
  const rules = binding.rules ?? [];
  const note = binding.text.trim();
  return <div className="rview">
    {rules.length > 0 && <ul className="rlist">{rules.map((rule, i) => <li className="ritem" key={i}>
      <div className="rline"><span className="rwhen">{rule.when}</span><span className="rsep"> → </span><span className="rtarget">{rule.target}</span></div>
      {rule.note && <div className="rnote">{rule.note}</div>}
    </li>)}</ul>}
    {note && <div className="rtext">{binding.text}</div>}
  </div>;
}

export function RoleChips({ roles }: { roles: readonly { id: string; name?: string; color?: string }[] }) {
  return <span className="roles">{roles.map(r =>
    <span className="rc" key={r.id}><i style={{ background: r.color ?? 'var(--text-3)' }} />{r.name ?? r.id}</span>)}
  </span>;
}

/** Chips for node role ids, named and coloured from the role library. */
export function RoleIdChips({ ids }: { ids: readonly string[] }) {
  const { roles } = useUi();
  return <RoleChips roles={ids.map(id => roles.get(id) ?? { id })} />;
}

export function OrcaCell({ run }: { run: Run }) {
  const { t, orcaOff } = useUi();
  if (!run.link) return <span className="st-na">—</span>;
  const number = <span className="mono">#{run.link.n}</span>;
  if (orcaOff) return <>{number} <span className="pill st-na">{t('orcaOff')}</span></>;
  if (!run.orca) return number;
  const known = orcaStatus(run.orca.status);
  return <>{number} <span className={'pill ' + (known?.[1] ?? 'st-waiting')} title={run.orca.title}>
    {known ? t(known[0]) : run.orca.status}</span></>;
}

const runStatuses = { active: ['stActive', 'st-in-progress'], done: ['stDone', 'st-done'], cancelled: ['stCancelled', 'st-canceled'] } as const;
export function RunStatus({ status }: { status: Status }) {
  const { t } = useUi();
  const [key, style] = runStatuses[status];
  return <span className={'pill ' + style}>{t(key)}</span>;
}

/** The "⋯" button inside a run or preset row. */
export function MoreButton({ kind = 'run', id, broken = false }: { kind?: MenuKind; id: string; broken?: boolean }) {
  const { t, openMenu, menuKey } = useUi();
  return <button className="more" data-more={id} title={t('more')} aria-label={t('more')} aria-haspopup="dialog"
    aria-expanded={menuKey === kind + ':' + id}
    onClick={e => { e.stopPropagation(); openMenu(kind, id, broken, e.currentTarget); }}>⋯</button>;
}


type Overlay = {
  close: () => void;
  /** Aborted as soon as the overlay is dismissed or gone: what it asked for then counts for nothing. */
  signal: () => AbortSignal;
};
const overlays = new Set<Overlay>();
/** The overlay something is rendered inside, which opening it must not close. */
export const InOverlay = createContext<Overlay | null>(null);

/**
 * Menus, questions and single inputs: opening one closes the others. One that still loads is
 * registered from the start, so dismissing it cancels its request.
 */
export function useOnlyOverlay(close: () => void): Overlay {
  const parent = useContext(InOverlay);
  const latest = useRef(close);
  latest.current = close;
  const request = useRef(new AbortController());
  const [self] = useState<Overlay>(() => ({
    close: () => { request.current.abort(); latest.current(); },
    signal: () => request.current.signal,
  }));
  useEffect(() => {
    request.current = new AbortController();
    for (const other of [...overlays]) if (other !== parent && other !== self) other.close();
    overlays.add(self);
    return () => { request.current.abort(); overlays.delete(self); };
  }, []);
  return self;
}

/** A modal dialog: Esc and a click on the backdrop close it. */
export function Dialog({ title, children, footer, close }: { title: string; children?: ReactNode; footer: ReactNode; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useOnlyOverlay(close);
  useEffect(() => {
    const first = box.current?.querySelector<HTMLElement>('input,textarea,select,.btn.pri,.btn');
    first?.focus();
  }, []);
  // Rendered over the whole app, also when opened from the panel next to the left column.
  return createPortal(<div className="mask" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
    <div className="dlg" role="dialog" aria-modal="true" ref={box}>
      <h3>{title}</h3>
      {children && <div className="db">{children}</div>}
      <div className="df">{footer}</div>
    </div>
  </div>, document.querySelector('.app') ?? document.body);
}

export function Banner({ text, children }: { text: string; children: ReactNode }) {
  return <div className="banner" role="alert"><span>{text}</span><span className="sp" />{children}</div>;
}

export function Switch({ on, label, onClick, small }: { on: boolean; label: string; onClick: () => void; small?: boolean }) {
  return <button className={'sw' + (small ? ' sm' : '') + (on ? ' on' : '')} role="switch" aria-checked={on} aria-label={label}
    onClick={e => { e.stopPropagation(); onClick(); }} />;
}

export const PlusIcon = () => <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
export const XIcon = () => <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
export const LockIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);
export const UnlockIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" />
  </svg>
);

/** True while the user types in a field, where Ctrl+Z and Delete belong to the field. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/u.test(el.tagName) || el.isContentEditable);
}
