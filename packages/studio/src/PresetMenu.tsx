/** The "⋯" menu of a preset, opened from the left column. */
import { useEffect, useRef, useState } from 'react';
import { enc, failure, isConflict, send } from './api.js';
import { useUi } from './common.js';
import { Float } from './Float.js';
import { Field, Menu } from './RunMenu.js';
import type { MenuItem, MenuTarget } from './RunMenu.js';
import type { PresetDetail } from './types.js';

export function PresetMenu({ target, close, deleted, duplicate }: {
  target: MenuTarget; close: () => void; deleted: (id: string) => void; duplicate: (name: string) => void;
}) {
  const ui = useUi();
  const { t, toast } = ui;
  const { id, anchor } = target;
  const path = '/api/presets/' + enc(id);
  /** Read when the menu opens: every write names this revision. */
  const [preset, setPreset] = useState<PresetDetail & { etag: string }>();
  const [step, setStep] = useState<'menu' | 'rename' | 'delete'>('menu');
  if (!preset) {
    return <Float anchor={anchor} close={close} label={t('more')} className="loading" load={{
      url: path,
      done: (body, response) => setPreset({ ...body as PresetDetail, etag: response.headers.get('ETag') ?? '' }),
    }} />;
  }
  const name = preset.flow.name;

  function report(reply: Awaited<ReturnType<typeof send>>, done: string) {
    if (reply.ok) return toast(done);
    const failed = failure(reply);
    toast(isConflict(failed) ? t('reloaded') : failed.message, true);
  }
  async function rename(value: string) {
    close();
    // Only the name is sent: what was read may stand in for a damaged layout.
    const reply = await send('PUT', path + '/name', { name: value }, preset!.etag);
    await ui.runsChanged();
    report(reply, t('renamed'));
  }
  async function remove() {
    close();
    const extra = preset!.rulesRevision === undefined ? undefined : { 'X-FlowAgent-Rules-Revision': preset!.rulesRevision };
    const reply = await send('DELETE', path, undefined, preset!.etag, extra);
    if (reply.ok) deleted(id);
    await ui.runsChanged();
    report(reply, t('deletedDone'));
  }
  async function copyId() {
    close();
    try {
      await navigator.clipboard.writeText(id);
      toast(t('copied'));
    } catch {
      toast(id, true);
    }
  }

  if (step === 'rename') {
    return <Float anchor={anchor} close={close} label={t('rename')} className="ask">
      <Field label={t('rename')} initial={name} max={80} submit={value => void rename(value)} />
    </Float>;
  }
  if (step === 'delete') return <DeleteAsk name={name} anchor={anchor} close={close} confirm={() => void remove()} />;

  const item = (label: string, run: () => void, danger = false): MenuItem => ({ label, run, danger });
  return <Menu anchor={anchor} close={close} groups={[
    [item(t('rename'), () => setStep('rename')), item(t('dupPreset'), () => { close(); duplicate(name); }),
      item(t('copyPresetId'), () => void copyId())],
    [item(t('delPreset'), () => setStep('delete'), true)],
  ]} />;
}

function DeleteAsk({ name, anchor, confirm, close }: {
  name: string; anchor: MenuTarget['anchor']; confirm: () => void; close: () => void;
}) {
  const { t } = useUi();
  const no = useRef<HTMLButtonElement>(null);
  useEffect(() => { no.current?.focus(); }, []);
  return <Float anchor={anchor} close={close} label={t('delPresetT')} className="ask"><b>{t('delPresetT')}</b>
    <div className="t-sub">{t('delPresetBody', { name })}</div>
    <div className="row"><button className="btn" ref={no} onClick={close}>{t('cancel')}</button>
      <button className="btn danger" onClick={confirm}>{t('del')}</button></div>
  </Float>;
}
