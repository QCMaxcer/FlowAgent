import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UiContext } from './common.js';
import type { Ui } from './common.js';
import { translator } from './i18n.js';
import type { Lang } from './i18n.js';
import { Nav } from './Nav.js';
import type { PresetItem } from './types.js';

const presets: PresetItem[] = [
  { id: 'linear', name: 'Linear workflow' },
  { id: 'damaged', broken: true, error: { code: 'INVALID_JSON', message: 'Malformed JSON.' } },
  { id: 'team-review', name: 'Team review workflow' },
];

function render(lang: Lang): string {
  const flags = { runs: true, presets: true, roles: true, conds: true };
  const nothing = () => {};
  return renderToStaticMarkup(createElement(
    UiContext.Provider, { value: { t: translator(lang), orcaOff: true, roles: new Map(), conds: [] } as unknown as Ui },
    createElement(Nav, {
      view: { name: 'overview' }, go: nothing, open: flags, all: flags, toggle: nothing, more: nothing,
      runs: [], roles: [], presets,
      newPreset: nothing, popover: null, openRole: nothing, openCond: nothing, selectedRole: null,
    }),
  ));
}

const buttons = (html: string) => html.match(/<button[\s\S]*?<\/button>/gu) ?? [];

describe('preset group with a damaged preset', () => {
  it.each([['en', 'Failed to read'], ['zh-CN', '读取失败']] as const)('shows it as damaged in %s', (lang, wording) => {
    const html = render(lang);
    expect(html).toContain(`<div class="nav-broken"><span class="mono">presets/damaged</span> · ${wording}：Malformed JSON.</div>`);
  });

  it('cannot be opened, while the other presets still can', () => {
    const html = render('en');
    expect(buttons(html).filter(b => b.includes('damaged'))).toEqual([]);
    for (const name of ['Linear workflow', 'Team review workflow']) {
      expect(buttons(html).some(b => b.includes(name))).toBe(true);
    }
  });
});
