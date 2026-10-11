import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CheckOutlined, PlusOutlined } from '@ant-design/icons'
import { createPortal } from 'react-dom'
import type { HabitInput, HabitKind, HabitPage, HabitWithStats, Project } from '../../../shared/types'
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import { TagProjectFilter } from '../features/boards/BoardComponents'
import { MoreIcon } from '../components/icons/AppIcons'
import { showAppConfirm } from '../components/feedback/AppDialogPopover'

const DAY_MS = 86_400_000
const keyOf = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const startOfWeek = (date: Date): Date => { const result = new Date(date); result.setHours(0, 0, 0, 0); result.setDate(result.getDate() - result.getDay()); return result }
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

function defaultInput(): HabitInput {
  return { title: '', kind: 'boolean', targetValue: 1, unit: '', color: '#4f9688', weekdays: ALL_DAYS, monthDays: [], startDate: keyOf(new Date()), projectId: null }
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
            title: localize('确认删除习惯', 'Confirm habit deletion'),
            message: formatLocalized('确认删除“{name}”？打卡记录会保留，可在数据管理中恢复。', 'Delete “{name}”? Its check-in history will be kept and it can be restored from Data Management.', { name: habit.title }),
            confirmLabel: localize('删除', 'Delete'), danger: true
          })
          setOpen(false)
          if (confirmed) onDelete()
        }}>{localize('删除习惯', 'Delete habit')}</button>
      </div>
    </section>, document.body)}
  </div>
}

export default function HabitsPage({ projects, selectedProjectIds, onProjectIdsChange }: {
  projects: Project[]
  selectedProjectIds: Set<string>
  onProjectIdsChange: (value: Set<string>) => void
}): React.JSX.Element {
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()))
  const [page, setPage] = useState<HabitPage>({ habits: [], checkins: [] })
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [draft, setDraft] = useState<HabitInput>(defaultInput)
  const days = useMemo(() => ALL_DAYS.map((offset) => new Date(anchor.getTime() + offset * DAY_MS)), [anchor])
  const start = keyOf(days[0])
  const end = keyOf(days[6])
  const reload = useCallback(() => {
    setLoading(true)
    void workspaceRepository.loadHabitPage(start, end, [...selectedProjectIds].sort()).then(setPage).finally(() => setLoading(false))
  }, [end, selectedProjectIds, start])
  useEffect(reload, [reload])
  const checkins = useMemo(() => new Map(page.checkins.map((item) => [`${item.habitId}:${item.date}`, item])), [page.checkins])
  const visibleHabits = useMemo(() => selectedProjectIds.size
    ? page.habits.filter((habit) => Boolean(habit.projectId && selectedProjectIds.has(habit.projectId)))
    : page.habits, [page.habits, selectedProjectIds])
  const scheduled = (habit: HabitWithStats, date: Date): boolean => {
    const key = keyOf(date)
    return key >= habit.startDate && (!habit.endDate || key <= habit.endDate)
      && (habit.monthDays.length ? habit.monthDays.includes(date.getDate()) : habit.weekdays.includes(date.getDay()))
  }
  const beginEdit = (habit?: HabitWithStats): void => {
    setEditing(habit?.id || 'new')
    setDraft(habit ? { title: habit.title, kind: habit.kind, targetValue: habit.targetValue, unit: habit.unit,
      color: habit.color, weekdays: habit.weekdays, monthDays: habit.monthDays, startDate: habit.startDate, endDate: habit.endDate, projectId: habit.projectId } : defaultInput())
  }
  const save = (): void => {
    if (!draft.title.trim() || (!draft.weekdays.length && !draft.monthDays.length)) return
    const operation = editing === 'new' ? workspaceRepository.createHabit(draft) : workspaceRepository.updateHabit(editing as string, draft)
    void operation.then(() => { setEditing(null); reload() })
  }
  const toggleCheckin = (habit: HabitWithStats, date: Date): void => {
    const key = keyOf(date)
    if (!scheduled(habit, date)) return
    const current = checkins.get(`${habit.id}:${key}`)
    const nextValue = current?.completed ? 0 : habit.kind === 'boolean' ? 1 : Math.min(habit.targetValue, (current?.value || 0) + 1)
    void workspaceRepository.setHabitCheckin(habit.id, key, nextValue).then(reload)
  }
  const setDurationCheckin = (habit: HabitWithStats, date: Date, rawValue: string): void => {
    if (!scheduled(habit, date)) return
    const value = Math.max(0, Number(rawValue) || 0)
    void workspaceRepository.setHabitCheckin(habit.id, keyOf(date), value).then(reload)
  }
  const weekdayNames = [localize('日', 'Sun'), localize('一', 'Mon'), localize('二', 'Tue'), localize('三', 'Wed'), localize('四', 'Thu'), localize('五', 'Fri'), localize('六', 'Sat')]
  const kindLabel = (kind: HabitKind): string => kind === 'boolean' ? localize('每日一次', 'Once') : kind === 'count' ? localize('计数', 'Count') : localize('时长', 'Duration')
  const durationUnitLabel = (unit: string): string => unit === 'hour' ? localize('小时', 'hours') : localize('分钟', 'minutes')
  return <>
    <header className="topbar page-top-region"><div className="topbar-title"><h1>{localize('习惯', 'Habits')}</h1></div></header>
    <section className="page-filter-region habit-toolbar">
      <div className="habit-toolbar-left"><button className="habit-add-button" onClick={() => beginEdit()}><PlusOutlined />{localize('添加习惯', 'Add habit')}</button></div>
      <div className="habit-toolbar-right"><div className="habit-week-navigation"><strong>{formatLocalized('{start}—{end}', '{start}–{end}', { start: `${days[0].getMonth() + 1}/${days[0].getDate()}`, end: `${days[6].getMonth() + 1}/${days[6].getDate()}` })}</strong>
        <button onClick={() => setAnchor(new Date(anchor.getTime() - 7 * DAY_MS))}>‹</button>
        <button onClick={() => setAnchor(startOfWeek(new Date()))}>{localize('本周', 'This week')}</button>
        <button onClick={() => setAnchor(new Date(anchor.getTime() + 7 * DAY_MS))}>›</button></div>
        <TagProjectFilter projects={projects} selectedIds={selectedProjectIds} onChange={onProjectIdsChange} /></div>
    </section>
    <div className="habit-content page-content-region page-content-padded">
      {editing && <section className="habit-editor themed-card-surface">
        <input autoFocus value={draft.title} maxLength={100} placeholder={localize('习惯名称', 'Habit name')} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
        <select value={draft.kind} onChange={(event) => { const kind = event.target.value as HabitKind; setDraft({ ...draft, kind, targetValue: kind === 'boolean' ? 1 : draft.targetValue, unit: kind === 'duration' ? 'minute' : kind === 'boolean' ? '' : draft.unit }) }}>
          <option value="boolean">{localize('每日一次', 'Once a day')}</option><option value="count">{localize('每日计数', 'Daily count')}</option><option value="duration">{localize('每日时长', 'Daily duration')}</option>
        </select>
        {draft.kind !== 'boolean' && <><input type="number" min="1" step={draft.kind === 'duration' && draft.unit === 'hour' ? '0.25' : '1'} value={draft.targetValue} onChange={(event) => setDraft({ ...draft, targetValue: Math.max(1, Number(event.target.value) || 1) })} />
          {draft.kind === 'duration'
            ? <select value={draft.unit === 'hour' ? 'hour' : 'minute'} onChange={(event) => setDraft({ ...draft, unit: event.target.value })}><option value="minute">{localize('分钟', 'Minutes')}</option><option value="hour">{localize('小时', 'Hours')}</option></select>
            : <input value={draft.unit} placeholder={localize('单位', 'unit')} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} />}</>}
        <select value={draft.projectId || ''} onChange={(event) => setDraft({ ...draft, projectId: event.target.value || null })}><option value="">{localize('不关联项目', 'No project')}</option>{projects.map((project) => <option value={project.id} key={project.id}>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</option>)}</select>
        <label className="habit-date-field"><span>{localize('开始', 'Start')}</span><input type="date" value={draft.startDate} onChange={(event) => setDraft({ ...draft, startDate: event.target.value })} /></label>
        <label className="habit-date-field"><span>{localize('结束', 'End')}</span><input type="date" min={draft.startDate} value={draft.endDate || ''} onChange={(event) => setDraft({ ...draft, endDate: event.target.value || null })} /></label>
        <div className="habit-schedule-picker habit-weekday-picker"><span>{localize('每周', 'Weekly')}</span>{ALL_DAYS.map((day) => <button key={day} className={draft.weekdays.includes(day) ? 'active' : ''} onClick={() => setDraft({ ...draft, monthDays: [], weekdays: draft.weekdays.includes(day) ? draft.weekdays.filter((item) => item !== day) : [...draft.weekdays, day].sort() })}>{weekdayNames[day]}</button>)}</div>
        <div className="habit-schedule-picker habit-monthday-picker"><span>{localize('每月', 'Monthly')}</span>{Array.from({ length: 31 }, (_, index) => index + 1).map((day) => <button key={day} className={draft.monthDays.includes(day) ? 'active' : ''} onClick={() => setDraft({ ...draft, weekdays: [], monthDays: draft.monthDays.includes(day) ? draft.monthDays.filter((item) => item !== day) : [...draft.monthDays, day].sort((a, b) => a - b) })}>{day}</button>)}</div>
        <div className="habit-editor-actions"><button onClick={() => setEditing(null)}>{localize('取消', 'Cancel')}</button><button disabled={!draft.title.trim() || (!draft.weekdays.length && !draft.monthDays.length) || Boolean(draft.endDate && draft.endDate < draft.startDate)} onClick={save}>{localize('保存', 'Save')}</button></div>
      </section>}
      <section className="habit-grid themed-board-surface" style={{ '--habit-days': days.length } as React.CSSProperties}>
        <header><span>{localize('习惯', 'Habit')}</span>{days.map((date) => <time className={keyOf(date) === keyOf(new Date()) ? 'today' : ''} key={keyOf(date)}><b>{weekdayNames[date.getDay()]}</b><small>{date.getMonth() + 1}/{date.getDate()}</small></time>)}<span>{localize('连续 / 30天', 'Streak / 30d')}</span></header>
        {visibleHabits.map((habit) => <div className="habit-row" key={habit.id}>
          <div className="habit-name"><i /><div><strong>{habit.title}</strong><small>{kindLabel(habit.kind)}{habit.kind !== 'boolean' ? ` · ${habit.targetValue}${habit.kind === 'duration' ? durationUnitLabel(habit.unit) : habit.unit || ''}` : ''}</small></div>
            <HabitManagementMenu habit={habit} onEdit={() => beginEdit(habit)}
              onArchive={() => void workspaceRepository.archiveHabit(habit.id).then(reload)}
              onDelete={() => void workspaceRepository.deleteHabit(habit.id).then(reload)} /></div>
          {days.map((date) => { const key = keyOf(date); const active = scheduled(habit, date); const checkin = checkins.get(`${habit.id}:${key}`); return habit.kind === 'duration'
            ? <input key={`${key}:${checkin?.value ?? ''}`} className={`habit-checkin habit-duration-input${checkin?.completed ? ' done' : ''}${active ? '' : ' off'}`} type="number" min="0" step={habit.unit === 'hour' ? '0.25' : '1'} disabled={!active} defaultValue={checkin?.value || ''} placeholder={active ? '0' : ''} aria-label={formatLocalized('{title}，{date}时长', '{title}, duration on {date}', { title: habit.title, date: key })} onBlur={(event) => setDurationCheckin(habit, date, event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
            : <button key={key} className={`habit-checkin${checkin?.completed ? ' done' : ''}${active ? '' : ' off'}`} disabled={!active} onClick={() => toggleCheckin(habit, date)}>
              <span className="habit-checkin-visual">{checkin?.completed ? <CheckOutlined /> : checkin?.value ? checkin.value : null}</span></button> })}
          <div className="habit-stats"><strong>{habit.currentStreak}{localize('天', 'd')}</strong><small>{Math.round(habit.completionRate30 * 100)}%</small></div>
        </div>)}
        {!loading && !visibleHabits.length && <div className="habit-empty"><strong>{page.habits.length ? localize('没有符合筛选条件的习惯', 'No habits match this filter') : localize('还没有习惯', 'No habits yet')}</strong><span>{page.habits.length ? localize('请选择其他项目或清除项目筛选', 'Choose another project or clear the project filter') : localize('添加一个习惯，然后从今天开始打卡', 'Add a habit and start checking in today')}</span></div>}
        {loading && <div className="habit-empty">{localize('正在加载…', 'Loading…')}</div>}
      </section>
    </div>
  </>
}
