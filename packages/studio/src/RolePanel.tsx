/** Create or edit one role: on the roles page and in the panel next to the left column. */
import { useEffect, useRef, useState } from 'react';
import { enc, failure, isConflict, revisionOf, send } from './api.js';
import type { Reply } from './api.js';
import { Banner, Dialog, useUi } from './common.js';
import { libraryIdProblem } from './editor.js';
import type { Binding, RoleInfo } from './types.js';

export const COLORS = ['#2563eb', '#0f766e', '#15803d', '#b45309', '#7e22ce', '#0369a1', '#9d174d', '#4d7c0f', '#c2410c', '#475569'];
const bindTypes = [['orca-bot', 'bOrca'], ['routing', 'bRouting'], ['human', 'bHuman'], ['none', 'bNone']] as const;

type Form = { id: string; name: string; color: string; type: Binding['type']; value: string };
function formOf(role: RoleInfo | undefined, count: number): Form {
  if (!role) return { id: '', name: '', color: COLORS[count % COLORS.length]!, type: 'none', value: '' };
  const b = role.binding;
  return { id: role.id, name: role.name, color: role.color, type: b.type, value: b.type === 'orca-bot' ? b.bot : b.type === 'routing' ? b.text : '' };
}

export function RolePanel({ id, saved, close }: { id: string | null; saved: (id: string) => void; close: () => void }) {
  const ui = useUi();
  const { t, roles, bots, orcaOff, showOrca } = ui;
  const role = id === null ? undefined : roles.get(id);
  const [form, setForm] = useState(() => formOf(role, roles.size));
  // The revision the form was filled from: a change made elsewhere since then is a conflict.
  const [etag, setEtag] = useState(ui.rolesEtag);
  const [tried, setTried] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refill, setRefill] = useState(false);
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => { if (id === null) name.current?.focus(); }, [id]);
  useEffect(() => {
    if (!refill) return;
    setRefill(false);
    setForm(formOf(role, roles.size));
    setEtag(ui.rolesEtag);
  }, [refill]);
  if (id !== null && !role) return null;

  const set = (part: Partial<Form>) => setForm(f => ({ ...f, ...part }));
  const nameProblem = !form.name.trim();
  const idError = id === null ? libraryIdProblem(form.id, roles.has(form.id)) : null;
  const manual = orcaOff || !bots.available;
  const visibleBindTypes = showOrca || role?.binding.type === 'orca-bot' || form.type === 'orca-bot'
    ? bindTypes
    : bindTypes.filter(([type]) => type !== 'orca-bot');
  const listed = bots.bots.includes(form.value);
  const valueMissing = (form.type === 'orca-bot' || form.type === 'routing') && !form.value.trim();

  async function reload() {
    await ui.reloadAll();
    setConflict(false);
    setRefill(true);
  }
  function failed(reply: Reply) {
    const error = failure(reply);
    if (isConflict(error)) setConflict(true);
    else ui.toast(error.message, true);
  }
  async function save() {
    setTried(true);
    if (nameProblem || idError || valueMissing) return;
    const binding: Binding = form.type === 'orca-bot' ? { type: form.type, bot: form.value }
      : form.type === 'routing' ? { type: form.type, text: form.value } : { type: form.type };
    setBusy(true);
    const reply = await send('PUT', '/api/roles/' + enc(form.id), { name: form.name.trim(), color: form.color, binding }, etag);
    if (!reply.ok) failed(reply);
    else {
      const next = await revisionOf('/api/roles');
      await ui.reloadAll();
      setEtag(next);
      setConflict(false);
      ui.toast(t('saved'));
      saved(form.id);
    }
    setBusy(false);
  }
  async function remove() {
    setConfirm(false);
    const reply = await send('DELETE', '/api/roles/' + enc(id!), undefined, etag);
    if (!reply.ok) return failed(reply);
    close();
    await ui.reloadAll();
  }
  const used = role?.usage ?? { presets: 0, runs: 0 };

  return <aside className="panel rolepanel">
    <div className="ptabs"><span className="ptab on">{id === null ? t('newRole') : role!.name}</span>
      <button className="pclose" onClick={close}>✕</button></div>
    <div className="pbody">
      {conflict && <Banner text={t('conflictRoles')}><button className="btn sm" onClick={() => void reload()}>{t('reload')}</button></Banner>}
      <div className="f"><label htmlFor="r-name">{t('fName')}</label>
        <input id="r-name" ref={name} className={'in' + (tried && nameProblem ? ' bad' : '')} value={form.name}
          onChange={e => set({ name: e.target.value })} />
        {tried && nameProblem && <div className="ferr">{t('required')}</div>}</div>
      <div className="f"><label htmlFor="r-id">{t('fId')}</label>
        {id === null ? <input id="r-id" className={'in mono' + (tried && idError ? ' bad' : '')} maxLength={64} value={form.id}
          onChange={e => set({ id: e.target.value })} /> : <div className="mono">{id}</div>}
        {tried && idError && <div className="ferr">{t(idError)}</div>}</div>
      <div className="f"><div className="fl">{t('fColor')}</div><div className="swatches">
        {COLORS.map(c => <button type="button" key={c} className={'swatch' + (c === form.color ? ' on' : '')} style={{ background: c }}
          aria-label={c} aria-pressed={c === form.color} onClick={() => set({ color: c })} />)}</div></div>
      <div className="f"><div className="fl">{t('fBind')}</div><span className="seg wrap">
        {visibleBindTypes.map(([type, key]) => <button type="button" key={type} className={form.type === type ? 'on' : ''}
          aria-pressed={form.type === type} onClick={() => { if (type !== form.type) set({ type, value: '' }); }}>{t(key)}</button>)}</span></div>
      {form.type === 'orca-bot' && <div className="f"><label htmlFor="r-bot">{t('fBot')}</label>
        {manual ? <>
          <input id="r-bot" className={'in' + (tried && valueMissing ? ' bad' : '')} value={form.value} onChange={e => set({ value: e.target.value })} />
          <div className="t-sub fhint">{t('botManual')}</div>
        </> : <>
          <select id="r-bot" className="dd" value={form.value} onChange={e => set({ value: e.target.value })}>
            <option value="">{t('phBot')}</option>
            {bots.bots.map(b => <option value={b} key={b}>{b}</option>)}
            {form.value && !listed && <option value={form.value}>{form.value}</option>}
          </select>
          {form.value && !listed && <div className="ferr">{t('chkMissing')}</div>}
        </>}
        {tried && valueMissing && <div className="ferr">{t('required')}</div>}</div>}
      {form.type === 'routing' && <div className="f"><label htmlFor="r-routing">{t('fRouting')}</label>
        <textarea id="r-routing" className="ta" rows={5} value={form.value} onChange={e => set({ value: e.target.value })} />
        {tried && valueMissing && <div className="ferr">{t('required')}</div>}</div>}
    </div>
    <div className="pfoot"><button className="btn pri" disabled={busy} onClick={() => void save()}>{t('save')}</button>
      {id !== null && <><span className="sp" /><button className="btn danger" onClick={() => setConfirm(true)}>{t('delRole')}</button></>}</div>
    {confirm && <Dialog title={t('delRoleT', { name: role!.name })} close={() => setConfirm(false)} footer={<>
      <button className="btn" onClick={() => setConfirm(false)}>{t('cancel')}</button>
      <button className="btn danger" onClick={() => void remove()}>{t('del')}</button></>}>
      {(used.presets > 0 || used.runs > 0) && <p className="muted warn">{t('delRoleBody', { p: used.presets, r: used.runs })}</p>}
    </Dialog>}
  </aside>;
}
