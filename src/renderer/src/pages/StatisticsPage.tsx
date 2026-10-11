import { localize } from '../contexts/LanguageContext'
import type { Project } from '../../../shared/types'
import { TagProjectFilter } from '../features/boards/BoardComponents'
import { formatFocusDecimal } from '../../../shared/utils'
export interface StatisticPeriod {
  completedCards: number
  pomodoros: number
  hours: number
  habitCompletionRate: number | null
}

interface StatisticsData {
  habitCount: number
  current: {
    started: number
    important: number
    overdue: number
    importantOverdue: number
    totalCompletedCards: number
    totalPomodoros: number
    totalHours: number
  }
  today: StatisticPeriod
  week: StatisticPeriod
  month: StatisticPeriod
  year: StatisticPeriod
}

export function StatisticsPage({ statistics, projects, selectedProjectIds, onProjectIdsChange }: {
  statistics: StatisticsData
  projects: Project[]
  selectedProjectIds: Set<string>
  onProjectIdsChange: (value: Set<string>) => void
}): React.JSX.Element {
  const periodCards: Array<{ title: string; value: StatisticPeriod }> = [
    { title: localize('当天', 'Today'), value: statistics.today },
    { title: localize('最近一周', 'Last 7 days'), value: statistics.week },
    { title: localize('最近一月', 'Last 30 days'), value: statistics.month },
    { title: localize('最近一年', 'Last year'), value: statistics.year }
  ]
  return <>
    <header className="topbar page-top-region"><div className="topbar-title"><h1>{localize("统计", "Statistics")}</h1></div></header>
    <section className="page-filter-region" aria-label={localize("统计操作", "Statistics actions")}>
      <section className="overdue-display-bar compact">
        <div className="page-display-leading" />
        <div className="overdue-display-action">
          <TagProjectFilter projects={projects} selectedIds={selectedProjectIds} onChange={onProjectIdsChange} />
        </div>
      </section>
    </section>
    <div className="statistics-content-shell page-content-shell page-content-region page-content-padded">
      <section className="statistics-page themed-board-surface bottom-docked-surface">
        <article className="statistics-card themed-card-surface current">
          <header><span>{localize("当前", "Current")}</span><small>{localize("实时概览", "Current overview")}</small></header>
          <div className="statistics-metrics current-lifecycle-metrics">
            <div className="statistics-metric themed-card-surface"><strong>{statistics.current.started}</strong><span>{localize("进行中", "In Progress")}</span></div>
            <div className="statistics-metric themed-card-surface important"><strong>{statistics.current.important}</strong><span>{localize("重要卡片数", "Important cards")}</span></div>
            <div className="statistics-metric themed-card-surface overdue"><strong>{statistics.current.overdue}</strong><span>{localize("过期卡片数", "Overdue cards")}</span></div>
            <div className="statistics-metric themed-card-surface important-overdue"><strong>{statistics.current.importantOverdue}</strong><span>{localize("重要过期卡片数", "Important overdue cards")}</span></div>
            <div className="statistics-metric themed-card-surface"><strong>{statistics.current.totalCompletedCards}</strong><span>{localize("总完成卡片数", "Total completed cards")}</span></div>
            <div className="statistics-metric themed-card-surface tomato"><strong>{formatFocusDecimal(statistics.current.totalPomodoros)}</strong><span>{localize("总番茄时钟个数", "Total focus sessions")}</span></div>
            <div className="statistics-metric themed-card-surface hours"><strong>{formatFocusDecimal(statistics.current.totalHours)}</strong><span>{localize("总完成番茄小时数", "Total focus hours")}</span></div>
          </div>
        </article>
        {periodCards.map(({ title, value }) => <article className="statistics-card themed-card-surface" key={title}>
          <header><span>{title}</span></header>
          <div className={`statistics-metrics${statistics.habitCount > 0 ? ' four-columns' : ''}`}>
            <div className="statistics-metric themed-card-surface"><strong>{value.completedCards}</strong><span>{localize("完成卡片数", "Completed cards")}</span></div>
            <div className="statistics-metric themed-card-surface tomato"><strong>{formatFocusDecimal(value.pomodoros)}</strong><span>{localize("完成番茄时钟个数", "Completed focus sessions")}</span></div>
            <div className="statistics-metric themed-card-surface hours"><strong>{formatFocusDecimal(value.hours)}</strong><span>{localize("完成的番茄时钟小时数", "Focus hours completed")}</span></div>
            {statistics.habitCount > 0 && <div className="statistics-metric themed-card-surface habits"><strong>{value.habitCompletionRate === null ? '—' : `${Math.round(value.habitCompletionRate * 100)}%`}</strong><span>{localize("习惯完成率", "Habit completion rate")}</span></div>}
          </div>
        </article>)}
      </section>
    </div>
  </>
}
