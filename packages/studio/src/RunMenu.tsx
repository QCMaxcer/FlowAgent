/** The "⋯" menu of a run, opened from the left column and the overview. */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { enc, failure, isConflict, send } from './api.js';
import { Dialog, useUi } from './common.js';
import type { MenuKind } from './common.js';
import { FinishPop, Float } from './Float.js';
import type { Anchor } from './Float.js';
import type { DFlow, Layout, Run, RunDetail } from './types.js';

export type MenuTarget = { kind: MenuKind; id: string; broken: boolean; anchor: Anchor };

export function DeleteRunDialog({ title, hasOrcaLink = false, confirm, close }: {
  title: string; hasOrcaLink?: boolean; confirm: () => void; close: () => void;
}) {
  const { t } = useUi();
  return <Dialog title={t('delRunT', { title })} close={close} footer={<>
    <button className="btn" onClick={close}>{t('cancel')}</button>
    <button className="btn danger" onClick={confirm}>{t('delRun')}</button></>}>
    {t(hasOrcaLink ? 'delRunBody' : 'delRunBodyPlain')}
  </Dialog>;
}

export type MenuItem = { label: string; run: () => void; danger?: boolean };

/** The menu itself; empty groups are dropped, so separators only sit between items. */
export function Menu({ anchor, close, groups }: {
  anchor: Anchor; close: () => void; groups: (MenuItem | false | undefined)[][];
}) {
  const { t } = useUi();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('button')?.focus(); }, []);
  return <Float anchor={anchor} close={close} label={t('more')} className="menu"><div ref={list}>
    {groups.map(group => group.filter((item): item is MenuItem => !!item)).filter(group => group.length).map((group, i) =>
      <div className="mg" key={i}>{group.map(item =>
        <button key={item.label} className={'mi' + (item.danger ? ' danger' : '')} onClick={item.run}>{item.label}</button>)}</div>)}
  </div></Float>;
}

/** One input that takes the menu's place: Enter submits a non-empty value. */
export function Field({ label, initial = '', max, submit }: {
  /** `max` counts code points, as the server does. */
  label: string; initial?: string; max?: number; submit: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const long = max !== undefined && [...value.trim()].length > max;
  const enter = (e: KeyboardEvent) => {
    // An Enter that confirms an input-method candidate does not count.
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (value.trim() && !long) submit(value.trim());
  };
  return <input className={'in' + (long ? ' bad' : '')} aria-invalid={long} ref={input} aria-label={label} placeholder={label} value={value}
    onChange={e => setValue(e.target.value)} onKeyDown={enter} />;
}

export function RunMenu({ target, close, deleted, saveAsPreset }: {
  target: MenuTarget; close: () => void; deleted: (id: string) => void;
  saveAsPreset: (run: Run, draft: { flow: DFlow; layout: Layout }) => void;
}) {
  const ui = useUi();
  const { t, toast } = ui;
  const { id, anchor } = target;
  /** Read when the menu opens: its version is what every action sends. */
  const [detail, setDetail] = useState<RunDetail>();
  const [step, setStep] = useState<'menu' | 'rename' | 'cancel' | 'finish' | 'delete'>('menu');
  if (!target.broken && detail === undefined) {
    return <Float anchor={anchor} close={close} label={t('more')} className="loading"
      load={{ url: '/api/runs/' + enc(id), done: body => setDetail(body as RunDetail) }} />;
  }

  const run = detail && !detail.run.broken ? detail.run : undefined;
  const version = detail?.status?.state.version;
  const active = run?.status === 'active';
  const atEnd = !!run && run.positions.every(node => detail!.flow.nodes[node]?.exits.length === 0);

  async function write(method: string, path: string, body: object | undefined, done: string) {
    close();
    const reply = await send(method, `/api/runs/${enc(id)}${path}`, body);
    await ui.runsChanged();
    if (reply.ok) return toast(done);
    const failed = failure(reply);
    toast(isConflict(failed) ? t('reloaded') : failed.message, true);
  }
  async function remove() {
    close();
    const reply = await send('DELETE', `/api/runs/${enc(id)}?expectedVersion=${version}`);
    if (reply.ok) {
      // The lists first, so the overview never shows the deleted run.
      await ui.reloadAll();
      deleted(id);
      return toast(t('deletedDone'));
    }
    await ui.runsChanged();
    const failed = failure(reply);
    toast(isConflict(failed) ? t('reloaded') : failed.message, true);
  }
  async function copy() {
    close();
    try {
      await navigator.clipboard.writeText(id);
      toast(t('copied'));
    } catch {
      toast(id, true);
    }
  }

  if (step === 'finish') {
    return <FinishPop anchor={anchor} close={close}
      confirm={() => void write('POST', '/close', { expectedVersion: version }, t('finishedDone'))} />;
  }
  if (step === 'delete') {
    return <DeleteRunDialog title={run!.title ?? id} hasOrcaLink={run?.link?.type === 'orca-item'} close={close} confirm={() => void remove()} />;
  }
  if (step === 'rename' || step === 'cancel') {
    return <Float anchor={anchor} close={close} label={t(step === 'rename' ? 'rename' : 'cancelRun')} className="ask">
      {step === 'rename'
        ? <Field label={t('rename')} initial={run!.title ?? id} max={80}
          submit={title => void write('PUT', '/title', { title, expectedVersion: version }, t('renamed'))} />
        : <Field label={t('cancelReason')}
          submit={reason => void write('POST', '/close', { cancel: true, reason, expectedVersion: version }, t('cancelledDone'))} />}
    </Float>;
  }

  const item = (label: string, run: () => void, danger = false): MenuItem => ({ label, run, danger });
  return <Menu anchor={anchor} close={close} groups={[
    [run && item(t('rename'), () => setStep('rename')), item(t('copyId'), () => void copy())],
    [run && item(t('saveAsPreset'), () => { close(); saveAsPreset(run, { flow: detail!.flow, layout: detail!.layout }); })],
    [active && atEnd && item(t('finishRun'), () => setStep('finish')), active && item(t('cancelRun'), () => setStep('cancel'))],
    [active && (run.archived
      ? item(t('unarchive'), () => void write('POST', '/unarchive', { expectedVersion: version }, t('restoredDone')))
      : item(t('archive'), () => void write('POST', '/archive', { expectedVersion: version }, t('archivedDone'))))],
    [run && item(t('delRun'), () => setStep('delete'), true)],
  ]} />;
}
