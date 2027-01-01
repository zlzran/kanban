import { DailyCalendar } from './DailyCalendar'
import { useMemo, useState } from 'react'
import type { FocusDay } from '../../../shared/types'
import { formatFocusTime } from '../../../shared/utils'
import { localize as t } from '../contexts/LanguageContext'
import { focusSeries, statisticsWindows, type TrendUnit } from '../domain/statistics'
import { readCalendarPreferences } from '../features/overdue/CalendarPreferences'
import type { DetailSelection } from './StatisticsDetails'

type Bucket = ReturnType<typeof focusSeries>['buckets'][number]
const label = (b: Bucket) => b.start === b.end ? b.start : b.start + ' – ' + b.end
const summary = (b: Bucket) => label(b) + ' · ' + formatFocusTime(b.minutes) + ' · ' + b.sessions + t(' 次', ' sessions')

export function FocusTrend({ start, end, days, open }: {
  start: string; end: string; days: FocusDay[]; open: (selection: DetailSelection) => void
}) {
  const length = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
  const [unit, setUnit] = useState<TrendUnit>(length <= 31 ? 'day' : length <= 120 ? 'week' : 'month')
  const [metric, setMetric] = useState<'minutes' | 'sessions'>('minutes')
  const [monday] = useState(() => readCalendarPreferences().monday)
  const [hover, setHover] = useState<Bucket>()
  const { daily, buckets } = useMemo(() => focusSeries(start, end, days, unit, monday), [start, end, days, unit, monday])
  const peak = Math.max(0, ...buckets.map(b => b[metric]))
  const dayPeak = Math.max(0, ...daily.map(b => b[metric]))
  const format = (value: number) => metric === 'minutes' ? formatFocusTime(value) : value + t(' 次', ' sessions')
  const title = metric === 'minutes' ? t('推进时长', 'Focus time') : t('推进次数', 'Focus sessions')
  const controls = (b: Bucket) => ({
    'aria-label': label(b) + ' · ' + title + ' ' + format(b[metric]),
    'aria-haspopup': 'dialog' as const,
    disabled: !b[metric],
    onFocus: () => setHover(b),
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.currentTarget.focus({ preventScroll: true })
      const { bounds } = statisticsWindows(b.start, b.end)
      open({ metric, heading: title + ' · ' + label(b), count: b[metric], range: { start: bounds[1], end: bounds[0] } })
    }
  })
  const active = daily.filter(b => b[metric] > 0)
  const total = daily.reduce((sum, b) => sum + b[metric], 0)
  return <article className="statistics-card themed-card-surface selected-period focus-trend">
    <header><span>{t('推进趋势', 'Focus trends')}</span>
      <div className="trend-units">{(['minutes', 'sessions'] as const).map(key =>
        <button key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>
          {key === 'minutes' ? t('时长', 'Time') : t('次数', 'Sessions')}</button>)}</div>
      <div className="trend-units">{(['day', 'week', 'month'] as const).map(key =>
        <button key={key} aria-pressed={unit === key} onClick={() => { setUnit(key); setHover(undefined) }}>
          {key === 'day' ? t('日', 'Day') : key === 'week' ? t('周', 'Week') : t('月', 'Month')}</button>)}</div>
    </header>
    <div className="focus-totals"><strong>{format(total)}</strong>
      <span>{t('活跃天数', 'Active days')} {active.length}/{daily.length}</span>
      <span>{t('单日最高', 'Daily peak')} {format(dayPeak)}</span>
    </div>
    <div className="trend-plot" onMouseLeave={() => setHover(undefined)}>
      {buckets.map(b => <div key={b.start} className="trend-group" onMouseEnter={() => setHover(b)}>
        <div className="trend-bars"><button {...controls(b)}>
          <i style={{ height: b[metric] ? Math.max(2, 100 * b[metric] / peak) + '%' : 0 }} />
        </button></div>
        <span>{unit === 'month' ? b.start.slice(0, 7) : b.start.slice(5)}</span>
      </div>)}
    </div>
    <div className="trend-readout" aria-live="polite">{summary(hover ?? daily[daily.length - 1])}</div>
    <header><span>{t('推进热力图', 'Focus heatmap')}</span><small>{title} · {t('颜色越深，数值越高', 'Darker cells indicate higher values')}</small></header>
    <DailyCalendar daily={daily} monday={monday} value={b => b[metric]} controls={controls} hover={setHover} />
    <small>{t('点击柱子或日期查看记录。导入的历史时长不计入次数。', 'Select a bar or date for records. Imported time does not add sessions.')}</small>
  </article>
}
