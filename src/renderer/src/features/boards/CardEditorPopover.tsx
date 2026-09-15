import { localize, localizeCardStatus } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { combineDateAndTime, dateTimeInputValue, defaultRepeatStartValue, splitDateTimeInputValue } from '../../domain/cardLifecycle'
import { EDITABLE_STATUSES } from '../../../../shared/constants'
import { useScheduleSettings } from '../../contexts/ScheduleSettingsContext'
import { AssignIcon } from '../../components/icons/AppIcons'

export interface CardEditorPopoverProps {
  card: BoardCard
  waiting: boolean
  anchor: DOMRect
  hasChildren: boolean
  onChange: (card: BoardCard) => void
  onEditField: (field: 'title' | 'content') => void
  onLocate?: () => void
  hideRepeat?: boolean
  onClose: () => void
}

export function CardEditorPopover({ card, waiting, anchor, hasChildren, onChange, onEditField, onLocate, hideRepeat, onClose }: CardEditorPopoverProps): React.JSX.Element {
  const { defaultStartTime, defaultDueTime, repeatDefaultStartTime, repeatHourlyStartMinute,
    repeatHourlyDurationMinutes, repeatLongDurationHours } = useScheduleSettings()
  const repeatBaseDate = new Date(card.repeatStart || Date.now())
  const repeatStartParts = splitDateTimeInputValue(card.repeatStart, repeatDefaultStartTime)
  const startParts = splitDateTimeInputValue(card.availableAt, defaultStartTime)
  const dueParts = splitDateTimeInputValue(card.dueAt, defaultDueTime)
  const weekdayLabels = [localize('周日', 'Sun'), localize('周一', 'Mon'), localize('周二', 'Tue'), localize('周三', 'Wed'), localize('周四', 'Thu'), localize('周五', 'Fri'), localize('周六', 'Sat')]
  const popoverRef = useRef<HTMLElement | null>(null)
  const [position, setPosition] = useState({
    left: Math.max(8, Math.min(window.innerWidth - 328, anchor.right - 320)),
    top: Math.min(window.innerHeight - 80, anchor.bottom + 6),
    maxHeight: Math.min(620, window.innerHeight - 16)
  })

  useLayoutEffect(() => {
    const popover = popoverRef.current
    if (!popover) return
    const updatePosition = (): void => {
      const rect = popover.getBoundingClientRect()
      const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, anchor.right - rect.width))
      const gap = 6
      const viewportMargin = 8
      const belowSpace = Math.max(0, window.innerHeight - anchor.bottom - gap - viewportMargin)
      const aboveSpace = Math.max(0, anchor.top - gap - viewportMargin)
      const placeBelow = rect.height <= belowSpace || belowSpace >= aboveSpace
      const availableHeight = placeBelow ? belowSpace : aboveSpace
      const maxHeight = Math.min(620, Math.max(48, availableHeight))
      const top = placeBelow
        ? anchor.bottom + gap
        : Math.max(viewportMargin, anchor.top - gap - Math.min(rect.height, maxHeight))
      setPosition({ left, top, maxHeight })
    }
    const observer = new ResizeObserver(updatePosition)
    observer.observe(popover)
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updatePosition)
    }
  }, [anchor])

  useEffect(() => {
    const closeOnOutside = (event: PointerEvent): void => {
      const target = event.target as Element
      if (target.closest('[data-card-editor-trigger]')) return
      if (!popoverRef.current?.contains(target)) onClose()
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', closeOnOutside, true)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [onClose])

  function changeRepeatUnit(repeatUnit: RepeatUnit): void {
    const nextRepeatBaseDate = card.repeatEnabled ? new Date() : repeatBaseDate
    const shortCycle = repeatUnit === 'minute' || repeatUnit === 'hour'
    onChange({
      ...card,
      repeatUnit,
      repeatStart: card.repeatEnabled ? defaultRepeatStartValue(repeatUnit, repeatDefaultStartTime, repeatHourlyStartMinute, nextRepeatBaseDate) : card.repeatStart,
      repeatWeekdays: repeatUnit === 'week' && card.repeatWeekdays.length === 0 ? [nextRepeatBaseDate.getDay()] : card.repeatWeekdays,
      repeatMonthDays: repeatUnit === 'month' && card.repeatMonthDays.length === 0 ? [nextRepeatBaseDate.getDate()] : card.repeatMonthDays,
      repeatDueInterval: shortCycle ? repeatHourlyDurationMinutes : repeatLongDurationHours,
      repeatDueUnit: shortCycle ? 'minute' : 'hour'
    })
  }

  function toggleRepeatValue(field: 'repeatWeekdays' | 'repeatMonthDays', value: number): void {
    const current = card[field]
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value].sort((a, b) => a - b)
    if (next.length > 0) onChange({ ...card, [field]: next })
  }

  function changeRepeatStartMinute(value: number): void {
    const repeatStart = new Date(card.repeatStart || defaultRepeatStartValue('hour', repeatDefaultStartTime, repeatHourlyStartMinute))
    repeatStart.setMinutes(Math.min(59, Math.max(0, Math.floor(value) || 0)), 0, 0)
    onChange({ ...card, repeatStart: dateTimeInputValue(repeatStart) })
  }

  return createPortal(<section ref={popoverRef} className="card-management-popover app-floating-menu" style={position} role="menu" aria-label={localize("卡片管理", "Card actions")}>
      <button type="button" className="card-management-menu-item" onClick={() => onEditField('title')}>{localize("编辑标题", "Edit title")}</button>
      <button type="button" className="card-management-menu-item" onClick={() => onEditField('content')}>{localize("编辑内容", "Edit details")}</button>
      {onLocate && <button type="button" className="card-management-menu-item locate" onClick={onLocate}><AssignIcon />{localize("在项目中定位", "Locate in project")}</button>}
      {!card.repeatInstance && <label className={`card-management-menu-item directory${card.isDirectory ? ' selected' : ''}`}
        title={card.repeatEnabled ? localize('重复规则卡片固定作为目录', 'Recurring rule cards are always directories') : undefined}>
        <input type="checkbox" checked={card.isDirectory} disabled={card.repeatEnabled}
          onChange={(event) => onChange({
            ...card,
            isDirectory: event.target.checked,
            availableAt: event.target.checked ? null : card.availableAt,
            dueAt: event.target.checked ? null : card.dueAt
          })} />
        <span>{localize("作为目录", "Use as directory")}</span>
      </label>}
      <section className="card-management-section" aria-label={localize("设置状态", "Setting status")}>
        <strong>{localize("设置状态", "Setting status")}</strong>
        <div className="card-status-options" role="radiogroup" aria-label={localize("卡片状态", "Card status")}>
          {EDITABLE_STATUSES.map((status) => <label key={status} className={!waiting && card.status === status ? 'selected' : ''}>
            <input type="radio" name={'card-status-' + card.id} checked={!waiting && card.status === status}
              onChange={() => onChange({ ...card, status, startedAt: status === 'in_progress' ? card.startedAt || new Date().toISOString() : card.startedAt })} />
            <span>{localizeCardStatus(status)}</span>
          </label>)}
        </div>
      </section>
      {!card.isDirectory && <section className="card-management-section card-time-section" aria-label={localize("卡片时间", "Card time")}>
        <div className="card-time-row">
          <label className="check-label card-time-toggle"><input type="checkbox" checked={Boolean(card.availableAt)}
            onChange={(event) => onChange({ ...card, availableAt: event.target.checked ? combineDateAndTime(startParts.date, startParts.time) : null })} />{localize("开始时间", "Start time")}</label>
          <div className="card-date-time-inputs">
            <input type="date" aria-label={localize("开始日期", "Start date")} disabled={!card.availableAt} value={startParts.date}
              onChange={(event) => onChange({ ...card, availableAt: combineDateAndTime(event.target.value, startParts.time) })} />
            <input type="time" aria-label={localize("开始时刻", "Start time")} disabled={!card.availableAt} value={startParts.time}
              onChange={(event) => onChange({ ...card, availableAt: combineDateAndTime(startParts.date, event.target.value) })} />
          </div>
        </div>
        <div className="card-time-row">
          <label className="check-label card-time-toggle" title={card.repeatEnabled ? localize('重复卡片的截止时间由重复规则生成', 'Due times for recurring cards are generated by the recurrence rule') : undefined}>
            <input type="checkbox" checked={Boolean(card.dueAt)} disabled={card.repeatEnabled}
              onChange={(event) => onChange({ ...card, dueAt: event.target.checked ? combineDateAndTime(dueParts.date, dueParts.time) : null })} />{localize("截止时间", "Due time")}</label>
          <div className="card-date-time-inputs">
            <input type="date" aria-label={localize("截止日期", "Due date")} disabled={!card.dueAt || card.repeatEnabled} value={dueParts.date}
              onChange={(event) => onChange({ ...card, dueAt: combineDateAndTime(event.target.value, dueParts.time) })} />
            <input type="time" aria-label={localize("截止时刻", "Due time")} disabled={!card.dueAt || card.repeatEnabled} value={dueParts.time}
              onChange={(event) => onChange({ ...card, dueAt: combineDateAndTime(dueParts.date, event.target.value) })} />
          </div>
        </div>
        {card.availableAt && <small className="field-hint">{localize("到达开始时间后自动进入进行中", "Automatically becomes In Progress at the start time")}</small>}
      </section>}
      {!card.repeatInstance && !hideRepeat && <section className="card-management-section card-repeat-section">
        <strong>{localize("重复", "Repeat")}</strong>
        <div className="repeat-row"><label className="check-label" title={!card.repeatEnabled && hasChildren ? localize('已有子卡片的卡片不能直接改为重复规则卡片', 'A card with existing subcards cannot be converted directly into a recurring rule card') : undefined}><input type="checkbox" checked={card.repeatEnabled}
          disabled={!card.repeatEnabled && hasChildren} onChange={(event) => onChange({
          ...card, repeatEnabled: event.target.checked, isDirectory: event.target.checked ? true : card.isDirectory,
          childMode: event.target.checked ? 'serial' : card.childMode,
          repeatStart: event.target.checked ? card.repeatStart || defaultRepeatStartValue(card.repeatUnit, repeatDefaultStartTime, repeatHourlyStartMinute) : card.repeatStart,
          repeatWeekdays: event.target.checked && card.repeatWeekdays.length === 0 ? [repeatBaseDate.getDay()] : card.repeatWeekdays,
          repeatMonthDays: event.target.checked && card.repeatMonthDays.length === 0 ? [repeatBaseDate.getDate()] : card.repeatMonthDays,
          repeatDueEnabled: event.target.checked ? true : card.repeatDueEnabled,
          repeatDueInterval: event.target.checked
            ? card.repeatUnit === 'minute' || card.repeatUnit === 'hour' ? repeatHourlyDurationMinutes : repeatLongDurationHours
            : card.repeatDueInterval,
          repeatDueUnit: event.target.checked && (card.repeatUnit === 'minute' || card.repeatUnit === 'hour') ? 'minute'
            : event.target.checked ? 'hour' : card.repeatDueUnit,
          availableAt: event.target.checked ? null : card.availableAt,
          dueAt: event.target.checked ? null : card.dueAt
        })} />{localize("重复", "Repeat")}</label>
          <input type="number" min="1" value={card.repeatInterval} disabled={!card.repeatEnabled} onChange={(event) => onChange({ ...card, repeatInterval: Math.max(1, Number(event.target.value)) })} />
          <select value={card.repeatUnit} disabled={!card.repeatEnabled} onChange={(event) => changeRepeatUnit(event.target.value as RepeatUnit)}><option value="minute">{localize("分钟", "minutes")}</option><option value="hour">{localize("小时", "hours")}</option><option value="day">{localize("天", "days")}</option><option value="week">{localize("周", "weeks")}</option><option value="month">{localize("月", "months")}</option></select></div>
        {card.repeatEnabled && card.repeatUnit === 'week' && <div className="repeat-schedule-picker">
          <strong>{localize("每周的星期", "Weekdays")}</strong>
          <div className="repeat-weekdays">{weekdayLabels.map((label, day) => <button type="button" key={label}
            className={card.repeatWeekdays.includes(day) ? 'selected' : ''} onClick={() => toggleRepeatValue('repeatWeekdays', day)}>{label}</button>)}</div>
        </div>}
        {card.repeatEnabled && card.repeatUnit === 'month' && <div className="repeat-schedule-picker">
          <strong>{localize("每月的日期", "Days of month")}</strong>
          <div className="repeat-month-days">{Array.from({ length: 31 }, (_, index) => index + 1).map((day) => <button type="button" key={day}
            className={card.repeatMonthDays.includes(day) ? 'selected' : ''} onClick={() => toggleRepeatValue('repeatMonthDays', day)}>{day}</button>)}</div>
          <small className="field-hint">{localize("当月不存在所选日期时，该日期不会生成任务", "No task is generated in months that do not contain the selected date")}</small>
        </div>}
        {card.repeatEnabled && <div className="repeat-start-settings" aria-label={localize("开始时间", "Start time")}>
          <strong>{localize("开始时间", "Start time")}</strong>
          {card.repeatUnit === 'hour' && <div className="repeat-start-row">
            <span>{localize("触发小时的第", "Minute")}</span>
            <input type="number" min="0" max="59" value={repeatBaseDate.getMinutes()} aria-label={localize("触发小时的分钟", "Minute within the hour")}
              onChange={(event) => changeRepeatStartMinute(Number(event.target.value))} />
            <span>{localize("分钟", "minutes")}</span>
          </div>}
          {(card.repeatUnit === 'day' || card.repeatUnit === 'week' || card.repeatUnit === 'month') && <div className="repeat-start-row">
            <span>{localize("触发日的", "On the occurrence day at")}</span>
            <input type="time" value={repeatStartParts.time} aria-label={localize("触发日的开始时间", "Start time on occurrence day")}
              onChange={(event) => onChange({ ...card, repeatStart: combineDateAndTime(repeatStartParts.date, event.target.value) })} />
          </div>}
          {card.repeatUnit === 'minute' && <div className="repeat-start-row">
            <span>{localize("首次触发时间", "First occurrence")}</span>
            <input type="datetime-local" value={card.repeatStart || dateTimeInputValue(repeatBaseDate)} aria-label={localize("首次触发时间", "First occurrence")}
              onChange={(event) => onChange({ ...card, repeatStart: event.target.value || card.repeatStart })} />
          </div>}
        </div>}
        {card.repeatEnabled && <div className="repeat-due-settings" aria-label={localize("截止时间", "Due time")}>
          <strong>{localize("截止时间", "Due time")}</strong>
          <label className={!card.repeatDueEnabled ? 'selected' : 'muted'}>
            <input type="checkbox" checked={!card.repeatDueEnabled}
              onChange={() => onChange({ ...card, repeatDueEnabled: false })} />
            <span>{localize("无截止时间", "No due time")}</span>
          </label>
          <label className={card.repeatDueEnabled ? 'selected' : 'muted'}>
            <input type="checkbox" checked={card.repeatDueEnabled}
              onChange={() => onChange({ ...card, repeatDueEnabled: true })} />
            <span>{localize("开始时间后", "After start time")}</span>
            <input type="number" min="1" value={card.repeatDueInterval} disabled={!card.repeatDueEnabled}
              aria-label={localize("截止时间间隔", "Due offset")}
              onChange={(event) => onChange({ ...card, repeatDueInterval: Math.max(1, Math.floor(Number(event.target.value) || 1)) })} />
            <select value={card.repeatDueUnit} disabled={!card.repeatDueEnabled} aria-label={localize("截止时间单位", "Due offset unit")}
              onChange={(event) => onChange({ ...card, repeatDueUnit: event.target.value as RepeatUnit })}>
              <option value="minute">{localize("分钟", "minutes")}</option><option value="hour">{localize("小时", "hours")}</option><option value="day">{localize("天", "days")}</option><option value="week">{localize("周", "weeks")}</option><option value="month">{localize("月", "months")}</option>
            </select>
          </label>
        </div>}
        {card.repeatEnabled && <div className="repeat-auto-abandon-row">
          <label className="check-label"><input type="checkbox" checked={card.repeatAutoAbandonEnabled}
            onChange={(event) => onChange({ ...card, repeatAutoAbandonEnabled: event.target.checked })} />{localize("过期自动放弃", "Auto-abandon overdue instances")}</label>
          {card.repeatAutoAbandonEnabled && <>
            <input type="number" min="1" value={card.repeatAutoAbandonAfter}
              aria-label={localize("自动放弃周期数", "Cycles before auto-abandon")}
              onChange={(event) => onChange({ ...card, repeatAutoAbandonAfter: Math.max(1, Math.floor(Number(event.target.value) || 1)) })} />
            <span>{localize("个周期后放弃", "cycles before abandoning")}</span>
          </>}
        </div>}
      </section>}
      {(hasChildren || card.repeatEnabled) && <section className="card-management-section">
        <strong>{localize("子卡片执行方式", "Subcard execution")}</strong>
        <label className="card-child-mode">
          <select value={card.childMode}
            onChange={(event) => {
              const childMode = event.target.value as ChildMode
              onChange({ ...card, childMode })
            }}>
            <option value="parallel">{localize("并行 · 卡片独立开始", "Parallel · Cards start independently")}</option>
            <option value="serial">{localize("顺序 · 按卡片排列依次开始", "Serial · Cards start in order")}</option>
          </select>
        </label>
      </section>}
    </section>, document.body)
}

export default CardEditorPopover
