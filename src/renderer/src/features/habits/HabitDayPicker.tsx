import { useRef, useState, type PointerEvent } from 'react'
import { localize } from '../../contexts/LanguageContext'

interface Props {
  weekdays?: string[]
  selected: number[]
  onChange: (days: number[]) => void
}

interface Drag {
  pointer: number
  x: number
  y: number
  remove: boolean
}

function selection(event: PointerEvent<HTMLDivElement>, drag: Drag, selected: number[]) {
  const root = event.currentTarget
  const bounds = root.getBoundingClientRect()
  const x = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left))
  const y = Math.max(0, Math.min(bounds.height, event.clientY - bounds.top))
  const left = Math.min(x, drag.x)
  const top = Math.min(y, drag.y)
  const width = Math.max(1, Math.abs(x - drag.x))
  const height = Math.max(1, Math.abs(y - drag.y))
  const days = new Set(selected)
  let hit = false
  for (const button of root.querySelectorAll('button')) {
    const rect = button.getBoundingClientRect()
    if (rect.right <= bounds.left + left || rect.left >= bounds.left + left + width ||
        rect.bottom <= bounds.top + top || rect.top >= bounds.top + top + height) continue
    hit = true
    const day = Number(button.value)
    if (drag.remove) days.delete(day)
    else days.add(day)
  }
  return { hit, days: [...days].sort((a, b) => a - b), box: { left, top, width, height } }
}

export function HabitDayPicker({ weekdays, selected, onChange }: Props) {
  const drag = useRef<Drag | null>(null)
  const moved = useRef(false)
  const [preview, setPreview] = useState<ReturnType<typeof selection> | null>(null)
  const label = weekdays ? localize('每周', 'Weekly') : localize('每月', 'Monthly')
  const reset = () => {
    drag.current = null
    setPreview(null)
  }
  return <div className={`habit-schedule-picker ${weekdays ? 'habit-weekday-picker' : 'habit-monthday-picker'}`}
    role="group" aria-label={label}
    data-tooltip={localize('拖动框选多个日期，从已选日期开始拖动可批量取消', 'Drag to select days. Start on a selected day to deselect.')}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      const root = event.currentTarget
      const button = (event.target as HTMLElement).closest('button')
      const bounds = root.getBoundingClientRect()
      moved.current = false
      drag.current = { pointer: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top,
        remove: !!button && selected.includes(Number(button.value)) }
      const capture = button ?? root
      capture.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => {
      const start = drag.current
      if (!start || start.pointer !== event.pointerId) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (!moved.current && Math.hypot(event.clientX - rect.left - start.x, event.clientY - rect.top - start.y) < 4) return
      moved.current = true
      setPreview(selection(event, start, selected))
    }}
    onPointerUp={event => {
      const start = drag.current
      if (!start || start.pointer !== event.pointerId) return
      if (moved.current) {
        const result = selection(event, start, selected)
        if (result.hit) onChange(result.days)
      }
      reset()
    }}
    onLostPointerCapture={reset} onPointerCancel={reset}
    onKeyDown={event => {
      if (event.key === 'Escape' && drag.current) {
        event.stopPropagation()
        moved.current = true
        reset()
      }
    }}>
    <span>{label}</span>
    {Array.from({ length: weekdays ? 7 : 31 }, (_, i) => {
      const day = weekdays ? i : i + 1
      const active = (preview?.days ?? selected).includes(day)
      return <button type="button" key={day} value={day} aria-pressed={active} className={active ? 'active' : ''}
        onClick={event => {
          if (event.detail && moved.current) return
          onChange(selected.includes(day) ? selected.filter(item => item !== day) : [...selected, day].sort((a, b) => a - b))
        }}>{weekdays ? weekdays[i] : day}</button>
    })}
    {preview && <i aria-hidden="true" className="habit-selection-box" style={preview.box} />}
  </div>
}
