import { formatLocalized, localize, localizeCardStatus, localizeGeneratedName } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { combineDateAndTime, dateTimeInputValue, defaultRepeatStartValue, nextMinuteRepeatStartValue, splitDateTimeInputValue } from '../../domain/cardLifecycle'
import { EDITABLE_STATUSES } from '../../../../shared/constants'
import { useScheduleSettings } from '../../contexts/ScheduleSettingsContext'
import { showAppConfirm } from '../../components/feedback/AppDialogPopover'
import CardTimeFields, { type CardTimeFieldsHandle } from './CardTimeFields'

export interface CardEditorPopoverProps {
  card: BoardCard
  waiting: boolean
  anchor: DOMRect
  hasChildren: boolean
  onChange: (card: BoardCard) => void
  onEditField: (field: 'title' | 'content') => void
  onBatchAddChildren?: () => void
  onLocate?: () => void
  projects: Project[]
  boards: Board[]
  onMove: (targetBoardId: string) => void
  onToggleRepeatPaused?: () => void
  onSetCardType: (type: 'task' | 'note' | 'directory') => void
  onDelete: () => void
  onShowInfo: () => void
  hideRepeat?: boolean
  onClose: () => void
}

export function CardEditorPopover({ card, waiting, anchor, hasChildren, onChange, onEditField, onBatchAddChildren, onLocate, projects, boards, onMove, onToggleRepeatPaused, onSetCardType, onDelete, onShowInfo, hideRepeat, onClose }: CardEditorPopoverProps): React.JSX.Element {
  const { repeatDefaultStartTime, repeatHourlyStartMinute,
    repeatHourlyDurationMinutes, repeatLongDurationHours } = useScheduleSettings()
  const repeatBaseDate = new Date(card.repeatStart || Date.now())
  const repeatStartParts = splitDateTimeInputValue(card.repeatStart, repeatDefaultStartTime)
  const weekdayLabels = [localize('周日', 'Sun'), localize('周一', 'Mon'), localize('周二', 'Tue'), localize('周三', 'Wed'), localize('周四', 'Thu'), localize('周五', 'Fri'), localize('周六', 'Sat')]
  const availableProjects = useMemo(() => projects.filter((project) => boards.some((board) => board.projectId === project.id)), [boards, projects])
  const [moveOpen, setMoveOpen] = useState(false)
  const [moveProjectId, setMoveProjectId] = useState(availableProjects.find((project) => boards.some((board) => board.id === card.boardId && board.projectId === project.id))?.id || availableProjects[0]?.id || '')
  const availableBoards = useMemo(() => boards.filter((board) => board.projectId === moveProjectId).sort((left, right) => left.sort - right.sort), [boards, moveProjectId])
  const [moveBoardId, setMoveBoardId] = useState(availableBoards.find((board) => board.id === card.boardId)?.id || availableBoards[0]?.id || '')
  const popoverRef = useRef<HTMLElement | null>(null)
  const timeFieldsRef = useRef<CardTimeFieldsHandle | null>(null)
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
    if (availableProjects.some((project) => project.id === moveProjectId)) return
    setMoveProjectId(availableProjects[0]?.id || '')
  }, [availableProjects, moveProjectId])

  useEffect(() => {
    if (availableBoards.some((board) => board.id === moveBoardId)) return
    setMoveBoardId(availableBoards[0]?.id || '')
  }, [availableBoards, moveBoardId])

  useEffect(() => {
    const closeOnOutside = (event: PointerEvent): void => {
      const target = event.target as Element
      if (target.closest('.themed-picker-popover')) return
      const trigger = target.closest<HTMLElement>('[data-card-editor-trigger]')
      if (trigger) {
        if (timeFieldsRef.current?.validate() === false) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        const triggerRect = trigger.getBoundingClientRect()
        const isCurrentTrigger = Math.abs(triggerRect.left - anchor.left) < 1
          && Math.abs(triggerRect.top - anchor.top) < 1
          && Math.abs(triggerRect.width - anchor.width) < 1
          && Math.abs(triggerRect.height - anchor.height) < 1
        // Let the current trigger's own click handler toggle the menu closed.
        // A different card trigger is outside this menu: close first, then let
        // that trigger open its own card menu during the normal click phase.
        if (isCurrentTrigger) return
      }
      if (!popoverRef.current?.contains(target) && timeFieldsRef.current?.validate() !== false) onClose()
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && timeFieldsRef.current?.validate() !== false) onClose()
    }
    document.addEventListener('pointerdown', closeOnOutside, true)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [anchor, onClose])

  function changeRepeatUnit(repeatUnit: RepeatUnit): void {
    const nextRepeatBaseDate = card.repeatEnabled ? new Date() : repeatBaseDate
    const shortCycle = repeatUnit === 'minute' || repeatUnit === 'hour'
    onChange({
      ...card,
      repeatUnit,
      repeatStart: card.repeatEnabled
        ? repeatUnit === 'minute' ? nextMinuteRepeatStartValue(0, nextRepeatBaseDate) : defaultRepeatStartValue(repeatUnit, repeatDefaultStartTime, repeatHourlyStartMinute, nextRepeatBaseDate)
        : card.repeatStart,
      repeatWeekdays: repeatUnit === 'week' && card.repeatWeekdays.length === 0 ? [nextRepeatBaseDate.getDay()] : card.repeatWeekdays,
      repeatMonthDays: repeatUnit === 'month' && card.repeatMonthDays.length === 0 ? [nextRepeatBaseDate.getDate()] : card.repeatMonthDays,
      repeatDueInterval: repeatUnit === 'minute' ? 60 : shortCycle ? repeatHourlyDurationMinutes : repeatLongDurationHours,
      repeatDueUnit: repeatUnit === 'minute' ? 'second' : shortCycle ? 'minute' : 'hour'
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

  function changeRepeatStartSecond(value: number): void {
    onChange({ ...card, repeatStart: nextMinuteRepeatStartValue(value) })
  }

  const minuteDueSeconds = card.repeatDueUnit === 'second' ? card.repeatDueInterval
    : card.repeatDueUnit === 'minute' ? card.repeatDueInterval * 60
      : card.repeatDueUnit === 'hour' ? card.repeatDueInterval * 3600
        : card.repeatDueUnit === 'day' ? card.repeatDueInterval * 86400
          : card.repeatDueUnit === 'week' ? card.repeatDueInterval * 604800
            : card.repeatDueInterval * 2592000
  function runAfterTimeValidation(action: () => void): void {
    if (timeFieldsRef.current?.validate() === false) return
    action()
  }

  async function confirmDelete(): Promise<void> {
    const title = localizeGeneratedName(card.title, card.titleAutoGenerated) || localize('无标题', 'Untitled')
    const confirmed = await showAppConfirm({
      title: localize('确认删除卡片', 'Confirm card deletion'),
      message: hasChildren
        ? formatLocalized('“{title}”将移到已删除，其子卡片会随之隐藏；恢复父卡片后，子卡片仍保持删除前的状态。', '“{title}” will be moved to Deleted and its subcards will be hidden. Restoring the parent preserves their previous states.', { title })
        : formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title }),
      confirmLabel: localize('删除', 'Delete'),
      danger: true
    })
    if (!confirmed) return
    onClose()
    onDelete()
  }

  function setRepeatRuleEnabled(enabled: boolean): void {
    const nextRepeatBaseDate = new Date()
    onChange({
      ...card,
      repeatEnabled: enabled,
      cardType: enabled ? 'recurrence_rule' : 'task',
      isDirectory: enabled,
      repeatPaused: enabled ? card.repeatPaused : false,
      repeatPausedAt: enabled ? card.repeatPausedAt : null,
      childMode: enabled ? 'serial' : card.childMode,
      repeatStart: enabled
        ? card.repeatUnit === 'minute'
          ? nextMinuteRepeatStartValue(card.repeatStart ? new Date(card.repeatStart).getSeconds() : 0, nextRepeatBaseDate)
          : card.repeatStart || defaultRepeatStartValue(card.repeatUnit, repeatDefaultStartTime, repeatHourlyStartMinute, nextRepeatBaseDate)
        : card.repeatStart,
      repeatWeekdays: enabled && card.repeatWeekdays.length === 0 ? [nextRepeatBaseDate.getDay()] : card.repeatWeekdays,
      repeatMonthDays: enabled && card.repeatMonthDays.length === 0 ? [nextRepeatBaseDate.getDate()] : card.repeatMonthDays,
      repeatDueEnabled: enabled ? true : card.repeatDueEnabled,
      repeatDueInterval: enabled
        ? card.repeatUnit === 'minute' ? 60 : card.repeatUnit === 'hour' ? repeatHourlyDurationMinutes : repeatLongDurationHours
        : card.repeatDueInterval,
      repeatDueUnit: enabled && card.repeatUnit === 'minute' ? 'second'
        : enabled && card.repeatUnit === 'hour' ? 'minute'
        : enabled ? 'hour' : card.repeatDueUnit,
      availableAt: enabled ? null : card.availableAt,
      dueAt: enabled ? null : card.dueAt
    })
  }

  return createPortal(<section ref={popoverRef} className="card-management-popover app-floating-menu" style={position} role="menu" aria-label={localize("卡片管理", "Card actions")}>
      <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(() => onEditField('title'))}>{localize("编辑标题", "Edit title")}</button>
      <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(() => onEditField('content'))}>{localize("编辑内容", "Edit details")}</button>
      {onBatchAddChildren && <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(onBatchAddChildren)}>{localize("批量添加", "Batch add")}</button>}
      {onLocate && <button type="button" className="card-management-menu-item locate" onClick={() => runAfterTimeValidation(onLocate)}>{localize("在项目中定位", "Locate in project")}</button>}
      {!card.repeatInstance && <>
        <button type="button" className={`card-management-menu-item move${moveOpen ? ' selected' : ''}`} onClick={() => setMoveOpen((value) => !value)}
          aria-expanded={moveOpen}>{localize("移动到看板", "Move to board")}</button>
        {moveOpen && <div className="card-management-move-panel">
          {availableProjects.length ? <>
            <label><span>{localize("项目", "Project")}</span><select value={moveProjectId} onChange={(event) => {
              const projectId = event.target.value
              setMoveProjectId(projectId)
              setMoveBoardId(boards.filter((board) => board.projectId === projectId).sort((left, right) => left.sort - right.sort)[0]?.id || '')
            }}>{availableProjects.map((project) => <option key={project.id} value={project.id}>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</option>)}</select></label>
            <label><span>{localize("看板", "Board")}</span><select value={moveBoardId} onChange={(event) => setMoveBoardId(event.target.value)}>
              {availableBoards.map((board) => <option key={board.id} value={board.id}>{localizeGeneratedName(board.title, board.titleAutoGenerated)}</option>)}
            </select></label>
            <button type="button" className="assignment-confirm" disabled={!moveBoardId} onClick={() => { if (moveBoardId) runAfterTimeValidation(() => onMove(moveBoardId)) }}>{localize("移动", "Move")}</button>
          </> : <span className="assignment-empty">{localize("请先在项目中创建看板", "Create a board in a project first")}</span>}
        </div>}
      </>}
      {card.kind === 'task' && !card.isDirectory && !card.repeatEnabled && !card.repeatInstance && <section className="card-management-section card-convert-section" aria-label={localize('转换卡片', 'Convert card')}>
        <strong>{localize('转换', 'Convert')}</strong>
        <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(() => onSetCardType('note'))}>{localize('转为笔记', 'Convert to note')}</button>
        <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(() => onSetCardType('directory'))}>{localize('转为目录', 'Convert to directory')}</button>
      </section>}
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
      {card.kind === 'task' && !card.isDirectory && <CardTimeFields ref={timeFieldsRef} card={card} onChange={(patch) => onChange({ ...card, ...patch })} />}
      {card.kind === 'task' && !card.repeatInstance && !hideRepeat && <section className="card-management-section card-repeat-section">
        <div className="repeat-section-heading">
          <label className="repeat-enabled-toggle"><input type="checkbox" checked={card.repeatEnabled}
            onChange={(event) => runAfterTimeValidation(() => setRepeatRuleEnabled(event.target.checked))} />
            <strong>{localize("重复", "Repeat")}</strong></label>
          {card.repeatEnabled && onToggleRepeatPaused && (card.repeatPaused
            ? <span className="repeat-pause-controls"><small className="repeat-paused-label">{localize('已暂停', 'Paused')}</small>
              <button type="button" className="repeat-resume-button" onClick={() => runAfterTimeValidation(onToggleRepeatPaused)}>{localize('恢复', 'Resume')}</button></span>
            : <button type="button" className="repeat-pause-button" onClick={() => runAfterTimeValidation(onToggleRepeatPaused)}>{localize('暂停', 'Pause')}</button>)}
        </div>
        <div className="repeat-row">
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
          {card.repeatUnit === 'minute' && <div className="repeat-start-row">
            <span>{localize('触发后', 'After trigger')}</span>
            <input type="number" min="0" max="59" value={repeatBaseDate.getSeconds()} aria-label={localize('触发后的秒数', 'Seconds after trigger')}
              onChange={(event) => changeRepeatStartSecond(Number(event.target.value))} />
            <span>{localize('秒', 'seconds')}</span>
          </div>}
          {(card.repeatUnit === 'day' || card.repeatUnit === 'week' || card.repeatUnit === 'month') && <div className="repeat-start-row">
            <span>{localize("触发日的", "On the occurrence day at")}</span>
            <input type="time" defaultValue={repeatStartParts.time} aria-label={localize("触发日的开始时间", "Start time on occurrence day")}
              onChange={(event) => {
                if (!event.target.value) return
                const nextStart = combineDateAndTime(repeatStartParts.date, event.target.value)
                if (nextStart) onChange({ ...card, repeatStart: nextStart })
              }} />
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
            <input type="number" min="1" value={card.repeatUnit === 'minute' ? minuteDueSeconds : card.repeatDueInterval} disabled={!card.repeatDueEnabled}
              aria-label={localize("截止时间间隔", "Due offset")}
              onChange={(event) => onChange({ ...card, repeatDueInterval: Math.max(1, Math.floor(Number(event.target.value) || 1)), ...(card.repeatUnit === 'minute' ? { repeatDueUnit: 'second' as const } : {}) })} />
            {card.repeatUnit === 'minute' ? <span>{localize('秒', 'seconds')}</span> : <select value={card.repeatDueUnit} disabled={!card.repeatDueEnabled} aria-label={localize("截止时间单位", "Due offset unit")}
              onChange={(event) => onChange({ ...card, repeatDueUnit: event.target.value as RepeatUnit })}>
              <option value="minute">{localize("分钟", "minutes")}</option><option value="hour">{localize("小时", "hours")}</option><option value="day">{localize("天", "days")}</option><option value="week">{localize("周", "weeks")}</option><option value="month">{localize("月", "months")}</option>
            </select>}
          </label>
        </div>}
        {card.repeatEnabled && <div className="repeat-auto-abandon-row">
          <label className="check-label"><input type="checkbox" checked={card.repeatAutoAbandonEnabled}
            onChange={(event) => onChange({ ...card, repeatAutoAbandonEnabled: event.target.checked })} />{localize("过期自动取消", "Auto-cancel overdue instances")}</label>
          {card.repeatAutoAbandonEnabled && <>
            <input type="number" min="1" value={card.repeatAutoAbandonAfter}
              aria-label={localize("自动取消周期数", "Cycles before auto-cancel")}
              onChange={(event) => onChange({ ...card, repeatAutoAbandonAfter: Math.max(1, Math.floor(Number(event.target.value) || 1)) })} />
            <span>{localize("个周期后取消", "cycles before canceling")}</span>
          </>}
        </div>}
      </section>}
      {card.kind !== 'note' && (hasChildren || card.repeatEnabled) && <section className="card-management-section">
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
      <div className="card-management-lifecycle-actions">
        <button type="button" className="card-management-menu-item danger" onClick={() => runAfterTimeValidation(() => { void confirmDelete() })}>{localize('删除卡片', 'Delete card')}</button>
        <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(() => { onClose(); onShowInfo() })}>{localize('卡片信息', 'Card information')}</button>
      </div>
    </section>, document.body)
}

export default CardEditorPopover
