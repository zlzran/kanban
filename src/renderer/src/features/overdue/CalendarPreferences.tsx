import { useFloatingMenu } from '../../hooks/useContextMenuPosition'
import { useEffect, useRef, useState } from 'react'
import { localize } from '../../contexts/LanguageContext'

const key = 'calendar.display.v1'
const defaults = { monday: false, weekdays: false, start: '09:00', end: '18:00', shade: true }
type Preferences = typeof defaults

export function readCalendarPreferences() {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null')
      const valid = /^(?:[01]\d|2[0-3]):[0-5]\d$/
      if (saved && valid.test(saved.start) && valid.test(saved.end) && saved.start < saved.end)
        return { monday: saved.monday === true, weekdays: saved.weekdays === true,
          start: String(saved.start), end: String(saved.end), shade: saved.shade !== false }
    } catch { /* Invalid device preference. */ }
    return defaults
}

export function useCalendarPreferences() {
  const [value, set] = useState(readCalendarPreferences)
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Session-only when storage is unavailable. */ }
  }, [value])
  return [value, set] as const
}

export function CalendarPreferences({ value, change }: { value: Preferences; change: (next: Preferences) => void }) {
  const [hours, setHours] = useState([value.start, value.end])
  const [showing, setShowing] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useFloatingMenu<HTMLElement>(showing ? trigger : null, 'end')
  const invalid = !hours[0] || !hours[1] || hours[0] >= hours[1]
  return <>
    <button type="button" ref={trigger} popoverTarget="calendar-display" aria-label={localize('日历显示设置', 'Calendar display settings')}>
      {localize('显示', 'Display')}
    </button>
    <section ref={panel} id="calendar-display" popover="auto" className="calendar-display" onToggle={event => {
      if (event.newState === 'open') {
        setHours([value.start, value.end])
        setShowing(true)
      } else setShowing(false)
    }}>
      <strong>{localize('日历显示设置', 'Calendar display settings')}</strong>
      <label>{localize('每周开始于', 'Week starts on')}
        <select value={value.monday ? '1' : '0'} onChange={e => change({ ...value, monday: e.target.value === '1' })}>
          <option value="0">{localize('周日', 'Sunday')}</option><option value="1">{localize('周一', 'Monday')}</option>
        </select>
      </label>
      <label>{localize('周视图和月视图隐藏周末', 'Hide weekends in week and month')}
        <input type="checkbox" checked={value.weekdays} onChange={e => change({ ...value, weekdays: e.target.checked })} />
      </label>
      <label>{localize('弱化非工作时段', 'Dim non-working hours')}
        <input type="checkbox" checked={value.shade} onChange={e => change({ ...value, shade: e.target.checked })} />
      </label>
      {value.shade && <div className="calendar-hours">{hours.map((hour, i) => <input key={i} type="time" value={hour}
        aria-label={i ? localize('工作结束时间', 'Work ends') : localize('工作开始时间', 'Work starts')}
        onChange={event => {
          const next = [...hours]
          next[i] = event.target.value
          setHours(next)
          if (next[0] && next[1] && next[0] < next[1]) change({ ...value, start: next[0], end: next[1] })
        }} />)}</div>}
      {value.shade && invalid && <small role="alert">{localize('开始时间必须早于结束时间，当前修改未保存', 'Start must precede end. Changes not saved.')}</small>}
      <footer>
        <span>{localize('前后切换', 'Previous / next')} <kbd>⌥ ← / →</kbd></span>
        <span>{localize('日、周、月', 'Day / week / month')} <kbd>⌥ 1 / 2 / 3</kbd></span>
        <span>{localize('回到现在', 'Go to now')} <kbd>{localize('⌥ T', '⌥ T')}</kbd></span>
      </footer>
    </section>
  </>
}
