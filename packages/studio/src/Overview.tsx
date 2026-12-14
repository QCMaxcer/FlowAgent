import { MoreButton, OrcaCell, RoleChips, RunStatus, useUi } from './common.js';
import type { Run, RunItem } from './types.js';
import { useMinuteRedraw } from './useMinuteRedraw.js';
import { ago, archivedRuns, liveRuns } from './view.js';

export type Filter = 'active' | 'archived';

export function Overview({ runs, filter, setFilter, openRun, isEmptyPresets = false, importingExamples = false, onImportExamples }: {
  runs: RunItem[] | undefined; filter: Filter; setFilter: (f: Filter) => void; openRun: (id: string) => void;
  isEmptyPresets?: boolean; importingExamples?: boolean; onImportExamples?: () => void;
}) {
  const { t, menuKey, showOrca } = useUi();
  const items = runs ?? [];
  const active = liveRuns(items);
  const archived = archivedRuns(items);
  const shown = filter === 'active' ? active : archived;
  // A damaged run has no status, so it is listed with the active ones.
  const broken = filter === 'active' ? items.filter(r => r.broken) : [];
  useMinuteRedraw(); // keeps "stay" current while the responses stay the same
  const now = Date.now();

  function stay(run: Run) {
    const { key, n } = ago(run.lastAt, now);
    return t(key, { n });
  }
  const open = (id: string) => menuKey === 'run:' + id ? ' open' : '';
  const row = (r: Run) => <tr className={'row' + open(r.id)} key={r.id} tabIndex={0} onClick={() => openRun(r.id)}
    onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openRun(r.id); } }}>
    <td><div className="t-title">{r.title ?? r.id}{filter === 'active' && <> <RunStatus status={r.status} /></>}</div><div className="mono t-sub">{r.id}</div></td>
    <td>{r.presetName}</td>
    <td><div>{r.current.title}{r.current.visits > 1 && <span className="t-sub num"> · {t('times', { n: r.current.visits })}</span>}</div>
      <div className="t-sub">{r.current.page.name}</div></td>
    <td><RoleChips roles={r.current.roles} /></td>
    {showOrca && <td className="orca"><OrcaCell run={r} /></td>}
    {filter === 'active' ? <td className="num stay">{stay(r)}</td> : <td><RunStatus status={r.status} /></td>}
    <td className="col-x"><MoreButton id={r.id} /></td>
  </tr>;

  return <>
    <div className="head">
      <h1>{t('navOverview')}</h1><span className="sp" />
      <span className="seg">
        {(['active', 'archived'] as const).map(f =>
          <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {t(f === 'active' ? 'fActive' : 'fArchived')} <span className="num">{f === 'active' ? active.length : archived.length}</span></button>)}
      </span>
    </div>
    {runs === undefined ? null : !shown.length && !broken.length
      ? <div className="empty">{t(filter === 'active' ? 'emptyActive' : 'emptyArchived')}
        {filter === 'active' && (isEmptyPresets && items.length === 0 && onImportExamples
          ? <div className="empty-act">
              <button type="button" className="btn pri" disabled={importingExamples} onClick={onImportExamples}>
                {t('importExamples')}
              </button>
            </div>
          : <><br /><span className="mono">fa run init --preset &lt;id&gt; --entry &lt;node&gt;</span></>)}</div>
      : <div className="table-wrap"><table>
        <thead><tr><th>{t('colRun')}</th><th>{t('colPreset')}</th><th>{t('colNode')}</th><th>{t('colRoles')}</th>
          {showOrca && <th>{t('colOrca')}</th>}<th>{t(filter === 'active' ? 'colStay' : 'colStatus')}</th><th className="col-x" /></tr></thead>
        <tbody>
          {broken.map(r => r.broken && <tr className={'err-row' + open(r.id)} key={r.id}><td colSpan={showOrca ? 6 : 5}>
            <span className="mono">runs/{r.id}</span> · {t('readErr')}：{r.error.message}</td>
            <td className="col-x"><MoreButton id={r.id} broken /></td></tr>)}
          {shown.map(row)}
        </tbody>
      </table></div>}
  </>;
}
