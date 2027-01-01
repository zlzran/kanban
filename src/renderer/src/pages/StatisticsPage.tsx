import { isWindows } from '../utils/desktopShortcuts'
import { useStatisticsRead } from '../hooks/useStatisticsRead'
import { useLayoutEffect, useRef, useState } from 'react'
import { localize } from '../contexts/LanguageContext'
import type { Project, TaskTrendRequest } from '../../../shared/types'
import { TagProjectFilter } from '../features/boards/BoardComponents'
import { formatFocusTime } from '../../../shared/utils'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import { FocusTrend } from './FocusTrend'
import { FocusDistribution } from './FocusDistribution'
import { StatisticsDetails, type DetailSelection, type LocateTask } from './StatisticsDetails'
import { Review, useReview } from './Review'
import { Comparison, useComparison, comparisonCount } from './Comparison'
import { Backlog, useBacklog } from './Backlog'
import { TaskTrend } from './TaskTrend'
import { readCalendarPreferences } from '../features/overdue/CalendarPreferences'
import { PeriodReport, reportChoices } from './PeriodReport'
import { dailyBounds, reportRange, shiftDay, statisticsReport, statisticsWindows } from '../domain/statistics'

type Report = ReturnType<typeof statisticsReport>

// A task may have been completed or reopened while the user was locating it.
// Read the count from the refreshed aggregate, never from paginated rows.
function detailCount(detail: DetailSelection, report: Report, bounds: string[], start: string, end: string) {
  const { metric, range } = detail
  if (metric === 'review' || metric === 'backlog' || metric === 'sessions' || metric === 'minutes') return detail.count
  if (metric !== 'created' && metric !== 'completed') return report.current[metric]
  if (!range) return detail.count
  const period = bounds.indexOf(range.end)
  if (metric === 'completed' && period >= 0 && bounds[period + 1] === range.start) return report.periods[period].completed
  const days = dailyBounds(start, end)
  return (report.current.trend?.days ?? []).reduce((sum, day) =>
    sum + (days[day.index] >= range.start && days[day.index] < range.end ? day[metric] : 0), 0)
}

export function StatisticsPage({ onLocate, now, version, scope, switching, queryIds, projects, selectedProjectIds, onProjectIdsChange }: {
  onLocate: LocateTask
  now: string
  version: number
  scope: string
  switching: boolean
  queryIds: ReadonlySet<string>
  projects: Project[]
  selectedProjectIds: Set<string>
  onProjectIdsChange: (value: Set<string>) => void
}): React.JSX.Element {
  const tabs = [
    ['overview', localize('总览', 'Overview')], ['tasks', localize('任务', 'Tasks')],
    ['focus', localize('推进', 'Focus')], ['projects', localize('项目', 'Projects')], ['tags', localize('标签', 'Tags')], ['review', localize('复盘', 'Review')]
  ]
  const [groupBy, setGroupBy] = useState<'project' | 'board'>('project')
  const [tab, setTab] = useState('overview')
  const [taskScope, setTaskScope] = useState<TaskTrendRequest['taskScope']>()
  const today = now.slice(0, 10)
  const earliest = shiftDay(today, -364)
  const [period, setPeriod] = useState('today')
  const [from, setFrom] = useState(shiftDay(today, -6))
  const [through, setThrough] = useState(today)
  const [retry, setRetry] = useState(0)
  const [monday] = useState(() => readCalendarPreferences().monday)
  const calendar = reportRange(today, period, monday)
  const unit = calendar?.unit
  const custom = period === 'custom'
  const start = custom ? from : calendar?.start ?? shiftDay(today, period === 'week' ? -6 : period === 'month' ? -29 : period === 'year' ? -364 : 0)
  const end = custom ? through : calendar?.end ?? today
  const valid = start >= earliest && start <= end && end <= today
  const ids = JSON.stringify([...queryIds].sort())
  const key = JSON.stringify([ids, scope, start, end, unit, retry, taskScope])
  const statistics = useStatisticsRead(!switching && valid && scope !== 'pending', key, JSON.stringify([now, version]), async () => {
    const projects: string[] = JSON.parse(ids)
    const { bounds } = statisticsWindows(start, end, unit)
    // Habit aggregation is capped at one year. Only the selected window is needed.
    const [tasks, focus, habits] = await Promise.all([
      workspaceRepository.loadTaskStatistics(projects, now, ...bounds, { bounds: dailyBounds(start, end), taskScope }),
      workspaceRepository.loadFocusStatistics(projects, ...bounds, { start: bounds[1], end: bounds[0] }),
      workspaceRepository.loadHabitStatistics(projects, bounds[0], bounds[1], bounds[1], bounds[1])
    ])
    return statisticsReport(tasks, focus, habits)
  })
  const outdated = !!statistics && !statistics.current.trend?.supportsDetails
  const showBacklog = tab === 'tasks' || tab === 'projects'
  const backlog = useBacklog(showBacklog && !!statistics && !outdated, ids, scope, taskScope, now, version, retry)
  const dimension = tab === 'projects' ? groupBy : tab === 'tags' ? 'tag' : undefined
  const groups = useComparison(statistics && !outdated ? (tab === 'review' ? 'project' : dimension) : undefined, key, ids, now, start, end, taskScope, version)
  const review = useReview(tab === 'review' && !!statistics && !outdated, key, ids, now, start, end, taskScope, version)
  const periods = valid ? statisticsWindows(start, end, unit) : null
  const labels = periods?.labels ?? []
  const [detail, setDetail] = useState<(DetailSelection & { key: string })>()
  const source = useRef<HTMLElement | null>(null)
  const scroll = useRef(0)
  const page = useRef<HTMLElement>(null)
  function open(selection: DetailSelection) {
    if (outdated) {
      page.current?.querySelector<HTMLElement>('.statistics-update')?.focus()
      return
    }
    source.current = document.activeElement as HTMLElement
    scroll.current = page.current?.scrollTop ?? 0
    setDetail({ ...selection, query: { ...selection.query, taskScope }, key })
  }
  function restoreSource() {
    if (page.current) page.current.scrollTop = scroll.current
    source.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (detail && detail.key !== key) setDetail(undefined)
    if (!detail && source.current) {
      restoreSource()
      source.current = null
    }
  }, [key, detail])
  useLayoutEffect(() => {
    if (source.current && page.current) page.current.scrollTop = scroll.current
  }, [])
  function openPeriod(metric: 'sessions' | 'minutes' | 'completed', title: string, index: number) {
    if (!periods || !statistics) return
    open({ metric, heading: title + ' · ' + labels[index], count: statistics.periods[index][metric],
      range: { start: periods.bounds[index + 1], end: periods.bounds[index] } })
  }
  const metrics = [
    { field: 'completed', title: localize('完成卡片数', 'Completed cards'), format: String },
    { field: 'sessions', title: localize('推进次数', 'Focus sessions'), format: String },
    { field: 'minutes', title: localize('推进时长', 'Focus time'), format: formatFocusTime }
  ] as const
  const currentMetrics = [
    ['started', localize('进行中', 'In Progress'), ''],
    ['important', localize('重要卡片数', 'Important cards'), 'important'],
    ['overdue', localize('过期卡片数', 'Overdue cards'), 'overdue'],
    ['importantOverdue', localize('重要过期卡片数', 'Important overdue cards'), 'important-overdue'],
    ['totalCompletedCards', localize('总完成卡片数', 'Total completed cards'), ''],
    ['totalSessions', localize('推进次数', 'Focus sessions'), ''],
    ['totalMinutes', localize('推进时长', 'Focus time'), 'hours']
  ] as const
  return <>
    <header className="topbar schedule-tabs-topbar page-top-region plan-top-region">
      <nav className="schedule-tabs statistics-tabs" aria-label={localize('统计', 'Statistics')}>
        {tabs.map(([id, title]) => <button key={id} className={'project-tab' + (tab === id ? ' active' : '')}
          aria-pressed={tab === id} onClick={() => { setTab(id); page.current?.scrollTo(0, 0) }}>{title}</button>)}
      </nav>
    </header>
    <section className="page-filter-region" aria-label={localize("统计操作", "Statistics actions")}>
      <section className="overdue-display-bar compact">
        <div className="page-display-leading statistics-range">
          <select className="statistics-period-select" value={period} onChange={event => setPeriod(event.target.value)}
            aria-label={localize('统计时间跨度', 'Statistics time range')}>
            <option value="today">{localize('当天', 'Today')}</option>
            {reportChoices().map(([value, title]) => <option key={value} value={value}>{title}</option>)}
            <option value="week">{localize('近 7 天', 'Last 7 days')}</option>
            <option value="month">{localize('近 30 天', 'Last 30 days')}</option>
            <option value="year">{localize('近 365 天', 'Last 365 days')}</option>
            <option value="custom">{localize('自定义', 'Custom')}</option>
          </select>
          {tab !== 'focus' && <select className="statistics-scope" aria-label={localize('任务类型', 'Task type')}
            value={taskScope ?? ''} onChange={e => setTaskScope(e.target.value === 'ordinary' ? 'ordinary' : e.target.value === 'recurring' ? 'recurring' : undefined)}>
            <option value="">{localize('全部任务', 'All tasks')}</option>
            <option value="ordinary">{localize('普通任务', 'Ordinary tasks')}</option>
            <option value="recurring">{localize('周期任务', 'Recurring tasks')}</option>
          </select>}
          {custom && <>
            <input type="date" aria-label={localize('开始日期', 'Start date')} min={earliest} max={today} value={from} onChange={e => setFrom(e.target.value)} />
            <input type="date" aria-label={localize('结束日期', 'End date')} min={earliest} max={today} value={through} onChange={e => setThrough(e.target.value)} />
          </>}
        </div>
        <div className="overdue-display-action">
          <TagProjectFilter projects={projects} selectedIds={selectedProjectIds} onChange={onProjectIdsChange} />
        </div>
      </section>
    </section>
    <div className="statistics-content-shell page-content-shell page-content-region page-content-padded">
      <section ref={page} className="statistics-page themed-board-surface bottom-docked-surface">
        {!valid ? <p role="alert">{localize('请在近 365 天内选择日期，结束日期不能早于开始日期。', 'Choose dates within the last 365 days, with the end on or after the start.')}</p>
          : statistics === null ? <p role="alert">{localize('统计加载失败', 'Could not load statistics')} <button onClick={() => setRetry(value => value + 1)}>{localize('重试', 'Retry')}</button></p>
          : !statistics ? <p role="status">{localize('正在加载统计…', 'Loading statistics…')}</p> : <>
        {outdated && <p className="statistics-update" tabIndex={-1} role="alert">
          {isWindows() ? localize('请右键点击系统托盘中的移山看板图标，选择退出后重新打开应用。', 'Right-click Yishan Kanban in the system tray, choose Quit, then reopen the app.') : localize('统计明细已更新。请按 ⌘Q 完全退出移山看板，再重新启动以加载新版本。', 'Statistics details have changed. Quit with ⌘Q and reopen the app to load the update.')}
        </p>}
        {taskScope && tab !== 'focus' && <small className="statistics-scope-note">{localize('任务类型仅筛选任务数据，推进和习惯保留全部记录。', 'Task type only filters task metrics. Focus and habits include all records.')}</small>}
        {tab === 'overview' && <>
        <article className="statistics-card themed-card-surface current">
          <header><span>{localize("当前", "Current")}</span><small>{localize("实时概览", "Current overview")}</small></header>
          <div className="statistics-metrics current-lifecycle-metrics">
            {currentMetrics.map(([field, title, style]) => {
              const count = statistics.current[field]
              const metric = field === 'totalSessions' ? 'sessions' : field === 'totalMinutes' ? 'minutes' : field
              const scopeLabel = field.startsWith('total') ? localize('累计', 'All time') : localize('当前', 'Current')
              return <button key={field} className={'statistics-metric themed-card-surface ' + style} disabled={!count}
                aria-haspopup="dialog" onClick={event => {
                  event.currentTarget.focus({ preventScroll: true })
                  open({ metric, heading: scopeLabel + ' · ' + title, count })
                }}>
                <strong>{field === 'totalMinutes' ? formatFocusTime(count) : count}</strong><span>{title}</span>
              </button>
            })}
          </div>
        </article>
        <article className="statistics-card themed-card-surface selected-period">
          <header><span>{localize('所选时段', 'Selected period')}</span><small>{labels[0]}</small></header>
          <div className={`statistics-metrics${statistics.habit ? ' four-columns' : ''}`}>
            {metrics.map(({ field, title, format }) => <button className="statistics-metric themed-card-surface" key={field}
              disabled={!statistics.periods[0][field]} aria-haspopup="dialog" onClick={event => {
                event.currentTarget.focus({ preventScroll: true })
                openPeriod(field, title, 0)
              }}>
              <strong>{format(statistics.periods[0][field])}</strong><span>{title}</span>
            </button>)}
            {statistics.habit && <div className="statistics-metric themed-card-surface habits">
              <strong>{statistics.habit.planned ? Math.round(100 * statistics.habit.completed / statistics.habit.planned) + '%' : '—'}</strong>
              <span>{localize('习惯完成率', 'Habit completion rate')} · {statistics.habit.completed}/{statistics.habit.planned}</span>
            </div>}
          </div>
        </article>
        </>}
        {tab === 'focus' && !outdated && (!statistics.focusDays && statistics.projectTotals.length > 0
          ? <p role="alert">{localize('请完全退出并重启移山看板以加载推进趋势。', 'Quit and reopen the app to load focus trends.')}</p>
          : <FocusTrend key={key} start={start} end={end}
          days={statistics.focusDays ?? []} open={open} />)}
        {tab === 'focus' && !outdated && <FocusDistribution key={'focus-' + key} totals={statistics.projectTotals} start={start} end={end} />}
        {tab === 'tasks' && <TaskTrend key={key} start={start} end={end} select={({ metric, bucket }) => {
          const { bounds, labels } = statisticsWindows(bucket.start, bucket.end)
          open({ metric, count: bucket[metric], range: { start: bounds[1], end: bounds[0] },
            heading: (metric === 'created' ? localize('新增', 'Created') : localize('完成', 'Completed')) + ' · ' + labels[0] })
        }} days={statistics.current.trend?.days ?? []} />}
        {tab === 'projects' && !outdated && <div className="trend-units selected-period">
          <button aria-pressed={groupBy === 'project'} onClick={() => setGroupBy('project')}>{localize('项目对比', 'Project comparison')}</button>
          <button aria-pressed={groupBy === 'board'} onClick={() => setGroupBy('board')}>{localize('看板对比', 'Kanban comparison')}</button>
        </div>}
        {dimension && !outdated && <Comparison key={dimension + key} dimension={dimension} groups={groups}
          focus={statistics.projectTotals} start={start} end={end} open={open} retry={() => setRetry(value => value + 1)} />}
        {showBacklog && !outdated && <Backlog data={backlog} projects={tab === 'projects'} open={open} retry={() => setRetry(value => value + 1)} />}
        {tab === 'review' && <>
        {!outdated && <PeriodReport key={key} period={period} change={setPeriod} unit={unit} labels={labels}
          current={end === today} report={statistics} review={review} groups={groups} taskScope={taskScope}
          projectNames={projects.filter(project => queryIds.has(project.id)).map(project => project.title)}
          restricted={queryIds.size > 0} retry={() => setRetry(value => value + 1)} />}
        <article className="statistics-card themed-card-surface selected-period">
          <header><span>{localize('连续三期对比', 'Three consecutive periods')}</span>
            {end === today && <small>{localize('本期含尚未结束的今天', 'Current period includes today so far')}</small>}
          </header>
          <table className="statistics-trend">
            <thead><tr><th>{localize('日期', 'Dates')}</th>{metrics.map(m => <th key={m.field}>{m.title}</th>)}</tr></thead>
            <tbody>{statistics.periods.map((row, index) => <tr key={labels[index]}>
              <th scope="row">{labels[index]}</th>
              {metrics.map(({ field, title, format }) => {
                const max = Math.max(...statistics.periods.map(item => item[field]))
                return <td key={field}><button disabled={!row[field]} aria-haspopup="dialog"
                  aria-label={title + ' ' + labels[index] + ' ' + format(row[field])} onClick={event => {
                    event.currentTarget.focus({ preventScroll: true })
                    openPeriod(field, title, index)
                  }}>{format(row[field])}<div aria-hidden="true" style={{ width: max ? (100 * row[field] / max) + '%' : 0 }} /></button></td>
              })}
            </tr>)}</tbody>
          </table>
        </article>
        {!outdated && <Review data={review} ordinary={taskScope === 'ordinary'} start={start} end={end}
          open={open} retry={() => setRetry(value => value + 1)} />}
        </>}
        {!outdated && detail?.key === key && periods && <StatisticsDetails key={version}
          selection={{ ...detail, count: (detail.metric === 'review' && detail.query?.bucket ? review?.counts[detail.query.bucket] : undefined)
            ?? comparisonCount(detail, groups) ?? (detail.query?.bucket && backlog
            ? (detail.query.groupId !== undefined ? backlog.groups.find(g => g.kind === detail.query?.bucket && g.id === detail.query.groupId)?.count ?? 0
              : backlog.counts[detail.query.bucket]) : undefined) ?? detailCount(detail, statistics, periods.bounds, start, end) }} ids={ids} now={now}
          bounds={periods.bounds} onLocate={onLocate} close={() => setDetail(undefined)} />}
        </>}
      </section>
    </div>
  </>
}
