import { useStatisticsRead } from '../hooks/useStatisticsRead'
import type { TaskBacklog, TaskTrendRequest } from '../../../shared/types'
import { localize as t, localizeGeneratedName } from '../contexts/LanguageContext'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import type { DetailSelection } from './StatisticsDetails'

export function useBacklog(active: boolean, ids: string, scope: string, taskScope: TaskTrendRequest['taskScope'],
  now: string, version: number, retry: number) {
  return useStatisticsRead(active, JSON.stringify([ids, scope, taskScope, retry]), JSON.stringify([now, version]), async () => {
    const { trend } = await workspaceRepository.loadTaskStatistics(JSON.parse(ids), now, now, now, now, now,
      { metric: 'backlog', bounds: [], taskScope })
    const data = trend?.backlog
    if (!data) throw new Error('Missing statistics')
    return data
  })
}

export function Backlog({ data, projects, open, retry }: {
  data?: TaskBacklog | null; projects: boolean; open: (selection: DetailSelection) => void; retry: () => void
}) {
  if (data === null) return <p role="alert">{t('积压分析加载失败', 'Could not load backlog')} <button onClick={retry}>{t('重试', 'Retry')}</button></p>
  if (!data) return <p role="status">{t('正在分析积压…', 'Loading backlog…')}</p>
  const { counts, groups } = data
  function row(bucket: string, title: string, total?: number, count = counts[bucket], groupId?: string) {
    const share = total ? Math.round(100 * count / total) : 0
    return <button key={groupId ?? bucket} disabled={!count} aria-haspopup="dialog" onClick={event => {
      event.currentTarget.focus({ preventScroll: true })
      open({ metric: 'backlog', heading: title, count, query: { bucket, groupId } })
    }}>
      <span>{title}</span>
      {total !== undefined && <><i aria-hidden="true"><b style={{ width: share + '%' }} /></i><small>{share}%</small></>}
      <strong>{count}</strong>
    </button>
  }
  if (projects) return <>
    {([['project', t('过期最多的项目', 'Projects with most overdue tasks')],
      ['board', t('过期最多的看板', 'Kanbans with most overdue tasks')],
      ['rule', t('多次过期的周期任务', 'Rules with multiple overdue tasks')]] as const).map(([kind, title]) => {
      const items = groups.filter(g => g.kind === kind).sort((a, b) => b.count - a.count)
      return <article key={kind} className="statistics-card themed-card-surface backlog">
        <header><span>{title}</span><small>{t('当前前 5 名', 'Current top 5')}</small></header>
        {items.length ? items.map(g => row(kind, [g.project, localizeGeneratedName(g.title, false) || t('未分配', 'Unassigned')].filter(Boolean).join(' / '),
          undefined, g.count, g.id)) : <small>{t('暂无符合条件的任务', 'No matching tasks')}</small>}
      </article>
    })}
  </>
  const ages = [['today', t('今天过期', 'Today')], ['d1', '1–3'], ['d4', '4–7'], ['d8', '8–15'], ['d16', '16–30'], ['d31', '＞30']]
  const total = ages.reduce((sum, [key]) => sum + counts[key], 0)
  return <>
    <article className="statistics-card themed-card-surface backlog">
      <header><span>{t('当前过期天数', 'Days overdue')}</span><small>{t('过期总数', 'Total overdue')} · {total}</small></header>
      {ages.map(([key, label]) => row(key, key === 'today' ? label : label + t(' 天', ' days'), total))}
    </article>
    <article className="statistics-card themed-card-surface backlog">
      <header><span>{t('当前等待原因', 'Current blockers')}</span><small>{t('原因可重叠', 'Reasons can overlap')}</small></header>
      {row('waiting', t('全部等待任务', 'All waiting tasks'))}
      {row('future', t('未到开始时间', 'Future start'), counts.waiting)}
      {row('parent', t('上级暂停或暂存', 'Parent paused or staged'), counts.waiting)}
      {row('serial', t('等待顺序执行', 'Sequential queue'), counts.waiting)}
      {row('dependency', t('前置任务未完成', 'Unfinished prerequisites'), counts.waiting)}
    </article>
    <article className="statistics-card themed-card-surface backlog selected-period">
      <header><span>{t('当前积压', 'Current backlog')}</span><small>{t('含等待任务，排除暂停和暂存', 'Includes waiting tasks, excludes paused and staged')}</small></header>
      {row('old', t('创建满 30 天仍未完成', 'Open for at least 30 days'))}
      {row('stale', t('创建满 7 天且近 7 天无直接推进的重要任务', 'Important tasks at least 7 days old without direct focus in the last 7 days'))}
      <h4>{t('停滞任务（含等待，天数累计）', 'Stalled tasks (includes waiting, cumulative)')}</h4>
      {row('idle7', t('创建满 7 天且近 7 天无直接推进', 'At least 7 days old without direct focus in the last 7 days'))}
      {row('idle14', t('创建满 14 天且近 14 天无直接推进', 'At least 14 days old without direct focus in the last 14 days'))}
      {row('idle30', t('创建满 30 天且近 30 天无直接推进', 'At least 30 days old without direct focus in the last 30 days'))}
    </article>
  </>
}
