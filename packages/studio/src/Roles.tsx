import { bindingLabel, bindingValue, PlusIcon, RoleChips, RoutingView, useUi } from './common.js';
import { RolePanel } from './RolePanel.js';
import type { RoleInfo, RunItem } from './types.js';
import { readable } from './view.js';

/** `selected`: a role id, `true` for a new role, or `null`. */
export function Roles({ roles, runs, openRun, selected, select }: {
  roles: RoleInfo[] | undefined; runs: RunItem[]; openRun: (id: string) => void;
  selected: string | true | null; select: (id: string | true | null) => void;
}) {
  const { t, orcaOff, showOrca } = useUi();
  const titles = new Map(readable(runs).map(r => [r.id, r.title]));
  function check(role: RoleInfo) {
    if (role.binding.type === 'orca-bot') {
      if (orcaOff) return <span className="st-na">{t('orcaOff')}</span>;
      if (role.check === 'ok') return <span className="pill st-done">{t('chkOk')}</span>;
      if (role.check === 'missing') return <span className="pill st-needs-you">{t('chkMissing')}</span>;
    }
    return <span className="st-na">—</span>;
  }
  return <>
    <div className="head"><h1>{t('navRoles')}</h1><span className="sp" />
      <button className="btn" onClick={() => select(true)}><PlusIcon /> {t('newRole')}</button></div>
    {roles && <div className={'roles-grid' + (selected === null ? ' no-panel' : '')}><div className="table-wrap"><table>
      <thead><tr><th>{t('colRole')}</th><th>{t('colBind')}</th>{showOrca && <th>{t('colBindOk')}</th>}<th>{t('colActiveIn')}</th></tr></thead>
      <tbody>{roles.map(role => {
        const value = bindingValue(role.binding);
        return <tr className={'row' + (selected === role.id ? ' on' : '')} key={role.id} tabIndex={0} onClick={() => select(role.id)}
          onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(role.id); } }}>
          <td><RoleChips roles={[role]} /><div className="mono t-sub">{role.id}</div></td>
          <td><div>{t(bindingLabel(role.binding))}</div>
            {role.binding.type === 'routing' ? <RoutingView binding={role.binding} />
              : value && <div className="t-sub">{value}</div>}</td>
          {showOrca && <td>{check(role)}</td>}
          <td>{role.activeRuns.length
            ? role.activeRuns.map(id => <div key={id}>
              <button className="crumb link" onClick={e => { e.stopPropagation(); openRun(id); }}>{titles.get(id) ?? id}</button></div>)
            : <span className="t-sub">{t('idle')}</span>}</td>
        </tr>;
      })}</tbody>
    </table></div>
      {selected !== null && <RolePanel key={String(selected)} id={selected === true ? null : selected} saved={select} close={() => select(null)} />}
    </div>}
  </>;
}
