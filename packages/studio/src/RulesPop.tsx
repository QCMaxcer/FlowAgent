/** The "Rules" popover anchored below the preset header button. */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { enc } from './api.js';
import { useUi } from './common.js';
import { Float } from './Float.js';
import type { Anchor } from './Float.js';
import type { PresetRules } from './types.js';

const MAX_RULES_CHARS = 2000;

export function RulesPop({ id, anchor, serverRules, serverEtag, reload, close }: {
  id: string; anchor: Anchor; serverRules?: PresetRules; serverEtag?: string; reload: () => Promise<void>; close: () => void;
}) {
  const ui = useUi();
  const { t } = ui;
  const path = `/api/presets/${enc(id)}/rules`;
  const [loaded, setLoaded] = useState<{ rules: PresetRules; etag?: string }>();
  const current = serverRules ?? loaded?.rules;
  const etag = serverEtag ?? loaded?.etag;

  if (!current) {
    return <Float anchor={anchor} close={close} label={t('rulesTitle')} className="loading" place="below-end" load={{
      url: path,
      done: (body, response) => {
        const snap = { rules: body as PresetRules, etag: response.headers.get('ETag') ?? undefined };
        ui.syncRulesSnapshot(id, snap);
        setLoaded(snap);
        void reload();
      },
    }} />;
  }

  return <RulesEditor id={id} anchor={anchor} serverRules={current} serverEtag={etag} reload={reload} close={close} />;
}

function RulesEditor({ id, anchor, serverRules, serverEtag, reload, close }: {
  id: string; anchor: Anchor; serverRules: PresetRules; serverEtag?: string; reload: () => Promise<void>; close: () => void;
}) {
  const ui = useUi();
  const { t } = ui;
  const saving = ui.savingRules.has(id);
  const existing = ui.getRulesDraft(id);
  const [text, setText] = useState(() => existing ? existing.text : serverRules.text);
  const [baseEtag, setBaseEtag] = useState<string | undefined>(() => existing ? existing.etag : serverEtag);
  const mounted = useRef(true);
  const wasSaving = useRef(saving);
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, []);
  useEffect(() => {
    if (wasSaving.current && !saving) {
      const draft = ui.getRulesDraft(id);
      if (!draft) close();
      else setBaseEtag(draft.etag);
    }
    wasSaving.current = saving;
  }, [saving, id, ui, close]);

  const chars = [...text].length;
  const tooLong = chars > MAX_RULES_CHARS;
  const normalized = text.trim() ? text : '';
  const unchanged = normalized === serverRules.text;
  const saveDisabled = saving || tooLong || unchanged;

  function onChange(next: string) {
    if (saving) return;
    setText(next);
    ui.setRulesDraft(id, { text: next, etag: baseEtag });
  }

  function keepAndClose() {
    if (saving) return;
    if (text === serverRules.text && baseEtag === serverEtag) ui.setRulesDraft(id, null);
    close();
  }

  function discard() {
    if (saving) return;
    ui.setRulesDraft(id, null);
    close();
  }

  async function save() {
    if (saving) return;
    if (tooLong) {
      ui.toast(t('rulesTooLong'), true);
      return;
    }
    if (unchanged) return;
    const result = await ui.saveRules(id, text, baseEtag);
    void reload();
    if (!mounted.current) return;
    if (result.ok) close();
    else if (result.fresh) setBaseEtag(result.fresh.etag);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (saving || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!saveDisabled) void save();
    }
  }

  return <Float anchor={anchor} close={keepAndClose} label={t('rulesTitle')} className="rules-pop" place="below-end" locked={saving}>
    <h2><span>{t('rulesTitle')}</span>{serverRules.text ? <span className="ver">{t('rulesVerLong', { n: serverRules.version })}</span> : null}</h2>
    <textarea className={'ta' + (tooLong ? ' bad' : '')} ref={ta} spellCheck={false} readOnly={saving} aria-label={t('rulesTitle')} aria-invalid={tooLong}
      value={text} onChange={e => onChange(e.target.value)} onKeyDown={onKeyDown} />
    <div className="foot">
      <span className={'cnt' + (tooLong ? ' bad' : '')}>{t('rulesCount', { n: chars })}</span>
      <span className="sp" />
      <button className="btn" disabled={saving} onClick={discard}>{t('cancel')}</button>
      <button className="btn pri" disabled={saveDisabled} onClick={() => void save()}>{t('save')}</button>
    </div>
  </Float>;
}
