import { formatLocalized, localize, localizeCardStatus, localizeGeneratedName, useLanguage } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileTextOutlined, FolderOutlined, HourglassOutlined, PlusOutlined, RightOutlined, SyncOutlined, TagOutlined, TagsOutlined } from '../../components/icons/Glyph'
import { AssignIcon, CardActionIcon, CardTextIcon, ClockIcon, EyeIcon, FlagIcon, MoreIcon } from '../../components/icons/AppIcons'
import { formatFocusDecimal, setScaledDragPreview } from '../../../../shared/utils'
import { CARD_FILTER_OPTIONS, formatDue, resizeInlineTextarea } from './cardDisplayUtils'
import { useShortcutSettings } from '../../contexts/ShortcutSettingsContext'
import { useCardStatusFeedback } from '../../contexts/CardStatusFeedbackContext'
import NoteMarkdownPreview from '../notes/NoteMarkdownPreview'
import { formatShortcut } from '../../utils/shortcuts'
import CardTimeFields, { type CardTimeFieldsHandle } from './CardTimeFields'
import { formatTriggerDateTime } from '../../domain/cardLifecycle'
import { useAssignmentDestinations } from '../../contexts/AssignmentDestinationContext'
import type { CardReference } from '../../../../shared/types'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { navigateToReference, notifyReferenceRelationsChanged } from '../notes/referenceNavigation'
import { CompactCreateMenu } from './CompactCreateMenu'

interface CardItemProps {
  card: BoardCard; tags: CardTag[]; isChild: boolean; childCount: number; completedChildCount: number; overdueChildCount: number
  startBlockers: string[]
  executionCheck?: import('../../../../shared/utils/executionContexts').ExecutionCheck
  dragging: boolean; dragTarget: boolean
  disableDrag?: boolean
  todayOrderOnly?: boolean
  todayDropEdge?: 'before' | 'after'
  childDisplay: ChildDisplay
  showRepeatTaskBadge?: boolean
  minimal?: boolean
  selected?: boolean
  repeatTaskBadgeTooltip?: string
  repeatTaskBadgeDetails?: { rulePath: string; triggerInstance: string }
  hideChildDisplayControl?: boolean
  hideDueDateAction?: boolean
  compactTimeAction?: boolean
  collapsed: boolean; focus: FocusSession | null
  autoEditField: 'title' | 'content' | null; onAutoEditComplete: () => void
  embedded?: boolean; children?: React.ReactNode
  virtualNoteGroup?: boolean
  assignmentProjects?: Project[]; assignmentBoards?: Board[]; assignmentMode?: 'project' | 'board'; onAssign?: (targetBoardId: string) => void
  supplementaryActions?: React.ReactNode
  onActivate?: () => void
  onOpenDetails?: (anchor: DOMRect) => void
  onEdit: (anchor: DOMRect) => void; onEditContent: (anchor: DOMRect) => void; onCycle: () => void | Promise<unknown>; onUpdateText: (patch: Pick<BoardCard, 'title'> | Pick<BoardCard, 'content'>) => void
  onSetTags: (tagIds: string[]) => void
  onFlag: () => void; onDelete: () => void; onSetTime: (patch: Partial<Pick<BoardCard, 'availableAt' | 'dueAt'>>) => void; onAddChild: () => void
  onAddDirectoryChild?: () => void
  onToggleCollapse: () => void; onSetChildDisplay: (display: ChildDisplay) => void; onStartFocus: () => void
  onDragStart: () => void; onDragEnd: () => void; onDragEnter: () => void; onDrop: () => void
}

function RepeatInstanceBadge({ details, fallback }: {
  details?: { rulePath: string; triggerInstance: string }
  fallback: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const hoverTimerRef = useRef<number | null>(null)

  const clearHoverTimer = (): void => {
    if (hoverTimerRef.current === null) return
    window.clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = null
  }
  const show = (pin = false): void => {
    clearHoverTimer()
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 340
    const height = 112
    setPosition({
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.left)),
      top: rect.bottom + 6 + height <= window.innerHeight - 8 ? rect.bottom + 6 : Math.max(8, rect.top - height - 6)
    })
    if (pin) setPinned(true)
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      if (!pinned) return
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setPinned(false)
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [open, pinned])

  useEffect(() => () => clearHoverTimer(), [])

  return <>
    <button ref={triggerRef} type="button" className={`card-type-badge repeat repeat-instance-action-badge${open ? ' active' : ''}`}
      aria-label={localize('重复任务子卡片详情', 'Recurring subcard details')}
      onPointerEnter={() => {
        clearHoverTimer()
        hoverTimerRef.current = window.setTimeout(() => show(false), 1200)
      }}
      onPointerLeave={() => {
        clearHoverTimer()
        if (!pinned) setOpen(false)
      }}
      onClick={(event) => {
        event.stopPropagation()
        if (open && pinned) { setPinned(false); setOpen(false); return }
        show(true)
      }}><SyncOutlined className="repeat-instance-sync-icon" /></button>
    {open && createPortal(<div ref={popoverRef} className="repeat-instance-popover app-floating-menu app-floating-menu-portal"
      style={position} role="status" onPointerDown={(event) => event.stopPropagation()}
      onPointerEnter={clearHoverTimer} onPointerLeave={() => { if (!pinned) setOpen(false) }}>
      {details ? <>
        <strong>{localize('该卡片为重复任务子卡片', 'This card is a recurring task subcard')}</strong>
        <p><span>{localize('对应重复规则卡片为', 'Recurrence rule card')}</span><b>{details.rulePath}</b></p>
        <p><span>{localize('触发实例', 'Triggered instance')}</span><b>{details.triggerInstance || localize('未知', 'Unknown')}</b></p>
      </> : <strong>{fallback}</strong>}
    </div>, document.body)}
  </>
}

function WaitingStatusBadge({ reasons }: { reasons: string[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const hoverTimerRef = useRef<number | null>(null)
  const clearHoverTimer = (): void => {
    if (hoverTimerRef.current === null) return
    window.clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = null
  }
  const show = (pin = false): void => {
    clearHoverTimer()
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 340
    const height = Math.min(240, 92 + reasons.length * 25)
    setPosition({
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.left)),
      top: rect.bottom + 6 + height <= window.innerHeight - 8 ? rect.bottom + 6 : Math.max(8, rect.top - height - 6)
    })
    if (pin) setPinned(true)
    setOpen(true)
  }
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      if (!pinned) return
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setPinned(false)
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [open, pinned])
  useEffect(() => () => clearHoverTimer(), [])

  return <>
    <button ref={triggerRef} type="button" className={`card-action-button waiting-action-badge${open ? ' active' : ''}`}
      aria-label={localize('等待状态详情', 'Waiting status details')}
      onPointerEnter={() => {
        clearHoverTimer()
        hoverTimerRef.current = window.setTimeout(() => show(false), 1200)
      }}
      onPointerLeave={() => { clearHoverTimer(); if (!pinned) setOpen(false) }}
      onClick={(event) => {
        event.stopPropagation()
        if (open && pinned) { setPinned(false); setOpen(false); return }
        show(true)
      }}><HourglassOutlined className="waiting-hourglass-icon" /></button>
    {open && createPortal(<div ref={popoverRef} className="waiting-status-popover app-floating-menu app-floating-menu-portal"
      style={position} role="status" onPointerDown={(event) => event.stopPropagation()}
      onPointerEnter={clearHoverTimer} onPointerLeave={() => { if (!pinned) setOpen(false) }}>
      <strong>{localize('该卡片处于等待状态，无法推进', 'This card is waiting and cannot proceed')}</strong>
      <span className="waiting-reasons-label">{localize('等待原因', 'Waiting reasons')}</span>
      <ul>{reasons.map((reason, index) => <li key={`${index}:${reason}`}>{reason}</li>)}</ul>
    </div>, document.body)}
  </>
}

function SourceNoteBadge({ card }: { card: BoardCard }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [details, setDetails] = useState<{ title: string; preview: string } | null>(null)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const clearTimer = (): void => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); timerRef.current = null }
  const show = (pin = false): void => {
    clearTimer()
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setPosition({ left: Math.min(window.innerWidth - 348, Math.max(8, rect.left)), top: rect.bottom + 112 < window.innerHeight ? rect.bottom + 6 : Math.max(8, rect.top - 106) })
    if (pin) setPinned(true)
    setOpen(true)
    if (!card.sourceNoteMissing && !details) void workspaceRepository.loadEntityBacklinks('card', card.id).then((values) => {
      const binding = values.find((value) => value.kind === 'task_binding' && value.sourceId === card.sourceNoteBlockId)
      if (binding) setDetails({ title: binding.sourceTitle, preview: binding.sourcePreview })
    }).catch(() => undefined)
  }
  useEffect(() => {
    if (!open || !pinned) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) { setPinned(false); setOpen(false) }
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [open, pinned])
  useEffect(() => () => clearTimer(), [])
  return <>
    <button ref={triggerRef} type="button" className={`card-action-button icon-only note-task-source-action${card.sourceNoteMissing ? ' missing' : ''}${open ? ' active' : ''}`}
      aria-label={card.sourceNoteMissing ? localize('来源待办已不存在', 'Source task no longer exists') : localize('定位到来源笔记待办', 'Locate source note task')}
      onPointerEnter={() => { clearTimer(); timerRef.current = window.setTimeout(() => show(false), 1200) }}
      onPointerLeave={() => { clearTimer(); if (!pinned) setOpen(false) }}
      onClick={(event) => {
        event.stopPropagation()
        if (card.sourceNoteMissing) { show(true); return }
        navigateToReference({ targetType: 'note_block', targetId: card.sourceNoteBlockId as string })
      }}><FileTextOutlined /></button>
    {open && createPortal(<div ref={popoverRef} className="note-task-source-popover app-floating-menu app-floating-menu-portal" style={position}
      onPointerDown={(event) => event.stopPropagation()} onPointerEnter={clearTimer} onPointerLeave={() => { if (!pinned) setOpen(false) }}>
      <strong>{card.sourceNoteMissing ? localize('来源待办已不存在', 'Source task no longer exists') : localize('该任务由笔记待办生成', 'This task was created from a note task')}</strong>
      {!card.sourceNoteMissing && <p>{details ? `${details.title || localize('未命名笔记', 'Untitled note')} > ${details.preview || localize('空待办', 'Empty task')}` : localize('正在读取来源…', 'Loading source…')}</p>}
      {card.sourceNoteMissing && <p>{localize('任务已保留，并已停止与原待办同步。', 'The task was kept and no longer syncs with its original note task.')}</p>}
    </div>, document.body)}
  </>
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

function CardTimeAction({ card, onChange, iconOnly = false }: {
  card: BoardCard
  onChange: (patch: Partial<Pick<BoardCard, 'availableAt' | 'dueAt'>>) => void
  iconOnly?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const timeFieldsRef = useRef<CardTimeFieldsHandle | null>(null)
  const hasTime = Boolean(card.availableAt || card.dueAt)
  const now = Date.now()
  const startAt = card.availableAt ? new Date(card.availableAt).getTime() : null
  const due = card.dueAt ? formatDue(card.dueAt) : null
  const showStart = startAt !== null && now < startAt
  const display = showStart
    ? { kind: 'start', text: formatDue(card.availableAt!).text, value: card.availableAt! }
    : due
      ? { kind: due.overdue ? 'overdue' : 'due', text: due.text, value: card.dueAt! }
      : card.availableAt
        ? { kind: 'started', text: localize('已开始', 'Started'), value: card.availableAt }
        : null
  const fullTime = display ? new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date(display.value)) : ''
  const timeTooltip = !display
    ? localize('设置卡片时间', 'Set card time')
    : display.kind === 'start'
      ? formatLocalized('状态：未开始\n开始时间：{time}\n点击修改', 'Status: Not started\nStarts: {time}\nClick to change', { time: fullTime })
      : display.kind === 'started'
        ? formatLocalized('状态：已开始\n开始时间：{time}\n点击修改', 'Status: Started\nStarted: {time}\nClick to change', { time: fullTime })
        : display.kind === 'overdue'
          ? formatLocalized('状态：已过期\n截止时间：{time}\n点击修改', 'Status: Overdue\nDue: {time}\nClick to change', { time: fullTime })
          : formatLocalized('状态：已开始\n截止时间：{time}\n点击修改', 'Status: Started\nDue: {time}\nClick to change', { time: fullTime })

  useLayoutEffect(() => {
    if (!open) return
    const popover = popoverRef.current
    const button = buttonRef.current
    if (!popover || !button) return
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
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const closeOnOutsideClick = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)
        && !(target as Element).closest?.('.themed-picker-popover')) requestClose()
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') requestClose()
    }
    document.addEventListener('pointerdown', closeOnOutsideClick, true)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  function requestClose(): void {
    if (timeFieldsRef.current?.validate() === false) return
    setOpen(false)
  }

  function toggle(): void {
    if (open) requestClose()
    else setOpen(true)
  }

  return <div className={`${hasTime ? 'due-action has-value' : 'due-action'}${iconOnly ? ' compact-time-action' : ''}`} ref={containerRef}>
    <button ref={buttonRef} className={`card-action-button due-button${iconOnly ? ' compact-time-button' : display ? ` time-${display.kind}` : ''}`} onClick={toggle}
      title={timeTooltip} aria-label={timeTooltip}>
      {(!display || iconOnly) && <ClockIcon />}
      {display && !iconOnly && <span>{display.text}</span>}
    </button>
    {open && createPortal(<div ref={popoverRef} className="card-time-popover app-floating-menu" style={position} onPointerDown={(event) => event.stopPropagation()}>
      <CardTimeFields ref={timeFieldsRef} card={card} onChange={onChange} className="card-time-action-fields" />
    </div>, document.body)}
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
    <button ref={buttonRef} className={`card-action-button icon-only${open ? ' active' : ''}`}
      onClick={() => setOpen((current) => !current)} data-tooltip={localize('删除 · Backspace', 'Delete · Backspace')} aria-label={localize("删除", "Delete")}>
      <CardActionIcon name="cancel" />
    </button>
    {open && <div ref={popoverRef} popover="manual" className="card-delete-popover app-floating-menu" style={position}
      role="dialog" aria-modal="false" aria-label={localize("确认删除卡片", "Confirm deleting card")} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("确认删除卡片", "Confirm deleting card")}</strong>
      <p>{childCount > 0
        ? formatLocalized('“{title}”将移到已删除，其 {count} 张子卡片会随之隐藏；恢复父卡片后，子卡片仍保持删除前的状态。', '“{title}” will be moved to Deleted, and its {count} child card(s) will be hidden. Restoring the parent preserves their previous states.', { title: title || localize('无标题', 'Untitled'), count: childCount })
        : formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title: title || localize('无标题', 'Untitled') })}</p>
      <div className="card-delete-popover-actions">
        <button autoFocus onClick={() => setOpen(false)}>{localize("取消", "Cancel")}</button>
        <button className="danger" onClick={() => { setOpen(false); onDelete() }}>{localize("确认删除", "Confirm deletion")}</button>
      </div>
    </div>}
  </div>
}

function AssignmentAction({ projects, boards, mode, onAssign }: {
  projects: Project[]
  boards: Board[]
  mode: 'project' | 'board'
  onAssign: (targetBoardId: string) => void
}): React.JSX.Element {
  const { memory, remember } = useAssignmentDestinations()
  const availableProjects = useMemo(() => projects.filter((project) => boards.some((board) => board.projectId === project.id)), [boards, projects])
  const remembered = mode === 'project' ? memory.systemInbox : (() => {
    const scopeProjectId = availableProjects[0]?.id
    const rememberedBoardId = scopeProjectId ? memory.projects?.[scopeProjectId] : undefined
    return scopeProjectId && rememberedBoardId ? { projectId: scopeProjectId, boardId: rememberedBoardId } : undefined
  })()
  const validRememberedProjectId = remembered && availableProjects.some((project) => project.id === remembered.projectId)
    ? remembered.projectId : availableProjects[0]?.id || ''
  const validRememberedBoardId = remembered && boards.some((board) => board.id === remembered.boardId
    && board.projectId === validRememberedProjectId) ? remembered.boardId
    : boards.filter((board) => board.projectId === validRememberedProjectId).sort((a, b) => a.sort - b.sort)[0]?.id || ''
  const [open, setOpen] = useState(false)
  const [projectId, setProjectId] = useState(validRememberedProjectId)
  const availableBoards = useMemo(() => boards.filter((board) => board.projectId === projectId).sort((a, b) => a.sort - b.sort), [boards, projectId])
  const [boardId, setBoardId] = useState(validRememberedBoardId)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState({ left: 8, top: 8, maxHeight: 320 })

  useEffect(() => {
    if (availableProjects.some((project) => project.id === projectId)) return
    setProjectId(availableProjects[0]?.id || '')
  }, [availableProjects, projectId])

  useEffect(() => {
    if (availableBoards.some((board) => board.id === boardId)) return
    setBoardId(availableBoards[0]?.id || '')
  }, [availableBoards, boardId])

  function toggleOpen(): void {
    if (open) { setOpen(false); return }
    setProjectId(validRememberedProjectId)
    setBoardId(validRememberedBoardId)
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const button = buttonRef.current
    const popover = popoverRef.current
    if (!button || !popover) return
    const update = (): void => {
      const anchor = button.getBoundingClientRect()
      const rect = popover.getBoundingClientRect()
      const margin = 8, gap = 6
      const left = Math.min(window.innerWidth - rect.width - margin, Math.max(margin, anchor.right - rect.width))
      const belowSpace = window.innerHeight - anchor.bottom - gap - margin
      const aboveSpace = anchor.top - gap - margin
      const placeBelow = rect.height <= belowSpace || belowSpace >= aboveSpace
      const maxHeight = Math.max(100, placeBelow ? belowSpace : aboveSpace)
      setPosition({ left, top: placeBelow ? anchor.bottom + gap
        : Math.max(margin, anchor.top - gap - Math.min(rect.height, maxHeight)), maxHeight })
    }
    const observer = new ResizeObserver(update)
    observer.observe(popover)
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, projectId])

  return <div className="assignment-action" ref={containerRef}>
    <button ref={buttonRef} className={open ? 'card-action-button icon-only active' : 'card-action-button icon-only'} onClick={toggleOpen}
      data-tooltip={mode === 'project' ? localize('分配项目', 'Assign project') : localize('分配看板', 'Assign kanban')}
      aria-label={mode === 'project' ? localize('分配项目', 'Assign project') : localize('分配看板', 'Assign kanban')}><AssignIcon /></button>
    {open && createPortal(<div ref={popoverRef} className="assignment-popover app-floating-menu app-floating-menu-portal" style={position} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{mode === 'project' ? localize('分配项目', 'Assign project') : localize('分配看板', 'Assign kanban')}</strong>
      {availableProjects.length ? <>
        {mode === 'project' && <label>{localize("项目", "Project")}<select value={projectId} onChange={(event) => {
          const nextProjectId = event.target.value
          setProjectId(nextProjectId)
          setBoardId(boards.filter((board) => board.projectId === nextProjectId).sort((a, b) => a.sort - b.sort)[0]?.id || '')
        }}>{availableProjects.map((project) => <option key={project.id} value={project.id}>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</option>)}</select></label>}
        <label>{localize("看板", "Board")}<select value={boardId} onChange={(event) => setBoardId(event.target.value)}>
          {availableBoards.map((board) => <option key={board.id} value={board.id}>{localizeGeneratedName(board.title, board.titleAutoGenerated)}</option>)}
        </select></label>
        <button className="assignment-confirm" disabled={!boardId} onClick={() => { if (boardId) {
          onAssign(boardId)
          remember(mode === 'project' ? null : projectId, projectId, boardId)
          setOpen(false)
        } }}>{localize("分配", "Assign")}</button>
      </> : <span className="assignment-empty">{localize("请先在项目中创建看板", "Create a board in a project first")}</span>}
    </div>, document.body)}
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
  const childrenByParentId = useMemo(() => {
    const result = new Map<string | null, CardTag[]>()
    for (const tag of tags) {
      if (visibleTagIds && !visibleTagIds.has(tag.id)) continue
      const children = result.get(tag.parentId) || []
      children.push(tag)
      result.set(tag.parentId, children)
    }
    for (const children of result.values()) children.sort((left, right) => left.sort - right.sort)
    return result
  }, [tags, visibleTagIds])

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

  const renderBranch = (parentId: string | null, depth: number): React.ReactNode => (childrenByParentId.get(parentId) || []).map((tag) => {
    const hasChildren = (childrenByParentId.get(tag.id)?.length || 0) > 0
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
    <span className="card-tag-chip-title">{compactName}</span>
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
  const shortcuts = useShortcutSettings()
  const editShortcut = formatShortcut(shortcuts.editCardContent)
  const editLabel = localize('编辑内容', 'Edit details')
  const editTooltip = editShortcut ? formatLocalized('编辑内容 · {shortcut}', 'Edit details · {shortcut}', { shortcut: editShortcut }) : editLabel
  const statusFeedback = useCardStatusFeedback()
  const { card } = props
  const childCreationDisabled = card.repeatEnabled || card.repeatInstance || card.status === 'done'
  const childCreationLabel = card.repeatEnabled || card.repeatInstance
    ? localize('子卡片通过重复规则生成，不允许手动添加', 'Child cards are generated by the recurrence and cannot be added manually')
    : card.status === 'done'
      ? localize('父卡片已完成，请先重新打开再添加子卡片', 'The parent card is completed. Reopen it before adding a subcard')
      : localize('添加子卡片', 'Add child card')
  const childShortcut = formatShortcut(shortcuts.newChildCard)
  const childTooltip = childCreationDisabled || !childShortcut ? childCreationLabel
    : formatLocalized('添加子卡片 · {shortcut}', 'Add child card · {shortcut}', { shortcut: childShortcut })
  const [optimisticStatus, setOptimisticStatus] = useState<BoardCard['status'] | null>(null)
  const displayedStatus = optimisticStatus || card.status
  const cyclePendingRef = useRef(false)
  useEffect(() => {
    if (optimisticStatus && card.status === optimisticStatus) setOptimisticStatus(null)
  }, [card.status, optimisticStatus])
  const cycleWithImmediateFeedback = (): void => {
    if (props.executionCheck) {
      if (props.executionCheck.status === 'error') props.executionCheck.retry()
      return
    }
    if (cyclePendingRef.current) return
    const completing = card.status === 'in_progress' && !props.startBlockers.length
    if (completing) setOptimisticStatus('done')
    cyclePendingRef.current = true
    void Promise.resolve(props.onCycle()).finally(() => {
      cyclePendingRef.current = false
      // A cancelled confirmation or failed validation leaves the authoritative
      // status unchanged, so return the visual control to that status.
      window.setTimeout(() => setOptimisticStatus(null), 0)
    })
  }
  const { t } = useLanguage()
  const displayTitle = localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated || !card.title)
  const repeatUnitLabel = ({ minute: localize('分钟', 'minute(s)'), hour: localize('小时', 'hour(s)'), day: localize('天', 'day(s)'), week: localize('周', 'week(s)'), month: localize('月', 'month(s)') } as Record<RepeatUnit, string>)[card.repeatUnit]
  const instanceTriggerTime = card.repeatInstance ? (card.triggerAt || card.dueAt) : null
  const instanceTriggerLabel = instanceTriggerTime
    ? formatTriggerDateTime(instanceTriggerTime, card.repeatCycleUnit || card.repeatUnit)
    : ''
  const pomodoroCount = card.pomodoroCount > 0 ? card.pomodoroCount : card.focusMinutes / 50
  const hasFocusStats = card.focusMinutes > 0 || card.pomodoroCount > 0
  const focusMinutesText = Number.isInteger(card.focusMinutes) ? String(card.focusMinutes) : card.focusMinutes.toFixed(1)
  const focusTooltip = hasFocusStats
    ? formatLocalized('开始任务推进 · 已累计 {pomodoros} 个番茄，共 {minutes} 分钟', 'Start task focus · {pomodoros} pomodoros, {minutes} minutes total', { pomodoros: formatFocusDecimal(pomodoroCount), minutes: focusMinutesText })
    : localize('开始任务推进', 'Start task focus')
  const waitingHint = card.status === 'in_progress' && props.startBlockers.length
    ? formatLocalized('等待：\n{reasons}', 'Waiting:\n{reasons}', {
      reasons: props.startBlockers.map((reason) => `• ${reason}`).join('\n')
    })
    : ''
  const currentStatusLabel = waitingHint ? localizeCardStatus('waiting') : localizeCardStatus(displayedStatus)
  const targetStatusLabel = displayedStatus === 'in_progress' ? localizeCardStatus('done') : localizeCardStatus('in_progress')
  const repeatTaskBadgeTooltip = props.repeatTaskBadgeTooltip
    || (card.repeatInstance && instanceTriggerLabel
      ? formatLocalized('该卡片为重复任务。\n实例触发时间：{time}', 'This is a recurring task.\nInstance trigger time: {time}', { time: instanceTriggerLabel })
      : t('重复任务', 'Repeat task'))
  const statusTransitionTooltip = formatLocalized('当前状态：{current}{details}', 'Current status: {current}{details}', { current: currentStatusLabel, details: waitingHint ? `\n\n${waitingHint}` : '' })
  const specialCardTypeLabel = card.repeatEnabled
    ? localize('重复规则', 'Recurrence rule')
    : card.isDirectory
      ? localize('目录', 'Directory')
      : card.kind === 'note'
        ? localize('笔记', 'Note')
        : null
  const specialCardStatusTooltip = specialCardTypeLabel
    ? `${formatLocalized('卡片类型：{type}', 'Card type: {type}', { type: specialCardTypeLabel })}\n${statusTransitionTooltip}`
    : statusTransitionTooltip
  const assignedTags = props.tags.filter((tag) => card.tagIds.includes(tag.id))
  const [editingField, setEditingField] = useState<'title' | 'content' | null>(null)
  const [titleDraft, setTitleDraft] = useState(displayTitle)
  const [contentDraft, setContentDraft] = useState(card.content)
  const [contentExpanded, setContentExpanded] = useState(false)
  const [contentTruncated, setContentTruncated] = useState(false)
  const [references, setReferences] = useState<CardReference[] | null>(null)
  useEffect(() => {
    if (references === null) return
    let active = true
    const reload = (): void => { void workspaceRepository.loadCardReferences(card.id).then((values) => {
      if (active) setReferences(values)
    }).catch(() => undefined) }
    window.addEventListener('yishankanban:reference-relations-changed', reload)
    return () => { active = false; window.removeEventListener('yishankanban:reference-relations-changed', reload) }
  }, [card.id, references === null])
  const [referencePreview, setReferencePreview] = useState<{ reference: CardReference; anchor: DOMRect } | null>(null)
  const referencePreviewTimerRef = useRef<number | null>(null)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const contentInputRef = useRef<HTMLTextAreaElement | null>(null)
  const contentDisplayRef = useRef<HTMLElement | null>(null)
  const contentScrollRef = useRef<{ container: HTMLElement; scrollTop: number } | null>(null)
  const closeDraftRef = useRef<{ cardId: string; field: 'title' | 'content'; value: string } | null>(null)

  useEffect(() => {
    if (!editingField) return
    const submitDraft = (): void => {
      // Closing a native window/Command+Q need not blur the active input.
      // Keep the editor open so a failed save can be retried without losing it.
      if (editingField === 'title') {
        const title = (titleInputRef.current?.value ?? titleDraft).trim()
        const previous = closeDraftRef.current
        if (title && (title !== displayTitle || previous?.cardId === card.id && previous.field === 'title')) {
          closeDraftRef.current = { cardId: card.id, field: 'title', value: title }
          props.onUpdateText({ title })
        }
      } else if (editingField === 'content') {
        const content = (contentInputRef.current?.value ?? contentDraft).trim()
        const previous = closeDraftRef.current
        if (content !== card.content || previous?.cardId === card.id && previous.field === 'content') {
          closeDraftRef.current = { cardId: card.id, field: 'content', value: content }
          props.onUpdateText({ content })
        }
      }
    }
    window.addEventListener('yishankanban:flush-before-close', submitDraft)
    return () => window.removeEventListener('yishankanban:flush-before-close', submitDraft)
  }, [editingField, titleDraft, contentDraft, displayTitle, card.id, card.content, props.onUpdateText])

  useEffect(() => () => {
    if (referencePreviewTimerRef.current !== null) window.clearTimeout(referencePreviewTimerRef.current)
  }, [])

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

  function canUseSelectedCardArea(source: HTMLElement, pointerDetail: number): boolean {
    if (props.selected) return true
    const cardElement = source.closest<HTMLElement>('.card-item[data-page-focus-type="card"]')
    if (!cardElement) return true
    // Keyboard activation has no preceding pointer capture. In that case the
    // current selection class is authoritative. Pointer activation consumes
    // the pre-selection snapshot written by App's capture handler.
    if (pointerDetail === 0) return cardElement.classList.contains('current-page-focus')
    const wasSelected = cardElement.dataset.pageFocusWasSelected === 'true'
    delete cardElement.dataset.pageFocusWasSelected
    return wasSelected
  }

  function loadReferences(): void {
    if (references === null) void workspaceRepository.loadCardReferences(card.id).then(setReferences).catch(() => setReferences([]))
  }

  function removeReference(reference: CardReference): void {
    void workspaceRepository.removeCardReference(card.id, reference.targetType, reference.targetId, reference.kind).then(() => {
      setReferences((current) => current?.filter((value) => value.targetType !== reference.targetType
        || value.targetId !== reference.targetId || value.kind !== reference.kind) || [])
      notifyReferenceRelationsChanged()
    }).catch(() => undefined)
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

  const draggable = !props.virtualNoteGroup && !props.minimal && !editingField && !props.disableDrag
    && (props.todayOrderOnly || !card.repeatInstance)
  return <article data-today-drop={props.todayDropEdge} data-search-key={`card:${card.id}`} data-page-focus-type="card" data-page-focus-id={card.id}
    data-card-editor-trigger={props.minimal ? '' : undefined} className={`card-item status-${displayedStatus}${statusFeedback.cardIds.has(card.id) ? ' status-change-feedback' : ''}${card.kind === 'note' ? ' note-card' : ''}${props.virtualNoteGroup ? ' virtual-note-task-group-card' : ''}${props.minimal ? ' minimal' : ''}${props.embedded ? ' embedded-child' : ''}${props.focus ? ' focusing' : ''}${props.dragging ? ' dragging' : ''}${props.dragTarget ? ' drag-target' : ''}${props.selected ? ' current-page-focus' : ''}`}
    role={props.minimal ? 'button' : undefined} tabIndex={props.minimal ? 0 : undefined}
    aria-current={props.selected ? 'true' : undefined}
    onClick={props.minimal ? (event) => (props.onOpenDetails || props.onEdit)(event.currentTarget.getBoundingClientRect()) : undefined}
    onKeyDown={props.minimal ? (event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); (props.onOpenDetails || props.onEdit)(event.currentTarget.getBoundingClientRect()) } } : undefined}
    draggable={draggable} onDragStart={(event) => {
      if (!draggable) { event.preventDefault(); return }
      event.stopPropagation()
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(props.todayOrderOnly ? 'application/x-yishankanban-today' : 'text/x-yishankanban-card', card.id)
      setScaledDragPreview(event, event.currentTarget)
      props.onDragStart()
    }} onDragEnd={(event) => { event.stopPropagation(); props.onDragEnd() }}
    onDragEnter={(event) => { event.preventDefault(); event.stopPropagation(); props.onDragEnter() }}
    onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move' }}
    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); props.onDrop() }}>
    <div className="card-main-row">
      {props.virtualNoteGroup
        ? <span className="card-kind-status note virtual-note-task-group"
          data-tooltip={localize('笔记待办虚拟父卡片', 'Virtual parent card for note todos')}
          aria-label={localize('笔记待办虚拟父卡片', 'Virtual parent card for note todos')}>
          <FileTextOutlined className="card-kind-symbol" />
        </span>
        : props.executionCheck
        ? <button className="status-check execution-check-pending"
          disabled={props.executionCheck.status === 'loading'}
          onClick={(event) => { event.stopPropagation(); props.executionCheck?.retry() }}
          data-tooltip={props.executionCheck.status === 'error'
            ? localize('执行条件加载失败，点击重试', 'Execution check failed. Retry')
            : localize('正在确认执行条件…', 'Checking execution conditions…')}
          aria-label={props.executionCheck.status === 'error'
            ? localize('执行条件加载失败，点击重试', 'Execution check failed. Retry')
            : localize('正在确认执行条件…', 'Checking execution conditions…')} />
        : card.repeatEnabled
        ? <span className="card-kind-status recurrence-rule" title={specialCardStatusTooltip}>
          <SyncOutlined className="card-kind-symbol" />
          <button className={`status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`} onClick={cycleWithImmediateFeedback}
            aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })} />
        </span>
        : card.isDirectory
        ? <span className="card-kind-status directory" title={specialCardStatusTooltip}>
          <FolderOutlined className="card-kind-symbol" />
          <button className={`status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`} onClick={cycleWithImmediateFeedback}
            aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })} />
        </span>
        : card.kind === 'note'
          ? <span className="card-kind-status note" title={specialCardStatusTooltip}>
            <FileTextOutlined className="card-kind-symbol" />
            <button className={`status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`} onClick={cycleWithImmediateFeedback}
              aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })} />
          </span>
          : <button className={`status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`}
            onClick={(event) => { if (props.minimal) event.stopPropagation(); cycleWithImmediateFeedback() }}
            title={statusTransitionTooltip} aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })} />}
      <div className="card-copy">
        {props.minimal
          ? <span className="card-inline-display title">{displayTitle}</span>
          : editingField === 'title'
          ? <input ref={titleInputRef} className="card-inline-input title" autoFocus value={titleDraft} maxLength={100} aria-label={localize("编辑卡片标题", "Edit card title")}
            onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => setTitleDraft(event.target.value)} onBlur={finishTitleEdit}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setTitleDraft(displayTitle); setEditingField(null); if (props.autoEditField) props.onAutoEditComplete() } }} />
          : <button className="card-inline-display title" onClick={(event) => {
            event.stopPropagation()
            if (props.onActivate) { props.onActivate(); return }
            if (props.virtualNoteGroup && card.sourceNoteId) {
              navigateToReference({ targetType: 'note', targetId: card.sourceNoteId })
              return
            }
            if (!canUseSelectedCardArea(event.currentTarget, event.detail)) return
            if (card.kind === 'note') props.onEditContent(event.currentTarget.getBoundingClientRect())
            else setEditingField('title')
          }}
            data-tooltip={!props.virtualNoteGroup && props.selected ? localize('点击编辑', 'Click to edit') : undefined}
            onDoubleClick={(event) => event.stopPropagation()}>{displayTitle}</button>}
        {card.repeatInstance && instanceTriggerLabel
          ? <small className="repeat-instance-title-id"
            data-tooltip={localize('这是重复实例 ID', 'This is the recurrence instance ID')}
            aria-label={formatLocalized('重复实例 ID：{id}', 'Recurrence instance ID: {id}', { id: instanceTriggerLabel })}>
            {instanceTriggerLabel}
          </small>
          : null}
        {!props.minimal && card.noteArchivedAt && <div className="card-title-badges">
          {card.noteArchivedAt && <span className="card-type-badge directory">{localize('已归档', 'Archived')}</span>}
        </div>}
      </div>
      {!props.minimal && props.virtualNoteGroup && card.sourceNoteId && <button type="button"
        className="card-action-button icon-only virtual-note-source-action"
        data-tooltip={localize('跳转到原始笔记', 'Go to original note')}
        aria-label={localize('跳转到原始笔记', 'Go to original note')}
        onClick={(event) => {
          event.stopPropagation()
          navigateToReference({ targetType: 'note', targetId: card.sourceNoteId as string })
        }}><FileTextOutlined /></button>}
      {!props.minimal && !props.virtualNoteGroup && <button className="icon-button card-edit-button" data-card-editor-trigger
        onClick={(event) => props.onEdit(event.currentTarget.getBoundingClientRect())} title={localize("编辑卡片", "Edit card")} aria-label={localize("编辑卡片", "Edit card")}><MoreIcon /></button>}
      {!props.minimal && !props.virtualNoteGroup && !card.isDirectory && <button className={card.flagged ? 'flag-button active' : 'flag-button'} onClick={props.onFlag} title={localize("重要", "Important")} aria-label={localize("重要", "Important")}><FlagIcon filled={card.flagged} /></button>}
    </div>
    {!props.minimal && (editingField === 'content' || card.content) && <div className="card-content-row">
      {editingField === 'content'
        ? <textarea ref={contentInputRef} className="card-inline-input content" value={contentDraft} rows={1} aria-label={localize("编辑卡片内容", "Edit card details")}
          onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
          onChange={(event) => { setContentDraft(event.target.value); resizeInlineTextarea(event.currentTarget) }} onBlur={finishContentEdit}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
              event.preventDefault()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') {
              setContentDraft(card.content)
              setEditingField(null)
              if (props.autoEditField) props.onAutoEditComplete()
            }
          }} />
        : <div className="card-content-wrap" data-tooltip={contentTruncated ? localize('点击展开', 'Click to expand') : formatLocalized('点击编辑 · {shortcut}', 'Click to edit · {shortcut}', { shortcut: formatShortcut(shortcuts.editCardContent) })}>
          {card.kind === 'note' ? <div ref={(element) => { contentDisplayRef.current = element }} className={contentExpanded ? 'card-inline-display content note-markdown-content expanded' : 'card-inline-display content note-markdown-content'}
            role="button" tabIndex={0}
            onClick={(event) => {
              event.stopPropagation()
              if (props.onActivate) { props.onActivate(); return }
              if (!canUseSelectedCardArea(event.currentTarget, event.detail)) return
              if (contentTruncated && !contentExpanded) {
                setContentExpanded(true)
                return
              }
              props.onEditContent(event.currentTarget.getBoundingClientRect())
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              if (props.onActivate) { props.onActivate(); return }
              if (!canUseSelectedCardArea(event.currentTarget, 0)) return
              if (contentTruncated && !contentExpanded) {
                setContentExpanded(true)
                return
              }
              props.onEditContent(event.currentTarget.getBoundingClientRect())
            }} onDoubleClick={(event) => event.stopPropagation()}>
            <NoteMarkdownPreview markdown={card.content} />
          </div> : <button ref={(element) => { contentDisplayRef.current = element }} className={contentExpanded ? 'card-inline-display content expanded' : 'card-inline-display content'}
            onClick={(event) => {
              event.stopPropagation()
              if (!canUseSelectedCardArea(event.currentTarget, event.detail)) return
              if (contentTruncated && !contentExpanded) { setContentExpanded(true); return }
              startContentEdit(event.currentTarget)
            }} onDoubleClick={(event) => event.stopPropagation()}>{card.content}</button>}
        </div>}
    </div>}
    {!props.minimal && card.kind === 'task' && (references === null ? (card.referenceCount || 0) > 0 : references.length > 0) && <div className="card-reference-row">
      <strong className="card-reference-label">{localize('关联笔记', 'Related notes')}</strong>
      {references === null
        ? <button type="button" onClick={(event) => { event.stopPropagation(); loadReferences() }}>
          {localize(`引用 ${card.referenceCount || 0}`, `References ${card.referenceCount || 0}`)}
        </button>
        : references.map((reference) => <span key={`${reference.targetType}:${reference.targetId}`} className="card-reference-chip"
          title={`${reference.title}${reference.preview ? `\n${reference.preview}` : ''}`}>
          <button type="button" className="card-reference-open" disabled={!reference.title && !reference.preview}
            onPointerEnter={(event) => {
              const anchor = event.currentTarget.getBoundingClientRect()
              if (referencePreviewTimerRef.current !== null) window.clearTimeout(referencePreviewTimerRef.current)
              referencePreviewTimerRef.current = window.setTimeout(() => setReferencePreview({ reference, anchor }), 1200)
            }}
            onPointerLeave={() => {
              if (referencePreviewTimerRef.current !== null) window.clearTimeout(referencePreviewTimerRef.current)
              referencePreviewTimerRef.current = null
              setReferencePreview(null)
            }}
            onClick={(event) => { event.stopPropagation(); navigateToReference(reference) }}>
            <b>↗</b><span>{reference.title || reference.preview || localize('引用目标不可用', 'Reference unavailable')}</span>
          </button>
          <button type="button" onClick={(event) => { event.stopPropagation(); removeReference(reference) }}
            aria-label={localize('移除引用', 'Remove reference')}>×</button>
        </span>)}
    </div>}
    {!props.minimal && assignedTags.length > 0 && <div className="card-tags" aria-label={localize("卡片 Tag", "Card tags")}>
      {assignedTags.map((tag) => <CardTagChip key={tag.id} tag={tag} tags={props.tags}
        compact={assignedTags.length > 1}
        onRemove={() => props.onSetTags(card.tagIds.filter((tagId) => tagId !== tag.id))}
        onReplace={(tagId) => props.onSetTags([...card.tagIds.filter((currentId) => currentId !== tag.id && currentId !== tagId), tagId])} />)}
    </div>}
    {!props.minimal && !props.virtualNoteGroup && <div className="card-actions">
      <div className="card-actions-left">
        {card.kind === 'task' && card.sourceNoteBlockId && <SourceNoteBadge card={card} />}
        {props.showRepeatTaskBadge
          ? <RepeatInstanceBadge details={props.repeatTaskBadgeDetails} fallback={repeatTaskBadgeTooltip} />
          : card.isDirectory && props.onAddDirectoryChild
            ? <CompactCreateMenu className="card-action-button child-action-button icon-only" title={childCreationLabel} tooltip={childTooltip}
              disabled={childCreationDisabled} options={[
                { label: localize('添加子任务', 'Add subtask'), onSelect: props.onAddChild },
                { label: localize('添加子目录', 'Add subdirectory'), onSelect: props.onAddDirectoryChild }
              ]} />
            : <button className="card-action-button child-action-button icon-only" onClick={props.onAddChild}
              disabled={childCreationDisabled}
              title={childTooltip} aria-label={childCreationLabel}><PlusOutlined /></button>}
        <div className="card-actions-optional">
          <div className="card-actions-middle">
            {card.kind === 'task' && !card.isDirectory && (waitingHint
              ? <WaitingStatusBadge reasons={props.startBlockers} />
              : <button className={`card-action-button focus-action${hasFocusStats ? ' has-value' : ' icon-only'}`} onClick={props.onStartFocus} disabled={Boolean(props.executionCheck)}
                data-tooltip={focusTooltip} aria-label={focusTooltip}>
                <CardActionIcon name="focus" />
                {hasFocusStats && <span>{formatFocusDecimal(pomodoroCount)}</span>}
              </button>)}
            <button className="card-action-button icon-only content-action" onClick={(event) => card.kind === 'note' ? props.onEditContent(event.currentTarget.getBoundingClientRect()) : startContentEdit(event.currentTarget)} data-tooltip={editTooltip} aria-label={editLabel}><CardTextIcon /></button>
          </div>
          <div className="card-actions-tag">
            <CardTagAction tags={props.tags} selectedIds={card.tagIds} onAdd={(tagId) => props.onSetTags([...card.tagIds, tagId])} />
          </div>
        </div>
        <DeleteCardAction title={displayTitle} childCount={props.childCount} onDelete={props.onDelete} />
        {props.onAssign && props.assignmentProjects && props.assignmentBoards && <AssignmentAction
          projects={props.assignmentProjects} boards={props.assignmentBoards} mode={props.assignmentMode || 'board'} onAssign={props.onAssign} />}
        {props.supplementaryActions}
      </div>
      <div className="card-actions-right">
        {card.kind === 'task' && !props.hideDueDateAction && !card.isDirectory && !card.repeatEnabled && <CardTimeAction card={card} onChange={props.onSetTime} iconOnly={props.compactTimeAction} />}
      </div>
    </div>}
    {!props.minimal && (props.childCount > 0 || card.isDirectory) && <div className="child-section-header">
      <div className="child-stats">
        {card.repeatEnabled && <span className="repeat-frequency">{localize("↻ 每", "↻ Every")}{card.repeatInterval} {repeatUnitLabel}</span>}
        <span>{localize("共", "Total")}{props.childCount}</span>
        {(card.isDirectory || card.kind === 'task') && <span className="child-completed">{localize("完成", "Done")}{props.completedChildCount}</span>}
        {(card.isDirectory || card.kind === 'task') && <span className="child-overdue">{localize("过期", "Overdue")}{props.overdueChildCount}</span>}
        {(card.isDirectory || card.kind === 'task') && !props.hideChildDisplayControl && <ChildDisplayAction value={props.childDisplay} onChange={props.onSetChildDisplay} />}
      </div>
      {props.childCount > 0 && <div className="child-collapse-rule">
          <button type="button" className={`child-collapse-toggle${props.collapsed ? '' : ' expanded'}`}
            onClick={props.onToggleCollapse}
            aria-label={props.collapsed ? localize('展开子卡片', 'Expand child cards') : localize('折叠子卡片', 'Collapse child cards')}><RightOutlined /></button>
          <span />
        </div>}
    </div>}
    {!props.minimal && props.children}
    {referencePreview && createPortal(<aside className="card-reference-preview app-floating-menu app-floating-menu-portal"
      style={{ left: Math.min(referencePreview.anchor.left, window.innerWidth - 370), top: Math.min(referencePreview.anchor.bottom + 6, window.innerHeight - 180) }}>
      <small>{referencePreview.reference.targetType === 'note_block' ? localize('笔记内容块', 'Note block')
        : referencePreview.reference.targetType === 'note' ? localize('笔记', 'Note') : localize('任务卡片', 'Task card')}</small>
      <strong>{referencePreview.reference.title || localize('引用目标不可用', 'Reference unavailable')}</strong>
      {referencePreview.reference.preview && <p>{referencePreview.reference.preview}</p>}
    </aside>, document.body)}
  </article>
}
