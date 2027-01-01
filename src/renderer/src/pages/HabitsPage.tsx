import { useFloatingMenu } from '../hooks/useContextMenuPosition'
import { subscribeEntities } from '../platform/entitySubscriptions'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DownOutlined, PlusOutlined } from '../components/icons/Glyph'
import { createPortal } from 'react-dom'
import type { HabitCheckin, HabitInput, HabitKind, HabitPage, HabitStatisticsRange, HabitWithStats, Project } from '../../../shared/types'
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'
import { TagProjectFilter } from '../features/boards/BoardComponents'
import { MoreIcon } from '../components/icons/AppIcons'
import { showAppConfirm } from '../components/feedback/AppDialogPopover'
import { HabitDayPicker } from '../features/habits/HabitDayPicker'
import { HabitDay } from '../features/habits/HabitDay'
import { readHabitPreferences, writeHabitPreferences, type HabitPreferences, type HabitFilter } from '../platform/habitPreferences'

function formatHabitStatistic(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 1e12 || (value !== 0 && Math.abs(value) < 0.01)) return Number(value.toPrecision(6)).toExponential()
  return String(Number(value.toFixed(2)))
}

const addDays = (date: Date, offset: number) => {
  const result = new Date(date)
  result.setDate(result.getDate() + offset)
  return result
}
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
  const [open, setOpen] = useState(false)
  const menuRef = useFloatingMenu<HTMLElement>(open ? triggerRef : null, 'end', 'below')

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
    {open && createPortal(<section ref={menuRef} className="card-management-popover habit-management-popover app-floating-menu"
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
  const [open, setOpen] = useState(false)
  const menuRef = useFloatingMenu<HTMLDivElement>(open ? triggerRef : null, 'start', 'below')
  const [width, setWidth] = useState(142)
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
    const closeOnViewportChange = (event: Event): void => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', closeOnEscape, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', closeOnEscape, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [open])

  const toggleOpen = (): void => {
    if (open) { setOpen(false); return }
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setWidth(Math.max(142, rect.width))
    setOpen(true)
  }

  return <span className="habit-statistics-range-menu">
    <button ref={triggerRef} type="button" className={`habit-statistics-range-trigger${open ? ' open' : ''}`}
      aria-haspopup="menu" aria-expanded={open} aria-label={localize('统计时间范围', 'Statistics range')} onClick={toggleOpen}>
      <span>{selectedLabel}</span><DownOutlined aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={menuRef} className="habit-statistics-range-popover app-floating-menu app-floating-menu-portal"
      style={{ width }} role="menu" aria-label={localize('统计时间范围', 'Statistics range')}
      onPointerDown={(event) => event.stopPropagation()}>
      {options.map((option) => <button type="button" role="menuitemradio" aria-checked={option.value === value}
        className={option.value === value ? 'selected' : ''} key={option.value} onClick={() => { onChange(option.value); setOpen(false) }}>
        {option.label}
      </button>)}
    </div>, document.body)}
  </span>
}

export default function HabitsPage({ allowFutureHabitCheckins, onFutureHabitCheckinsChange, recordAction, projects, projectFilter, focused, onProjectIdsChange, habitView, onHabitViewChange, habitStatisticsRange, onHabitStatisticsRangeChange }: {
  projects: Project[]
  projectFilter: import('../domain/projectFilter').ProjectFilterScope
  focused: boolean
  onProjectIdsChange: (value: Set<string>) => void
  allowFutureHabitCheckins: boolean
  onFutureHabitCheckinsChange: (enabled: boolean) => void
  habitView: 'week' | 'month'
  onHabitViewChange: (value: 'week' | 'month') => void
  recordAction: import('../hooks/useUndoRedo').UseUndoRedoResult['recordAction']
  habitStatisticsRange: HabitStatisticsRange
  onHabitStatisticsRangeChange: (value: HabitStatisticsRange) => void
}): React.JSX.Element {
  const [anchor, setAnchor] = useState(() => habitView === 'week' ? startOfWeek(new Date()) : new Date())
  const [today, setToday] = useState(() => keyOf(new Date()))
  const [preferences, setPreferences] = useState<HabitPreferences>({ key: '', order: [], filter: 'open' })
  const [loadedRange, setLoadedRange] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [notice, setNotice] = useState('')
  const [futureTap, setFutureTap] = useState(0)
  useEffect(() => {
    if (!futureTap) return
    const timeout = window.setTimeout(() => setFutureTap(0), 2300)
    return () => window.clearTimeout(timeout)
  }, [futureTap])
  const [saving, setSaving] = useState(false)
  const version = useRef(0)
  const dragging = useRef('')
  const [resetInput, setResetInput] = useState<Record<string, number>>({})
  useEffect(() => {
    let active = true
    void readHabitPreferences().then(prefs => { if (active) setPreferences(prefs) }).catch(() => {
      if (active) setNotice(localize('未能读取显示偏好', 'Could not load display preferences'))
    })
    const refresh = () => setToday(keyOf(new Date()))
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [])
  const changePreferences = (patch: Partial<Pick<HabitPreferences, 'order' | 'filter'>>) => {
    const next = { ...preferences, ...patch }
    setPreferences(next)
    try { writeHabitPreferences(next) } catch { setNotice(localize('未能保存显示偏好', 'Could not save display preferences')) }
  }
  const [page, setPage] = useState<HabitPage>({ habits: [], checkins: [] })
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [draft, setDraft] = useState<HabitInput>(defaultInput)
  const [saveError, setSaveError] = useState('')
  const [savingCheckins, setSavingCheckins] = useState<Set<string>>(() => new Set())
  const pageRequestGenerationRef = useRef(0)
  const days = useMemo(() => habitView === 'week'
    ? ALL_DAYS.map((offset) => addDays(anchor, offset))
    : Array.from({ length: new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate() }, (_, index) =>
      new Date(anchor.getFullYear(), anchor.getMonth(), index + 1)), [anchor, habitView])
  const monthLeadingDays = habitView === 'month' ? days[0].getDay() : 0
  const start = keyOf(days[0])
  const end = keyOf(days[days.length - 1])
  const statisticsEnd = end < today ? end : today
  const { selectedIds: selectedProjectIds, queryIds } = projectFilter
  const allProjectsSelected = !focused && projects.length > 0 && selectedProjectIds.size === projects.length
  const queryProjectIds = useMemo(() => allProjectsSelected ? [] : [...queryIds].sort(), [allProjectsSelected, queryIds])
  const rangeKey = JSON.stringify([start, end, queryProjectIds])
  const reload = useCallback(() => {
    const generation = ++pageRequestGenerationRef.current
    setLoading(true)
    setLoadFailed(false)
    void workspaceRepository.loadHabitPage(start, end, queryProjectIds, habitStatisticsRange, statisticsEnd).then((latest) => {
      if (generation === pageRequestGenerationRef.current) {
        setPage(latest)
        setLoadedRange(rangeKey)
      }
    }).catch(() => {
      if (generation === pageRequestGenerationRef.current) setLoadFailed(true)
    }).finally(() => { if (generation === pageRequestGenerationRef.current) setLoading(false) })
  }, [end, habitStatisticsRange, queryProjectIds, start, statisticsEnd, rangeKey])
  useEffect(() => {
    reload()
    const pending = new Set<string>()
    let timer: number | undefined
    let running = false
    let active = true
    const flush = async () => {
      if (!active || running || !pending.size) return
      if (pending.size > 1) {
        pending.clear()
        reload()
        return
      }
      const [id] = pending
      pending.clear()
      const generation = pageRequestGenerationRef.current
      running = true
      try {
        const latest = await workspaceRepository.loadHabitPage(start, end, queryProjectIds, habitStatisticsRange, statisticsEnd, id)
        if (!active || generation !== pageRequestGenerationRef.current || pending.has(id)) return
        const updated = latest.habits.find(h => h.id === id)
        if (!updated) { reload(); return }
        setPage(previous => ({
          habits: previous.habits.map(h => h.id === id ? updated : h),
          checkins: [...previous.checkins.filter(c => c.habitId !== id), ...latest.checkins.filter(c => c.habitId === id)]
        }))
      } catch {
        if (active && generation === pageRequestGenerationRef.current) setLoadFailed(true)
      } finally {
        running = false
        if (active && pending.size) timer = window.setTimeout(flush, 100)
      }
    }
    const unsubscribe = subscribeEntities(['habit', 'habit_checkin'], changes => {
      window.clearTimeout(timer)
      if (changes.some(change => change.entityType === 'habit')) {
        pending.clear()
        reload()
        return
      }
      for (const change of changes) {
        if (change.entityType === 'habit_checkin') pending.add(change.entityId.replace(/:\d{4}-\d{2}-\d{2}$/, ''))
      }
      timer = window.setTimeout(flush, 100)
    })
    return () => { active = false; unsubscribe(); window.clearTimeout(timer); pageRequestGenerationRef.current++ }
  }, [reload, start, end, queryProjectIds, habitStatisticsRange, statisticsEnd])
  const checkins = useMemo(() => new Map(page.checkins.map((item) => [`${item.habitId}:${item.date}`, item])), [page.checkins])
  const visibleHabits = useMemo(() => {
    const ranks = new Map(preferences.order.map((id, index) => [id, index]))
    return page.habits.filter(h => {
      if (queryIds.size && !allProjectsSelected && (!h.projectId || !queryIds.has(h.projectId))) return false
      const status = h.startDate > today ? 'upcoming' : h.endDate && h.endDate < today ? 'ended' : 'active'
      return preferences.filter === 'all' || (preferences.filter === 'open' ? status !== 'ended' : status === preferences.filter)
    }).sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity))
  }, [allProjectsSelected, page.habits, queryIds, preferences, today])
  const reorder = (target: string) => {
    const ids = visibleHabits.map(h => h.id)
    const from = ids.indexOf(dragging.current)
    const to = ids.indexOf(target)
    if (from < 0 || to < 0 || from === to) return
    ids.splice(to, 0, ...ids.splice(from, 1))
    const visible = new Set(ids)
    const order = [...new Set([...preferences.order, ...ids])]
    let index = 0
    changePreferences({ order: order.map(id => visible.has(id) ? ids[index++] : id) })
  }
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
    if (days.some(date => scheduled(habit, date) || checkins.get(`${habit.id}:${keyOf(date)}`)?.value)) return null
    if (habit.startDate > end) return formatLocalized('尚未开始 · {date} 起打卡', 'Starts on {date}', { date: habit.startDate })
    if (habit.endDate && habit.endDate < start) return formatLocalized('已于 {date} 结束', 'Ended on {date}', { date: habit.endDate })

    const message = habitView === 'week'
      ? localize('本周无需打卡', 'No check-ins scheduled this week')
      : localize('本月无需打卡', 'No check-ins scheduled this month')
    if (!habit.monthDays.length || habit.monthDays.length > 8) return message
    const dates = habit.monthDays.join(localize('、', ', '))
    return message + formatLocalized(' · 每月 {dates} 日打卡', ' · Monthly on days {dates}', { dates })
  }
  const beginEdit = (habit?: HabitWithStats): void => {
    version.current = habit?.recordVersion ?? 0
    setEditing(habit?.id || 'new')
    setSaveError('')
    const defaultProjectId = !allProjectsSelected && selectedProjectIds.size ? [...selectedProjectIds].sort()[0] : null
    setDraft(habit ? { title: habit.title, kind: habit.kind, targetValue: habit.targetValue, unit: habit.unit,
      color: habit.color, weekdays: habit.weekdays, monthDays: habit.monthDays, startDate: habit.startDate, endDate: habit.endDate, projectId: habit.projectId } : defaultInput(defaultProjectId))
  }
  const invalidCount = draft.kind === 'count' && (!Number.isInteger(draft.targetValue) || draft.targetValue < 1)
  const countError = invalidCount ? localize('计数目标必须为正整数', 'Enter a positive whole number for the count target.') : ''
  const save = (): void => {
    if (invalidCount) return
    if (saving || !draft.startDate || (draft.endDate && draft.endDate < draft.startDate) || !draft.title.trim() || (!draft.weekdays.length && !draft.monthDays.length) || draft.kind === 'duration' && !draft.unit.trim()) return
    setSaveError('')
    if (editing !== 'new' && page.habits.find(h => h.id === editing)?.recordVersion !== version.current) {
      setSaveError(localize('习惯已变更，请重新打开编辑', 'This habit changed. Reopen it to edit.'))
      return
    }
    setSaving(true)
    const operation = editing === 'new' ? workspaceRepository.createHabit(draft) : workspaceRepository.updateHabit(editing as string, draft, version.current)
    void operation.then(() => { setEditing(null) }).catch((error: unknown) => {
      if (/3 个活跃习惯|3 active habits/.test(String(error))) {
        setSaveError(localize('免费版每个工作空间最多支持 3 个活跃习惯。可先归档一个习惯。', 'The free edition supports 3 active habits per workspace. Archive a habit to make room.'))
        return
      }
      setSaveError(localize('保存失败，请重试。若其他设备已修改，请重新打开编辑。', 'Could not save. Retry or reopen if the habit changed elsewhere.'))
      reload()
    }).finally(() => setSaving(false))
  }
  const saveCheckin = async (habitId: string, date: string, value: number): Promise<void> => {
    const active = captureWorkspaceGuard()
    const prior = checkins.get(`${habitId}:${date}`)
    const before = prior?.value ?? 0
    const note = prior?.note ?? ''
    const target = prior?.targetAtCheckin ?? page.habits.find(item => item.id === habitId)?.targetValue
    if (target == null) return
    const saved = await workspaceRepository.setHabitCheckin(habitId, date, value, note, { value: before, note, target })
    if (!active()) return
    setPage(page => ({ ...page, checkins: withCheckin(page.checkins, saved, habitId, date) }))
    if (before === saved.value) return
    const after = saved.value
    recordAction(after ? localize('习惯打卡', 'Record habit') : localize('取消打卡', 'Clear check-in'), { kind: 'habit', habitId, date, before, after, note, target }, [page.habits.find(item => item.id === habitId)?.title, date, before + ' → ' + after].filter(Boolean).join(' · '))
  }
  const submitCheckin = (habit: HabitWithStats, date: Date, value: number): void => {
    const key = keyOf(date)
    const writeKey = `${habit.id}:${key}`
    if (!scheduled(habit, date) || (!allowFutureHabitCheckins && key > today) || savingCheckins.has(writeKey) || (checkins.get(writeKey)?.value ?? 0) === value) return
    setNotice('')
    setSavingCheckins(current => new Set(current).add(writeKey))
    void saveCheckin(habit.id, key, value).catch(() => {
      setResetInput(old => ({ ...old, [writeKey]: (old[writeKey] ?? 0) + 1 }))
      setNotice(formatLocalized('「{title}」{date} 打卡未保存，请重试', 'Could not save {title} for {date}. Try again.', { title: habit.title, date: key }))
    }).finally(() => setSavingCheckins(current => {
      const next = new Set(current)
      next.delete(writeKey)
      return next
    }))
  }
  const weekdayNames = [localize('日', 'Sun'), localize('一', 'Mon'), localize('二', 'Tue'), localize('三', 'Wed'), localize('四', 'Thu'), localize('五', 'Fri'), localize('六', 'Sat')]
  const scheduleLabel = (habit: HabitWithStats) => {
    const separator = localize('、', ', ')
    if (habit.monthDays.length) return formatLocalized('每月 {days} 日', 'Monthly on {days}', { days: habit.monthDays.join(separator) })
    if (habit.weekdays.length === 7) return localize('每天', 'Daily')
    return formatLocalized('每周{days}', 'Weekly on {days}', { days: habit.weekdays.map(day => weekdayNames[day]).join(separator) })
  }
  const measurementUnitLabel = (unit: string): string => unit === 'hour' ? localize('小时', 'hours') : unit === 'minute' ? localize('分钟', 'minutes') : unit
  const changeView = (value: 'week' | 'month'): void => {
    if (value === habitView) return
    onHabitViewChange(value)
    const current = new Date()
    setAnchor(value === 'week' ? startOfWeek(current) : new Date(current.getFullYear(), current.getMonth(), 1))
  }
  const changeRange = (offset: -1 | 1): void => setAnchor((current) => {
    if (habitView === 'week') return addDays(current, offset * 7)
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
      <div className="habit-toolbar-left"><button className="habit-add-button" disabled={saving} onClick={() => beginEdit()}><PlusOutlined />{localize('添加习惯', 'Add habit')}</button>
        <select aria-label={localize('习惯状态', 'Habit status')} value={preferences.filter} onChange={event => changePreferences({ filter: event.target.value as HabitFilter })}>
          <option value="open">{localize('未结束', 'Not ended')}</option>
          <option value="active">{localize('进行中', 'Active')}</option>
          <option value="upcoming">{localize('尚未开始', 'Upcoming')}</option>
          <option value="ended">{localize('已结束', 'Ended')}</option>
          <option value="all">{localize('全部', 'All')}</option>
        </select>
        <label className="habit-future-setting">
          <input type="checkbox" checked={allowFutureHabitCheckins} onChange={event => {
            setFutureTap(0)
            onFutureHabitCheckinsChange(event.target.checked)
          }} />
          {localize('允许未来打卡', 'Allow future check-ins')}
        </label>
      </div>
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
      {editing && <section className="habit-editor themed-card-surface" inert={saving} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') { event.stopPropagation(); setEditing(null) }
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); save() }
      }}>
        <input autoFocus value={draft.title} maxLength={100} placeholder={localize('习惯名称', 'Habit name')} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
        <select value={draft.kind} onChange={(event) => { const kind = event.target.value as HabitKind; setDraft({ ...draft, kind, targetValue: kind === 'boolean' ? 1 : draft.targetValue, unit: kind === 'count' ? '次' : kind === 'boolean' ? '' : draft.kind === 'duration' ? draft.unit : '' }) }}>
          <option value="boolean">{localize('每日一次', 'Once daily')}</option><option value="count">{localize('每日计数', 'Daily count')}</option><option value="duration">{localize('每日计量', 'Daily measurement')}</option>
        </select>
        {draft.kind !== 'boolean' && <><input type="number" aria-invalid={invalidCount} min="1" step={draft.kind === 'count' ? '1' : '0.1'} value={draft.targetValue} onChange={(event) => setDraft({ ...draft, targetValue: Math.max(1, Number(event.target.value) || 1) })} />
          {draft.kind === 'duration' && <input value={draft.unit} maxLength={20} placeholder={localize('计量单位', 'Measurement unit')} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} />}</>}
        <select value={draft.projectId || ''} onChange={(event) => setDraft({ ...draft, projectId: event.target.value || null })}><option value="">{localize('不关联项目', 'No project')}</option>{projects.map((project) => <option value={project.id} key={project.id}>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</option>)}</select>
        <label className="habit-date-field"><span>{localize('开始', 'Start')}</span><input type="date" value={draft.startDate} onChange={(event) => setDraft({ ...draft, startDate: event.target.value })} /></label>
        <label className="habit-date-field"><span>{localize('结束', 'End')}</span><input type="date" min={draft.startDate} value={draft.endDate || ''} onChange={(event) => setDraft({ ...draft, endDate: event.target.value || null })} /></label>
        <HabitDayPicker weekdays={weekdayNames} selected={draft.weekdays}
          onChange={weekdays => setDraft(current => ({ ...current, weekdays, monthDays: [] }))} />
        <HabitDayPicker selected={draft.monthDays}
          onChange={monthDays => setDraft(current => ({ ...current, weekdays: [], monthDays }))} />
        <div className="habit-editor-actions">{(countError || saveError) && <span className="habit-save-error" role="alert">{countError || saveError}</span>}<button onClick={() => setEditing(null)}>{localize('取消', 'Cancel')}</button><button disabled={saving || invalidCount || !draft.startDate || !draft.title.trim() || (!draft.weekdays.length && !draft.monthDays.length) || draft.kind === 'duration' && !draft.unit.trim() || Boolean(draft.endDate && draft.endDate < draft.startDate)} onClick={save}>{localize('保存', 'Save')}</button></div>
      </section>}
      <section className={`habit-grid ${habitView} themed-board-surface`}
        onPointerDownCapture={event => {
          // Disabled check-in controls still receive pointer events, but never click events.
          if (event.button !== 0 || !(event.target instanceof Element)) return
          if (event.target.closest('.habit-checkin.future, .habit-month-day-cell:has(.habit-checkin.future)')) {
            setFutureTap(value => value + 1)
          }
        }} style={{ '--habit-days': days.length } as React.CSSProperties}>
        <header><span>{localize('习惯', 'Habit')}</span><div className="habit-date-grid">{habitView === 'month'
          ? ALL_DAYS.map((day) => <span className="habit-weekday-heading" key={day}>{weekdayNames[day]}</span>)
          : days.map((date) => <time className={keyOf(date) === today ? 'today' : ''} key={keyOf(date)}><b>{weekdayNames[date.getDay()]}</b><small>{date.getMonth() + 1}/{date.getDate()}</small></time>)}</div><span className="habit-statistics-heading">
            <HabitStatisticsRangeMenu value={habitStatisticsRange} onChange={onHabitStatisticsRangeChange} />
          </span></header>
        {loadedRange === rangeKey && visibleHabits.map((habit) => <div className="habit-row" key={habit.id}
          onDragOver={event => { if (dragging.current) event.preventDefault() }}
          onDrop={event => { if (dragging.current) { event.preventDefault(); reorder(habit.id) } }}>
          <div className="habit-name"><i /><div draggable onDragStart={event => {
            dragging.current = habit.id
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('application/x-habit-id', habit.id)
          }} onDragEnd={() => { dragging.current = '' }}><strong>{habit.title}</strong><small>{scheduleLabel(habit)}{habit.kind !== 'boolean' ? ` · ${habit.targetValue}${habit.kind === 'count' ? localize('次', ' times') : measurementUnitLabel(habit.unit)}` : ''}</small></div>
            <HabitManagementMenu habit={habit} onEdit={() => { if (!saving) beginEdit(habit) }}
              onArchive={() => void workspaceRepository.archiveHabit(habit.id).catch(() => setNotice(localize('归档失败，请重试', 'Could not archive. Try again.')))}
              onDelete={() => void workspaceRepository.deleteHabit(habit.id).catch(() => setNotice(localize('删除失败，请重试', 'Could not delete. Try again.')))} /></div>
          <div className="habit-date-grid">
            {renderScheduleHint(habit)}
            {habitView === 'month' && Array.from({ length: monthLeadingDays }, (_, index) => <span className="habit-month-placeholder" key={`leading-${index}`} />)}
            {days.map(date => {
              const key = keyOf(date)
              const id = `${habit.id}:${key}`
              const checkin = checkins.get(id)
              return <HabitDay key={`${id}:${checkin?.value ?? ''}:${resetInput[id] ?? 0}`} date={key} today={today}
                habit={habit} allowFuture={allowFutureHabitCheckins} scheduled={scheduled(habit, date)} month={habitView === 'month'} checkin={checkin}
                saving={loadedRange !== rangeKey || loadFailed || savingCheckins.has(id)} onSave={value => submitCheckin(habit, date, value)} />
            })}
          </div>
          <div className="habit-stats">
            <span className="habit-stats-days">{formatLocalized('完成 {done}/{planned} 天', '{done}/{planned} days', { done: habit.statisticsCompletedDays, planned: habit.statisticsPlannedDays })}</span>
            <b className="habit-stats-rate">{habit.statisticsPlannedDays ? Math.round(habit.statisticsCompletionRate * 100) + '%' : '—'}</b>
            <div className="habit-stats-progress" role="progressbar" aria-label={localize('习惯完成率', 'Habit completion rate')}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(habit.statisticsCompletionRate * 100)}>
              <i style={{ width: `${Math.max(0, Math.min(100, habit.statisticsCompletionRate * 100))}%` }} />
            </div>
            {habit.kind === 'count' && <div className="habit-stats-details"><span><small>{localize('总计', 'Total')}</small><b>{formatHabitStatistic(habit.statisticsTotalValue)}<em>{localize('次', 'times')}</em></b></span><span><small>{localize('日均', 'Daily')}</small><b>{formatHabitStatistic(habit.statisticsAverageValue)}<em>{localize('次', 'times')}</em></b></span></div>}
            {habit.kind === 'duration' && <div className="habit-stats-details"><span><small>{localize('总计量', 'Total')}</small><b>{formatHabitStatistic(habit.statisticsTotalValue)}<em>{measurementUnitLabel(habit.unit)}</em></b></span><span><small>{localize('日均', 'Daily')}</small><b>{formatHabitStatistic(habit.statisticsAverageValue)}<em>{measurementUnitLabel(habit.unit)}</em></b></span></div>}
          </div>
        </div>)}
        {loadFailed && <div className="habit-empty" role="alert">{localize('无法加载习惯', 'Could not load habits')}<button onClick={reload}>{localize('重试', 'Retry')}</button></div>}
        {!loading && !loadFailed && !visibleHabits.length && <div className="habit-empty"><strong>{page.habits.length ? localize('没有符合筛选条件的习惯', 'No habits match this filter') : localize('还没有习惯', 'No habits yet')}</strong><span>{page.habits.length ? localize('请调整习惯状态或项目筛选', 'Adjust the status or project filter') : localize('添加一个习惯，然后从今天开始打卡', 'Add a habit and start checking in today')}</span></div>}
        {loading && (loadedRange !== rangeKey || !page.habits.length) && <div className="habit-empty">{localize('正在加载…', 'Loading…')}</div>}
      </section>
      {futureTap > 0 && !notice && <div className="habit-notice habit-future-notice" role="status">
        {localize('还没到这一天，暂时不能打卡', 'You can’t check in for a future date.')}
      </div>}
      {notice && <div className="habit-notice" role="alert">{notice}<button onClick={() => setNotice('')}>{localize('关闭', 'Dismiss')}</button></div>}
    </div>
  </>
}
