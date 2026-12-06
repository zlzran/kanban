import { localize } from '../../contexts/LanguageContext'
import { combineDateAndTime, splitDateTimeInputValue } from '../../domain/cardLifecycle'
import { useScheduleSettings } from '../../contexts/ScheduleSettingsContext'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import ThemedDateTimePicker from './ThemedDateTimePicker'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { CARD_REMINDER_OFFSET_MINUTES, type CardReminderAnchor, type CardReminderSpec } from '../../../../shared/types'

interface CardTimeFieldsProps {
  card: BoardCard
  onChange: (patch: Partial<Pick<BoardCard, 'availableAt' | 'dueAt'>>) => void
  className?: string
}

export interface CardTimeFieldsHandle {
  validate: () => boolean
}

function isValidYearAndDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const year = parseInt(date.slice(0, 4), 10)
  const month = parseInt(date.slice(5, 7), 10)
  const day = parseInt(date.slice(8, 10), 10)
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1) return false
  const parsed = new Date(year, month - 1, day)
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day
}

function isValidTime(time: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
}

const CardTimeFields = forwardRef<CardTimeFieldsHandle, CardTimeFieldsProps>(function CardTimeFields(
  { card, onChange, className = '' }, ref
): React.JSX.Element {
  const { defaultStartTime, defaultDueTime } = useScheduleSettings()
  const sectionRef = useRef<HTMLElement | null>(null)
  const startParts = splitDateTimeInputValue(card.availableAt, defaultStartTime)
  const dueParts = splitDateTimeInputValue(card.dueAt, defaultDueTime)
  const [startEnabled, setStartEnabled] = useState(Boolean(card.availableAt))
  const [dueEnabled, setDueEnabled] = useState(Boolean(card.dueAt))
  const [draftStartDate, setDraftStartDate] = useState(startParts.date)
  const [draftStartTime, setDraftStartTime] = useState(startParts.time)
  const [draftDueDate, setDraftDueDate] = useState(dueParts.date)
  const [draftDueTime, setDraftDueTime] = useState(dueParts.time)
  const [validationError, setValidationError] = useState('')
  const [reminders, setReminders] = useState<CardReminderSpec[]>([])
  const [remindersLoading, setRemindersLoading] = useState(true)
  const [remindersSaving, setRemindersSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    setRemindersLoading(true)
    void workspaceRepository.loadCardReminderSettings(card.id)
      .then((value) => { if (!cancelled) setReminders(value) })
      .catch((error) => console.error('加载卡片提醒失败', error))
      .finally(() => { if (!cancelled) setRemindersLoading(false) })
    return () => { cancelled = true }
  }, [card.id])

  useEffect(() => {
    setStartEnabled(Boolean(card.availableAt))
    setDraftStartDate(startParts.date)
    setDraftStartTime(startParts.time)
  }, [card.availableAt, defaultStartTime])

  useEffect(() => {
    setDueEnabled(Boolean(card.dueAt))
    setDraftDueDate(dueParts.date)
    setDraftDueTime(dueParts.time)
  }, [card.dueAt, defaultDueTime])

  function validateAndCommit(): boolean {
    let availableAt: string | null = null
    let dueAt: string | null = null

    if (startEnabled) {
      if (!isValidYearAndDate(draftStartDate) || !isValidTime(draftStartTime)) {
        setValidationError(localize('请输入有效的开始日期和时间，修复后才能关闭。', 'Enter a valid start date and time before closing.'))
        return false
      }
      availableAt = combineDateAndTime(draftStartDate, draftStartTime)
      if (!availableAt) {
        setValidationError(localize('请输入有效的开始日期和时间，修复后才能关闭。', 'Enter a valid start date and time before closing.'))
        return false
      }
    }

    if (dueEnabled && !card.repeatEnabled) {
      if (!isValidYearAndDate(draftDueDate) || !isValidTime(draftDueTime)) {
        setValidationError(localize('请输入有效的截止日期和时间，修复后才能关闭。', 'Enter a valid due date and time before closing.'))
        return false
      }
      dueAt = combineDateAndTime(draftDueDate, draftDueTime)
      if (!dueAt) {
        setValidationError(localize('请输入有效的截止日期和时间，修复后才能关闭。', 'Enter a valid due date and time before closing.'))
        return false
      }
    } else if (card.repeatEnabled) {
      dueAt = card.dueAt
    }

    if (availableAt && dueAt && new Date(dueAt).getTime() < new Date(availableAt).getTime()) {
      setValidationError(localize('截止时间不能早于开始时间，请调整后再关闭。', 'The due time cannot be earlier than the start time. Adjust it before closing.'))
      return false
    }

    setValidationError('')
    const patch: Partial<Pick<BoardCard, 'availableAt' | 'dueAt'>> = {}
    if (availableAt !== card.availableAt) patch.availableAt = availableAt
    if (dueAt !== card.dueAt) patch.dueAt = dueAt
    if (Object.keys(patch).length > 0) onChange(patch)
    return true
  }

  useImperativeHandle(ref, () => ({ validate: validateAndCommit }))

  function handleSectionBlur(event: React.FocusEvent<HTMLElement>): void {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && (sectionRef.current?.contains(nextTarget) || (nextTarget as Element).closest?.('.themed-picker-popover'))) return
    queueMicrotask(() => {
      if (!sectionRef.current || sectionRef.current.contains(document.activeElement)) return
      validateAndCommit()
    })
  }

  function toggleReminder(spec: CardReminderSpec): void {
    if (remindersSaving || !validateAndCommit()) return
    const key = `${spec.anchor}:${spec.offsetMinutes}`
    const next = reminders.some((item) => `${item.anchor}:${item.offsetMinutes}` === key)
      ? reminders.filter((item) => `${item.anchor}:${item.offsetMinutes}` !== key)
      : [...reminders, spec]
    setRemindersSaving(true)
    void workspaceRepository.flushPendingWrites()
      .then(() => workspaceRepository.saveCardReminderSettings(card.id, next))
      .then((saved) => {
        setReminders(saved)
        if (!saved.length) return
        void window.api.getReminderSystemStatus()
          .then((status) => status.authorization === 'not_determined' ? window.api.requestReminderPermission() : undefined)
          .catch((error) => console.error('检查系统提醒权限失败', error))
      })
      .catch((error) => { console.error('保存卡片提醒失败', error) })
      .finally(() => setRemindersSaving(false))
  }

  const startReminderAvailable = startEnabled || Boolean(card.repeatEnabled && card.repeatStart)
  const dueReminderAvailable = dueEnabled || Boolean(card.repeatEnabled && card.repeatDueEnabled)

  function reminderLabel(anchor: CardReminderAnchor, offsetMinutes: number): string {
    if (offsetMinutes === 0) return anchor === 'start' ? localize('开始时', 'At start') : localize('截止时', 'At due time')
    const prefix = anchor === 'start' ? localize('开始前', 'Before start: ') : localize('截止前', 'Before due: ')
    const duration = offsetMinutes === 1440 ? localize('1天', '1 day')
      : offsetMinutes === 60 ? localize('1小时', '1 hour')
        : localize(`${offsetMinutes}分钟`, `${offsetMinutes} min`)
    return `${prefix}${duration}`
  }

  const reminderGroups: Array<{ anchor: CardReminderAnchor; disabled: boolean }> = [
    { anchor: 'start', disabled: !startReminderAvailable },
    { anchor: 'due', disabled: !dueReminderAvailable }
  ]

  return <section ref={sectionRef}
    className={`card-management-section card-time-section${className ? ` ${className}` : ''}`}
    aria-label={localize('卡片时间', 'Card time')}
    onBlurCapture={handleSectionBlur}
    onKeyDown={(event) => event.stopPropagation()}>
    <div className="card-time-row">
      <label className="check-label card-time-toggle"><input type="checkbox" checked={startEnabled}
        onChange={(event) => setStartEnabled(event.target.checked)} />{localize('开始时间', 'Start time')}</label>
      <div className="card-date-time-inputs">
        <ThemedDateTimePicker type="date" ariaLabel={localize('开始日期', 'Start date')} disabled={!startEnabled}
          value={draftStartDate} onChange={setDraftStartDate} />
        <ThemedDateTimePicker type="time" ariaLabel={localize('开始时刻', 'Start time')} disabled={!startEnabled}
          value={draftStartTime} onChange={setDraftStartTime} />
      </div>
    </div>
    <div className="card-time-row">
      <label className="check-label card-time-toggle" title={card.repeatEnabled ? localize('重复卡片的截止时间由重复规则生成', 'Due times for recurring cards are generated by the recurrence rule') : undefined}>
        <input type="checkbox" checked={dueEnabled} disabled={card.repeatEnabled}
          onChange={(event) => setDueEnabled(event.target.checked)} />{localize('截止时间', 'Due time')}</label>
      <div className="card-date-time-inputs">
        <ThemedDateTimePicker type="date" ariaLabel={localize('截止日期', 'Due date')} disabled={!dueEnabled || card.repeatEnabled}
          value={draftDueDate} onChange={setDraftDueDate} />
        <ThemedDateTimePicker type="time" ariaLabel={localize('截止时刻', 'Due time')} disabled={!dueEnabled || card.repeatEnabled}
          value={draftDueTime} onChange={setDraftDueTime} />
      </div>
    </div>
    {validationError && <small className="card-time-error" role="alert">{validationError}</small>}
    {startEnabled && !validationError && <small className="field-hint">{localize('到达开始时间后自动进入进行中', 'Automatically becomes In Progress at the start time')}</small>}
    <div className="card-reminder-settings" aria-label={localize('提醒', 'Reminders')}>
      <strong>{localize('提醒', 'Reminders')}</strong>
      {card.repeatEnabled && <small className="field-hint">{localize('重复规则的提醒会自动应用到之后生成的任务', 'Rule reminders apply automatically to future generated tasks')}</small>}
      {reminderGroups.map(({ anchor, disabled }) => <div key={anchor} className="card-reminder-group">
        {CARD_REMINDER_OFFSET_MINUTES.map((offsetMinutes) => {
          const spec: CardReminderSpec = { anchor, offsetMinutes }
          const selected = reminders.some((item) => item.anchor === anchor && item.offsetMinutes === offsetMinutes)
          return <button type="button" key={`${anchor}:${offsetMinutes}`} className={selected ? 'selected' : ''}
            disabled={remindersLoading || remindersSaving || disabled} aria-pressed={selected} onClick={() => toggleReminder(spec)}>
            {reminderLabel(anchor, offsetMinutes)}
          </button>
        })}
      </div>)}
    </div>
  </section>
})

export default CardTimeFields
