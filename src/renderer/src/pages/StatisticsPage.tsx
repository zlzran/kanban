import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DownOutlined } from '@ant-design/icons'
import { localize } from '../contexts/LanguageContext'
import type { Project } from '../../../shared/types'
import { TagProjectFilter } from '../features/boards/BoardComponents'
import { formatFocusDecimal } from '../../../shared/utils'
import { positionMenuBelow } from '../../../shared/utils/anchoredMenu'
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

type StatisticsPeriodKey = 'today' | 'week' | 'month' | 'year'

function StatisticsPeriodFilter({ value, onChange }: {
  value: StatisticsPeriodKey
  onChange: (value: StatisticsPeriodKey) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8, width: 160 })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const options: Array<{ key: StatisticsPeriodKey; label: string }> = [
    { key: 'today', label: localize('当天', 'Today') },
    { key: 'week', label: localize('最近一周', 'Last 7 days') },
    { key: 'month', label: localize('最近一月', 'Last 30 days') },
    { key: 'year', label: localize('最近一年', 'Last year') }
  ]
  const selectedLabel = options.find((option) => option.key === value)?.label || options[0].label

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  const toggleOpen = (): void => {
    if (open) { setOpen(false); return }
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setPosition(positionMenuBelow(rect, window.innerWidth, 160))
    setOpen(true)
  }

  return <div className="statistics-period-filter">
    <button ref={triggerRef} type="button" className={`statistics-period-trigger${open ? ' open' : ''}`}
      onClick={toggleOpen} aria-haspopup="menu" aria-expanded={open} aria-label={localize('统计时间跨度', 'Statistics time range')}>
      <span>{selectedLabel}</span><DownOutlined aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={menuRef} className="statistics-period-menu app-floating-menu app-floating-menu-portal"
      style={position} role="menu" aria-label={localize('统计时间跨度', 'Statistics time range')}
      onPointerDown={(event) => event.stopPropagation()}>
      {options.map((option) => <button type="button" role="menuitemradio" aria-checked={option.key === value}
        className={option.key === value ? 'selected' : ''} key={option.key} onClick={() => { onChange(option.key); setOpen(false) }}>
        {option.label}
      </button>)}
    </div>, document.body)}
  </div>
}

export function StatisticsPage({ statistics, projects, selectedProjectIds, onProjectIdsChange }: {
  statistics: StatisticsData
  projects: Project[]
  selectedProjectIds: Set<string>
  onProjectIdsChange: (value: Set<string>) => void
}): React.JSX.Element {
  const [period, setPeriod] = useState<StatisticsPeriodKey>('today')
  const periodCards: Array<{ key: StatisticsPeriodKey; title: string; value: StatisticPeriod }> = [
    { key: 'today', title: localize('当天', 'Today'), value: statistics.today },
    { key: 'week', title: localize('最近一周', 'Last 7 days'), value: statistics.week },
    { key: 'month', title: localize('最近一月', 'Last 30 days'), value: statistics.month },
    { key: 'year', title: localize('最近一年', 'Last year'), value: statistics.year }
  ]
  const selectedPeriod = periodCards.find((item) => item.key === period) || periodCards[0]
  return <>
    <header className="topbar page-top-region"><div className="topbar-title"><h1>{localize("统计", "Statistics")}</h1></div></header>
    <section className="page-filter-region" aria-label={localize("统计操作", "Statistics actions")}>
      <section className="overdue-display-bar compact">
        <div className="page-display-leading" />
        <div className="overdue-display-action">
          <StatisticsPeriodFilter value={period} onChange={setPeriod} />
        </div>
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
        <article className="statistics-card themed-card-surface selected-period" key={selectedPeriod.key}>
          <header><span>{selectedPeriod.title}</span></header>
          <div className={`statistics-metrics${statistics.habitCount > 0 ? ' four-columns' : ''}`}>
            <div className="statistics-metric themed-card-surface"><strong>{selectedPeriod.value.completedCards}</strong><span>{localize("完成卡片数", "Completed cards")}</span></div>
            <div className="statistics-metric themed-card-surface tomato"><strong>{formatFocusDecimal(selectedPeriod.value.pomodoros)}</strong><span>{localize("完成番茄时钟个数", "Completed focus sessions")}</span></div>
            <div className="statistics-metric themed-card-surface hours"><strong>{formatFocusDecimal(selectedPeriod.value.hours)}</strong><span>{localize("完成的番茄时钟小时数", "Focus hours completed")}</span></div>
            {statistics.habitCount > 0 && <div className="statistics-metric themed-card-surface habits"><strong>{selectedPeriod.value.habitCompletionRate === null ? '—' : `${Math.round(selectedPeriod.value.habitCompletionRate * 100)}%`}</strong><span>{localize("习惯完成率", "Habit completion rate")}</span></div>}
          </div>
        </article>
      </section>
    </div>
  </>
}
