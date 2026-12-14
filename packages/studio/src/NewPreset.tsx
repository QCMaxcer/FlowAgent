/** Create a preset: blank, a copy, or from a draft that lost a conflict. */
import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { failure, send } from './api.js';
import { Dialog, useUi } from './common.js';
import { libraryIdProblem } from './editor.js';
import type { DFlow, Layout, PresetItem } from './types.js';

export type NewPresetInit = {
  mode: 'blank' | 'copy';
  /** Opened by "Duplicate": the source is fixed to a copy. */
  dup?: boolean;
  source?: string; name: string; id: string;
  draft?: { flow: DFlow; layout: Layout };
  /** Where the "⋯" menu opened it: a run's flow saved in place, or a preset copied from its row. */
  after?: 'stay' | 'copied';
};

export function NewPreset({ init, presets, close, created }: {
  init: NewPresetInit; presets: PresetItem[]; close: () => void; created: (id: string, mode: 'blank' | 'copy') => void;
}) {
  const { t, toast } = useUi();
  const sources = presets.flatMap(p => p.broken ? [] : [p]);
  const [mode, setMode] = useState(init.mode);
  const [source, setSource] = useState(init.source ?? sources[0]?.id ?? '');
  const [name, setName] = useState(init.name);
  const [id, setId] = useState(init.id);
  const [tried, setTried] = useState(false);
  /** The last id the server refused, and why. */
  const [refused, setRefused] = useState<{ id: string; why: 'idTaken' | 'idFormatLower' }>();
  const [busy, setBusy] = useState(false);
  const nameProblem = !name.trim();
  const idError = refused?.id === id ? refused.why : libraryIdProblem(id, presets.some(p => p.id === id));

  async function create() {
    setTried(true);
    if (busy || nameProblem || idError) return;
    setBusy(true);
    const body = init.draft ? { mode: 'draft', id, name: name.trim(), ...init.draft }
      : mode === 'copy' ? { mode, id, name: name.trim(), source } : { mode, id, name: name.trim() };
    const reply = await send('POST', '/api/presets', body);
    setBusy(false);
    if (reply.ok) return created(id, init.draft ? 'copy' : mode);
    const error = failure(reply);
    if (error.code === 'EXISTS') setRefused({ id, why: 'idTaken' });
    else if (error.code === 'INVALID_ID') setRefused({ id, why: 'idFormatLower' });
    else toast(error.message, true);
  }
  const enter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) void create();
  };

  // Once the request is sent only its answer ends the dialog: closing would lose track of what was created.
  const dismiss = () => { if (!busy) close(); };

  return <Dialog title={t(init.dup ? 'dupPreset' : 'newPreset')} close={dismiss} footer={<>
    <button className="btn" disabled={busy} onClick={dismiss}>{t('cancel')}</button>
    <button className="btn pri" disabled={busy} onClick={() => void create()}>{t('create')}</button></>}>
    {!init.dup && !init.draft && <div className="f"><span className="seg">
      {(['blank', 'copy'] as const).map(m => <button type="button" key={m} className={mode === m ? 'on' : ''} aria-pressed={mode === m}
        onClick={() => setMode(m)}>{t(m === 'blank' ? 'modeBlank' : 'modeCopy')}</button>)}</span></div>}
    {mode === 'copy' && !init.draft && <div className="f"><label htmlFor="d-source">{t('fSource')}</label>
      <select id="d-source" className="dd" value={source} onChange={e => setSource(e.target.value)}>
        {sources.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select></div>}
    <div className="f"><label htmlFor="d-name">{t('fName')}</label>
      <input id="d-name" className={'in' + (tried && nameProblem ? ' bad' : '')} value={name}
        onChange={e => setName(e.target.value)} onKeyDown={enter} />
      {tried && nameProblem && <div className="ferr">{t('required')}</div>}</div>
    <div className="f"><label htmlFor="d-id">{t('fId')}</label>
      <input id="d-id" className={'in mono' + (tried && idError ? ' bad' : '')} maxLength={64} value={id}
        onChange={e => setId(e.target.value)} onKeyDown={enter} />
      {tried && idError && <div className="ferr">{t(idError)}</div>}</div>
  </Dialog>;
}
