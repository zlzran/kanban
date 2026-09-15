import { formatLocalized, localize, localizeCardStatus, localizeGeneratedName, useLanguage } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SubnodeOutlined, TagOutlined, TagsOutlined } from '@ant-design/icons'
import { AssignIcon, CardActionIcon, CardTextIcon, ClockIcon, EyeIcon, FlagIcon, MoreIcon } from '../../components/icons/AppIcons'
import { combineDateAndTime, splitDateTimeInputValue } from '../../domain/cardLifecycle'
import { setScaledDragPreview } from '../../../../shared/utils'
import { CARD_FILTER_OPTIONS, formatDue, resizeInlineTextarea } from './cardDisplayUtils'
import { useScheduleSettings } from '../../contexts/ScheduleSettingsContext'

interface CardItemProps {
  card: BoardCard; tags: CardTag[]; isChild: boolean; childCount: number; completedChildCount: number; overdueChildCount: number
  startBlockers: string[]
  dragging: boolean; dragTarget: boolean
  disableDrag?: boolean
  childDisplay: ChildDisplay
  showRepeatTaskBadge?: boolean
  minimal?: boolean
  hideDirectoryBadge?: boolean
  repeatTaskBadgeTooltip?: string
  hideChildDisplayControl?: boolean
  hideDueDateAction?: boolean
  collapsed: boolean; focus: FocusSession | null
  autoEditField: 'title' | 'content' | null; onAutoEditComplete: () => void
  embedded?: boolean; children?: React.ReactNode
  assignmentProjects?: Project[]; assignmentBoards?: Board[]; onAssign?: (targetBoardId: string) => void
  onLocate?: () => void
  onOpenDetails?: (anchor: DOMRect) => void
  onEdit: (anchor: DOMRect) => void; onCycle: () => void; onUpdateText: (patch: Pick<BoardCard, 'title'> | Pick<BoardCard, 'content'>) => void
  onSetTags: (tagIds: string[]) => void
  onFlag: () => void; onDelete: () => void; onSetDue: (dueAt: string | null) => void; onAddChild: () => void
  onToggleCollapse: () => void; onSetChildDisplay: (display: ChildDisplay) => void; onStartFocus: () => void
  onDragStart: () => void; onDragEnd: () => void; onDragEnter: () => void; onDrop: () => void
}

function ChildDisplayAction({ value, onChange }: { value: ChildDisplay; onChange: (value: ChildDisplay) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); return }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 146
    const estimatedHeight = 190
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.left + rect.width / 2 - width / 2))
    const below = rect.bottom + 6
    const top = below + estimatedHeight <= window.innerHeight - 8 ? below : Math.max(8, rect.top - estimatedHeight - 6)
    setPosition({ left, top })
    setOpen(true)
  }

  return <div className="child-display-action" ref={containerRef}>
    <button ref={buttonRef} className={open ? 'child-display-button active' : 'child-display-button'} onClick={toggle}
      data-tooltip={localize("子卡片状态", "Subcard status")} aria-label={localize("子卡片状态", "Subcard status")}><EyeIcon /></button>
    {open && createPortal(<div ref={popoverRef} className="board-display-popover app-floating-menu" style={position} role="group" aria-label={localize("子卡片状态", "Subcard status")} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("子卡片状态", "Subcard status")}</strong>
      {CARD_FILTER_OPTIONS.map((option) => <label key={option.value}>
        <input type="checkbox" value={option.value} checked={value[option.value]}
          onChange={(event) => onChange({ ...value, [option.value]: event.target.checked, deleted: false })} />
        <span>{localizeCardStatus(option.value)}</span>
      </label>)}
    </div>, document.body)}
  </div>
}

function DueDateAction({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }): React.JSX.Element {
  const { defaultDueTime } = useScheduleSettings()
  const [open, setOpen] = useState(false)
  const initialParts = splitDateTimeInputValue(value, defaultDueTime)
  const [draftDate, setDraftDate] = useState(initialParts.date)
  const [draftTime, setDraftTime] = useState(initialParts.time)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const due = value ? formatDue(value) : null

  useLayoutEffect(() => {
    if (!open) return
    const popover = popoverRef.current
    const button = buttonRef.current
    if (!popover || !button) return
    popover.showPopover()
    const updatePosition = (): void => {
      const anchor = button.getBoundingClientRect()
      const rect = popover.getBoundingClientRect()
      const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, anchor.right - rect.width))
      const above = anchor.top - rect.height - 7
      const top = above >= 8 ? above : Math.min(window.innerHeight - rect.height - 8, anchor.bottom + 7)
      setPosition({ left, top: Math.max(8, top) })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => {
      window.removeEventListener('resize', updatePosition)
      if (popover.matches(':popover-open')) popover.hidePopover()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const closeOnOutsideClick = (event: PointerEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsideClick, true)
    return () => document.removeEventListener('pointerdown', closeOnOutsideClick, true)
  }, [open])

  function toggle(): void {
    if (!open) {
      const parts = splitDateTimeInputValue(value, defaultDueTime)
      setDraftDate(parts.date)
      setDraftTime(parts.time)
    }
    setOpen((current) => !current)
  }

  return <div className={value ? 'due-action has-value' : 'due-action'} ref={containerRef}>
    <button ref={buttonRef} className={`card-action-button due-button${due?.overdue ? ' overdue' : ''}`} onClick={toggle}
      data-tooltip={value ? localize('修改截止时间', 'Change due time') : localize('设置截止时间', 'Set due time')} aria-label={value ? localize('修改截止时间', 'Change due time') : localize('设置截止时间', 'Set due time')}>
      {!due && <ClockIcon />}{due && <span>{due.text}</span>}
    </button>
    {open && <div ref={popoverRef} popover="manual" className="due-popover app-floating-menu" style={position} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("截止时间", "Due time")}</strong>
      <div className="due-date-time-inputs">
        <input type="date" aria-label={localize("截止日期", "Due date")} autoFocus value={draftDate} onChange={(event) => setDraftDate(event.target.value)} />
        <input type="time" aria-label={localize("截止时刻", "Due time")} value={draftTime} onChange={(event) => setDraftTime(event.target.value)} />
      </div>
      <div className="due-popover-actions">
        {value && <button onClick={() => { onChange(null); setOpen(false) }}>{localize("清除", "Clear")}</button>}
        <button onClick={() => setOpen(false)}>{localize("取消", "Cancel")}</button>
        <button className="confirm" disabled={!combineDateAndTime(draftDate, draftTime)} onClick={() => {
          const dueAt = combineDateAndTime(draftDate, draftTime)
          if (dueAt) onChange(dueAt)
          setOpen(false)
        }}>{localize("确定", "OK")}</button>
      </div>
    </div>}
  </div>
}

function DeleteCardAction({ title, childCount, onDelete }: { title: string; childCount: number; onDelete: () => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    const popover = popoverRef.current
    const button = buttonRef.current
    if (!popover || !button) return
    popover.showPopover()
    const updatePosition = (): void => {
      const anchor = button.getBoundingClientRect()
      const rect = popover.getBoundingClientRect()
      const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, anchor.right - rect.width))
      const below = anchor.bottom + 7
      const top = below + rect.height <= window.innerHeight - 8
        ? below
        : Math.max(8, anchor.top - rect.height - 7)
      setPosition({ left, top })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => {
      window.removeEventListener('resize', updatePosition)
      if (popover.matches(':popover-open')) popover.hidePopover()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const closeOnOutsideClick = (event: PointerEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsideClick, true)
    return () => document.removeEventListener('pointerdown', closeOnOutsideClick, true)
  }, [open])

  return <div className="delete-card-action" ref={containerRef}>
    <button ref={buttonRef} className={`card-action-button icon-only danger${open ? ' active' : ''}`}
      onClick={() => setOpen((current) => !current)} data-tooltip={localize("删除", "Delete")} aria-label={localize("删除", "Delete")}>
      <CardActionIcon name="delete" />
    </button>
    {open && <div ref={popoverRef} popover="manual" className="card-delete-popover app-floating-menu" style={position}
      role="dialog" aria-modal="false" aria-label={localize("确认删除卡片", "Confirm card deletion")} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("删除卡片？", "Delete card?")}</strong>
      <p>{childCount > 0
        ? formatLocalized('“{title}”将移到已删除，其 {count} 张子卡片会随之隐藏；恢复父卡片后，子卡片仍保持删除前的状态。', '“{title}” will be moved to Deleted, and its {count} child card(s) will be hidden. Restoring the parent preserves their previous states.', { title: title || localize('无标题', 'Untitled'), count: childCount })
        : formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title: title || localize('无标题', 'Untitled') })}</p>
      <div className="card-delete-popover-actions">
        <button autoFocus onClick={() => setOpen(false)}>{localize("取消", "Cancel")}</button>
        <button className="danger" onClick={() => { setOpen(false); onDelete() }}>{localize("删除", "Delete")}</button>
      </div>
    </div>}
  </div>
}

function AssignmentAction({ projects, boards, onAssign }: {
  projects: Project[]
  boards: Board[]
  onAssign: (targetBoardId: string) => void
}): React.JSX.Element {
  const availableProjects = useMemo(() => projects.filter((project) => boards.some((board) => board.projectId === project.id)), [boards, projects])
  const [open, setOpen] = useState(false)
  const [projectId, setProjectId] = useState(availableProjects[0]?.id || '')
  const availableBoards = useMemo(() => boards.filter((board) => board.projectId === projectId).sort((a, b) => a.sort - b.sort), [boards, projectId])
  const [boardId, setBoardId] = useState(availableBoards[0]?.id || '')
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (availableProjects.some((project) => project.id === projectId)) return
    setProjectId(availableProjects[0]?.id || '')
  }, [availableProjects, projectId])

  useEffect(() => {
    if (availableBoards.some((board) => board.id === boardId)) return
    setBoardId(availableBoards[0]?.id || '')
  }, [availableBoards, boardId])

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [open])

  return <div className="assignment-action" ref={containerRef}>
    <button className="card-action-button icon-only" onClick={() => setOpen((value) => !value)}
      data-tooltip={localize("分配到看板", "Move to board")} aria-label={localize("分配到看板", "Move to board")}><AssignIcon /></button>
    {open && <div className="assignment-popover app-floating-menu" onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("分配卡片", "Move card")}</strong>
      {availableProjects.length ? <>
        <label>{localize("项目", "Project")}<select value={projectId} onChange={(event) => {
          const nextProjectId = event.target.value
          setProjectId(nextProjectId)
          setBoardId(boards.filter((board) => board.projectId === nextProjectId).sort((a, b) => a.sort - b.sort)[0]?.id || '')
        }}>{availableProjects.map((project) => <option key={project.id} value={project.id}>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</option>)}</select></label>
        <label>{localize("看板", "Board")}<select value={boardId} onChange={(event) => setBoardId(event.target.value)}>
          {availableBoards.map((board) => <option key={board.id} value={board.id}>{localizeGeneratedName(board.title, board.titleAutoGenerated)}</option>)}
        </select></label>
        <button className="assignment-confirm" disabled={!boardId} onClick={() => { if (boardId) { onAssign(boardId); setOpen(false) } }}>{localize("分配", "Move")}</button>
      </> : <span className="assignment-empty">{localize("请先在项目中创建看板", "Create a board in a project first")}</span>}
    </div>}
  </div>
}

function CardTagAction({ tags, selectedIds, onAdd }: {
  tags: CardTag[]
  selectedIds: string[]
  onAdd: (tagId: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const visibleTagIds = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase('zh-CN')
    if (!normalizedQuery) return null
    const tagsById = new Map(tags.map((tag) => [tag.id, tag]))
    const visible = new Set<string>()
    tags.filter((tag) => tag.title.toLocaleLowerCase('zh-CN').includes(normalizedQuery)).forEach((tag) => {
      let current: CardTag | undefined = tag
      while (current) {
        visible.add(current.id)
        current = current.parentId ? tagsById.get(current.parentId) : undefined
      }
    })
    return visible
  }, [query, tags])
  const childrenOf = (parentId: string | null): CardTag[] => tags
    .filter((tag) => tag.parentId === parentId && (!visibleTagIds || visibleTagIds.has(tag.id)))
    .sort((left, right) => left.sort - right.sort)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  useEffect(() => {
    if (open) searchRef.current?.focus()
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); return }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 210
    const height = Math.min(270, 45 + tags.length * 29)
    setPosition({
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.left + rect.width / 2 - width / 2)),
      top: rect.bottom + 6 + height <= window.innerHeight - 8 ? rect.bottom + 6 : Math.max(8, rect.top - height - 6)
    })
    setQuery('')
    setOpen(true)
  }

  const renderBranch = (parentId: string | null, depth: number): React.ReactNode => childrenOf(parentId).map((tag) => {
    const hasChildren = childrenOf(tag.id).length > 0
    const selected = selectedIds.includes(tag.id)
    return <div key={tag.id}>
      <button className={selected ? 'card-tag-option selected' : 'card-tag-option'} style={{ '--tag-depth': depth } as React.CSSProperties}
        disabled={selected} onClick={() => onAdd(tag.id)}>
        {hasChildren ? <TagsOutlined /> : <TagOutlined />}
        <span>{localizeGeneratedName(tag.title, tag.titleAutoGenerated)}</span>
        {selected && <small>{localize("已添加", "Added")}</small>}
      </button>
      {renderBranch(tag.id, depth + 1)}
    </div>
  })

  return <div className="card-tag-action" ref={containerRef}>
    <button ref={buttonRef} className={open ? 'card-action-button card-tag-action-button icon-only active' : 'card-action-button card-tag-action-button icon-only'}
      onClick={toggle} data-tooltip={localize("添加 Tag", "Add tag")} aria-label={localize("添加 Tag", "Add tag")}><TagOutlined /></button>
    {open && createPortal(<div ref={popoverRef} className="card-tag-popover app-floating-menu" style={position} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("添加 Tag", "Add tag")}</strong>
      <input ref={searchRef} className="card-tag-search" type="search" value={query} placeholder={localize("搜索标签", "Search tags")}
        aria-label={localize("搜索标签", "Search tags")} onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') setOpen(false)
        }} />
      <div className="card-tag-options">{!tags.length
        ? <span className="card-tag-options-empty">{localize("暂无可用 Tag", "No tags available")}</span>
        : visibleTagIds?.size === 0
          ? <span className="card-tag-options-empty">{localize("未找到匹配的标签", "No matching tags")}</span>
          : renderBranch(null, 1)}</div>
    </div>, document.body)}
  </div>
}

function CardTagChip({ tag, tags, compact, onRemove, onReplace }: {
  tag: CardTag
  tags: CardTag[]
  compact: boolean
  onRemove: () => void
  onReplace: (tagId: string) => void
}): React.JSX.Element {
  const displayName = localizeGeneratedName(tag.title, tag.titleAutoGenerated)
  const compactName = compact && Array.from(displayName).length > 4
    ? `${Array.from(displayName).slice(0, 4).join('')}…`
    : displayName
  const siblings = tags.filter((item) => item.id !== tag.id && item.parentId === tag.parentId).sort((left, right) => left.sort - right.sort)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLSpanElement | null>(null)
  const switchButtonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  function toggleSiblings(): void {
    if (open) { setOpen(false); return }
    const rect = switchButtonRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 170
    const height = Math.min(220, 37 + siblings.length * 28)
    setPosition({
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
      top: rect.bottom + 5 + height <= window.innerHeight - 8 ? rect.bottom + 5 : Math.max(8, rect.top - height - 5)
    })
    setOpen(true)
  }

  return <span ref={containerRef} className={`${open ? 'card-tag-chip open' : 'card-tag-chip'}${compact ? ' compact' : ''}`} title={displayName}>
    <TagOutlined /><span className="card-tag-chip-title">{compactName}</span>
    <span className="card-tag-chip-actions">
      {siblings.length > 0 && <button ref={switchButtonRef} className="switch" onClick={toggleSiblings} title={localize("切换同级 Tag", "Switch sibling tag")} aria-label={formatLocalized('切换“{name}”', 'Switch “{name}”', { name: localizeGeneratedName(tag.title, tag.titleAutoGenerated) })}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      </button>}
      <button className="remove" onClick={onRemove} title={formatLocalized('移除“{name}”', 'Remove “{name}”', { name: localizeGeneratedName(tag.title, tag.titleAutoGenerated) })} aria-label={formatLocalized('移除“{name}”', 'Remove “{name}”', { name: localizeGeneratedName(tag.title, tag.titleAutoGenerated) })}>×</button>
    </span>
    {open && createPortal(<div ref={popoverRef} className="card-tag-sibling-popover app-floating-menu" style={position} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("切换 Tag", "Switch tag")}</strong>
      {siblings.map((sibling) => <button key={sibling.id} onClick={() => { onReplace(sibling.id); setOpen(false) }}>
        <TagOutlined /><span>{localizeGeneratedName(sibling.title, sibling.titleAutoGenerated)}</span>
      </button>)}
    </div>, document.body)}
  </span>
}

export default function CardItem(props: CardItemProps): React.JSX.Element {
  const { card } = props
  const { t } = useLanguage()
  const displayTitle = localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated || !card.title)
  const repeatUnitLabel = ({ minute: localize('分钟', 'minute(s)'), hour: localize('小时', 'hour(s)'), day: localize('天', 'day(s)'), week: localize('周', 'week(s)'), month: localize('月', 'month(s)') } as Record<RepeatUnit, string>)[card.repeatUnit]
  const weekdayLabels = [localize('周日', 'Sun'), localize('周一', 'Mon'), localize('周二', 'Tue'), localize('周三', 'Wed'), localize('周四', 'Thu'), localize('周五', 'Fri'), localize('周六', 'Sat')]
  const repeatScheduleLabel = card.repeatUnit === 'week' && card.repeatWeekdays.length
    ? ` · ${card.repeatWeekdays.map((day) => weekdayLabels[day]).join(localize('、', ', '))}`
    : card.repeatUnit === 'month' && card.repeatMonthDays.length ? ` · ${formatLocalized('{days}日', 'day(s) {days}', { days: card.repeatMonthDays.join(localize('、', ', ')) })}` : ''
  const pomodoroCount = card.pomodoroCount > 0 ? card.pomodoroCount : card.focusMinutes / 50
  const hasFocusStats = card.focusMinutes > 0 || card.pomodoroCount > 0
  const focusMinutesText = Number.isInteger(card.focusMinutes) ? String(card.focusMinutes) : card.focusMinutes.toFixed(1)
  const focusTooltip = hasFocusStats
    ? formatLocalized('{pomodoros}个番茄，共{minutes}分钟，点击继续推进', '{pomodoros} pomodoros, {minutes} minutes total; click to continue', { pomodoros: pomodoroCount.toFixed(1), minutes: focusMinutesText })
    : localize('推进', 'Focus')
  const waitingHint = card.status === 'in_progress' && props.startBlockers.length
    ? formatLocalized('等待原因：\n{reasons}', 'Waiting because:\n{reasons}', { reasons: props.startBlockers.map((reason, index) => `${index + 1}. ${reason}`).join('\n') })
    : ''
  const currentStatusLabel = waitingHint ? localizeCardStatus('waiting') : localizeCardStatus(card.status)
  const targetStatusLabel = card.status === 'in_progress' && !waitingHint ? localizeCardStatus('done') : localizeCardStatus('in_progress')
  const waitingBadgeLabel = t('等待', 'Wait')
  const repeatBadgeLabel = t('重复', 'Rep')
  const statusTransitionTooltip = formatLocalized('当前状态：{current}\n点击后：{target}{details}', 'Current status: {current}\nAfter click: {target}{details}', { current: currentStatusLabel, target: targetStatusLabel, details: waitingHint ? `\n\n${waitingHint}` : '' })
  const assignedTags = props.tags.filter((tag) => card.tagIds.includes(tag.id))
  const [editingField, setEditingField] = useState<'title' | 'content' | null>(null)
  const [titleDraft, setTitleDraft] = useState(displayTitle)
  const [contentDraft, setContentDraft] = useState(card.content)
  const [contentExpanded, setContentExpanded] = useState(false)
  const [contentTruncated, setContentTruncated] = useState(false)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const contentInputRef = useRef<HTMLTextAreaElement | null>(null)
  const contentDisplayRef = useRef<HTMLButtonElement | null>(null)
  const contentScrollRef = useRef<{ container: HTMLElement; scrollTop: number } | null>(null)

  useEffect(() => { if (editingField !== 'title') setTitleDraft(displayTitle) }, [displayTitle, editingField])
  useEffect(() => {
    if (editingField !== 'content') setContentDraft(card.content)
    setContentExpanded(false)
  }, [card.content, editingField])
  useEffect(() => {
    if (!props.autoEditField) return
    if (props.autoEditField === 'title') setTitleDraft(displayTitle)
    else setContentDraft(card.content)
    setEditingField(props.autoEditField)
  }, [card.content, card.title, props.autoEditField])

  useLayoutEffect(() => {
    if (props.autoEditField !== 'title' || editingField !== 'title' || !titleInputRef.current) return
    titleInputRef.current.focus()
    titleInputRef.current.setSelectionRange(0, titleInputRef.current.value.length)
  }, [editingField, props.autoEditField])

  useLayoutEffect(() => {
    if (editingField !== 'content' || !contentInputRef.current) return
    resizeInlineTextarea(contentInputRef.current)
    contentInputRef.current.focus({ preventScroll: true })
    const cursor = contentInputRef.current.value.length
    contentInputRef.current.setSelectionRange(cursor, cursor)
    const savedScroll = contentScrollRef.current
    if (savedScroll) {
      savedScroll.container.scrollTop = savedScroll.scrollTop
      contentScrollRef.current = null
    }
  }, [editingField])

  useLayoutEffect(() => {
    const element = contentDisplayRef.current
    if (!element || editingField === 'content' || contentExpanded) {
      setContentTruncated(false)
      return
    }
    const measure = (): void => setContentTruncated(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [card.content, contentExpanded, editingField])

  function startContentEdit(source: HTMLElement): void {
    const scrollContainer = source.closest<HTMLElement>('.cards-list')
    if (scrollContainer) contentScrollRef.current = { container: scrollContainer, scrollTop: scrollContainer.scrollTop }
    setEditingField('content')
  }

  function finishTitleEdit(): void {
    const title = titleDraft.trim()
    if (title && title !== displayTitle) props.onUpdateText({ title })
    else setTitleDraft(displayTitle)
    setEditingField(null)
    if (props.autoEditField) props.onAutoEditComplete()
  }

  function finishContentEdit(): void {
    const content = contentDraft.trim()
    if (content !== card.content) props.onUpdateText({ content })
    setEditingField(null)
    if (props.autoEditField) props.onAutoEditComplete()
  }

  return <article data-search-key={`card:${card.id}`} data-page-focus-type="card" data-page-focus-id={card.id}
    data-card-editor-trigger={props.minimal ? '' : undefined} className={`card-item status-${card.status}${props.minimal ? ' minimal' : ''}${props.embedded ? ' embedded-child' : ''}${props.focus ? ' focusing' : ''}${props.dragging ? ' dragging' : ''}${props.dragTarget ? ' drag-target' : ''}`}
    role={props.minimal ? 'button' : undefined} tabIndex={props.minimal ? 0 : undefined}
    onClick={props.minimal ? (event) => (props.onOpenDetails || props.onEdit)(event.currentTarget.getBoundingClientRect()) : undefined}
    onKeyDown={props.minimal ? (event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); (props.onOpenDetails || props.onEdit)(event.currentTarget.getBoundingClientRect()) } } : undefined}
    draggable={!props.minimal && !editingField && !props.disableDrag && !card.repeatInstance} onDragStart={(event) => {
      if (props.disableDrag || card.repeatInstance) { event.preventDefault(); return }
      event.stopPropagation()
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/x-vistask-card', card.id)
      setScaledDragPreview(event, event.currentTarget)
      props.onDragStart()
    }} onDragEnd={(event) => { event.stopPropagation(); props.onDragEnd() }}
    onDragEnter={(event) => { event.preventDefault(); event.stopPropagation(); props.onDragEnter() }}
    onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move' }}
    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); props.onDrop() }}>
    <div className="card-main-row">
      <button className={`status-check ${card.status}${waitingHint ? ' waiting' : ''}`}
        onClick={(event) => { if (props.minimal) event.stopPropagation(); props.onCycle() }}
        title={statusTransitionTooltip} aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })} />
      <div className="card-copy">
        {props.minimal
          ? <span className="card-inline-display title">{displayTitle}</span>
          : editingField === 'title'
          ? <input ref={titleInputRef} className="card-inline-input title" autoFocus value={titleDraft} maxLength={100} aria-label={localize("编辑卡片标题", "Edit card title")}
            onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => setTitleDraft(event.target.value)} onBlur={finishTitleEdit}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setTitleDraft(displayTitle); setEditingField(null); if (props.autoEditField) props.onAutoEditComplete() } }} />
          : <button className="card-inline-display title" onClick={(event) => { event.stopPropagation(); setEditingField('title') }}
            onDoubleClick={(event) => event.stopPropagation()}>{displayTitle}</button>}
        {!props.minimal && (editingField === 'content'
          ? <textarea ref={contentInputRef} className="card-inline-input content" value={contentDraft} rows={1} aria-label={localize("编辑卡片内容", "Edit card details")}
            onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => { setContentDraft(event.target.value); resizeInlineTextarea(event.currentTarget) }} onBlur={finishContentEdit}
            onKeyDown={(event) => { if (event.key === 'Escape') { setContentDraft(card.content); setEditingField(null); if (props.autoEditField) props.onAutoEditComplete() } }} />
          : card.content ? <div className="card-content-wrap" data-tooltip={contentTruncated ? localize('点击展开', 'Click to expand') : localize('点击编辑', 'Click to edit')}>
            <button ref={contentDisplayRef} className={contentExpanded ? 'card-inline-display content expanded' : 'card-inline-display content'}
              onClick={(event) => {
                event.stopPropagation()
                if (contentTruncated && !contentExpanded) { setContentExpanded(true); return }
                startContentEdit(event.currentTarget)
              }} onDoubleClick={(event) => event.stopPropagation()}>
              {card.content}
            </button>
          </div> : null)}
      </div>
      {!props.minimal && (waitingHint || (card.isDirectory && !props.hideDirectoryBadge) || props.showRepeatTaskBadge) && <div className="card-title-badges">
        {waitingHint && <span className="card-start-state waiting" title={`${t('等待', 'Waiting')}\n${waitingHint}`}>{waitingBadgeLabel}</span>}
        {card.isDirectory && !props.hideDirectoryBadge && <span className="card-type-badge directory" title={t('目录卡片', 'Directory card')}>{t('目录', 'dir')}</span>}
        {props.showRepeatTaskBadge && <span className="card-type-badge repeat" title={props.repeatTaskBadgeTooltip || t('重复任务', 'Repeat task')}>{repeatBadgeLabel}</span>}
      </div>}
      {!props.minimal && <button className="icon-button card-edit-button" data-card-editor-trigger
        onClick={(event) => props.onEdit(event.currentTarget.getBoundingClientRect())} title={localize("编辑卡片", "Edit card")} aria-label={localize("编辑卡片", "Edit card")}><MoreIcon /></button>}
      {!props.minimal && <button className={card.flagged ? 'flag-button active' : 'flag-button'} onClick={props.onFlag} title={localize("重要", "Important")} aria-label={localize("重要", "Important")}><FlagIcon filled={card.flagged} /></button>}
    </div>
    {!props.minimal && <div className="card-meta">
      {card.repeatEnabled && <span>{localize("↻ 每", "↻ Every")}{card.repeatInterval} {repeatUnitLabel}{repeatScheduleLabel}</span>}
      {props.childCount > 0 && <div className="child-summary">
        <button onClick={props.onToggleCollapse}>{props.collapsed ? '⌄' : '⌃'} {localize("共", "Total")}{props.childCount}</button>
        <span className="child-completed">{localize("完成", "Done")}{props.completedChildCount}</span>
        <span className="child-overdue">{localize("过期", "Overdue")}{props.overdueChildCount}</span>
        {!props.hideChildDisplayControl && <ChildDisplayAction value={props.childDisplay} onChange={props.onSetChildDisplay} />}
      </div>}
    </div>}
    {!props.minimal && assignedTags.length > 0 && <div className="card-tags" aria-label={localize("卡片 Tag", "Card tags")}>
      {assignedTags.map((tag) => <CardTagChip key={tag.id} tag={tag} tags={props.tags}
        compact={assignedTags.length > 1}
        onRemove={() => props.onSetTags(card.tagIds.filter((tagId) => tagId !== tag.id))}
        onReplace={(tagId) => props.onSetTags([...card.tagIds.filter((currentId) => currentId !== tag.id && currentId !== tagId), tagId])} />)}
    </div>}
    {!props.minimal && <div className="card-actions">
      <div className="card-actions-left">
        <button className="card-action-button child-action-button icon-only" onClick={props.onAddChild}
          disabled={card.repeatEnabled || card.repeatInstance}
          title={card.repeatEnabled || card.repeatInstance ? localize('子卡片通过重复规则生成，不允许手动添加', 'Child cards are generated by the recurrence and cannot be added manually') : localize('添加子卡片', 'Add child card')}
          aria-label={card.repeatEnabled || card.repeatInstance ? localize('不可手动添加子卡片', 'Cannot add child cards manually') : localize('添加子卡片', 'Add child card')}><SubnodeOutlined /></button>
        {props.onLocate && <button className="card-action-button icon-only" onClick={props.onLocate}
          data-tooltip={localize("在项目中定位", "Locate in project")} aria-label={localize("在项目中定位", "Locate in project")}><AssignIcon /></button>}
        {props.onAssign && props.assignmentProjects && props.assignmentBoards && <AssignmentAction
          projects={props.assignmentProjects} boards={props.assignmentBoards} onAssign={props.onAssign} />}
        <button className="card-action-button icon-only content-action" onClick={(event) => startContentEdit(event.currentTarget)} data-tooltip={localize("编辑内容", "Edit details")} aria-label={localize("编辑内容", "Edit details")}><CardTextIcon /></button>
        <button className={`card-action-button focus-action${hasFocusStats ? ' has-value' : ' icon-only'}`} onClick={props.onStartFocus}
          data-tooltip={focusTooltip} aria-label={focusTooltip}>
          <CardActionIcon name="focus" />
          {hasFocusStats && <span>{pomodoroCount.toFixed(1)}</span>}
        </button>
        <CardTagAction tags={props.tags} selectedIds={card.tagIds} onAdd={(tagId) => props.onSetTags([...card.tagIds, tagId])} />
      </div>
      <div className="card-actions-right">
        <DeleteCardAction title={displayTitle} childCount={props.childCount} onDelete={props.onDelete} />
        {!props.hideDueDateAction && !card.repeatEnabled && <DueDateAction value={card.dueAt} onChange={props.onSetDue} />}
      </div>
    </div>}
    {!props.minimal && props.children}
  </article>
}
