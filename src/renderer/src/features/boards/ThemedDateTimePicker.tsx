import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { localize, useLanguage } from '../../contexts/LanguageContext'

interface ThemedDateTimePickerProps {
  type: 'date' | 'time'
  value: string
  disabled?: boolean
  ariaLabel: string
  onChange: (value: string) => void
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function parseDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return new Date()
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed
}

function dateValue(value: Date): string {
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
}

function PickerIcon({ type }: { type: 'date' | 'time' }): React.JSX.Element {
  return type === 'date'
    ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.5v3m11-3v3M4 9h16M5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5Z" /></svg>
    : <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
}

export default function ThemedDateTimePicker({ type, value, disabled = false, ariaLabel, onChange }: ThemedDateTimePickerProps): React.JSX.Element {
  const { language } = useLanguage()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const selectedDate = useMemo(() => parseDate(value), [value])
  const [viewMonth, setViewMonth] = useState(() => new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1))
  const [draftHour, setDraftHour] = useState(() => Number(value.slice(0, 2)) || 0)
  const [draftMinute, setDraftMinute] = useState(() => Number(value.slice(3, 5)) || 0)
  const [position, setPosition] = useState({ left: 8, top: 8 })

  useEffect(() => {
    if (!open) return
    if (type === 'date') setViewMonth(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1))
    else {
      setDraftHour(Number(value.slice(0, 2)) || 0)
      setDraftMinute(Number(value.slice(3, 5)) || 0)
    }
  }, [open, selectedDate, type, value])

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !popoverRef.current) return
    const trigger = triggerRef.current.getBoundingClientRect()
    const panel = popoverRef.current.getBoundingClientRect()
    const left = Math.min(window.innerWidth - panel.width - 8, Math.max(8, trigger.left))
    const below = trigger.bottom + 6
    const top = below + panel.height <= window.innerHeight - 8
      ? below
      : Math.max(8, trigger.top - panel.height - 6)
    setPosition({ left, top })
  }, [open, type, viewMonth])

  useEffect(() => {
    if (!open) return
    const closeOnOutside = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', closeOnOutside, true)
    document.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside, true)
      document.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [open])

  const days = useMemo(() => {
    const first = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1)
    const cursor = new Date(first)
    cursor.setDate(1 - first.getDay())
    return Array.from({ length: 42 }, (_, index) => {
      const day = new Date(cursor)
      day.setDate(cursor.getDate() + index)
      return day
    })
  }, [viewMonth])
  const weekdays = language === 'en'
    ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    : ['日', '一', '二', '三', '四', '五', '六']
  const monthLabel = language === 'en'
    ? new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(viewMonth)
    : `${viewMonth.getFullYear()}年 ${viewMonth.getMonth() + 1}月`
  const today = dateValue(new Date())

  return <div className={`themed-date-time-picker${open ? ' open' : ''}${disabled ? ' disabled' : ''}`}>
    <div className="themed-picker-field">
      <input type="text" value={value} disabled={disabled} aria-label={ariaLabel}
        inputMode="numeric" maxLength={type === 'date' ? 10 : 5}
        placeholder={type === 'date' ? 'YYYY-MM-DD' : 'HH:mm'}
        onChange={(event) => onChange(event.target.value)} />
      <button ref={triggerRef} type="button" className="themed-picker-trigger"
        disabled={disabled} aria-label={type === 'date' ? localize('打开日期选择器', 'Open date picker') : localize('打开时间选择器', 'Open time picker')}
        aria-expanded={open} title={type === 'date' ? localize('选择日期', 'Choose date') : localize('选择时间', 'Choose time')}
        onClick={() => setOpen((current) => !current)}><PickerIcon type={type} /></button>
    </div>
    {open && createPortal(<div ref={popoverRef}
      className={`themed-picker-popover app-floating-menu ${type}`} style={position}
      role="dialog" aria-label={ariaLabel} onPointerDown={(event) => event.stopPropagation()}>
      {type === 'date' ? <>
        <header>
          <button type="button" aria-label={localize('上个月', 'Previous month')} onClick={() => setViewMonth((current) => new Date(current.getFullYear(), current.getMonth() - 1, 1))}>‹</button>
          <strong>{monthLabel}</strong>
          <button type="button" aria-label={localize('下个月', 'Next month')} onClick={() => setViewMonth((current) => new Date(current.getFullYear(), current.getMonth() + 1, 1))}>›</button>
        </header>
        <div className="themed-picker-weekdays">{weekdays.map((weekday) => <span key={weekday}>{weekday}</span>)}</div>
        <div className="themed-picker-days">{days.map((day) => {
          const nextValue = dateValue(day)
          const outside = day.getMonth() !== viewMonth.getMonth()
          return <button type="button" key={nextValue}
            className={`${outside ? 'outside ' : ''}${nextValue === value ? 'selected ' : ''}${nextValue === today ? 'today' : ''}`.trim()}
            onClick={() => { onChange(nextValue); setOpen(false); triggerRef.current?.focus({ preventScroll: true }) }}>
            {day.getDate()}
          </button>
        })}</div>
        <footer><button type="button" onClick={() => {
          onChange(today); setOpen(false); triggerRef.current?.focus({ preventScroll: true })
        }}>{localize('今天', 'Today')}</button></footer>
      </> : <>
        <div className="themed-time-columns">
          <label><span>{localize('小时', 'Hour')}</span><select value={draftHour} onChange={(event) => setDraftHour(Number(event.target.value))}>
            {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{pad(hour)}</option>)}
          </select></label>
          <i>:</i>
          <label><span>{localize('分钟', 'Minute')}</span><select value={draftMinute} onChange={(event) => setDraftMinute(Number(event.target.value))}>
            {Array.from({ length: 60 }, (_, minute) => <option key={minute} value={minute}>{pad(minute)}</option>)}
          </select></label>
        </div>
        <footer><button type="button" className="confirm" onClick={() => {
          onChange(`${pad(draftHour)}:${pad(draftMinute)}`)
          setOpen(false)
          triggerRef.current?.focus({ preventScroll: true })
        }}>{localize('确定', 'Done')}</button></footer>
      </>}
    </div>, document.body)}
  </div>
}
