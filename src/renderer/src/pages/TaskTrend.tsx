import { useMemo, useState } from 'react'
import type { TaskTrendDay } from '../../../shared/types'
import { localize } from '../contexts/LanguageContext'
import { trendBuckets, type TrendBucket, type TrendUnit } from '../domain/statistics'
import { readCalendarPreferences } from '../features/overdue/CalendarPreferences'

import { DailyCalendar } from './DailyCalendar'

type Metric = 'created' | 'completed'
export type TrendSelection = { bucket: TrendBucket; metric: Metric }
const net = (delta: number) => localize('净增', 'Net change') + ' ' + (delta > 0 ? '+' : '') + delta
const range = (b: TrendBucket) => b.start === b.end ? b.start : b.start + ' – ' + b.end
const name = (metric: Metric) => metric === 'created' ? localize('新增', 'Created') : localize('完成', 'Completed')

export function TaskTrend({ start, end, days, select }: {
  start: string; end: string; days: TaskTrendDay[]; select: (value: TrendSelection) => void
}) {
  const length = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
  const [unit, setUnit] = useState<TrendUnit>(length <= 31 ? 'day' : length <= 120 ? 'week' : 'month')
  const [monday] = useState(() => readCalendarPreferences().monday)
  const [hover, setHover] = useState<TrendBucket>()
  const [expanded, setExpanded] = useState(false)
  const buckets = useMemo(() => trendBuckets(start, end, days, unit, monday), [start, end, days, unit, monday])
  const max = Math.max(1, ...buckets.flatMap(b => [b.created, b.completed]))
  const active = buckets.find(b => b.start === hover?.start) ?? buckets[buckets.length - 1]
  const sum = (key: Metric | 'generated') => buckets.reduce((total, b) => total + b[key], 0)
  return <article className="statistics-card themed-card-surface task-trend">
    <header><span>{localize('任务趋势', 'Task trends')}</span>
      <div className="trend-units">{(['day', 'week', 'month'] as const).map(key =>
        <button key={key} aria-pressed={key === unit} onClick={() => { setUnit(key); setHover(undefined) }}>
          {key === 'day' ? localize('日', 'Day') : key === 'week' ? localize('周', 'Week') : localize('月', 'Month')}
        </button>)}</div>
    </header>
    <div className="trend-legend">
      <span className="created">{name('created')} <b>{sum('created')}</b> · {localize('自动生成', 'Generated')} {sum('generated')}</span>
      <span className="completed">{name('completed')} <b>{sum('completed')}</b></span>
      <strong>{net(sum('created') - sum('completed'))}</strong>
    </div>
    <div className="trend-readout">{range(active)}　{name('created')} {active.created}　{name('completed')} {active.completed}　{net(active.created - active.completed)}</div>
    <div className="trend-plot" key={unit} onMouseLeave={() => setHover(undefined)}>
      {buckets.map(b => <div className="trend-group" key={b.start} onMouseEnter={() => setHover(b)}>
        <div className="trend-bars">{(['created', 'completed'] as const).map(metric =>
          <button key={metric} className={metric} aria-label={range(b) + ' ' + name(metric) + ' ' + b[metric]}
            aria-disabled={!b[metric]} onFocus={() => setHover(b)}
            onClick={event => {
              if (!b[metric]) return
              event.currentTarget.focus({ preventScroll: true })
              select({ bucket: b, metric })
            }}>
            <i style={{ height: b[metric] ? Math.max(2, 100 * b[metric] / max) + '%' : 0 }} />
          </button>)}</div>
        <span>{unit === 'month' ? b.start.slice(0, 7) : b.start.slice(5)}</span>
      </div>)}
    </div>
    <p>{localize('点击柱子查看任务。按当前可见任务统计，重开后不再计入完成，再次完成按最后完成时间统计。', 'Select a bar for tasks. Reopened tasks leave the count. Visible completed tasks use their latest completion date.')}</p>
    <details className="task-heatmap" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{localize('任务热力图', 'Task heatmap')}</summary>
      {expanded && <TaskHeatmap {...{ start, end, days, monday, select }} />}
    </details>
  </article>
}


function TaskHeatmap({ start, end, days, monday, select }: {
  start: string; end: string; days: TaskTrendDay[]; monday: boolean; select: (value: TrendSelection) => void
}) {
  const [metric, setMetric] = useState<Metric>('completed')
  const [hover, setHover] = useState<TrendBucket>()
  const daily = useMemo(() => trendBuckets(start, end, days, 'day', monday), [start, end, days, monday])
  const describe = (b: TrendBucket) => b.start + ' · ' + name(metric) + ' ' + b[metric]
  return <div className={metric}>
    <div className="trend-legend">
      <div className="trend-units">{(['created', 'completed'] as const).map(key =>
        <button key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>{name(key)}</button>)}</div>
      <small>{hover ? describe(hover) : localize('颜色越深，数量越多。点击日期查看任务。', 'Darker days have more tasks. Select a date for details.')}</small>
    </div>
    <DailyCalendar daily={daily} monday={monday} value={b => b[metric]} hover={setHover}
      controls={bucket => ({
        'aria-label': describe(bucket), 'aria-haspopup': 'dialog', disabled: !bucket[metric],
        onFocus: () => setHover(bucket),
        onClick: event => {
          event.currentTarget.focus({ preventScroll: true })
          select({ bucket, metric })
        }
      })} />
  </div>
}
