import { useEffect, useRef, useState } from 'react'
import { useContextMenuPosition } from '../../hooks/useContextMenuPosition'
import { createPortal } from 'react-dom'
import type { HabitCheckin, HabitWithStats } from '../../../../shared/types'
import { CheckOutlined } from '../../components/icons/Glyph'
import { formatLocalized, localize } from '../../contexts/LanguageContext'

interface Props {
  habit: HabitWithStats
  date: string
  today: string
  allowFuture: boolean
  month: boolean
  scheduled: boolean
  checkin?: HabitCheckin
  saving: boolean
  onSave: (value: number) => void
}

export function HabitDay({ habit, date, today, allowFuture, month, scheduled, checkin, saving, onSave }: Props) {
  const future = !allowFuture && date > today
  const disabled = !scheduled || future || saving
  const [menu, setMenu] = useState<DOMRect | null>(null)
  const popover = useContextMenuPosition<HTMLFormElement>(disabled ? null : menu)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onScroll = (event: Event) => {
      if (!popover.current?.contains(event.target as Node)) close()
    }
    const outside = (event: PointerEvent) => { if (!popover.current?.contains(event.target as Node)) close() }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { close(); trigger.current?.focus() }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [menu])
  const value = checkin?.value ?? 0
  const target = checkin?.targetAtCheckin ?? habit.targetValue
  const tooltip = checkin?.targetAtCheckin != null && target !== habit.targetValue
    ? formatLocalized('打卡时目标 {target} · 当前目标 {current}', 'Original target {target} · Current target {current}', { target, current: habit.targetValue })
    : habit.kind === 'count' && scheduled ? localize('右键修改次数', 'Right-click to edit count') : undefined
  const label = [habit.title, date, !scheduled ? localize('无打卡安排', 'Not scheduled') : future ? localize('尚未到打卡日期', 'Future date') : ''].filter(Boolean).join(' · ')
  const className = `habit-checkin${checkin?.completed ? ' done' : ''}${!scheduled && !value ? ' off' : ''}${future ? ' future' : ''}${!month && date === today ? ' today' : ''}`
  const commit = (next: number) => {
    setMenu(null)
    if (!disabled && Number.isFinite(next) && next >= 0 && next !== value) onSave(next)
  }
  const control = habit.kind === 'duration'
    ? <input data-tooltip={tooltip} className={className + ' habit-duration-input'} type="number" min="0" step="any" disabled={disabled}
        defaultValue={value || ''} placeholder={scheduled ? '0' : '—'}
        aria-label={formatLocalized('{title}，{date}计量值', '{title}, measurement on {date}', { title: habit.title, date })}
        onBlur={({ currentTarget: input }) => {
          if (!input.validity.valid) { input.value = String(value || ''); return }
          commit(Number(input.value))
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') event.currentTarget.value = String(value || '')
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
        }} />
    : <button data-tooltip={tooltip} ref={trigger} aria-label={label} aria-pressed={!!checkin?.completed} className={className} disabled={disabled}
        onClick={() => commit(checkin?.completed ? 0 : habit.kind === 'boolean' ? 1 : Math.min(Math.ceil(target), Math.floor(value) + 1))}
        onContextMenu={event => {
          if (habit.kind !== 'count' || disabled) return
          event.preventDefault()
          setMenu(new DOMRect(event.clientX, event.clientY))
        }}>
        <span className="habit-checkin-visual">{checkin?.completed ? <CheckOutlined /> : value || (!scheduled ? '—' : null)}</span>
      </button>
  return <>
    {month ? <div className={'habit-month-day-cell' + (date === today ? ' today' : '')}>
      <span className="habit-day-number">{Number(date.slice(-2))}</span>{control}
    </div> : control}
    {menu && !disabled && createPortal(<form ref={popover} className="habit-count-menu app-floating-menu viewport-context-menu"
      onSubmit={event => { event.preventDefault(); commit(Number(new FormData(event.currentTarget).get('count'))) }}>
      <input name="count" type="number" min="0" step="1" required autoFocus defaultValue={value} aria-label={localize('修改次数', 'Edit count')} />
      <button type="submit">{localize('保存', 'Save')}</button>
      <button type="button" disabled={!value} onClick={() => commit(Math.ceil(value) - 1)}>{localize('减少一次', 'Subtract one')}</button>
      <button type="button" disabled={!value} onClick={() => commit(0)}>{localize('清空', 'Clear')}</button>
    </form>, document.body)}
  </>
}
