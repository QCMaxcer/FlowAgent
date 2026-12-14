import {
  Background, BackgroundVariant, BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Panel, Position,
  ReactFlow, useReactFlow, useViewport,
} from '@xyflow/react';
import type {
  Connection, Edge, EdgeProps, Node, NodeProps, OnConnectEnd, OnNodesChange, ReactFlowInstance,
} from '@xyflow/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { RoleIdChips, useUi } from './common.js';
import { pageGeometry } from './route.js';
import type { Side } from './route.js';
import type { Condition, DFlow, Layout } from './types.js';
import { exitKey, fitViewport, jumpGeometry, labelArea, NODE_H, NODE_W, pagePositions } from './view.js';

/** A request to move the camera: fit the page, or centre `focus`. A new nonce applies it once. */
export type Camera = { nonce: number; focus?: string; animate?: boolean };
export type RunPath = {
  current: ReadonlySet<string>; visits: ReadonlyMap<string, number>;
  exits: ReadonlySet<string>; jumps: { from: string; to: string }[];
};
export type EditHooks = {
  /** Nodes with a structure error. */
  bad: ReadonlySet<string>;
  /** Set while saving: nothing on the canvas can be changed. */
  locked: boolean;
  move: (id: string, at: { x: number; y: number }) => void;
  connect: (from: string, to: string) => void;
  /** A new exit dragged from `from` was released on empty canvas, at this flow position. */
  drop: (from: string, at: { x: number; y: number }) => void;
  tools: ReactNode;
};

type StepData = {
  id: string; title: string; roles: string[]; owner: boolean; end: boolean;
  current: boolean; visited: boolean; selected: boolean; visits: number; bad: boolean; editing: boolean;
  rules: number; live: boolean;
  portals: { name: string; to: string; page: string }[];
  longs: { name: string; to: string; fade: boolean }[];
  side: { side: Side; off: boolean };
  select: (id: string) => void; jumpTo: (id: string) => void;
};
type StepNode = Node<StepData, 'step'>;
type LinkData = { d: string; labelX: number; labelY: number; label: string; done: boolean; jump: boolean; hi: boolean; fade: boolean };
type LinkEdge = Edge<LinkData, 'link'>;

function Step({ data }: NodeProps<StepNode>) {
  const { t } = useUi();
  const classes = ['node', data.current && 'current', data.visited && !data.current && 'visited',
    data.end && 'end', data.selected && 'sel', data.bad && 'bad'].filter(Boolean).join(' ');
  const tags = [
    ...data.longs.map(l => <button className={'portal long nodrag nopan' + (l.fade ? ' fade' : '')} key={'l' + l.name + l.to}
      onClick={e => { e.stopPropagation(); data.jumpTo(l.to); }}>↪ {l.name} · {l.to}</button>),
    ...data.portals.map(p => <button className="portal nodrag nopan" key={'p' + p.name + p.to}
      onClick={e => { e.stopPropagation(); data.jumpTo(p.to); }}>↗ {p.name} · {p.page}</button>),
  ];
  return <div className={classes} data-id={data.id} tabIndex={0} role="button" aria-pressed={data.selected}
    onKeyDown={e => {
      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); data.select(data.id); }
    }}>
    <span className="nid">{data.id}</span>
    <div className="nt" title={data.title}>{data.title}</div>
    <div className="nm">
      <RoleIdChips ids={data.roles} />
      {data.owner && <span className="owner">{t('ownerTag')}</span>}
      {data.rules > 0 && <span className={'cbadge' + (data.live ? ' live' : '')}>{t('navConds')}</span>}
      {data.visits > 1 && <span className="vis num">{t('times', { n: data.visits })}</span>}
    </div>
    {tags.length > 0 && <div className={`portals ${data.side.side}${data.side.off ? ' off' : ''}`}>{tags}</div>}
    <Handle type="target" position={Position.Top} className="hall" isConnectableStart={false} isConnectable={data.editing} />
    <Handle type="source" position={Position.Bottom} className={data.editing && !data.end ? 'hdl' : 'hdl-off'}
      isConnectable={data.editing && !data.end} />
  </div>;
}

function Link({ data, markerEnd }: EdgeProps<LinkEdge>) {
  const { t, theme } = useUi();
  const colors = PALETTE[theme];
  const { d, labelX, labelY, label, done, jump, hi, fade } = data!;
  const stroke = jump ? colors.jump : hi ? colors.hi : done ? colors.done : colors.idle;
  return <>
    <BaseEdge path={d} markerEnd={markerEnd} interactionWidth={0}
      style={{ stroke, strokeWidth: hi || done || jump ? 2 : 1.3, opacity: fade ? 0.18 : 1 }}
      className={jump ? 'link-jump' : undefined} />
    <EdgeLabelRenderer>
      <div className={'elabel' + (jump ? ' jump' : done ? ' done' : '') + (hi ? ' hi' : '') + (fade ? ' fade' : '')}
        style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
        {jump ? '⚡ ' + t('kJump') : label || '—'}</div>
    </EdgeLabelRenderer>
  </>;
}

const nodeTypes = { step: Step };
const edgeTypes = { link: Link };
const PALETTE = {
  light: { dots: '#D5D2C8', idle: '#BCB8AD', done: '#4B4740', jump: '#A8751A', hi: '#A3442B' },
  dark: { dots: '#363530', idle: '#615E56', done: '#C7C1B5', jump: '#D6B575', hi: '#D97757' },
} as const;
const arrow = (color: string) => ({ type: MarkerType.ArrowClosed, color, width: 14, height: 14 });
const EASE_OUT = (t: number) => 1 - (1 - t) ** 3;
const ZOOM_MS = 200;
const MOVE_MS = 360;

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch { return false; }
}
function transitionOptions(duration: number, smooth = true) {
  const ms = duration > 0 && !prefersReducedMotion() ? duration : 0;
  return ms > 0 ? { duration: ms, ease: EASE_OUT, interpolate: smooth ? 'smooth' as const : 'linear' as const } : { duration: 0 };
}

function Controls({ onFit, longTags, setLongTags, canSmooth }: {
  onFit: () => void; longTags: boolean; setLongTags: (v: boolean) => void; canSmooth: () => boolean;
}) {
  const { t } = useUi();
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return <Panel position="bottom-left" className="ctrls">
    <button aria-label="−" onClick={() => void flow.zoomOut(transitionOptions(ZOOM_MS, canSmooth()))}>−</button>
    <span className="num">{Math.round(zoom * 100)}%</span>
    <button aria-label="+" onClick={() => void flow.zoomIn(transitionOptions(ZOOM_MS, canSmooth()))}>+</button>
    <button title={t('fit')} aria-label={t('fit')} onClick={onFit}>⤢</button>
    <button className="tbtn" aria-pressed={longTags} onClick={() => setLongTags(!longTags)}>{t('longTags')}</button>
  </Panel>;
}

function Legend({ open, toggle }: { open: boolean; toggle: () => void }) {
  const { t, theme } = useUi();
  const colors = PALETTE[theme];
  return <Panel position="bottom-right">
    {open && <div className="legend">
      <div><span className="lg-sw lg-current" />{t('lgCurrent')}</div>
      <div><span className="lg-sw lg-visited" />{t('lgVisited')}</div>
      <div><svg width="26" height="10"><path d="M0,5H26" stroke={colors.jump} strokeWidth="2" strokeDasharray="5 3" /></svg>{t('lgJump')}</div>
      <div><span className="lg-sw lg-end" />{t('lgEnd')}</div>
      <div><span className="portal">↗</span>{t('lgPortal')}</div>
    </div>}
    <button className="legend-btn" aria-expanded={open} onClick={toggle}>{t('legend')}</button>
  </Panel>;
}

/** Stop the browser from starting a text selection when a drag begins on the canvas. */
function holdSelection(event: MouseEvent) {
  if ((event.target as Element).closest('button')) return;
  event.preventDefault();
  window.getSelection()?.removeAllRanges();
  // preventDefault keeps focus in a field, which would then swallow Ctrl+Z and Delete.
  (document.activeElement as HTMLElement | null)?.blur?.();
}

const snap5 = (n: number) => Math.round(n / 5) * 5;

export function Canvas(props: {
  flow: DFlow; layout: Layout | null; page: string; run?: RunPath; selected: string | null; camera: Camera;
  select: (id: string) => void; jumpTo: (id: string) => void;
  legendOpen: boolean; toggleLegend: () => void; reopen?: () => void;
  conds: readonly Condition[]; edit?: EditHooks; goCurrent?: () => void; panelOpen: boolean;
  /** Filled with a function giving the middle of the visible canvas, where new nodes go. */
  centerRef?: { current: (() => { x: number; y: number }) | null };
  /** Nodes with a structure error (highlighted in both locked and unlocked modes). */
  bad?: ReadonlySet<string>;
}) {
  const { flow, layout, page, run, selected, camera, select, jumpTo, edit } = props;
  const { t, theme } = useUi();
  const colors = PALETTE[theme];
  const [longTags, setLongTags] = useState(true);
  // While a node is being dragged its position is held here, and committed on release.
  const [live, setLive] = useState<Record<string, { x: number; y: number }>>({});
  const base = useMemo(() => pagePositions(flow, layout, page), [flow, layout, page]);
  const positions = useMemo(() => {
    const m = new Map(base);
    for (const [id, p] of Object.entries(live)) if (m.has(id)) m.set(id, p);
    return m;
  }, [base, live]);
  const current = run ? [...run.current][0] : undefined;
  const hid = selected ?? current ?? null;

  const geometry = useMemo(() => pageGeometry(
    [...positions].map(([id, p]) => ({ id, x: p.x, y: p.y, exits: flow.nodes[id]!.exits })), longTags,
  ), [positions, flow, longTags]);

  const nodes = useMemo(() => {
    const pageNames = new Map(flow.pages.map(p => [p.id, p.name]));
    const value = new Map(props.conds.map(c => [c.id, c.value]));
    return [...positions].map(([id, position]): StepNode => {
      const node = flow.nodes[id]!;
      const visits = run && !edit ? run.visits.get(id) ?? 0 : 0;
      const longs = (geometry.tags.get(id) ?? []).map(l => ({
        name: l.name, to: l.to, fade: hid !== null && !(hid === id || hid === l.to),
      }));
      return {
        id, type: 'step', position, width: NODE_W, height: NODE_H, measured: { width: NODE_W, height: NODE_H },
        draggable: !!edit && !edit.locked,
        data: {
          id, title: node.title, roles: node.roles, owner: node.owner, end: node.kind === 'end',
          current: run?.current.has(id) ?? false, visited: visits > 0, selected: selected === id, visits,
          bad: (props.bad ?? edit?.bad)?.has(id) ?? false, editing: !!edit && !edit.locked,
          rules: node.rules?.length ?? 0, live: (node.rules ?? []).some(r => value.get(r.cond)),
          portals: node.exits.flatMap(e => {
            const target = flow.nodes[e.to];
            return target && target.page !== page
              ? [{ name: e.name, to: e.to, page: pageNames.get(target.page) ?? target.page }] : [];
          }),
          longs, side: geometry.sides.get(id) ?? { side: 'left', off: false },
          select, jumpTo,
        },
      };
    });
  }, [positions, flow, page, run, selected, select, jumpTo, geometry, hid, edit, props.conds, props.bad]);

  const jumpText = '⚡ ' + t('kJump');
  const edges = useMemo(() => {
    const result: LinkEdge[] = [];
    for (const g of geometry.edges) {
      const e = flow.nodes[g.source]!.exits[g.index]!;
      const done = !edit && (run?.exits.has(exitKey(g.source, e.name, e.to)) ?? false);
      const hi = hid !== null && (g.source === hid || g.target === hid);
      const fade = hid !== null && !hi;
      result.push({
        id: g.id, type: 'link', source: g.source, target: g.target,
        markerEnd: arrow(hi ? colors.hi : done ? colors.done : colors.idle),
        data: { d: g.d, labelX: g.lx, labelY: g.ly, label: e.name, done, jump: false, hi, fade },
      });
    }
    if (!edit) for (const { from, to } of run?.jumps ?? []) {
      const a = positions.get(from), b = positions.get(to);
      if (!a || !b) continue;
      const drawn = geometry.edges.filter(g => (g.source === from && g.target === to) || (g.source === to && g.target === from));
      const taken = [
        ...drawn.map(g => labelArea({ x: g.lx, y: g.ly }, g.name || '—')),
        ...[...positions.values()].map(p => ({ x: p.x, y: p.y, w: NODE_W, h: NODE_H })),
      ];
      result.push({
        id: 'jump ' + JSON.stringify([from, to]), type: 'link', source: from, target: to,
        // No zIndex: it would lift the line above the labels, its own included.
        markerEnd: arrow(colors.jump),
        data: { ...jumpGeometry(a, b, jumpText, drawn.length > 0, taken), label: '', done: false, jump: true, hi: false, fade: false },
      });
    }
    return result;
  }, [geometry, flow, run, hid, positions, edit, jumpText, colors]);

  const wrapper = useRef<HTMLDivElement>(null);
  const [instance, setInstance] = useState<ReactFlowInstance<StepNode, LinkEdge> | null>(null);
  const applied = useRef(0);
  const lastPage = useRef(page);
  const [linking, setLinking] = useState(false);

  function canSmooth(): boolean {
    const el = wrapper.current;
    if (!el) return false;
    if (el.clientWidth > 0 && el.clientHeight > 0) return true;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  }
  function fit(animate = false) {
    const box = wrapper.current!.getBoundingClientRect();
    const view = fitViewport([...positions.values()], box.width, box.height);
    // The edit toolbar covers the top edge.
    void instance?.setViewport(edit ? { ...view, y: view.y + 40 } : view, transitionOptions(animate ? MOVE_MS : 0, canSmooth()));
  }
  function stopTransition() {
    if (!instance) return;
    void instance.setViewport(instance.getViewport(), { duration: 0 });
  }
  // The camera moves only when asked to, or when the effective page changes (cross-page undo/redo, empty-page deletion).
  useEffect(() => {
    if (!instance) return;
    const pageChanged = lastPage.current !== page;
    const cameraChanged = applied.current !== camera.nonce;
    if (!pageChanged && !cameraChanged) return;
    lastPage.current = page;
    applied.current = camera.nonce;
    const animate = !pageChanged && camera.animate === true;
    const target = cameraChanged && camera.focus !== undefined ? positions.get(camera.focus) : undefined;
    if (!target) return fit(animate);
    const box = wrapper.current!.getBoundingClientRect();
    const zoom = Math.max(instance.getZoom(), 0.8);
    void instance.setViewport({
      x: box.width / 2 - (target.x + NODE_W / 2) * zoom, y: box.height / 2 - (target.y + NODE_H / 2) * zoom, zoom,
    }, transitionOptions(animate ? MOVE_MS : 0, canSmooth()));
  }, [instance, camera, page]);

  useEffect(() => {
    if (!props.centerRef || !instance) return;
    props.centerRef.current = () => {
      const box = wrapper.current!.getBoundingClientRect();
      return instance.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    };
  }, [instance, props.centerRef]);

  const onNodesChange: OnNodesChange<StepNode> = changes => {
    if (!edit) return;
    for (const c of changes) {
      if (c.type !== 'position' || !c.position) continue;
      const at = { x: snap5(c.position.x), y: snap5(c.position.y) };
      if (c.dragging) setLive(old => ({ ...old, [c.id]: at }));
      else {
        setLive(old => { const { [c.id]: _gone, ...rest } = old; return rest; });
        const from = base.get(c.id);
        if (!from || from.x !== at.x || from.y !== at.y) edit.move(c.id, at);
      }
    }
  };
  function onConnect(c: Connection) {
    if (edit && c.source && c.target) edit.connect(c.source, c.target);
  }
  const onConnectEnd: OnConnectEnd = (event, state) => {
    setLinking(false);
    // With a handle under the pointer this was a connection (or a refused one), not a drop on nothing.
    if (!edit || !instance || state.toHandle || !state.fromNode) return;
    const point = 'changedTouches' in event ? event.changedTouches[0]! : event;
    const under = document.elementFromPoint(point.clientX, point.clientY);
    if (!under?.closest('.react-flow__pane') || under.closest('.react-flow__node')) return;
    edit.drop(state.fromNode.id, instance.screenToFlowPosition({ x: point.clientX, y: point.clientY }, { snapToGrid: false }));
  };

  return <div className={'canvas' + (edit ? ' editing' : '') + (linking ? ' linking' : '')} ref={wrapper}
    onMouseDownCapture={holdSelection} onDragStart={e => e.preventDefault()}>
    <ReactFlow<StepNode, LinkEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      forceColorMode={theme}
      onInit={setInstance} onNodeClick={(_, node) => select(node.id)}
      onNodeDragStart={stopTransition}
      onNodesChange={onNodesChange} onConnect={onConnect}
      onConnectStart={() => { stopTransition(); setLinking(true); }} onConnectEnd={onConnectEnd}
      minZoom={0.25} maxZoom={2} nodeDragThreshold={3} snapToGrid snapGrid={[5, 5]}
      connectOnClick={false}
      connectionLineStyle={{ stroke: colors.hi, strokeWidth: 2, strokeDasharray: '5 4' }}
      nodesDraggable={!!edit && !edit.locked} nodesConnectable={!!edit && !edit.locked} nodesFocusable={false} edgesFocusable={false}
      elementsSelectable={false} disableKeyboardA11y zoomOnDoubleClick={false}
      deleteKeyCode={null} selectionKeyCode={null} multiSelectionKeyCode={null} panActivationKeyCode={null}
      proOptions={{ hideAttribution: true }}>
      <Background variant={BackgroundVariant.Dots} gap={18} size={2} color={colors.dots} />
      {edit && <Panel position="top-left" className="etools">{edit.tools}</Panel>}
      <Controls onFit={() => fit(true)} longTags={longTags} setLongTags={setLongTags} canSmooth={canSmooth} />
      {!edit && <Legend open={props.legendOpen} toggle={props.toggleLegend} />}
      {props.reopen && <Panel position="top-right"><button className="reopen" onClick={props.reopen}>{t('showPanel')}</button></Panel>}
    </ReactFlow>
    {props.goCurrent &&
      <button className={'gocur' + (props.panelOpen ? '' : ' shift')} title={t('goCurrent')} aria-label={t('goCurrent')}
        onClick={props.goCurrent}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg></button>}
  </div>;
}
