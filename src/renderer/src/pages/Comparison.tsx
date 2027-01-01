import { useState } from 'react'
import { useStatisticsRead } from '../hooks/useStatisticsRead'
import type { FocusProjectTotal, TaskComparison, TaskTrendRequest } from '../../../shared/types'
import { formatFocusTime } from '../../../shared/utils'
import { localize as t } from '../contexts/LanguageContext'
import { statisticsWindows } from '../domain/statistics'
import { History } from '../features/focus/FocusHistory'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import type { DetailSelection } from './StatisticsDetails'

type Dimension = NonNullable<TaskTrendRequest['dimension']>
type Metric = Exclude<keyof TaskComparison, 'title' | 'id'> | 'minutes'
type Groups = TaskComparison[] | null | undefined

export function useComparison(dimension: Dimension | undefined, key: string, ids: string, now: string, start: string,
  end: string, taskScope: TaskTrendRequest['taskScope'], version: number): Groups {
  return useStatisticsRead(!!dimension, JSON.stringify([key, dimension]), JSON.stringify([now, version]), async () => {
    const { bounds } = statisticsWindows(start, end)
    const { trend } = await workspaceRepository.loadTaskStatistics(JSON.parse(ids), now, ...bounds, {
      dimension, taskScope, bounds: [bounds[1], bounds[0]]
    })
    const data = trend?.supportsDetails ? trend.groups ?? [] : undefined
    if (!data) throw new Error('Missing statistics')
    return data
  })
}

export function comparisonCount(detail: DetailSelection, groups: Groups) {
  const { metric, query } = detail
  if (!query?.dimension || metric === 'review' || metric === 'sessions' || metric === 'minutes' || metric === 'backlog' ||
    metric === 'importantOverdue' || metric === 'totalCompletedCards') return undefined
  return groups ? groups.find(g => g.id === query.groupId)?.[metric] ?? 0 : detail.count
}

export function Comparison({ dimension, groups, focus, start, end, open, retry }: {
  dimension: Dimension; groups: Groups; focus: FocusProjectTotal[]; start: string; end: string
  open: (selection: DetailSelection) => void; retry: () => void
}) {
  const [sort, setSort] = useState<{ field: Metric; desc: boolean }>({ field: 'completed', desc: true })
  const [search, setSearch] = useState('')
  const [selected, select] = useState<string>()
  if (groups === null) return <p role="alert">{t('对比加载失败', 'Could not load comparison')} <button onClick={retry}>{t('重试', 'Retry')}</button></p>
  if (!groups) return <p role="status">{t('正在加载对比…', 'Loading comparison…')}</p>
  const board = dimension === 'board'
  const project = dimension === 'project'
  const { bounds, labels } = statisticsWindows(start, end)
  const range = { start: bounds[1], end: bounds[0] }
  const rows = new Map(groups.map(g => [g.id, { ...g, minutes: 0 }]))
  if (project) for (const item of focus) {
    const row = rows.get(item.projectId) ?? { id: item.projectId, title: item.title, created: 0, completed: 0, started: 0, important: 0, overdue: 0 }
    rows.set(item.projectId, { ...row, minutes: item.minutes })
  }
  const name = (row: TaskComparison) => board ? row.title.replace(/__YISHANKANBAN_INBOX__$/, t('收件箱', 'Inbox')) : row.title || (project
    ? row.id ? t('已移除的项目', 'Removed project') : t('未分配', 'Unassigned') : t('无标签', 'Untagged'))
  const columns: [Metric, string][] = [['created', t('新增', 'Created')], ['completed', t('完成', 'Completed')],
    ['started', t('进行中', 'In progress')], ['important', t('重要', 'Important')], ['overdue', t('过期', 'Overdue')]]
  if (project) columns.push(['minutes', t('推进时长', 'Focus time')])
  const visible = [...rows.values()].filter(row => name(row).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => (a[sort.field] - b[sort.field]) * (sort.desc ? -1 : 1) || name(a).localeCompare(name(b)))
  const current = selected === undefined ? undefined : rows.get(selected)
  return <article className="statistics-card themed-card-surface selected-period comparison">
    <header><span>{board ? t('看板对比', 'Kanban comparison') : project ? t('项目对比', 'Project comparison') : t('标签对比', 'Tag comparison')}</span>
      <input type="search" aria-label={t('筛选名称', 'Filter names')} placeholder={t('筛选名称', 'Filter names')}
        value={search} onChange={e => setSearch(e.target.value)} /></header>
    <small>{labels[0]} · {project ? t('新增、完成和推进按时段统计，推进按记录时的项目归属。', 'Created, completed and focus use the period. Focus uses the recorded project.')
      : board ? t('新增和完成按时段统计。', 'Created and completed use the period.') : t('新增和完成按时段统计。每个直接标签各计一次，跨标签合计可能重复。', 'Created and completed use the period. Tasks count once per directly assigned tag and can appear in multiple rows.')}
      {t('进行中、重要和过期为当前值。', ' In progress, important and overdue are current counts.')}</small>
    <div className="comparison-scroll">
      <table><thead><tr><th>{board ? t('看板', 'Kanban') : project ? t('项目', 'Project') : t('标签', 'Tag')}</th>
        {columns.map(([field, title]) => <th key={field} aria-sort={sort.field === field ? sort.desc ? 'descending' : 'ascending' : 'none'}>
          <button onClick={() => setSort({ field, desc: sort.field !== field || !sort.desc })}>
            {title}{sort.field === field && (sort.desc ? ' ↓' : ' ↑')}</button></th>)}</tr></thead>
        <tbody>{visible.map(row => <tr key={row.id}><th scope="row">{name(row)}</th>
          {columns.map(([field, title]) => <td key={field}><button disabled={!row[field]} aria-haspopup="dialog" onClick={event => {
            event.currentTarget.focus({ preventScroll: true })
            if (field === 'minutes') return select(row.id)
            const dated = field === 'created' || field === 'completed'
            open({ metric: field, count: row[field], query: { dimension, groupId: row.id }, range: dated ? range : undefined,
              heading: [name(row), title, dated ? labels[0] : t('当前', 'Current')].join(' · ') })
          }}>{field === 'minutes' ? formatFocusTime(row[field]) : row[field]}</button></td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {!visible.length && <p>{t('暂无符合条件的数据', 'No matching data')}</p>}
    {current && <History selection={{ projectId: current.id, heading: name(current) + ' · ' + labels[0], distribution: range }} close={() => select(undefined)} />}
  </article>
}
