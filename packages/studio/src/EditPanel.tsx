/** The right panel while editing: the selected node's form, flow settings, and (for runs) the read-only trail. */
import { useEffect, useRef, useState } from 'react';
import { PlusIcon, useUi, XIcon } from './common.js';
import { deleteNode, idProblem } from './editor.js';
import type { Draft } from './editor.js';
import { Trail } from './SidePanel.js';
import type { DNode, HistoryEntry } from './types.js';

export type EditTab = 'node' | 'flow' | 'trail';
/** Applies a change as one undo step; edits sharing a `key` while typing merge into one. */
export type Change = (mutate: (d: Draft) => void, key?: string) => void;

function IdField({ draft, id, rename, commitRef }: {
  draft: Draft; id: string; rename: (to: string) => void;
  commitRef?: { current: (() => boolean) | null };
}) {
  const { t } = useUi();
  const [value, setValue] = useState(id);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setValue(id), [id]);
  const problem = idProblem(value, value !== id && Object.hasOwn(draft.flow.nodes, value));
  const commit = () => { if (!problem && value !== id) rename(value); };
  useEffect(() => {
    if (!commitRef) return;
    commitRef.current = () => {
      const err = idProblem(value, value !== id && Object.hasOwn(draft.flow.nodes, value));
      if (err) {
        inputRef.current?.focus();
        return false;
      }
      if (value !== id) rename(value);
      return true;
    };
    return () => { commitRef.current = null; };
  }, [commitRef, value, id, draft.flow.nodes, rename]);
  return <div className="f"><label htmlFor="f-id">{t('fId')}</label>
    <input ref={inputRef} id="f-id" className={'in mono' + (problem ? ' bad' : '')} maxLength={64} value={value}
      onChange={e => setValue(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit(); }} />
    {problem && <div className="ferr">{t(problem)}</div>}
  </div>;
}

function NodeForm(props: {
  draft: Draft; id: string; isRun: boolean; change: Change;
  rename: (from: string, to: string) => void; movePage: (id: string, page: string) => void; focus: (selector: string) => void;
  commitIdRef?: { current: (() => boolean) | null };
}) {
  const { t, roles, conds } = useUi();
  const { draft, id, change } = props;
  const flow = draft.flow;
  const node = flow.nodes[id]!;
  const set = (key: string | undefined, mutate: (n: DNode) => void) =>
    change(d => mutate(d.flow.nodes[id]!), key === undefined ? undefined : key + ' ' + id);
  const rules = node.rules ?? [];
  const unused = conds.filter(c => !rules.some(r => r.cond === c.id));
  /** Targets for exit `index`; a node another exit already leads to cannot be picked again. */
  const targets = (index: number) => flow.pages.map(p => <optgroup label={p.name} key={p.id}>
    {Object.entries(flow.nodes).filter(([, n]) => n.page === p.id).map(([k, n]) =>
      <option value={k} key={k} disabled={k !== node.exits[index]!.to && node.exits.some((e, j) => j !== index && e.to === k)}>
        {k} · {n.title}</option>)}</optgroup>);
  return <>
    {props.isRun
      ? <div className="f"><div className="fl">{t('fId')}</div><div className="mono">{id}</div></div>
      : <IdField draft={draft} id={id} rename={to => props.rename(id, to)} commitRef={props.commitIdRef} />}
    <div className="f"><label htmlFor="f-title">{t('fTitle')}</label>
      <input id="f-title" className="in" value={node.title} onChange={e => set('title', n => { n.title = e.target.value; })} /></div>
    <div className="f"><label htmlFor="f-page">{t('fPage')}</label>
      <select id="f-page" className="dd" value={node.page} onChange={e => props.movePage(id, e.target.value)}>
        {flow.pages.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select></div>
    <div className="f"><div className="fl">{t('fRoles')}</div><div className="tg">
      {[...roles.values()].map(r => <button type="button" key={r.id} className={'tgc' + (node.roles.includes(r.id) ? ' on' : '')}
        aria-pressed={node.roles.includes(r.id)}
        onClick={() => set(undefined, n => { n.roles = n.roles.includes(r.id) ? n.roles.filter(x => x !== r.id) : [...n.roles, r.id]; })}>
        <i style={{ background: r.color }} />{r.name}</button>)}
      {node.roles.filter(r => !roles.has(r)).map(r => <button type="button" key={r} className="tgc on miss" aria-pressed
        onClick={() => set(undefined, n => { n.roles = n.roles.filter(x => x !== r); })}>{r} · {t('unknownRole')}</button>)}
    </div></div>
    <div className="f">
      <label className="ck"><input type="checkbox" checked={node.owner}
        onChange={e => set(undefined, n => { n.owner = e.target.checked; })} />{t('fOwner')}</label>
      <label className={'ck' + (node.exits.length ? ' dis' : '')}><input type="checkbox" checked={node.kind === 'end'}
        disabled={node.exits.length > 0} onChange={e => set(undefined, n => { n.kind = e.target.checked ? 'end' : 'normal'; })} />
        {t('fEnd')}{node.exits.length > 0 && <span className="hint"> · {t('fEndHint')}</span>}</label>
    </div>
    <div className="f"><label htmlFor="f-desc">{t('fDesc')}</label>
      <textarea id="f-desc" className="ta" rows={7} value={node.description}
        onChange={e => set('desc', n => { n.description = e.target.value; })} /></div>
    <div className="f"><div className="fl">{t('secRules')} <span className="prio">· {t('rulePrio')}</span></div>
      {rules.map((rule, i) => {
        const c = conds.find(x => x.id === rule.cond);
        return <div className="rule" key={rule.cond + ' ' + i}>
          <div className="rh"><b>{c ? t('ruleWhen', { c: c.name }) : t('condMissing')}</b><span className="sp" />
            <button className="iconbtn" aria-label={t('del')} onClick={() => set(undefined, n => { n.rules!.splice(i, 1); })}><XIcon /></button></div>
          <textarea id={'ru-' + i} className="ta" placeholder={t('phRule')} value={rule.note}
            onChange={e => set('rule' + i, n => { n.rules![i]!.note = e.target.value; })} />
        </div>;
      })}
      {unused.length > 0 && <select className="dd" value="" aria-label={t('addRule')} onChange={e => {
        const cond = e.target.value;
        if (!cond) return;
        set(undefined, n => { n.rules = [...(n.rules ?? []), { cond, note: '' }]; });
        props.focus('#ru-' + rules.length);
      }}>
        <option value="">{t('addRule')}</option>
        {unused.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}
      </select>}
    </div>
    {node.kind !== 'end' && <div className="f"><div className="fl">{t('fExits')}</div>
      {node.exits.map((exit, i) => <div className="exrow" key={i}>
        <input id={'ex-' + i} className="in" placeholder={t('phExit')} maxLength={64} value={exit.name} aria-label={t('phExit')}
          onChange={e => set('exname' + i, n => { n.exits[i]!.name = e.target.value; })} />
        <select className="dd" value={exit.to} aria-label={t('phTarget')} onChange={e => set(undefined, n => { n.exits[i]!.to = e.target.value; })}>
          <option value="">{t('phTarget')}</option>
          {targets(i)}
          {exit.to && !flow.nodes[exit.to] && <option value={exit.to}>{exit.to} ?</option>}
        </select>
        <button className="iconbtn" aria-label={t('del')} onClick={() => set(undefined, n => { n.exits.splice(i, 1); })}><XIcon /></button>
      </div>)}
      <button className="btn sm" onClick={() => {
        set(undefined, n => { n.exits.push({ name: '', to: '' }); });
        props.focus('#ex-' + node.exits.length);
      }}><PlusIcon /> {t('addExit')}</button>
    </div>}
  </>;
}

function FlowForm({ draft, isRun, change, newPage }: { draft: Draft; isRun: boolean; change: Change; newPage: () => void }) {
  const { t } = useUi();
  const flow = draft.flow;
  const free = Object.keys(flow.nodes).filter(id => !flow.entries.includes(id));
  return <>
    {!isRun && <>
      <div className="f"><label htmlFor="f-name">{t('fName')}</label>
        <input id="f-name" className="in" value={flow.name} onChange={e => change(d => { d.flow.name = e.target.value; }, 'pname')} /></div>
      <div className="f"><div className="fl">{t('fId')}</div><div className="mono">{flow.id}</div></div>
      <div className="f"><div className="fl">{t('fEntries')}</div><div className="tg entries">
        {flow.entries.map((id, i) => <span className="chipx" key={id}><span className="mono">{id}</span>
          {flow.nodes[id] && ' · ' + flow.nodes[id]!.title}
          <button className="iconbtn" aria-label={t('del')} onClick={() => change(d => { d.flow.entries.splice(i, 1); })}><XIcon /></button></span>)}
      </div>
        <select className="dd" value="" aria-label={t('addEntry')} onChange={e => {
          const id = e.target.value;
          if (id) change(d => { d.flow.entries.push(id); });
        }}>
          <option value="">{t('addEntry')}</option>
          {free.map(id => <option value={id} key={id}>{id} · {flow.nodes[id]!.title}</option>)}
        </select></div>
    </>}
    <div className="f"><div className="fl">{t('fPages')}</div>
      {flow.pages.map((page, i) => {
        const count = Object.values(flow.nodes).filter(n => n.page === page.id).length;
        return <div className="prow" key={page.id}>
          <input className="in" value={page.name} aria-label={t('fName')}
            onChange={e => change(d => { d.flow.pages[i]!.name = e.target.value; }, 'page ' + page.id)} />
          <span className="t-sub num">{t('nodesN', { n: count })}</span>
          <button className="iconbtn" aria-label={t('del')} disabled={count > 0 || flow.pages.length < 2}
            onClick={() => change(d => { d.flow.pages.splice(i, 1); })}><XIcon /></button>
        </div>;
      })}
      <button className="btn sm" onClick={newPage}><PlusIcon /> {t('addPage')}</button>
    </div>
  </>;
}

export function EditPanel(props: {
  locked: boolean; draft: Draft; selected: string | null; tab: EditTab; setTab: (tab: EditTab) => void; isRun: boolean;
  resetNonce: number;
  history?: HistoryEntry[]; locale?: string; jumpTo?: (id: string) => void;
  change: Change; rename: (from: string, to: string) => void; movePage: (id: string, page: string) => void;
  focus: (selector: string) => void; newPage: () => void; removed: () => void; close: () => void;
  commitIdRef?: { current: (() => boolean) | null };
}) {
  const { t } = useUi();
  const id = props.selected !== null && props.draft.flow.nodes[props.selected] ? props.selected : null;
  const hasTrail = props.isRun && props.history !== undefined;
  const tab: EditTab = props.tab === 'trail' && hasTrail ? 'trail'
    : id !== null && props.tab === 'node' ? 'node'
    : 'flow';
  const labelOf = (key: EditTab) => key === 'node' ? 'tabNode' : key === 'flow' ? 'tabFlow' : 'tabTrail';
  const button = (key: EditTab, disabled: boolean) => <button className={'ptab' + (tab === key ? ' on' : '')}
    aria-pressed={tab === key} disabled={disabled} onClick={() => props.setTab(key)}>{t(labelOf(key))}</button>;
  return <aside className="panel">
    <div className="ptabs">{button('node', id === null)}{button('flow', false)}{hasTrail && button('trail', false)}
      <button className="pclose" onClick={props.close}>✕</button></div>
    <fieldset className="lock" disabled={props.locked}>
    <div className="pbody">{tab === 'trail' && props.history
      ? <Trail flow={props.draft.flow} history={props.history} locale={props.locale ?? 'en-US'} jumpTo={props.jumpTo ?? (() => undefined)} />
      : tab === 'node'
        ? <NodeForm key={`${id}:${props.resetNonce}`} draft={props.draft} id={id!} isRun={props.isRun} change={props.change}
          rename={props.rename} movePage={props.movePage} focus={props.focus} commitIdRef={props.commitIdRef} />
        : <FlowForm draft={props.draft} isRun={props.isRun} change={props.change} newPage={props.newPage} />}</div>
    {tab === 'node' && <div className="pfoot"><button className="btn danger"
      onClick={() => { props.change(d => deleteNode(d, id!)); props.removed(); }}>{t('delNode')}</button></div>}
    </fieldset>
  </aside>;
}
