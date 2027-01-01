import { nextRepeatOccurrence, recurrenceDeadline, storedRecurrencePolicy } from '../../../../shared/utils/datetime'
import { formatLocalized, localize, localizeCardStatus, localizeGeneratedName } from '../../contexts/LanguageContext'
import { useMemo, useRef } from 'react'
import { MoveToKanban, useManagementMenu } from '../../components/ManagementMenu'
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
  onBatchAddChildren?: () => void
  onRestoreField?: (field: 'title' | 'content' | 'flagged' | 'tagIds' | 'reminders') => void
  onLocate?: () => void
  projects: Project[]
  boards: Board[]
  onMove: (targetBoardId: string) => void
  onToggleRepeatPaused?: () => void
  onMakeDirectory: () => void
  onDelete: () => void
  onShowInfo: () => void
  hideRepeat?: boolean
  onClose: () => void
}

export function CardEditorPopover({ card, onRestoreField, waiting, anchor, hasChildren, onChange, onBatchAddChildren, onLocate, projects, boards, onMove, onToggleRepeatPaused, onMakeDirectory, onDelete, onShowInfo, hideRepeat, onClose }: CardEditorPopoverProps): React.JSX.Element {
  const { repeatDefaultStartTime, repeatHourlyStartMinute,
    repeatHourlyDurationMinutes, repeatLongDurationHours } = useScheduleSettings()
  const repeatBaseDate = new Date(card.repeatStart || Date.now())
  const policy = useMemo(() => storedRecurrencePolicy(card.repeatPolicy), [card.repeatPolicy])
  const endDate = policy.through ? dateTimeInputValue(policy.through).slice(0, 10) : ''
  function changePolicy(change: { date?: string; count?: number }): void {
    const value = { date: endDate || undefined, count: policy.count, ...change }
    onChange({ ...card, repeatPolicy: JSON.stringify(value) })
  }
  const preview: string[] = []
  if (card.repeatEnabled && !card.repeatPaused) {
    const end = recurrenceDeadline(card, repeatBaseDate, policy)
    let cursor = new Date()
    for (let i = 0; i < 5; i++) {
      const next = nextRepeatOccurrence(card, repeatBaseDate, cursor)
      if (!(next > cursor) || next.getTime() > end) break
      preview.push(dateTimeInputValue(next).replace('T', ' '))
      cursor = next
    }
  }
  const repeatStartParts = splitDateTimeInputValue(card.repeatStart, repeatDefaultStartTime)
  const weekdayLabels = [localize('周日', 'Sun'), localize('周一', 'Mon'), localize('周二', 'Tue'), localize('周三', 'Wed'), localize('周四', 'Thu'), localize('周五', 'Fri'), localize('周六', 'Sat')]
  const timeFieldsRef = useRef<CardTimeFieldsHandle | null>(null)
  const { popoverRef, position } = useManagementMenu(anchor, onClose, () => timeFieldsRef.current?.validate() !== false)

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
      title: localize('确认删除卡片', 'Confirm deleting card'),
      message: card.repeatInstance || card.generatedByRuleId
          ? formatLocalized('仅将本次任务“{title}”移到已删除，可恢复。后续任务不受影响。', 'Only this occurrence of “{title}” will move to Deleted. You can restore it later. Future tasks are unaffected.', { title })
          : hasChildren
        ? formatLocalized('“{title}”将移到已删除，其子卡片会随之隐藏；恢复父卡片后，子卡片仍保持删除前的状态。', '“{title}” will be moved to Deleted and its subcards will be hidden. Restoring the parent preserves their previous states.', { title })
        : formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title }),
      cancelLabel: localize('取消', 'Cancel'),
      confirmLabel: localize('确认删除', 'Confirm deletion'),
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
      {onRestoreField && card.repeatInstance && ([
        ['title', localize('标题', 'title')], ['content', localize('正文', 'description')],
        ['flagged', localize('重要标记', 'importance')], ['tagIds', localize('标签', 'tags')],
        ['reminders', localize('提醒', 'reminders')]
      ] as const).map(([field, label]) => card.instanceOverrides?.includes(field) &&
        <button key={field} type="button" className="card-management-menu-item"
          onClick={() => runAfterTimeValidation(() => onRestoreField(field))}>
          {formatLocalized('恢复继承{label}', 'Inherit {label} again', { label })}
        </button>)}
      {onBatchAddChildren && <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(onBatchAddChildren)}>{localize("批量添加", "Batch add")}</button>}
      {onLocate && <button type="button" className="card-management-menu-item locate" onClick={() => runAfterTimeValidation(onLocate)}>{localize("在项目中定位", "Locate in project")}</button>}
      {!card.repeatInstance && <MoveToKanban boardId={card.boardId} boards={boards} projects={projects}
        onMove={id => runAfterTimeValidation(() => onMove(id))} />}
      {card.kind === 'task' && !card.isDirectory && !card.repeatEnabled && !card.repeatInstance
        && <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(() => onMakeDirectory())}>{localize('设为目录', 'Make directory')}</button>}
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
      {(card.repeatEnabled || (card.kind === 'task' && !card.isDirectory)) && <details key={card.id} className="card-time-disclosure">
        <summary className="card-management-menu-item" onClick={event => {
          if (event.currentTarget.parentElement?.hasAttribute('open') && timeFieldsRef.current?.validate() === false) event.preventDefault()
        }}>
          {card.repeatEnabled ? localize('规则提醒', 'Rule reminders') : localize('时间与提醒', 'Time and reminders')}
        </summary>
        <CardTimeFields ref={timeFieldsRef} card={card} remindersOnly={card.repeatEnabled} onChange={(patch) => onChange({ ...card, ...patch })} />
      </details>}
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
          <input type="number" min="1" value={card.repeatInterval} disabled={!card.repeatEnabled} onChange={(event) => onChange({ ...card, repeatInterval: Math.max(1, Math.floor(Number(event.target.value) || 1)) })} />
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
        {card.repeatEnabled && <div className="repeat-policy">
          <label>{localize('结束日期', 'End date')}
            <input type="date" value={endDate} onChange={event => changePolicy({ date: event.target.value || undefined })} />
          </label>
          <label>{localize('重复次数', 'Occurrence limit')}
            <input type="number" min={1} max={10000} placeholder={localize('不限', 'Unlimited')}
              value={policy.count ?? ''} onChange={event => {
                if (event.target.validity.valid) changePolicy({ count: event.target.value ? event.target.valueAsNumber : undefined })
              }} />
          </label>
          {(endDate || policy.count) && <small>{localize('从首次触发起计数，先达到的限制生效。已生成的任务保留。', 'Count from the first occurrence. The earlier limit applies. Existing tasks are kept.')}</small>}
        </div>}
        {card.repeatEnabled && !card.repeatPaused && (preview.length
          ? <details className="repeat-preview"><summary>{localize('下次触发', 'Next occurrence')} {preview[0]}</summary>
            {preview.slice(1).map((time, index) => <div key={index}>{time}</div>)}</details>
          : endDate || policy.count ? <small>{localize("已无后续触发", "No more occurrences")}</small> : <small role="alert">{localize('没有有效的触发日期，请调整间隔或日期。', 'No valid occurrence. Adjust the interval or dates.')}</small>)}
        {card.repeatEnabled && <div className="repeat-auto-abandon-row">
          <label className="check-label"><input type="checkbox" checked={card.repeatAutoAbandonEnabled}
            onChange={(event) => onChange({ ...card, repeatAutoAbandonEnabled: event.target.checked })} />{localize("过期自动暂停", "Auto-pause expired instances")}</label>
          {card.repeatAutoAbandonEnabled && <>
            <input type="number" min="1" value={card.repeatAutoAbandonAfter}
              aria-label={localize("自动暂停周期数", "Cycles before auto-pause")}
              onChange={(event) => onChange({ ...card, repeatAutoAbandonAfter: Math.max(1, Math.floor(Number(event.target.value) || 1)) })} />
            <span>{localize("个周期后暂停", "cycles before pausing")}</span>
          </>}
        </div>}
      </section>}
      {(hasChildren || card.repeatEnabled) && <section className="card-management-section">
        <strong>{localize("子卡片执行方式", "Subcard execution")}</strong>
        <div className="card-status-options" role="radiogroup" aria-label={localize('子卡片执行方式', 'Subcard execution')}>
          {(['parallel', 'serial'] as const).map(mode => (
            <label key={mode} className={card.childMode === mode ? 'selected' : ''}
              data-tooltip={mode === 'parallel' ? localize('子卡片独立开始', 'Subcards start independently')
                : localize('按子卡片排列依次开始', 'Subcards start in order')}>
              <input type="radio" name={'child-mode-' + card.id} checked={card.childMode === mode}
                onChange={() => onChange({ ...card, childMode: mode })} />
              <span>{mode === 'parallel' ? localize('并行', 'Parallel') : localize('顺序', 'Sequential')}</span>
            </label>
          ))}
        </div>
      </section>}
      <div className="card-management-lifecycle-actions">
        <button type="button" className="card-management-menu-item danger" onClick={() => runAfterTimeValidation(() => { void confirmDelete() })}>{localize('删除卡片', 'Delete card')}</button>
        <button type="button" className="card-management-menu-item" onClick={() => runAfterTimeValidation(() => { onClose(); onShowInfo() })}>{localize('卡片信息', 'Card information')}</button>
      </div>
    </section>, document.body)
}

export default CardEditorPopover
