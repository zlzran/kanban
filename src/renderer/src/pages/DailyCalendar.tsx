import { localize as t } from '../contexts/LanguageContext'

export function DailyCalendar<T extends { start: string }>({ daily, monday, value, controls, hover }: {
  daily: T[]; monday: boolean; value: (day: T) => number
  controls: (day: T) => React.ButtonHTMLAttributes<HTMLButtonElement>
  hover: (day?: T) => void
}) {
  if (!daily.length) return null
  const start = daily[0].start
  const dayPeak = Math.max(...daily.map(value))
  const offset = (new Date(start + 'T12:00:00').getDay() + 7 - Number(monday)) % 7
  const compact = daily.length <= 31
  const locale = t('zh-CN', 'en-US')
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' })
  return (
    <div className={'focus-calendar' + (compact ? ' compact-calendar' : '')} onMouseLeave={() => hover(undefined)}>
      {Array.from({ length: 7 }, (_, i) => <small key={i} style={compact ? { gridRow: 1, gridColumn: i + 1 } : { gridRow: i + 2, gridColumn: 1 }}>
        {weekday.format(new Date(2023, 0, 1 + Number(monday) + i))}</small>)}
      {daily.map((b, i) => {
        const col = Math.floor((i + offset) / 7) + 2
        const level = value(b) ? Math.ceil(4 * value(b) / dayPeak) : 0
        return <div key={b.start} style={compact ? { gridRow: col, gridColumn: (i + offset) % 7 + 1 } : { gridRow: (i + offset) % 7 + 2, gridColumn: col }} onMouseEnter={() => hover(b)}>
          {!compact && (i === 0 || (b.start.endsWith('-01') && col > 3)) && <small>{b.start.slice(5, 7)}</small>}
          <button {...controls(b)} data-level={level}>{compact && b.start.slice(8)}</button>
        </div>
      })}
    </div>
  )
}
