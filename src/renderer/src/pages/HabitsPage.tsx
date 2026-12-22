import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CheckOutlined, DownOutlined, PlusOutlined } from '../components/icons/Glyph'
import { createPortal } from 'react-dom'
import type { HabitCheckin, HabitInput, HabitKind, HabitPage, HabitStatisticsRange, HabitWithStats, Project } from '../../../shared/types'
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import { TagProjectFilter } from '../features/boards/BoardComponents'
import { MoreIcon } from '../components/icons/AppIcons'
import { showAppConfirm } from '../components/feedback/AppDialogPopover'

const DAY_MS = 86_400_000
const keyOf = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const startOfWeek = (date: Date): Date => { const result = new Date(date); result.setHours(0, 0, 0, 0); result.setDate(result.getDate() - result.getDay()); return result }
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

function withCheckin(checkins: HabitCheckin[], next: HabitCheckin | null, habitId: string, date: string): HabitCheckin[] {
  const remaining = checkins.filter((item) => item.habitId !== habitId || item.date !== date)
  return next ? [...remaining, next] : remaining
}

function defaultInput(projectId: string | null = null): HabitInput {
  return { title: '', kind: 'boolean', targetValue: 1, unit: '', color: '#4f9688', weekdays: ALL_DAYS, monthDays: [], startDate: keyOf(new Date()), projectId }
}

function HabitManagementMenu({ habit, onEdit, onArchive, onDelete }: {
  habit: HabitWithStats
  onEdit: () => void
  onArchive: () => void
  onDelete: () => void
}): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return
    const trigger = triggerRef.current.getBoundingClientRect()
    const menu = menuRef.current.getBoundingClientRect()
    setPosition({
      left: Math.max(8, Math.min(window.innerWidth - menu.width - 8, trigger.right - menu.width)),
      top: trigger.bottom + menu.height + 7 <= window.innerHeight - 8
        ? trigger.bottom + 7
        : Math.max(8, trigger.top - menu.height - 7)
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [open])

  return <div className="habit-management-menu">
    <button ref={triggerRef} type="button" className={`icon-button card-edit-button habit-management-trigger${open ? ' active' : ''}`}
      onClick={() => setOpen((value) => !value)} title={localize('习惯管理', 'Habit management')} aria-label={localize('习惯管理', 'Habit management')}>
      <MoreIcon />
    </button>
    {open && createPortal(<section ref={menuRef} className="card-management-popover habit-management-popover app-floating-menu" style={position}
      role="menu" aria-label={localize('习惯管理', 'Habit management')} onPointerDown={(event) => event.stopPropagation()}>
      <button type="button" className="card-management-menu-item" onClick={() => { setOpen(false); onEdit() }}>{localize('编辑习惯', 'Edit habit')}</button>
      <div className="card-management-lifecycle-actions">
        <button type="button" className="card-management-menu-item" onClick={() => { setOpen(false); onArchive() }}>{localize('归档习惯', 'Archive habit')}</button>
        <button type="button" className="card-management-menu-item danger" onClick={async () => {
          const confirmed = await showAppConfirm({
            title: localize('确认删除习惯', 'Confirm deleting habit'),
            message: formatLocalized('确认删除“{name}”？打卡记录会保留，可在数据管理中恢复。', 'Delete “{name}”? Its check-in history will be kept and it can be restored from Data Management.', { name: habit.title }),
            confirmLabel: localize('确认删除', 'Confirm deletion'), danger: true
          })
          setOpen(false)
          if (confirmed) onDelete()
        }}>{localize('删除习惯', 'Delete habit')}</button>
      </div>
    </section>, document.body)}
  </div>
}

function HabitStatisticsRangeMenu({ value, onChange }: {
  value: HabitStatisticsRange
  onChange: (value: HabitStatisticsRange) => void
}): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8, width: 142 })
  const options: Array<{ value: HabitStatisticsRange; label: string }> = [
    { value: 'all', label: localize('历史累计', 'All time') },
    { value: '7d', label: localize('近7天', 'Last 7 days') },
    { value: '30d', label: localize('近30天', 'Last 30 days') },
    { value: '90d', label: localize('近90天', 'Last 90 days') },
    { value: '1y', label: localize('近1年', 'Last year') }
  ]
  const selectedLabel = options.find((option) => option.value === value)?.label || options[0].label

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false) }
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', closeOnEscape, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', closeOnEscape, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  const toggleOpen = (): void => {
    if (open) { setOpen(false); return }
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.max(142, rect.width)
    setPosition({
      left: Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8)),
      top: rect.bottom,
      width
    })
    setOpen(true)
  }

  return <span className="habit-statistics-range-menu">
    <button ref={triggerRef} type="button" className={`habit-statistics-range-trigger${open ? ' open' : ''}`}
      aria-haspopup="menu" aria-expanded={open} aria-label={localize('统计时间范围', 'Statistics range')} onClick={toggleOpen}>
      <span>{selectedLabel}</span><DownOutlined aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={menuRef} className="habit-statistics-range-popover app-floating-menu app-floating-menu-portal"
      style={position} role="menu" aria-label={localize('统计时间范围', 'Statistics range')}
      onPointerDown={(event) => event.stopPropagation()}>
      {options.map((option) => <button type="button" role="menuitemradio" aria-checked={option.value === value}
        className={option.value === value ? 'selected' : ''} key={option.value} onClick={() => { onChange(option.value); setOpen(false) }}>
        {option.label}
      </button>)}
    </div>, document.body)}
  </span>
}

export default function HabitsPage({ projects, projectFilter, focused, onProjectIdsChange, habitView, onHabitViewChange, habitStatisticsRange, onHabitStatisticsRangeChange }: {
  projects: Project[]
  projectFilter: import('../domain/projectFilter').ProjectFilterScope
  focused: boolean
  onProjectIdsChange: (value: Set<string>) => void
  habitView: 'week' | 'month'
  onHabitViewChange: (value: 'week' | 'month') => void
  habitStatisticsRange: HabitStatisticsRange
  onHabitStatisticsRangeChange: (value: HabitStatisticsRange) => void
}): React.JSX.Element {
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()))
  const [page, setPage] = useState<HabitPage>({ habits: [], checkins: [] })
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [draft, setDraft] = useState<HabitInput>(defaultInput)
  const [saveError, setSaveError] = useState('')
  const [savingCheckins, setSavingCheckins] = useState<Set<string>>(() => new Set())
  const pageRequestGenerationRef = useRef(0)
  const days = useMemo(() => habitView === 'week'
    ? ALL_DAYS.map((offset) => new Date(anchor.getTime() + offset * DAY_MS))
    : Array.from({ length: new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate() }, (_, index) =>
      new Date(anchor.getFullYear(), anchor.getMonth(), index + 1)), [anchor, habitView])
  const monthLeadingDays = habitView === 'month' ? days[0].getDay() : 0
  const start = keyOf(days[0])
  const end = keyOf(days[days.length - 1])
  const statisticsEnd = end
  const { selectedIds: selectedProjectIds, queryIds } = projectFilter
  const allProjectsSelected = !focused && projects.length > 0 && selectedProjectIds.size === projects.length
  const queryProjectIds = useMemo(() => allProjectsSelected ? [] : [...queryIds].sort(), [allProjectsSelected, queryIds])
  const reload = useCallback(() => {
    const generation = ++pageRequestGenerationRef.current
    setLoading(true)
    void workspaceRepository.loadHabitPage(start, end, queryProjectIds, habitStatisticsRange, statisticsEnd).then((latest) => {
      if (generation === pageRequestGenerationRef.current) setPage(latest)
    }).finally(() => { if (generation === pageRequestGenerationRef.current) setLoading(false) })
  }, [end, habitStatisticsRange, queryProjectIds, start, statisticsEnd])
  useEffect(reload, [reload])
  useEffect(() => {
    const refreshCommittedHabits = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../../shared/types').RemoteEntityChange[]>).detail || []
      if (changes.some((change) => change.entityType === 'habit' || change.entityType === 'habit_checkin')) reload()
    }
    window.addEventListener('yishankanban:entities-changed', refreshCommittedHabits)
    return () => window.removeEventListener('yishankanban:entities-changed', refreshCommittedHabits)
  }, [reload])
  const checkins = useMemo(() => new Map(page.checkins.map((item) => [`${item.habitId}:${item.date}`, item])), [page.checkins])
  const visibleHabits = useMemo(() => queryIds.size && !allProjectsSelected
    ? page.habits.filter((habit) => Boolean(habit.projectId && queryIds.has(habit.projectId)))
    : page.habits, [allProjectsSelected, page.habits, queryIds])
  const scheduled = (habit: HabitWithStats, date: Date): boolean => {
    const key = keyOf(date)
    return key >= habit.startDate && (!habit.endDate || key <= habit.endDate)
      && (habit.monthDays.length ? habit.monthDays.includes(date.getDate()) : habit.weekdays.includes(date.getDay()))
  }
  const renderScheduleHint = (habit: HabitWithStats) => {
    const hint = scheduleHint(habit)
    return hint && <span className="habit-schedule-hint">{hint}</span>
  }
  const scheduleHint = (habit: HabitWithStats): string | null => {
    if (days.some(date => scheduled(habit, date) || checkins.has(`${habit.id}:${keyOf(date)}`))) return null
    if (habit.startDate > end) return formatLocalized('尚未开始 · {date} 起打卡', 'Starts on {date}', { date: habit.startDate })
    if (habit.endDate && habit.endDate < start) return formatLocalized('已于 {date} 结束', 'Ended on {date}', { date: habit.endDate })

    const message = habitView === 'week'
      ? localize('本周无打卡安排', 'No check-ins scheduled this week')
      : localize('本月无打卡安排', 'No check-ins scheduled this month')
    if (!habit.monthDays.length || habit.monthDays.length > 8) return message
    const dates = habit.monthDays.join(localize('、', ', '))
    return message + formatLocalized(' · 每月 {dates} 日打卡', ' · Monthly on days {dates}', { dates })
  }
  const beginEdit = (habit?: HabitWithStats): void => {
    setEditing(habit?.id || 'new')
    setSaveError('')
    const defaultProjectId = !allProjectsSelected && selectedProjectIds.size ? [...selectedProjectIds].sort()[0] : null
    setDraft(habit ? { title: habit.title, kind: habit.kind, targetValue: habit.targetValue, unit: habit.unit,
      color: habit.color, weekdays: habit.weekdays, monthDays: habit.monthDays, startDate: habit.startDate, endDate: habit.endDate, projectId: habit.projectId } : defaultInput(defaultProjectId))
  }
  const save = (): void => {
    if (!draft.title.trim() || (!draft.weekdays.length && !draft.monthDays.length) || draft.kind === 'duration' && !draft.unit.trim()) return
    setSaveError('')
    const operation = editing === 'new' ? workspaceRepository.createHabit(draft) : workspaceRepository.updateHabit(editing as string, draft)
    void operation.then(() => { setEditing(null) }).catch(() => {
      setSaveError(localize('保存失败，请重试', 'Could not save the habit. Please try again.'))
    })
  }
  const toggleCheckin = (habit: HabitWithStats, date: Date): void => {
    const key = keyOf(date)
    if (!scheduled(habit, date)) return
    const writeKey = `${habit.id}:${key}`
    if (savingCheckins.has(writeKey)) return
    const current = checkins.get(`${habit.id}:${key}`)
    const nextValue = current?.completed ? 0 : habit.kind === 'boolean' ? 1 : Math.min(habit.targetValue, (current?.value || 0) + 1)
    setSavingCheckins((value) => new Set(value).add(writeKey))
    void workspaceRepository.setHabitCheckin(habit.id, key, nextValue).then((saved) => {
      setPage((value) => ({ ...value, checkins: withCheckin(value.checkins, saved, habit.id, key) }))
    }).catch((error) => console.error('保存习惯打卡失败', error))
      .finally(() => setSavingCheckins((value) => {
        const next = new Set(value); next.delete(writeKey); return next
      }))
  }
  const setDurationCheckin = (habit: HabitWithStats, date: Date, rawValue: string): void => {
    if (!scheduled(habit, date)) return
    const value = Math.max(0, Number(rawValue) || 0)
    const key = keyOf(date)
    const writeKey = `${habit.id}:${key}`
    if (savingCheckins.has(writeKey)) return
    setSavingCheckins((current) => new Set(current).add(writeKey))
    void workspaceRepository.setHabitCheckin(habit.id, key, value).then((saved) => {
      setPage((pageValue) => ({ ...pageValue, checkins: withCheckin(pageValue.checkins, saved, habit.id, key) }))
    }).catch((error) => console.error('保存习惯打卡失败', error))
      .finally(() => setSavingCheckins((current) => {
        const next = new Set(current); next.delete(writeKey); return next
      }))
  }
  const weekdayNames = [localize('日', 'Sun'), localize('一', 'Mon'), localize('二', 'Tue'), localize('三', 'Wed'), localize('四', 'Thu'), localize('五', 'Fri'), localize('六', 'Sat')]
  const kindLabel = (kind: HabitKind): string => kind === 'boolean' ? localize('每日一次', 'Once daily') : kind === 'count' ? localize('每日计数', 'Daily count') : localize('每日计量', 'Daily measurement')
  const measurementUnitLabel = (unit: string): string => unit === 'hour' ? localize('小时', 'hours') : unit === 'minute' ? localize('分钟', 'minutes') : unit
  const changeView = (value: 'week' | 'month'): void => {
    if (value === habitView) return
    onHabitViewChange(value)
    const current = new Date()
    setAnchor(value === 'week' ? startOfWeek(current) : new Date(current.getFullYear(), current.getMonth(), 1))
  }
  const changeRange = (offset: -1 | 1): void => setAnchor((current) => {
    if (habitView === 'week') return new Date(current.getTime() + offset * 7 * DAY_MS)
    return new Date(current.getFullYear(), current.getMonth() + offset, 1)
  })
  const returnToCurrentRange = (): void => {
    const current = new Date()
    setAnchor(habitView === 'week' ? startOfWeek(current) : new Date(current.getFullYear(), current.getMonth(), 1))
  }
  const rangeLabel = habitView === 'week'
    ? formatLocalized('{start}—{end}', '{start}–{end}', { start: `${days[0].getMonth() + 1}/${days[0].getDate()}`, end: `${days[days.length - 1].getMonth() + 1}/${days[days.length - 1].getDate()}` })
    : new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN', { year: 'numeric', month: 'long' }).format(days[0])
  return <>
    <header className="topbar page-top-region"><div className="topbar-title"><h1>{localize('习惯', 'Habits')}</h1></div></header>
    <section className="page-filter-region habit-toolbar">
      <div className="habit-toolbar-left"><button className="habit-add-button" onClick={() => beginEdit()}><PlusOutlined />{localize('添加习惯', 'Add habit')}</button></div>
      <div className="habit-toolbar-right"><nav className="calendar-range-switch" aria-label={localize('习惯范围', 'Habit range')}>
        <button type="button" className={habitView === 'week' ? 'active' : ''} aria-pressed={habitView === 'week'} onClick={() => changeView('week')}>{localize('本周', 'Week')}</button>
        <button type="button" className={habitView === 'month' ? 'active' : ''} aria-pressed={habitView === 'month'} onClick={() => changeView('month')}>{localize('本月', 'Month')}</button>
      </nav><div className="habit-week-navigation"><strong>{rangeLabel}</strong>
        <button onClick={() => changeRange(-1)} aria-label={habitView === 'week' ? localize('上一周', 'Previous week') : localize('上个月', 'Previous month')}>‹</button>
        <button onClick={returnToCurrentRange}>{habitView === 'week' ? localize('本周', 'This week') : localize('本月', 'This month')}</button>
        <button onClick={() => changeRange(1)} aria-label={habitView === 'week' ? localize('下一周', 'Next week') : localize('下个月', 'Next month')}>›</button></div>
        <TagProjectFilter projects={projects} selectedIds={selectedProjectIds} onChange={onProjectIdsChange} /></div>
    </section>
    <div className="habit-content page-content-region page-content-padded">
      {editing && <section className="habit-editor themed-card-surface">
        <input autoFocus value={draft.title} maxLength={100} placeholder={localize('习惯名称', 'Habit name')} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
        <select value={draft.kind} onChange={(event) => { const kind = event.target.value as HabitKind; setDraft({ ...draft, kind, targetValue: kind === 'boolean' ? 1 : draft.targetValue, unit: kind === 'count' ? '次' : kind === 'boolean' ? '' : draft.kind === 'duration' ? draft.unit : '' }) }}>
          <option value="boolean">{localize('每日一次', 'Once daily')}</option><option value="count">{localize('每日计数', 'Daily count')}</option><option value="duration">{localize('每日计量', 'Daily measurement')}</option>
        </select>
        {draft.kind !== 'boolean' && <><input type="number" min="1" step={draft.kind === 'count' ? '1' : '0.1'} value={draft.targetValue} onChange={(event) => setDraft({ ...draft, targetValue: Math.max(1, Number(event.target.value) || 1) })} />
          {draft.kind === 'duration' && <input value={draft.unit} maxLength={20} placeholder={localize('计量单位', 'Measurement unit')} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} />}</>}
        <select value={draft.projectId || ''} onChange={(event) => setDraft({ ...draft, projectId: event.target.value || null })}><option value="">{localize('不关联项目', 'No project')}</option>{projects.map((project) => <option value={project.id} key={project.id}>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</option>)}</select>
        <label className="habit-date-field"><span>{localize('开始', 'Start')}</span><input type="date" value={draft.startDate} onChange={(event) => setDraft({ ...draft, startDate: event.target.value })} /></label>
        <label className="habit-date-field"><span>{localize('结束', 'End')}</span><input type="date" min={draft.startDate} value={draft.endDate || ''} onChange={(event) => setDraft({ ...draft, endDate: event.target.value || null })} /></label>
        <div className="habit-schedule-picker habit-weekday-picker"><span>{localize('每周', 'Weekly')}</span>{ALL_DAYS.map((day) => <button key={day} className={draft.weekdays.includes(day) ? 'active' : ''} onClick={() => setDraft({ ...draft, monthDays: [], weekdays: draft.weekdays.includes(day) ? draft.weekdays.filter((item) => item !== day) : [...draft.weekdays, day].sort() })}>{weekdayNames[day]}</button>)}</div>
        <div className="habit-schedule-picker habit-monthday-picker"><span>{localize('每月', 'Monthly')}</span>{Array.from({ length: 31 }, (_, index) => index + 1).map((day) => <button key={day} className={draft.monthDays.includes(day) ? 'active' : ''} onClick={() => setDraft({ ...draft, weekdays: [], monthDays: draft.monthDays.includes(day) ? draft.monthDays.filter((item) => item !== day) : [...draft.monthDays, day].sort((a, b) => a - b) })}>{day}</button>)}</div>
        <div className="habit-editor-actions">{saveError && <span className="habit-save-error" role="alert">{saveError}</span>}<button onClick={() => setEditing(null)}>{localize('取消', 'Cancel')}</button><button disabled={!draft.title.trim() || (!draft.weekdays.length && !draft.monthDays.length) || draft.kind === 'duration' && !draft.unit.trim() || Boolean(draft.endDate && draft.endDate < draft.startDate)} onClick={save}>{localize('保存', 'Save')}</button></div>
      </section>}
      <section className={`habit-grid ${habitView} themed-board-surface`} style={{ '--habit-days': days.length } as React.CSSProperties}>
        <header><span>{localize('习惯', 'Habit')}</span><div className="habit-date-grid">{habitView === 'month'
          ? ALL_DAYS.map((day) => <span className="habit-weekday-heading" key={day}>{weekdayNames[day]}</span>)
          : days.map((date) => <time className={keyOf(date) === keyOf(new Date()) ? 'today' : ''} key={keyOf(date)}><b>{weekdayNames[date.getDay()]}</b><small>{date.getMonth() + 1}/{date.getDate()}</small></time>)}</div><span className="habit-statistics-heading">
            <HabitStatisticsRangeMenu value={habitStatisticsRange} onChange={onHabitStatisticsRangeChange} />
          </span></header>
        {visibleHabits.map((habit) => <div className="habit-row" key={habit.id}>
          <div className="habit-name"><i /><div><strong>{habit.title}</strong><small>{kindLabel(habit.kind)}{habit.kind !== 'boolean' ? ` · ${habit.targetValue}${habit.kind === 'count' ? localize('次', ' times') : measurementUnitLabel(habit.unit)}` : ''}</small></div>
            <HabitManagementMenu habit={habit} onEdit={() => beginEdit(habit)}
              onArchive={() => void workspaceRepository.archiveHabit(habit.id)}
              onDelete={() => void workspaceRepository.deleteHabit(habit.id)} /></div>
          <div className="habit-date-grid">
            {renderScheduleHint(habit)}
            {habitView === 'month' && Array.from({ length: monthLeadingDays }, (_, index) => <span className="habit-month-placeholder" key={`leading-${index}`} />)}{days.map((date) => { const key = keyOf(date); const active = scheduled(habit, date); const checkin = checkins.get(`${habit.id}:${key}`); return habit.kind === 'duration'
            ? habitView === 'month'
              ? <div className="habit-month-day-cell" key={`${key}:${checkin?.value ?? ''}`}><span className="habit-day-number">{date.getDate()}</span><input className={`habit-checkin habit-duration-input${checkin?.completed ? ' done' : ''}${active ? '' : ' off'}`} type="number" min="0" step="any" disabled={!active || savingCheckins.has(`${habit.id}:${key}`)} defaultValue={checkin?.value || ''} placeholder={active ? '0' : ''} aria-label={formatLocalized('{title}，{date}计量值', '{title}, measurement on {date}', { title: habit.title, date: key })} onBlur={(event) => setDurationCheckin(habit, date, event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></div>
              : <input key={`${key}:${checkin?.value ?? ''}`} className={`habit-checkin habit-duration-input${checkin?.completed ? ' done' : ''}${active ? '' : ' off'}`} type="number" min="0" step="any" disabled={!active || savingCheckins.has(`${habit.id}:${key}`)} defaultValue={checkin?.value || ''} placeholder={active ? '0' : ''} aria-label={formatLocalized('{title}，{date}计量值', '{title}, measurement on {date}', { title: habit.title, date: key })} onBlur={(event) => setDurationCheckin(habit, date, event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
            : habitView === 'month'
              ? <div className="habit-month-day-cell" key={key}><span className="habit-day-number">{date.getDate()}</span><button className={`habit-checkin${checkin?.completed ? ' done' : ''}${active ? '' : ' off'}`} disabled={!active || savingCheckins.has(`${habit.id}:${key}`)} onClick={() => toggleCheckin(habit, date)}><span className="habit-checkin-visual">{checkin?.completed ? <CheckOutlined /> : checkin?.value ? checkin.value : null}</span></button></div>
              : <button key={key} className={`habit-checkin${checkin?.completed ? ' done' : ''}${active ? '' : ' off'}`} disabled={!active || savingCheckins.has(`${habit.id}:${key}`)} onClick={() => toggleCheckin(habit, date)}><span className="habit-checkin-visual">{checkin?.completed ? <CheckOutlined /> : checkin?.value ? checkin.value : null}</span></button> })}</div>
          <div className="habit-stats">
            <span className="habit-stats-days">{formatLocalized('完成 {done}/{planned} 天', '{done}/{planned} days', { done: habit.statisticsCompletedDays, planned: habit.statisticsPlannedDays })}</span>
            <b className="habit-stats-rate">{Math.round(habit.statisticsCompletionRate * 100)}%</b>
            <div className="habit-stats-progress" role="progressbar" aria-label={localize('习惯完成率', 'Habit completion rate')}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(habit.statisticsCompletionRate * 100)}>
              <i style={{ width: `${Math.max(0, Math.min(100, habit.statisticsCompletionRate * 100))}%` }} />
            </div>
            {habit.kind === 'count' && <div className="habit-stats-details"><span><small>{localize('总计', 'Total')}</small><b>{Number(habit.statisticsTotalValue.toFixed(1))}<em>{localize('次', 'times')}</em></b></span><span><small>{localize('日均', 'Daily')}</small><b>{Number(habit.statisticsAverageValue.toFixed(1))}<em>{localize('次', 'times')}</em></b></span></div>}
            {habit.kind === 'duration' && <div className="habit-stats-details"><span><small>{localize('总计量', 'Total')}</small><b>{Number(habit.statisticsTotalValue.toFixed(1))}<em>{measurementUnitLabel(habit.unit)}</em></b></span><span><small>{localize('日均', 'Daily')}</small><b>{Number(habit.statisticsAverageValue.toFixed(1))}<em>{measurementUnitLabel(habit.unit)}</em></b></span></div>}
          </div>
        </div>)}
        {!loading && !visibleHabits.length && <div className="habit-empty"><strong>{page.habits.length ? localize('没有符合筛选条件的习惯', 'No habits match this filter') : localize('还没有习惯', 'No habits yet')}</strong><span>{page.habits.length ? localize('请选择其他项目或清除项目筛选', 'Choose another project or clear the project filter') : localize('添加一个习惯，然后从今天开始打卡', 'Add a habit and start checking in today')}</span></div>}
        {loading && <div className="habit-empty">{localize('正在加载…', 'Loading…')}</div>}
      </section>
    </div>
  </>
}
