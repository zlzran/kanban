import ReminderNotice from '../../components/ReminderNotice'
import { localize } from '../../contexts/LanguageContext'
import { combineDateAndTime, formatScheduleDateTime, splitDateTimeInputValue } from '../../domain/cardLifecycle'
import { useScheduleSettings } from '../../contexts/ScheduleSettingsContext'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import ThemedDateTimePicker from './ThemedDateTimePicker'
import { captureWorkspaceGuard, workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { calculateReminderTriggerAt, MAX_CARD_REMINDER_SPECS, isCardReminderOffset, CARD_REMINDER_OFFSET_MINUTES, type CardReminderAnchor, type CardReminderSpec } from '../../../../shared/types'

interface CardTimeFieldsProps {
  card: BoardCard
  onChange: (patch: Partial<Pick<BoardCard, 'availableAt' | 'dueAt'>>) => void
  className?: string
  remindersOnly?: boolean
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
  { card, onChange, className = '', remindersOnly = false }, ref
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
  const [custom, setCustom] = useState<CardReminderAnchor | null>(null)
  const [amount, setAmount] = useState('15')
  const [unit, setUnit] = useState(1)
  const [fixed, setFixed] = useState(() => splitDateTimeInputValue(new Date(Date.now() + 3600000).toISOString(), defaultStartTime))
  const [reminders, setReminders] = useState<CardReminderSpec[]>([])
  const [remindersLoading, setRemindersLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [reload, setReload] = useState(0)
  const reminderVersion = useRef(0)
  const [remindersSaving, setRemindersSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    setCustom(null)
    setReminders([])
    setLoadFailed(false)
    setSaveError('')
    setRemindersSaving(false)
    setRemindersLoading(true)
    void workspaceRepository.loadCardReminderSettings(card.id)
      .then((value) => { if (!cancelled) setReminders(value) })
      .catch(() => { if (!cancelled) setLoadFailed(true) })
      .finally(() => { if (!cancelled) setRemindersLoading(false) })
    return () => { cancelled = true; reminderVersion.current++ }
  }, [card.id, reload])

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
    if (remindersOnly) return true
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
    if (startEnabled !== Boolean(card.availableAt) || (startEnabled && (draftStartDate !== startParts.date || draftStartTime !== startParts.time))) patch.availableAt = availableAt
    if (!card.repeatEnabled && (dueEnabled !== Boolean(card.dueAt) || (dueEnabled && (draftDueDate !== dueParts.date || draftDueTime !== dueParts.time)))) patch.dueAt = dueAt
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

  function toggleReminder(spec: CardReminderSpec, adding = false): void {
    if (remindersSaving || remindersLoading || loadFailed || !validateAndCommit()) return
    const key = `${spec.anchor}:${spec.offsetMinutes}`
    const next = adding
      ? [...reminders.filter((item) => item.anchor !== 'at' || spec.anchor !== 'at'), spec]
      : reminders.some((item) => `${item.anchor}:${item.offsetMinutes}` === key)
      ? reminders.filter((item) => `${item.anchor}:${item.offsetMinutes}` !== key)
      : [...reminders, spec]
    const version = reminderVersion.current
    const currentWorkspace = captureWorkspaceGuard()
    setSaveError('')
    setRemindersSaving(true)
    // Fixed reminders have no schedule dependency. A previous reminder failure must
    // reach the retry write so the workspace barrier can clear that exact failure.
    let failure = spec.anchor === 'start'
      ? localize('开始时间未保存，请先重新设置开始时间。', 'Save the start time before adding this reminder.')
      : localize('截止时间未保存，请先重新设置截止时间。', 'Save the due time before adding this reminder.')
    const ready = spec.anchor === 'at' ? Promise.resolve() : workspaceRepository.waitForReminderAnchor(card.id, spec.anchor)
    void ready
      .then(async () => {
        if (!currentWorkspace()) return null
        // Committing a new endpoint can add a default while the editor still holds its earlier draft.
        failure = localize('无法读取最新提醒，请重试。', 'Could not read the latest reminders. Try again.')
        const latest = await workspaceRepository.loadCardReminderSettings(card.id)
        if (!currentWorkspace()) return null
        const merged = [...latest.filter((item) => item.anchor !== spec.anchor),
          ...next.filter((item) => item.anchor === spec.anchor)]
        failure = localize('提醒未保存，请重试。', 'Could not save the reminder. Try again.')
        return workspaceRepository.saveCardReminderSettings(card.id, merged)
      })
      .then((saved) => {
        if (!saved || !currentWorkspace() || version !== reminderVersion.current) return
        setReminders(saved)
        setCustom(null)
        if (!saved.length) return
        return window.api.getReminderSystemStatus()
          .then((status) => status.authorization === 'not_determined' ? window.api.requestReminderPermission() : undefined)
          .catch((error) => console.error('检查系统提醒权限失败', error))
      })
      .catch(() => { if (currentWorkspace() && version === reminderVersion.current) setSaveError(failure) })
      .finally(() => { if (version === reminderVersion.current) setRemindersSaving(false) })
  }

  const startReminderAvailable = startEnabled || Boolean(card.generatedByRuleId && card.triggerAt) || Boolean(card.repeatEnabled && card.repeatStart)
  const dueReminderAvailable = dueEnabled || Boolean(card.repeatEnabled && card.repeatDueEnabled)

  function reminderLabel(anchor: CardReminderAnchor, offsetMinutes: number): string {
    if (anchor === 'at') return localize('指定时间', 'Fixed time')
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

  const busy = loadFailed || remindersLoading || remindersSaving
  const atLimit = reminders.length >= MAX_CARD_REMINDER_SPECS
  const fixedDate = isValidYearAndDate(fixed.date) && combineDateAndTime(fixed.date, fixed.time)
  const at = fixedDate ? new Date(fixedDate).toISOString() : undefined
  const minutes = Number(amount) * unit
  const duplicate = reminders.some((item) => item.anchor === custom && item.offsetMinutes === minutes)
  const fixedSpec = reminders.find((item) => item.anchor === 'at')
  const validCustom = custom === 'at' ? Boolean(at && Date.parse(at) > Date.now() && (!atLimit || fixedSpec))
    : !duplicate && !atLimit && /^\d+$/.test(amount) && minutes > 0 && isCardReminderOffset(minutes)
  function preview(spec: CardReminderSpec): string {
    if (spec.anchor === 'at' && spec.at) return formatScheduleDateTime(spec.at)
    if (card.repeatEnabled) return ''
    const anchor = spec.anchor === 'start'
      ? startEnabled ? combineDateAndTime(draftStartDate, draftStartTime) : card.generatedByRuleId ? card.triggerAt : null
      : dueEnabled ? combineDateAndTime(draftDueDate, draftDueTime) : null
    const trigger = calculateReminderTriggerAt(anchor, spec.offsetMinutes)
    if (!trigger) return localize('未设置对应时间', 'Time not set')
    return formatScheduleDateTime(trigger) + (Date.parse(trigger) <= Date.now() ? localize(' · 已过', ' · Past') : '')
  }

  return <section ref={sectionRef}
    className={`card-management-section card-time-section${className ? ` ${className}` : ''}`}
    aria-label={localize('卡片时间', 'Card time')}
    onBlurCapture={handleSectionBlur}
    onKeyDown={(event) => event.stopPropagation()}>
    {!remindersOnly && <>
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
    </>}
    <div className="card-reminder-settings" aria-label={localize('提醒', 'Reminders')}>
      <strong>{localize('提醒', 'Reminders')}</strong>
      {loadFailed && <div className="card-reminder-group" role="alert">
        <small className="card-time-error">{localize('未能加载提醒，请重试。', 'Could not load reminders. Try again.')}</small>
        <button type="button" onClick={() => setReload((value) => value + 1)}>{localize('重试', 'Retry')}</button>
      </div>}
      {saveError && <small className="field-hint card-time-error" role="alert">{saveError}</small>}
      {reminders.length > 0 && !remindersSaving && <ReminderNotice />}
      {card.repeatEnabled && <small className="field-hint">{localize('适用于已有和新生成的任务，单独设置过提醒的任务除外。', 'Applies to existing and future occurrences unless customized individually.')}</small>}
      {card.generatedByRuleId && <small className="field-hint">{localize('修改或清空提醒只影响本次任务。', 'Changing or clearing reminders affects only this occurrence.')}</small>}
      {reminderGroups.map(({ anchor, disabled }) => <div key={anchor} className="card-reminder-group">
        {CARD_REMINDER_OFFSET_MINUTES.map((offsetMinutes) => {
          const spec: CardReminderSpec = { anchor, offsetMinutes }
          const selected = reminders.some((item) => item.anchor === anchor && item.offsetMinutes === offsetMinutes)
          return <button type="button" key={`${anchor}:${offsetMinutes}`} className={selected ? 'selected' : ''}
            disabled={busy || (!selected && (disabled || atLimit))} aria-pressed={selected} onClick={() => toggleReminder(spec)}>
            {reminderLabel(anchor, offsetMinutes)}
          </button>
        })}
      </div>)}
      {reminders.length > 0 && <div className="reminder-summary">
        {reminders.map((spec) => <div key={`${spec.anchor}:${spec.offsetMinutes}`}>
          <span>{reminderLabel(spec.anchor, spec.offsetMinutes)}<small>{preview(spec)}</small></span>
          <button type="button" disabled={busy} aria-label={localize('移除提醒', 'Remove reminder') + ' ' + reminderLabel(spec.anchor, spec.offsetMinutes)}
            onClick={() => toggleReminder(spec)}>×</button>
        </div>)}
      </div>}
      <div className="card-reminder-group">
        {reminderGroups.map(({ anchor, disabled }) => <button type="button" key={anchor} disabled={disabled || busy || atLimit}
          aria-pressed={custom === anchor} onClick={() => setCustom(custom === anchor ? null : anchor)}>
          {anchor === 'start' ? localize('自定义开始提醒', 'Custom start') : localize('自定义截止提醒', 'Custom due')}
        </button>)}
        {!card.repeatEnabled && <button type="button" disabled={busy || (atLimit && !fixedSpec)} aria-pressed={custom === 'at'}
          onClick={() => {
            if (fixedSpec?.at) setFixed(splitDateTimeInputValue(fixedSpec.at, defaultStartTime))
            setCustom(custom === 'at' ? null : 'at')
          }}>{localize('指定时间', 'Fixed time')}</button>}
      </div>
      {atLimit && <small className="field-hint">{localize('每张卡片最多 12 条提醒。', 'Up to 12 reminders per card.')}</small>}
      {custom && <div className="card-reminder-group reminder-custom">
        {custom === 'at' ? <div className="card-date-time-inputs">
          <ThemedDateTimePicker type="date" ariaLabel={localize('提醒日期', 'Reminder date')} value={fixed.date}
            onChange={(date) => setFixed((value) => ({ ...value, date }))} />
          <ThemedDateTimePicker type="time" ariaLabel={localize('提醒时刻', 'Reminder time')} value={fixed.time}
            onChange={(time) => setFixed((value) => ({ ...value, time }))} />
        </div> : <>
          <span>{localize('提前', 'Before')}</span>
          <input type="number" min={1} max={525600 / unit} aria-label={localize('提前数值', 'Amount')} value={amount}
            onChange={(event) => setAmount(event.target.value)} />
          <select aria-label={localize('提前单位', 'Unit')} value={unit} onChange={(event) => setUnit(Number(event.target.value))}>
            <option value={1}>{localize('分钟', 'Minutes')}</option>
            <option value={60}>{localize('小时', 'Hours')}</option>
            <option value={1440}>{localize('天', 'Days')}</option>
          </select>
        </>}
        <small>{validCustom ? preview(custom === 'at' ? { anchor: custom, at, offsetMinutes: 0 } : { anchor: custom, offsetMinutes: minutes })
          : custom === 'at' ? localize('请选择未来的时间。', 'Choose a future time.')
            : duplicate ? localize('已设置该提醒。', 'Already set.') : localize('请输入正整数，最多提前 365 天。', 'Enter a whole number up to 365 days ahead.')}</small>
        <button type="button" disabled={busy || !validCustom || reminderGroups.some((group) => group.anchor === custom && group.disabled)}
          onClick={() => toggleReminder(custom === 'at' ? { anchor: custom, at, offsetMinutes: 0 } : { anchor: custom, offsetMinutes: minutes }, true)}>
          {custom === 'at' && fixedSpec ? localize('更新提醒', 'Update reminder') : localize('添加提醒', 'Add reminder')}
        </button>
      </div>}
    </div>
  </section>
})

export default CardTimeFields
