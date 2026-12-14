/** The global yes/no conditions: their page, and the panel next to the left column. */
import { useEffect, useRef, useState } from 'react';
import { enc, failure, isConflict } from './api.js';
import { Banner, Dialog, PlusIcon, Switch, useUi, XIcon } from './common.js';
import { newConditionId } from './editor.js';
import type { Condition } from './types.js';

/** `onConflict` shows a banner for writes that lose a change; a lost toggle only says so briefly. */
function useCondActions(onConflict?: () => void) {
  const ui = useUi();
  async function write(method: string, path: string, body?: unknown, conflict?: () => void, ifMatch?: string): Promise<boolean> {
    const reply = await ui.writeCond(method, path, body, ifMatch);
    if (reply.ok) return true;
    const error = failure(reply);
    if (!isConflict(error)) ui.toast(error.message, true);
    else if (conflict) conflict();
    else ui.toast(ui.t('conflictConds'), true);
    return false;
  }
  const url = (id: string) => '/api/conditions/' + enc(id);
  return {
    toggle: (c: Condition) => write('PATCH', url(c.id), { value: !c.value }),
    rename: (c: Condition, name: string) => write('PATCH', url(c.id), { name }, onConflict),
    remove: (c: Condition, etag: string | undefined) => write('DELETE', url(c.id), undefined, onConflict, etag),
    add: async () => {
      const id = newConditionId();
      return await write('POST', '/api/conditions', { id, name: ui.t('condDefault') }, onConflict) ? id : null;
    },
  };
}
export const useToggleCondition = () => useCondActions().toggle;

/** Saved when the field is left or Enter is pressed; an empty name is put back. */
function NameInput({ cond, rename, id }: { cond: Condition; rename: (name: string) => void; id: string }) {
  const { t } = useUi();
  const [value, setValue] = useState(cond.name);
  useEffect(() => setValue(cond.name), [cond.name]);
  const commit = () => {
    if (!value.trim()) setValue(cond.name);
    else if (value.trim() !== cond.name) rename(value.trim());
  };
  return <input id={id} className="in condname" aria-label={t('fName')} value={value}
    onChange={e => setValue(e.target.value)} onBlur={commit}
    onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) commit(); }} />;
}

function DeleteDialog({ cond, confirm, close }: { cond: Condition; confirm: () => void; close: () => void }) {
  const { t } = useUi();
  const { presets, runs } = cond.usage;
  return <Dialog title={t('delCondT', { name: cond.name })} close={close} footer={<>
    <button className="btn" onClick={close}>{t('cancel')}</button>
    <button className="btn danger" onClick={() => { close(); confirm(); }}>{t('del')}</button></>}>
    {(presets > 0 || runs > 0) && <p className="muted warn">{t('delCondBody', { p: presets, r: runs })}</p>}
  </Dialog>;
}

const usedText = (c: Condition) => ({ p: c.usage.presets, r: c.usage.runs });

function ConflictBanner({ done }: { done: () => void }) {
  const { t, reloadAll } = useUi();
  return <Banner text={t('conflictConds')}>
    <button className="btn sm" onClick={() => { done(); void reloadAll(); }}>{t('reload')}</button></Banner>;
}

export function CondPanel({ id, close }: { id: string; close: () => void }) {
  const { t, conds, condsEtag } = useUi();
  // Holds the revision read when the dialog opened.
  const [confirm, setConfirm] = useState<{ etag: string | undefined } | null>(null);
  const [conflict, setConflict] = useState(false);
  const { toggle, rename, remove } = useCondActions(() => setConflict(true));
  const cond = conds.find(c => c.id === id);
  if (!cond) return null;
  return <aside className="panel">
    <div className="ptabs"><span className="ptab on">{cond.name}</span><button className="pclose" onClick={close}>✕</button></div>
    <div className="pbody">
      {conflict && <ConflictBanner done={() => setConflict(false)} />}
      <div className="f"><label htmlFor="c-name">{t('fName')}</label><NameInput id="c-name" cond={cond} rename={n => void rename(cond, n)} /></div>
      <div className="f"><div className="fl">{t('fId')}</div><div className="mono">{cond.id}</div></div>
      <div className="f"><div className="fl">{t('colType')}</div><div>{t('tBool')}</div></div>
      <div className="f"><div className="fl">{t('colValue')}</div><span className="acts">
        <Switch on={cond.value} label={cond.name} onClick={() => void toggle(cond)} /><span>{t(cond.value ? 'vYes' : 'vNo')}</span></span></div>
      <div className="f"><div className="fl">{t('colUsed')}</div><div className="num">{t('usedN', usedText(cond))}</div></div>
    </div>
    <div className="pfoot"><span className="sp" /><button className="btn danger" onClick={() => setConfirm({ etag: condsEtag })}>{t('del')}</button></div>
    {confirm && <DeleteDialog cond={cond} close={() => setConfirm(null)}
      confirm={() => void remove(cond, confirm.etag).then(ok => { if (ok) close(); })} />}
  </aside>;
}

export function Conditions() {
  const { t, conds, condsEtag } = useUi();
  const [doomed, setDoomed] = useState<{ cond: Condition; etag: string | undefined } | null>(null);
  const [conflict, setConflict] = useState(false);
  const { toggle, rename, remove, add } = useCondActions(() => setConflict(true));
  const fresh = useRef<string | null>(null);
  // The new condition's name is selected as soon as its row is there.
  useEffect(() => {
    if (fresh.current === null) return;
    const input = document.getElementById('cn-' + fresh.current) as HTMLInputElement | null;
    if (!input) return;
    fresh.current = null;
    input.focus();
    input.select();
  });
  const [, setAdded] = useState(0);
  return <>
    <div className="head"><h1>{t('navConds')}</h1><span className="sp" />
      <button className="btn" onClick={() => void add().then(id => { fresh.current = id; setAdded(n => n + 1); })}>
        <PlusIcon /> {t('newCond')}</button></div>
    {conflict && <ConflictBanner done={() => setConflict(false)} />}
    <div className="table-wrap">{conds.length ? <table>
      <thead><tr><th>{t('colCond')}</th><th>{t('colType')}</th><th>{t('colValue')}</th><th>{t('colUsed')}</th><th /></tr></thead>
      <tbody>{conds.map(c => <tr key={c.id}>
        <td><NameInput id={'cn-' + c.id} cond={c} rename={n => void rename(c, n)} /><div className="mono t-sub">{c.id}</div></td>
        <td>{t('tBool')}</td>
        <td><span className="acts"><Switch on={c.value} label={c.name} onClick={() => void toggle(c)} /><span>{t(c.value ? 'vYes' : 'vNo')}</span></span></td>
        <td className="num">{t('usedN', usedText(c))}</td>
        <td className="col-x"><button className="iconbtn" aria-label={t('del')} onClick={() => setDoomed({ cond: c, etag: condsEtag })}><XIcon /></button></td>
      </tr>)}</tbody>
    </table> : <div className="empty">{t('emptyConds')}</div>}</div>
    {doomed && <DeleteDialog cond={doomed.cond} close={() => setDoomed(null)} confirm={() => void remove(doomed.cond, doomed.etag)} />}
  </>;
}
