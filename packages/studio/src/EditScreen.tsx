/** Unified single-canvas workspace for presets and runs: locked browse + unlocked editing + Ctrl+S in-place save. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { enc, failure, isConflict, send } from './api.js';
import { Canvas } from './Canvas.js';
import type { Camera, EditHooks, RunPath } from './Canvas.js';
import { prepareCheck, wordIssues } from './check.js';
import { Banner, Dialog, isTyping, LockIcon, PlusIcon, UnlockIcon, useUi } from './common.js';
import type { GuardBlockReason, GuardController } from './common.js';
import type { Chrome } from './Detail.js';
import {
  addNode, addNodeAt, addPage, autoLayout, cloneDraft, deleteNode, emptyHistory, makeDraft, record, remember,
  renameNode, same, sealHistory, toLayout,
} from './editor.js';
import type { Draft, History } from './editor.js';
import { EditPanel } from './EditPanel.js';
import type { Change, EditTab } from './EditPanel.js';
import { SidePanel } from './SidePanel.js';
import type { RunActions, Tab } from './SidePanel.js';
import type { CheckResult, DFlow, HistoryEntry, Layout, Status } from './types.js';
import { pagePositions, travelled, visitCounts } from './view.js';

export type WorkspaceTarget =
  | { kind: 'preset'; id: string; etag: string | undefined; canUnlock: true }
  | { kind: 'run'; id: string; version: number | undefined; positions: string[]; history: HistoryEntry[]; canUnlock: boolean };

export type FreshSnapshot =
  | { ok: true; flow: DFlow; layout: Layout | null; etag?: string; version?: number; positions?: string[]; history?: HistoryEntry[]; runStatus?: Status }
  | { ok: false; status: number; error: string };

type CheckGeneration = {
  sig: string;
  seq: number;
  request?: Promise<CheckResult | undefined>;
  failed?: boolean;
  cancelWait?: () => void;
};

/** The check request waits for typing to stop this long in unlocked mode. */
const CHECK_DELAY = 300;
const CHECK_CANCELLED = Symbol('check cancelled');

const checkSignature = (flow: DFlow, key: string) => `${JSON.stringify(flow)}\0${key}`;

function buildDraft(flow: DFlow, layout: Layout | null): Draft {
  return makeDraft(flow, layout, id => pagePositions(flow, layout, flow.nodes[id]!.page).get(id) ?? { x: 0, y: 0 });
}

export function FlowWorkspace(props: {
  target: WorkspaceTarget;
  flow: DFlow;
  layout: Layout | null;
  defaultUnlocked?: boolean;
  chrome: Chrome;
  /** Left part of the header. */
  lead: (shownFlow: DFlow) => ReactNode;
  /** Right-side actions rendered in locked mode, receiving the check badge and lock button (null when non-unlockable). */
  lockedActions: (badge: ReactNode, lockBtn: ReactNode | null) => ReactNode;
  /** Optional extra overlay anchored inside `.head` (e.g. UndoPop in locked run mode). */
  headExtra?: ReactNode;
  /** Run step actions, only provided for active runs in locked mode. */
  actions?: RunActions;
  /** Incremented after a run step to follow the current node. */
  follow?: number;
  /** External busy flag (run step/archive/delete in locked mode). */
  busy?: boolean;
  /** Called right before entering unlocked mode (e.g. close RulesPop / UndoPop). */
  onUnlock?: () => void;
  /** Reports lock/unlock state changes to parent view. */
  onUnlockedChange?: (unlocked: boolean) => void;
  onSavedPreset?: (saved: { flow: DFlow; layout: Layout; etag?: string }) => void;
  onSavedRun?: (saved: {
    flow: DFlow; layout: Layout; version?: number; positions: string[]; history: HistoryEntry[];
    archived?: boolean; status?: Status;
  }) => void;
  reloadFresh: () => Promise<FreshSnapshot>;
}) {
  const { target, flow, layout, chrome, lead, lockedActions, headExtra, actions, follow = 0 } = props;
  const ui = useUi();
  const { t, roles, conds, setGuard } = ui;

  const [unlocked, setUnlocked] = useState(() => !!props.defaultUnlocked && target.canUnlock);
  useEffect(() => { props.onUnlockedChange?.(unlocked); }, [unlocked]);
  const initialDraft = useMemo(() => buildDraft(flow, layout), []); // Initial seed only.
  const baselineRef = useRef<Draft>(initialDraft);
  const editorRef = useRef<{ draft: Draft; history: History }>({ draft: initialDraft, history: emptyHistory() });
  const reservedRef = useRef<Set<string>>(remember(new Set<string>(), initialDraft));
  const baseEtagRef = useRef<string | undefined>(target.kind === 'preset' ? target.etag : undefined);
  const baseVersionRef = useRef<number | undefined>(target.kind === 'run' ? target.version : undefined);
  const runPositionsRef = useRef<string[]>(target.kind === 'run' ? [...target.positions] : []);
  const runHistoryRef = useRef<HistoryEntry[]>(target.kind === 'run' ? target.history : []);
  const [, setTick] = useState(0);
  const [resetNonce, resetFields] = useState(0);

  const mountedRef = useRef(true);

  const activeFlow = unlocked ? editorRef.current.draft.flow : flow;
  const activeDraft = editorRef.current.draft;
  const activeHistoryObj = editorRef.current.history;
  const activePositions = unlocked ? runPositionsRef.current : (target.kind === 'run' ? target.positions : []);
  const activeHistory = unlocked ? runHistoryRef.current : (target.kind === 'run' ? target.history : undefined);
  const current = target.kind === 'run' ? activePositions[0] : undefined;

  const runPath = useMemo((): RunPath | undefined => {
    if (target.kind !== 'run' || !activeHistory) return undefined;
    return { current: new Set(activePositions), visits: visitCounts(activeHistory), ...travelled(activeHistory) };
  }, [target.kind, activePositions, activeHistory]);

  const homePage = (current !== undefined && activeFlow.nodes[current]?.page) || activeFlow.pages[0]?.id || '';
  const [picked, setPage] = useState(homePage);
  const page = activeFlow.pages.some(p => p.id === picked) ? picked : homePage;
  const activePage = useRef(page);
  activePage.current = page;

  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<EditTab>('node');
  const [camera, setCamera] = useState<Camera>(() => ({ nonce: 1, focus: current }));
  const center = useRef<(() => { x: number; y: number }) | null>(null);
  const focusing = useRef<string | null>(null);
  const offered = useRef<{ field: Element; draft: Draft } | null>(null);
  const commitIdRef = useRef<(() => boolean) | null>(null);
  const pendingAfterRef = useRef<(() => void) | null>(null);

  const [popOpen, setPopOpen] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveTo, setMoveTo] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const nextSaveTokenRef = useRef(0);
  const currentSaveTokenRef = useRef<number | null>(null);
  const lockSave = (token: number) => {
    currentSaveTokenRef.current = token;
    setSaveBusy(true);
  };
  const unlockSave = (token: number) => {
    if (currentSaveTokenRef.current !== token) return;
    currentSaveTokenRef.current = null;
    setSaveBusy(false);
  };
  const { setPanelOpen } = chrome;

  const dirty = unlocked && !same(activeDraft, baselineRef.current);

  // Validation: runs in both locked (immediate) and unlocked (debounced) modes.
  // /api/check reads the latest run positions, even while the draft keeps its original base revision.
  const condIdSet = useMemo(() => new Set(conds.map(c => c.id)), [conds]);
  const runId = target.kind === 'run' ? target.id : undefined;
  const checkPositions = target.kind === 'run' ? target.positions : undefined;
  const checkKey = useMemo(() => JSON.stringify([
    ui.rolesEtag, [...roles.values()].map(r => [r.id, r.name, r.binding] as const).sort(([a], [b]) => a.localeCompare(b)),
    ui.condsEtag, conds.map(c => [c.id, c.name, c.value] as const).sort(([a], [b]) => a.localeCompare(b)),
    runId, checkPositions,
  ]), [ui.rolesEtag, roles, ui.condsEtag, conds, runId, checkPositions]);

  const checkSig = useMemo(() => checkSignature(activeFlow, checkKey), [activeFlow, checkKey]);
  const prepared = useMemo(() => prepareCheck(activeFlow, t), [activeFlow, t]);
  const [checked, setChecked] = useState<{ sig: string; result?: CheckResult }>();
  const checkedRef = useRef<{ sig: string; result?: CheckResult } | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const currentCheck = useRef<CheckGeneration>({ sig: checkSig, seq: 0 });
  const checkScope = useRef({ unlocked, flow, key: checkKey });

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      currentSaveTokenRef.current = null;
      currentCheck.current.cancelWait?.();
    };
  }, []);

  const activateCheck = useCallback((sig: string, retry = false) => {
    const old = currentCheck.current;
    // Retire the old request before considering any cached result, including on undo.
    if (old.sig !== sig || retry) {
      currentCheck.current = { sig, seq: old.seq + 1 };
      old.cancelWait?.();
    }
    return currentCheck.current;
  }, []);

  useLayoutEffect(() => {
    const previous = currentCheck.current;
    const retry = checkScope.current.unlocked !== unlocked && previous.sig === checkSig && previous.failed === true;
    checkScope.current = { unlocked, flow, key: checkKey };
    // A mode switch can retry a failed check, but still shares any in-flight check for this signature.
    activateCheck(checkSig, retry);
  }, [unlocked, flow, checkKey, checkSig, activateCheck]);

  const isCurrentCheck = useCallback(({ sig, seq }: CheckGeneration) => {
    const scope = checkScope.current;
    return mountedRef.current && seq === currentCheck.current.seq && sig === currentCheck.current.sig
      // The draft ref changes synchronously, possibly before React commits its next render.
      && sig === checkSignature(scope.unlocked ? editorRef.current.draft.flow : scope.flow, scope.key);
  }, []);

  const requestCheck = useCallback((check: CheckGeneration, checkedFlow: DFlow, id: string | undefined) => {
    if (!isCurrentCheck(check)) return Promise.resolve(undefined);
    const cached = checkedRef.current;
    if (cached?.sig === check.sig && cached.result !== undefined) return Promise.resolve(cached.result);
    return check.request ??= send('POST', '/api/check', { flow: checkedFlow, ...(id === undefined ? {} : { runId: id }) })
      .then(reply => {
        if (!isCurrentCheck(check)) return undefined;
        const result = reply.ok ? reply.body as CheckResult : undefined;
        check.failed = result === undefined;
        const next = { sig: check.sig, result };
        checkedRef.current = next;
        setChecked(next);
        return result;
      });
  }, [isCurrentCheck]);

  useEffect(() => {
    const check = currentCheck.current;
    if (checkedRef.current?.sig === checkSig && checkedRef.current.result !== undefined) return;
    const run = () => { void requestCheck(check, prepared.flow, runId); };
    if (!unlocked) {
      run();
      return;
    }
    const timer = setTimeout(run, CHECK_DELAY);
    return () => clearTimeout(timer);
  }, [checkSig, attempt, unlocked]);

  function retryCheck() {
    const check = currentCheck.current;
    if (check.sig === checkSig && check.request && !check.failed) return;
    activateCheck(checkSig, true);
    checkedRef.current = undefined;
    setChecked(undefined);
    setAttempt(n => n + 1);
  }

  const answer = checked?.sig === checkSig ? checked : undefined;
  const result = answer?.result;
  const unchecked = answer !== undefined && result === undefined;

  const issues = useMemo(() => {
    const server = result ? wordIssues(result, activeFlow, roles, condIdSet, t) : [];
    return [...prepared.local, ...server].sort((a, b) => Number(a.level !== 'err') - Number(b.level !== 'err'));
  }, [prepared, result, activeFlow, roles, condIdSet, t]);
  const errors = issues.filter(i => i.level === 'err').length;
  const warnings = issues.length - errors;
  const badKey = issues.filter(i => i.level === 'err' && i.node !== undefined).map(i => i.node).join(' ');
  const bad = useMemo(() => new Set(badKey ? badKey.split(' ') : []), [badKey]);

  const blockReason: GuardBlockReason = conflict ? 'conflict' : errors > 0 ? 'errors' : !result ? 'unchecked' : null;

  const put = useCallback((draft: Draft, history: History) => {
    editorRef.current = { draft, history };
    setTick(v => v + 1);
  }, []);

  const change: Change = (mutate, key) => {
    if (!unlocked || currentSaveTokenRef.current !== null) return;
    const { draft: now, history: past } = editorRef.current;
    const next = cloneDraft(now);
    mutate(next);
    if (same(now, next)) return;
    remember(reservedRef.current, next);
    put(next, record(past, { d: now, sel: selected, page }, key, Date.now()));
  };

  function step(from: 'past' | 'future') {
    if (!unlocked || currentSaveTokenRef.current !== null) return;
    const { draft: now, history: h } = editorRef.current;
    const stack = [...h[from]];
    const snap = stack.pop();
    if (!snap) return;
    const here = { d: now, sel: selected, page };
    put(snap.d, from === 'past'
      ? { past: stack, future: [...h.future, here], lastKey: null, lastAt: 0 }
      : { past: [...h.past, here], future: stack, lastKey: null, lastAt: 0 });
    setSelected(snap.sel !== null && snap.d.flow.nodes[snap.sel] ? snap.sel : null);
    setPage(snap.page);
  }

  const look = (focus?: string, animate = false) =>
    setCamera(c => ({ nonce: c.nonce + 1, ...(focus === undefined ? {} : { focus }), animate }));
  const select = useCallback((id: string) => { setSelected(id); setTab('node'); setPanelOpen(true); }, [setPanelOpen]);
  const activeFlowRef = useRef(activeFlow);
  activeFlowRef.current = activeFlow;
  const jumpTo = useCallback((id: string) => {
    const node = activeFlowRef.current.nodes[id];
    if (!node) return;
    const samePage = node.page === activePage.current;
    setPage(node.page);
    select(id);
    look(id, samePage);
  }, [select]);

  function goCurrent() {
    const node = current === undefined ? undefined : activeFlowRef.current.nodes[current];
    if (!node) return;
    const samePage = node.page === activePage.current;
    setPage(node.page);
    setSelected(null);
    setTab('node');
    look(current, samePage);
  }

  // After a run step in locked mode, follow the current node.
  const followed = useRef(follow);
  useEffect(() => {
    if (followed.current === follow) return;
    followed.current = follow;
    goCurrent();
  }, [follow]);

  function openPage(id: string) {
    setPage(id);
    setSelected(null);
    look(undefined, false);
  }

  // Focus helper for newly created nodes/exits/rules.
  const [, setFocusRequests] = useState(0);
  const focus = (selector: string) => {
    focusing.current = selector;
    setFocusRequests(n => n + 1);
  };
  useEffect(() => {
    if (focusing.current === null) return;
    const field = document.querySelector<HTMLInputElement>(focusing.current);
    if (!field) return;
    focusing.current = null;
    field.focus();
    field.select?.();
    offered.current = { field, draft: editorRef.current.draft };
  });

  function newNode() {
    let id = '';
    const at = center.current?.() ?? { x: 0, y: 0 };
    change(d => { id = addNode(d, page, t('newNode'), at, reservedRef.current); });
    select(id);
    focus('#f-title');
    look(id, true);
  }

  function newPage() {
    let id = '';
    change(d => { id = addPage(d, t('addPage')); });
    setPage(id);
    setSelected(null);
    setTab('flow');
    look(undefined, false);
  }

  function unlock() {
    if (!target.canUnlock || props.busy || currentSaveTokenRef.current !== null) return;
    props.onUnlock?.();
    const snap = buildDraft(flow, layout);
    baselineRef.current = snap;
    editorRef.current = { draft: snap, history: emptyHistory() };
    reservedRef.current = remember(new Set<string>(), snap);
    if (target.kind === 'preset') {
      baseEtagRef.current = target.etag;
    } else {
      baseVersionRef.current = target.version;
      runPositionsRef.current = [...target.positions];
      runHistoryRef.current = target.history;
    }
    setConflict(false);
    setPopOpen(false);
    setUnlocked(true);
  }

  function requestLock() {
    if (currentSaveTokenRef.current !== null) return;
    ui.guard(() => {
      setConflict(false);
      setPopOpen(false);
      setUnlocked(false);
    }, 'lock');
  }

  const saveRef = useRef<(opts?: { to?: string; after?: () => void; fromShortcut?: boolean }) => Promise<void>>(() => Promise.resolve());
  saveRef.current = async (opts?: { to?: string; after?: () => void; fromShortcut?: boolean }) => {
    if (!unlocked || currentSaveTokenRef.current !== null) return;
    const myToken = ++nextSaveTokenRef.current;

    // 1. If Node ID field has uncommitted text, validate and commit it first.
    const flowBeforeCommit = editorRef.current.draft.flow;
    const prevChecked = checkedRef.current;
    let renamedByCommit = false;
    if (commitIdRef.current) {
      const ok = commitIdRef.current();
      if (!ok) return;
      renamedByCommit = editorRef.current.draft.flow !== flowBeforeCommit;
    }

    const now = editorRef.current.draft;
    const isDirtyNow = !same(now, baselineRef.current);

    // 2. Conflict blocks saving.
    if (conflict) {
      if (opts?.fromShortcut) document.querySelector<HTMLElement>('.banner button')?.focus();
      return;
    }

    // 3. No unsaved changes: do not send a redundant PUT.
    if (!isDirtyNow) {
      opts?.after?.();
      return;
    }

    // 4. Structure check must be complete, valid, and up to date.
    const nowPrepared = prepareCheck(now.flow, t);
    if (nowPrepared.local.length > 0) {
      setPopOpen(true);
      return;
    }
    const nowSig = checkSignature(now.flow, checkKey);
    // An unblurred ID is committed synchronously, before the debounced effect sees the new draft.
    const check = activateCheck(nowSig);
    let effectiveResult = checkedRef.current?.sig === nowSig ? checkedRef.current.result : undefined;

    if (renamedByCommit && effectiveResult === undefined) {
      const prevSig = checkSignature(flowBeforeCommit, checkKey);
      if (!prevChecked || prevChecked.sig !== prevSig || !prevChecked.result) {
        if (issues.length > 0) setPopOpen(true);
        return;
      }
      const prevErrors = wordIssues(prevChecked.result, flowBeforeCommit, roles, condIdSet, t).filter(i => i.level === 'err').length;
      if (prevErrors > 0) {
        setPopOpen(true);
        return;
      }
      // Detach this save's wait on supersession without waiting for the shared request to finish.
      lockSave(myToken);
      const answer = await new Promise<CheckResult | undefined | typeof CHECK_CANCELLED>(settle => {
        const cancel = () => {
          check.cancelWait = undefined;
          unlockSave(myToken);
          settle(CHECK_CANCELLED);
        };
        check.cancelWait = cancel;
        void requestCheck(check, nowPrepared.flow, runId).then(result => {
          if (check.cancelWait !== cancel) return;
          check.cancelWait = undefined;
          settle(result);
        });
      });
      if (answer === CHECK_CANCELLED || !mountedRef.current || currentSaveTokenRef.current !== myToken) return;
      effectiveResult = answer;
      // The check signature also covers roles, conditions and positions. Do not resume this
      // save if a poll changed any dependency while we were waiting.
      if (!isCurrentCheck(check) || editorRef.current.draft !== now || !effectiveResult) {
        unlockSave(myToken);
        return;
      }
    }
    if (!effectiveResult) {
      if (issues.length > 0) setPopOpen(true);
      return;
    }
    if (wordIssues(effectiveResult, now.flow, roles, condIdSet, t).some(i => i.level === 'err')) {
      unlockSave(myToken);
      setPopOpen(true);
      return;
    }

    // 5. Run deleted current node: ask where the run continues.
    const curPos = target.kind === 'run' ? runPositionsRef.current[0] : undefined;
    if (target.kind === 'run' && curPos !== undefined && !now.flow.nodes[curPos] && opts?.to === undefined) {
      unlockSave(myToken);
      pendingAfterRef.current = opts?.after ?? null;
      setMoveTo(Object.keys(now.flow.nodes)[0] ?? '');
      setMoving(true);
      return;
    }

    setMoving(false);
    const after = opts?.after ?? pendingAfterRef.current ?? undefined;
    lockSave(myToken);
    const body = { flow: now.flow, layout: toLayout(now) };
    const reply = target.kind === 'preset'
      ? await send('PUT', '/api/presets/' + enc(target.id), body, baseEtagRef.current)
      : await send('PUT', `/api/runs/${enc(target.id)}/flow`, {
        ...body,
        expectedVersion: baseVersionRef.current,
        ...(opts?.to === undefined ? {} : { move: { from: curPos, to: opts.to } }),
      });
    if (!mountedRef.current || currentSaveTokenRef.current !== myToken) return;

    if (reply.ok) {
      pendingAfterRef.current = null;
      if (target.kind === 'preset') {
        const savedBody = (reply.body ?? {}) as { flow?: DFlow; layout?: Layout | null };
        const nextFlow = savedBody.flow ?? now.flow;
        const nextLayout = savedBody.layout ?? toLayout(now);
        const nextEtag = reply.etag ?? baseEtagRef.current;
        baseEtagRef.current = nextEtag;
        const normalized = buildDraft(nextFlow, nextLayout);
        baselineRef.current = normalized;
        editorRef.current = { draft: normalized, history: sealHistory(editorRef.current.history) };
        remember(reservedRef.current, normalized);
        props.onSavedPreset?.({ flow: nextFlow, layout: nextLayout, etag: nextEtag });
      } else {
        const savedRun = (reply.body ?? {}) as {
          flow?: DFlow; layout?: Layout; history?: HistoryEntry[]; archived?: boolean;
          state?: { version?: number; status?: Status; positions?: { node: string }[] };
        };
        const nextFlow = savedRun.flow ?? now.flow;
        const nextLayout = savedRun.layout ?? toLayout(now);
        const nextVersion = typeof savedRun.state?.version === 'number'
          ? savedRun.state.version
          : (baseVersionRef.current !== undefined ? baseVersionRef.current + 1 : undefined);
        const nextPositions = Array.isArray(savedRun.state?.positions)
          ? savedRun.state.positions.map(p => p.node)
          : (opts?.to !== undefined ? [opts.to] : runPositionsRef.current);
        const nextHistory = Array.isArray(savedRun.history) ? savedRun.history : runHistoryRef.current;
        baseVersionRef.current = nextVersion;
        runPositionsRef.current = nextPositions;
        runHistoryRef.current = nextHistory;
        const normalized = buildDraft(nextFlow, nextLayout);
        baselineRef.current = normalized;
        editorRef.current = { draft: normalized, history: sealHistory(editorRef.current.history) };
        remember(reservedRef.current, normalized);
        props.onSavedRun?.({
          flow: nextFlow, layout: nextLayout, version: nextVersion,
          positions: nextPositions, history: nextHistory,
          archived: savedRun.archived, status: savedRun.state?.status,
        });
      }
      setConflict(false);
      unlockSave(myToken);
      setTick(v => v + 1);
      ui.toast(t('saved'));
      void ui.reloadAll();
      after?.();
      return;
    }

    unlockSave(myToken);
    pendingAfterRef.current = null;
    const err = failure(reply);
    if (reply.status === 409 || isConflict(err)) {
      setConflict(true);
    } else if (err.code === 'MOVE_REQUIRED') {
      pendingAfterRef.current = after ?? null;
      setMoveTo(Object.keys(now.flow.nodes)[0] ?? '');
      setMoving(true);
    } else if (err.code === 'CHECK_FAILED' && isCurrentCheck(check)) {
      const nextCheck = { sig: nowSig, result: { errors: err.errors ?? [], warnings: err.warnings ?? [] } };
      checkedRef.current = nextCheck;
      setChecked(nextCheck);
      setPopOpen(true);
    } else {
      ui.toast(err.status === 0 ? t('readErr') : err.message, true);
    }
  };

  async function reloadAfterConflict() {
    if (currentSaveTokenRef.current !== null) return;
    const myToken = ++nextSaveTokenRef.current;
    lockSave(myToken);
    const fresh = await props.reloadFresh();
    if (!mountedRef.current || currentSaveTokenRef.current !== myToken) return;
    unlockSave(myToken);
    if (!fresh.ok) {
      ui.toast(fresh.status === 0 ? t('readErr') : fresh.error, true);
      return;
    }
    const snap = buildDraft(fresh.flow, fresh.layout);
    baselineRef.current = snap;
    editorRef.current = { draft: snap, history: emptyHistory() };
    reservedRef.current = remember(new Set<string>(), snap);
    if (target.kind === 'preset') {
      baseEtagRef.current = fresh.etag;
    } else {
      baseVersionRef.current = fresh.version;
      runPositionsRef.current = fresh.positions ?? [];
      runHistoryRef.current = fresh.history ?? [];
      if (fresh.runStatus !== undefined && fresh.runStatus !== 'active') {
        setPopOpen(false);
        setUnlocked(false);
      }
    }
    setConflict(false);
    resetFields(n => n + 1);
  }

  // Register GuardController with App for 3-way unsaved dialog and beforeunload.
  const unlockedRef = useRef(unlocked);
  unlockedRef.current = unlocked;
  const controller = useMemo<GuardController>(() => ({
    isDirty: () => unlockedRef.current && !same(editorRef.current.draft, baselineRef.current),
    isSaving: () => currentSaveTokenRef.current !== null,
    revert: () => {
      const base = cloneDraft(baselineRef.current);
      editorRef.current = { draft: base, history: emptyHistory() };
      pendingAfterRef.current = null;
      setMoving(false);
      setConflict(false);
      resetFields(n => n + 1);
    },
    saveThen: after => saveRef.current({ after }),
  }), []);

  useEffect(() => {
    setGuard(controller, { dirty, saving: saveBusy, blockReason, kind: target.kind });
  }, [setGuard, controller, dirty, saveBusy, blockReason, target.kind]);

  useEffect(() => () => {
    setGuard(null);
  }, [setGuard]);

  // Document-level keyboard shortcuts while unlocked: Ctrl/Cmd+S (even inside inputs), Ctrl+Z/Y, Delete.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = e => {
    if (!unlocked || currentSaveTokenRef.current !== null || document.querySelector('.mask')) return;
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 's') {
      e.preventDefault();
      if (e.isComposing || e.keyCode === 229) return;
      void saveRef.current({ fromShortcut: true });
      return;
    }
    const undoing = (e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y');
    const untouched = offered.current?.field === e.target && offered.current?.draft === editorRef.current.draft;
    if (isTyping(e.target) && !(undoing && untouched)) return;
    if (undoing) {
      e.preventDefault();
      step(key === 'y' || e.shiftKey ? 'future' : 'past');
    } else if (e.key === 'Delete' && selected !== null && editorRef.current.draft.flow.nodes[selected]) {
      change(d => deleteNode(d, selected));
      setSelected(null);
    }
  };
  useEffect(() => {
    if (!unlocked) return;
    const listen = (e: KeyboardEvent) => keys.current(e);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, [unlocked]);

  // Canvas edit hooks (only passed when unlocked).
  const hooks = useRef<Pick<EditHooks, 'move' | 'connect' | 'drop'>>(null!);
  hooks.current = {
    move: (id, at) => change(d => { d.pos[id] = at; }),
    connect: (from, to) => {
      const exits = editorRef.current.draft.flow.nodes[from]!.exits;
      const existing = exits.findIndex(e => e.to === to);
      if (existing < 0) change(d => { d.flow.nodes[from]!.exits.push({ name: '', to }); });
      select(from);
      focus('#ex-' + (existing < 0 ? exits.length : existing));
    },
    drop: (from, at) => {
      const index = editorRef.current.draft.flow.nodes[from]!.exits.length;
      change(d => { d.flow.nodes[from]!.exits.push({ name: '', to: addNodeAt(d, page, t('newNode'), at, reservedRef.current) }); });
      select(from);
      focus('#ex-' + index);
    },
  };

  const tools = <fieldset className="lock" disabled={saveBusy}>
    <button className="btn" onClick={newNode}><PlusIcon /> {t('addNode')}</button>
    <button className="btn" onClick={() => { change(d => { autoLayout(d, page); }); look(undefined, true); }}>{t('autoLayout')}</button>
  </fieldset>;

  const editHooks: EditHooks | undefined = unlocked ? {
    bad, tools, locked: saveBusy,
    move: (id, at) => hooks.current.move(id, at),
    connect: (from, to) => hooks.current.connect(from, to),
    drop: (from, at) => hooks.current.drop(from, at),
  } : undefined;

  const canvasLayout = useMemo(() => (unlocked ? toLayout(activeDraft) : layout), [unlocked, activeDraft, layout]);

  // Check badge: in unlocked mode always show full status; in locked mode reveal only on errors/warnings.
  const hasIssues = errors > 0 || warnings > 0;
  useEffect(() => {
    if (!unlocked && !hasIssues && popOpen) setPopOpen(false);
  }, [unlocked, hasIssues, popOpen]);
  const togglePop = () => setPopOpen(v => !v);
  const issueBadge = errors
    ? <button className="chkbtn err" aria-expanded={popOpen} onClick={togglePop}>
      ✕ {t('chkErr', { n: errors })}{warnings > 0 && ' · ' + t('chkWarn', { n: warnings })}</button>
    : warnings
      ? <button className="chkbtn warn" aria-expanded={popOpen} onClick={togglePop}>! {t('chkWarn', { n: warnings })}</button>
      : null;
  const badge = unlocked
    ? (unchecked
      ? <button className="chkbtn warn" onClick={retryCheck}>↻ {t('chkNone')}</button>
      : issueBadge ?? (result ? <span className="chkbtn ok">✓ {t('chkPass')}</span> : null))
    : issueBadge;

  const lockBtn = target.canUnlock
    ? <button className="btn" disabled={props.busy} aria-pressed={true} title={t('unlockTip')} onClick={unlock}>
      <LockIcon /> {t('locked')}</button>
    : null;

  const currentPage = current !== undefined ? activeFlow.nodes[current]?.page : undefined;
  const shownNode = selected !== null && activeFlow.nodes[selected] ? selected
    : current !== undefined && activeFlow.nodes[current] ? current
    : Object.keys(activeFlow.nodes).find(id => activeFlow.nodes[id]!.page === page);
  const sideTab: Tab = tab === 'trail' ? 'trail' : 'node';

  return <>
    <div className="head">
      {lead(activeFlow)}
      <span className="sp" />
      <span className="acts">
        {unlocked ? <>
          {badge}
          <button className="btn" title="Ctrl+Z" disabled={saveBusy || !activeHistoryObj.past.length}
            onClick={() => step('past')}>↶ {t('undoEdit')}</button>
          <button className="btn" title="Ctrl+Shift+Z" disabled={saveBusy || !activeHistoryObj.future.length}
            onClick={() => step('future')}>↷ {t('redoEdit')}</button>
          <button className="btn pri" disabled={!dirty || errors > 0 || !result || saveBusy || conflict}
            onClick={() => void saveRef.current()}>{t('save')}</button>
          <button className="btn on" disabled={saveBusy} aria-pressed={false} title={t('lockTip')} onClick={requestLock}>
            <UnlockIcon /> {t('unlocked')}</button>
        </> : lockedActions(badge, lockBtn)}
      </span>
      {popOpen && issues.length > 0 && <div className="chkpop">
        {errors > 0 && <div className="top-note">{t('chkBlocked')}</div>}
        {issues.map((issue, i) => <button className="ci" key={i} onClick={() => {
          setPopOpen(false);
          if (issue.node !== undefined) jumpTo(issue.node);
        }}><span className={'lv ' + issue.level}>{issue.level === 'err' ? '✕' : '!'}</span><span>{issue.text}</span></button>)}
      </div>}
      {!unlocked && headExtra}
    </div>
    {unlocked && conflict && (target.kind === 'preset'
      ? <Banner text={t('conflictPreset')}>
        <button className="btn sm" disabled={saveBusy} onClick={() => ui.saveAsNew({ flow: activeDraft.flow, layout: toLayout(activeDraft) })}>{t('saveAsNew')}</button>
        <button className="btn sm" disabled={saveBusy} onClick={() => void reloadAfterConflict()}>{t('reload')}</button>
      </Banner>
      : <Banner text={t('conflictRun')}>
        <button className="btn sm" disabled={saveBusy} onClick={() => void reloadAfterConflict()}>{t('reload')}</button>
      </Banner>)}
    {(unlocked || activeFlow.pages.length > 1) && <div className="tabs">
      {activeFlow.pages.map(p =>
        <button key={p.id} className={'tab' + (page === p.id ? ' on' : '')} aria-pressed={page === p.id} onClick={() => openPage(p.id)}>
          {p.name}{currentPage === p.id && <span className="here" />}</button>)}
      {unlocked && <button className="tab add" disabled={saveBusy} onClick={newPage}>+ {t('addPage')}</button>}
    </div>}
    <div className={'detail' + (chrome.panelOpen ? '' : ' no-panel')}>
      <Canvas flow={activeFlow} layout={canvasLayout} page={page} run={runPath} selected={selected} camera={camera}
        select={select} jumpTo={jumpTo} legendOpen={!unlocked && chrome.legendOpen} toggleLegend={chrome.toggleLegend}
        conds={conds} reopen={chrome.panelOpen ? undefined : () => setPanelOpen(true)} panelOpen={chrome.panelOpen}
        edit={editHooks} bad={bad} centerRef={center}
        goCurrent={current !== undefined && activeFlow.nodes[current] ? (unlocked ? () => jumpTo(current) : goCurrent) : undefined} />
      {chrome.panelOpen && (unlocked
        ? <EditPanel locked={saveBusy} draft={activeDraft} selected={selected} tab={tab} setTab={setTab}
          resetNonce={resetNonce}
          isRun={target.kind === 'run'} history={activeHistory} locale={chrome.locale} jumpTo={jumpTo}
          change={change} focus={focus} newPage={newPage} removed={() => setSelected(null)} close={() => setPanelOpen(false)}
          commitIdRef={commitIdRef}
          rename={(from, to) => { change(d => renameNode(d, from, to)); setSelected(to); }}
          movePage={(id, next) => { change(d => { d.flow.nodes[id]!.page = next; }); setPage(next); look(id, false); }} />
        : <SidePanel flow={activeFlow} nodeId={shownNode}
          isCurrent={shownNode !== undefined && (runPath?.current.has(shownNode) ?? false)}
          visits={runPath && shownNode !== undefined ? runPath.visits.get(shownNode) ?? 0 : undefined}
          history={activeHistory} locale={chrome.locale} tab={sideTab} setTab={tNext => setTab(tNext)}
          close={() => setPanelOpen(false)} jumpTo={jumpTo} actions={actions} />)}
    </div>
    {moving && <Dialog title={t('moveT')} close={() => { pendingAfterRef.current = null; setMoving(false); }} footer={<>
      <button className="btn" onClick={() => { pendingAfterRef.current = null; setMoving(false); }}>{t('cancel')}</button>
      <button className="btn pri" disabled={!activeDraft.flow.nodes[moveTo]} onClick={() => void saveRef.current({ to: moveTo })}>{t('moveConfirm')}</button></>}>
      <p className="muted">{t('moveBody')}</p>
      <select className="dd" aria-label={t('moveBody')} value={moveTo} onChange={e => setMoveTo(e.target.value)}>
        {activeDraft.flow.pages.map(p => <optgroup label={p.name} key={p.id}>
          {Object.entries(activeDraft.flow.nodes).filter(([, n]) => n.page === p.id).map(([id, n]) =>
            <option value={id} key={id}>{id} · {n.title}</option>)}</optgroup>)}
      </select>
    </Dialog>}
  </>;
}
