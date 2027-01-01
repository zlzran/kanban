import { useEffect, useRef, useState } from 'react'
import type { BoardCard } from '../../../../shared/types'
import { calendarHourHeight } from '../../domain/calendarLayout'
import { fullDay, isFullDay, canPlan, overlapsPlan, planTimes, type TaskTimes } from '../../domain/calendarPlanning'

interface Entry {
  dueAt: string
  endAt?: string
  card?: BoardCard
}

export function useCalendarPlanning(entries: Entry[], scope: string, defaultTime: string,
  save: (card: BoardCard, times: TaskTimes) => Promise<void>) {
  type Draft = { card: BoardCard; times: TaskTimes; conflict: boolean; day: string }
  const [draft, show] = useState<Draft>()
  const cancel = useRef<() => void>(undefined)
  useEffect(() => {
    show(undefined)
    return () => cancel.current?.()
  }, [scope])
  function begin(event: React.PointerEvent, card: BoardCard, click: () => void, entry?: Entry, resize = false) {
    if (event.button !== 0 || !event.isPrimary || !canPlan(card)) return
    event.preventDefault()
    event.stopPropagation()
    cancel.current?.()
    const { clientX: x, clientY: y, pointerId } = event
    const column = event.currentTarget.closest('.calendar-time-column')
    let target: Draft | undefined
    let destination: HTMLElement | undefined
    const anchor = entry ? new Date(resize ? entry.endAt! : entry.dueAt) : null
    let dragging = false
    let frame = 0
    function position(e: PointerEvent, cell: HTMLElement): TaskTimes | null {
      const allDay = isFullDay(card.availableAt, card.dueAt)
      if (cell.classList.contains('calendar-all-day-cell') || (allDay && cell.classList.contains('calendar-day')))
        return resize ? null : fullDay(cell.dataset.planDay!)
      const date = new Date(cell.dataset.planDay + 'T00:00')
      if (cell.classList.contains('calendar-day')) {
        if (anchor) date.setHours(anchor.getHours(), anchor.getMinutes(), anchor.getSeconds(), anchor.getMilliseconds())
        else {
          const [hour, minute] = defaultTime.split(':').map(Number)
          date.setHours(hour, minute)
        }
      } else {
        const offset = e.clientY - cell.getBoundingClientRect().top
        // Hit-test the destination directly, including after a scroll.
        // Movement uses the painted half-hour cells, resizing their nearest quarter hour.
        if (resize && cell !== column) return null
        const minutes = resize ? Math.round(offset * 4 / calendarHourHeight) * 15
          : Math.floor(offset * 2 / calendarHourHeight) * 30
        if (minutes < 0 || minutes >= 1440) return null
        date.setMinutes(minutes)
        if (date.getHours() * 60 + date.getMinutes() !== minutes) return null
      }
      if (allDay) return planTimes({ availableAt: null, dueAt: null }, date)
      return planTimes(card, date, resize, !!entry && !entry.endAt && !!card.availableAt && !!card.dueAt)
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId || (!dragging && Math.hypot(e.clientX - x, e.clientY - y) < 5)) return
      dragging = true
      document.body.classList.add('calendar-dragging')
      cancelAnimationFrame(frame)
      const scroller = document.elementFromPoint(e.clientX, e.clientY)?.closest('.calendar-time-scroll, .calendar-grid')
      if (scroller) {
        const rect = scroller.getBoundingClientRect()
        const speed = e.clientY < rect.top + 24 ? -9 : e.clientY > rect.bottom - 24 ? 9 : 0
        const before = scroller.scrollTop
        const left = scroller.scrollLeft
        scroller.scrollLeft += e.clientX < rect.left + 65 ? -9 : e.clientX > rect.right - 24 ? 9 : 0
        scroller.scrollTop += speed
        if (before !== scroller.scrollTop || left !== scroller.scrollLeft) frame = requestAnimationFrame(() => move(e))
      }
      const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-plan-day]')
      const times = cell && position(e, cell)
      // A cross-day range renders at its deadline. Never preview a start in
      // one cell when committing would put the summary in another.
      if (times?.availableAt && times.dueAt && cell?.classList.contains('calendar-time-column')) {
        const sameDay = new Date(times.availableAt).toDateString() === new Date(times.dueAt).toDateString()
        const anchoredAtDue = !!entry && !entry.endAt && !!card.availableAt && !!card.dueAt
        if (sameDay === anchoredAtDue) {
          target = undefined
          show(undefined)
          document.body.classList.add('calendar-invalid-drop')
          return
        }
      }
      document.body.classList.toggle('calendar-invalid-drop', !times)
      if (!cell || !times) {
        target = undefined
        show(undefined)
        return
      }
      destination = cell
      if (target && times.availableAt === target.times.availableAt && times.dueAt === target.times.dueAt) return
      const conflict = !isFullDay(times.availableAt, times.dueAt) &&
        entries.some(other => other.card?.id !== card.id && overlapsPlan(times, other.dueAt, other.endAt))
      target = { card, times, conflict, day: cell.dataset.planDay! }
      show(target)
    }
    function stop() {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      window.removeEventListener('keydown', escape, true)
      cancelAnimationFrame(frame)
      document.body.classList.remove('calendar-dragging', 'calendar-invalid-drop')
      cancel.current = undefined
      show(undefined)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); stop() }
    }
    function up(e: PointerEvent) {
      if (e.pointerId !== pointerId) return
      stop()
      if (!dragging) { if (!resize) click(); return }
      const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-plan-day]')
      if (!target || cell !== destination) return
      const times = target.times
      const changed = (a: string | null, b: string | null) => a !== b && (!a || !b || Date.parse(a) !== Date.parse(b))
      if (!changed(times.availableAt, card.availableAt) && !changed(times.dueAt, card.dueAt)) return
      const pending = target
      show(pending)
      void save(card, times).finally(() => show(current => current === pending ? undefined : current))
    }
    cancel.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    window.addEventListener('keydown', escape, true)
  }
  return { begin, draft }
}
