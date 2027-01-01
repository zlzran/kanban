import { TaskImageEditor, TaskBody, imageFiles, type TaskInput } from './TaskImageEditor'
import { hasCardText } from '../../domain/cardTitle'
import { useTitleEdits } from '../../hooks/useTitleEdits'
import { useFloatingMenu } from '../../hooks/useContextMenuPosition'
import { TagRules, addChoice, rootOf } from '../tags/TagRules'
import { useContext } from 'react'
import { TagDisclosure, useTagFolds } from '../tags/TagDisclosure'
import { matchingTags, tagPath } from '../../domain/tagTree'
import { Pause, Up } from '../../components/icons/Glyph'
import { useCardFocusPanel } from '../focus/CardFocusPanel'
import { focusDisplayMs } from '../../../../shared/utils/focusClock'
import { homeOwner } from '../../../../shared/noteHome'
import { subscribeEntities } from '../../platform/entitySubscriptions'
import { formatLocalized, localize, localizeCardStatus, localizeGeneratedName, localizeLocationPath, useLanguage } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileTextOutlined, FolderOutlined, PlusOutlined, RecurrenceRuleIcon, RightOutlined, SyncOutlined, TagOutlined } from '../../components/icons/Glyph'
import { TaskStateIcon, AssignIcon, CardActionIcon, CardTextIcon, ClockIcon, ReminderBellIcon, ExecutionModeIcon, EyeIcon, FlagIcon, MoreIcon } from '../../components/icons/AppIcons'
import { formatDuration, formatFocusTime, generatedRecurrenceRuleIdOf, nextCardControlStatus, setScaledDragPreview } from '../../../../shared/utils'
import { CARD_FILTER_OPTIONS, formatDue } from './cardDisplayUtils'
import { useInlineEdit } from '../../contexts/InlineEditContext'
import { useShortcutSettings } from '../../contexts/ShortcutSettingsContext'
import { STATUS_FEEDBACK_MS, useCardStatusFeedback } from '../../contexts/CardStatusFeedbackContext'
import NoteMarkdownPreview from '../notes/NoteMarkdownPreview'
import { formatShortcut } from '../../utils/shortcuts'
import CardTimeFields, { type CardTimeFieldsHandle } from './CardTimeFields'
import { formatTriggerDateTime } from '../../domain/cardLifecycle'
import { useAssignmentDestinations } from '../../contexts/AssignmentDestinationContext'
import type { CardReference } from '../../../../shared/types'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { navigateToReference, notifyReferenceRelationsChanged } from '../notes/referenceNavigation'
import { CompactCreateMenu } from './CompactCreateMenu'

const collapsedTagLimit = 4

interface CardItemProps {
  card: BoardCard; tags: CardTag[]; isChild: boolean; childCount: number; completedChildCount: number; overdueChildCount: number
  startBlockers: string[]
  executionCheck?: import('../../../../shared/utils/executionContexts').ExecutionCheck
  dragging: boolean; dragTarget: boolean
  disableDrag?: boolean
  todayOrderOnly?: boolean
  focusIconOnly?: boolean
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
  hidePendingCompletion?: boolean
  onEdit: (anchor: DOMRect) => void; onEditContent: (anchor: DOMRect) => void; onCycle: () => void | Promise<unknown>; onUpdateText: (patch: Pick<BoardCard, 'title'> | Pick<BoardCard, 'content'>) => void | Promise<unknown>
  onSetTags: (tagIds: string[]) => void
  onFlag: () => void; onDelete: () => void; onSetTime: (patch: Partial<Pick<BoardCard, 'availableAt' | 'dueAt'>>) => void; onAddChild: () => void
  onAddDirectoryChild?: () => void
  onSetChildMode?: (mode: BoardCard['childMode']) => void
  onToggleCollapse: () => void; onSetChildDisplay: (display: ChildDisplay) => void; onStartFocus: () => void
  onDragStart: () => void; onDragEnd: () => void; onDragEnter: () => void; onDrop: () => void
}

function RepeatInstanceBadge({ details, fallback, ruleId }: {
  ruleId: string | null
  details?: { rulePath: string; triggerInstance: string }
  fallback: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? triggerRef : null, 'start', 'below')
  const hoverTimerRef = useRef<number | null>(null)

  const clearHoverTimer = (): void => {
    if (hoverTimerRef.current === null) return
    window.clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = null
  }
  const show = (pin = false): void => {
    clearHoverTimer()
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
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setPinned(false)
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', close, true)
    return () => {
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', close, true)
    }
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
      role={pinned ? "dialog" : "status"} onClick={event => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}
      onPointerEnter={clearHoverTimer} onPointerLeave={() => { if (!pinned) setOpen(false) }}>
      {details ? <>
        <strong>{localize('该卡片为重复任务子卡片', 'This card is a recurring task subcard')}</strong>
        <p><span>{localize('对应重复规则卡片为', 'Recurrence rule card')}</span><b>{details.rulePath}</b></p>
        <p><span>{localize('触发实例', 'Triggered instance')}</span><b>{details.triggerInstance || localize('未知', 'Unknown')}</b></p>
      </> : <strong>{fallback}</strong>}
      {ruleId && <p><span>{localize('重复规则 ID', 'Recurrence rule ID')}</span><b style={{ overflowWrap: 'anywhere', userSelect: 'text' }}>{ruleId}</b></p>}
    </div>, document.body)}
  </>
}

function SourceNoteBadge({ card }: { card: BoardCard }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [details, setDetails] = useState<{ title: string; preview: string } | 'unavailable' | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? triggerRef : null, 'start', 'below')
  const timerRef = useRef<number | null>(null)
  const clearTimer = (): void => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); timerRef.current = null }
  const show = (pin = false): void => {
    clearTimer()
    if (pin) setPinned(true)
    setOpen(true)
  }
  useEffect(() => {
    if (!open || card.sourceNoteMissing) return
    let active = true
    setDetails(null)
    const timeout = window.setTimeout(() => {
      if (active) setDetails('unavailable')
    }, 5000)
    void workspaceRepository.loadEntityBacklinks('card', card.id).then((values) => {
      if (!active) return
      const binding = values.find(value => value.kind === 'task_binding' && value.sourceId === card.sourceNoteBlockId)
      if (!binding) setDetails('unavailable')
      else {
        const owner = homeOwner(binding.sourceNoteId || '')
        const path = binding.sourcePath || binding.sourceTitle
        const source = owner?.kind === 'kanban' && path.endsWith(' / ' + binding.sourceTitle)
          ? path.slice(0, -binding.sourceTitle.length - 3) : path
        // Localize reserved path segments before attaching the home label.
        const suffix = owner?.kind === 'kanban' ? localize(' · 看板主页', ' · Kanban home')
          : owner ? localize(' · 目录主页', ' · Directory home') : ''
        setDetails({ title: localizeLocationPath(source) + suffix, preview: binding.sourcePreview })
      }
    }).catch(() => {
      if (active) setDetails('unavailable')
    }).finally(() => window.clearTimeout(timeout))
    return () => { active = false; window.clearTimeout(timeout) }
  }, [open, card.id, card.sourceNoteBlockId, card.sourceNoteMissing])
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
        clearTimer()
        setPinned(false)
        setOpen(false)
        navigateToReference({ targetType: 'note_block', targetId: card.sourceNoteBlockId as string,
          taskSource: { noteId: card.sourceNoteId, missing: card.sourceNoteMissing } })
      }}><FileTextOutlined /></button>
    {open && createPortal(<div ref={popoverRef} className="note-task-source-popover app-floating-menu app-floating-menu-portal"
      onPointerDown={(event) => event.stopPropagation()} onPointerEnter={clearTimer} onPointerLeave={() => { if (!pinned) setOpen(false) }}>
      <strong>{card.sourceNoteMissing ? localize('来源待办已不存在', 'Source task no longer exists') : localize('该任务由笔记待办生成', 'This task was created from a note task')}</strong>
      {!card.sourceNoteMissing && <p>{details === 'unavailable'
        ? localize('暂时无法读取来源，请重新悬停重试。', 'Source unavailable. Hover again to retry.')
        : details ? `${details.title || localize('未命名笔记', 'Untitled note')} > ${details.preview || localize('空待办', 'Empty task')}` : localize('正在读取来源…', 'Loading source…')}</p>}
      {!card.sourceNoteMissing && <p>{localize('点击笔记图标，跳转到笔记中对应的待办。', 'Click the note icon to jump to the original to-do in the note.')}</p>}
      {card.sourceNoteMissing && <p>{localize('任务已保留，并已停止与原待办同步。', 'The task was kept and no longer syncs with its original note task.')}</p>}
    </div>, document.body)}
  </>
}

function ChildModeButton({ mode, onChange }: {
  mode: BoardCard['childMode']; onChange: (mode: BoardCard['childMode']) => void
}): React.JSX.Element {
  const serial = mode === 'serial'
  const hint = serial
    ? localize('当前为顺序执行，点击切换为并行执行', 'Sequential execution. Click to switch to parallel.')
    : localize('当前为并行执行，点击切换为顺序执行', 'Parallel execution. Click to switch to sequential.')
  return <button type="button" draggable={false} className={`child-mode-button ${mode}`}
    aria-label={localize('子卡片执行方式', 'Subcard execution') + ' · ' + hint} data-tooltip={hint}
    onClick={event => { event.stopPropagation(); onChange(serial ? 'parallel' : 'serial') }}>
    <ExecutionModeIcon mode={mode} />
  </button>
}

function ChildDisplayAction({ value, onChange }: { value: ChildDisplay; onChange: (value: ChildDisplay) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? buttonRef : null, 'center', 'below')
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (event: Event): void => {
      if (!popoverRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); return }
    setOpen(true)
  }

  return <div className="child-display-action" ref={containerRef}>
    <button ref={buttonRef} className={open ? 'child-display-button active' : 'child-display-button'} onClick={toggle}
      data-tooltip={localize("子卡片状态", "Subcard status")} aria-label={localize("子卡片状态", "Subcard status")}><EyeIcon /></button>
    {open && createPortal(<div ref={popoverRef} className="board-display-popover app-floating-menu" role="group" aria-label={localize("子卡片状态", "Subcard status")} onPointerDown={(event) => event.stopPropagation()}>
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
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? buttonRef : null, 'end', 'above')
  const timeFieldsRef = useRef<CardTimeFieldsHandle | null>(null)
  const [hasReminder, setHasReminder] = useState(Boolean(card.reminderCount))
  useEffect(() => {
    setHasReminder(Boolean(card.reminderCount))
    let version = 0
    const refresh = (): void => {
      const current = ++version
      void workspaceRepository.loadCardReminderSettings(card.id).then((specs) => {
        if (version === current) setHasReminder(specs.length > 0)
      }).catch(() => { /* retain last known state */ })
    }
    const committed = (event: Event): void => {
      const count = (event as CustomEvent<Map<string, number>>).detail.get(card.id)
      if (count === undefined) return
      version++
      setHasReminder(count > 0)
    }
    window.addEventListener('yishankanban:reminder-counts', committed)
    const stop = subscribeEntities(['reminder_settings'], refresh,
      card.generatedByRuleId ? [card.id, card.generatedByRuleId] : [card.id])
    return () => {
      version++
      stop()
      window.removeEventListener('yishankanban:reminder-counts', committed)
    }
  }, [card.id, card.generatedByRuleId, card.reminderCount])
  const hasTime = Boolean(card.availableAt || card.dueAt || hasReminder)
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
    {hasReminder && <button type="button" className="card-action-button reminder-action" onClick={toggle}
      aria-label={localize('编辑提醒', 'Edit reminders')} title={localize('编辑提醒', 'Edit reminders')}><ReminderBellIcon /></button>}
    {open && createPortal(<div ref={popoverRef} className="card-time-popover app-floating-menu" onPointerDown={(event) => event.stopPropagation()}>
      <CardTimeFields ref={timeFieldsRef} card={card} onChange={onChange} className="card-time-action-fields" />
    </div>, document.body)}
  </div>
}

function DeleteCardAction({ occurrence, title, childCount, onDelete }: { occurrence: boolean; title: string; childCount: number; onDelete: () => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? buttonRef : null, 'end', 'below')

  useLayoutEffect(() => {
    if (!open) return
    const popover = popoverRef.current
    const button = buttonRef.current
    if (!popover || !button) return
    popover.focus({ preventScroll: true })
    return () => {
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
    {open && <div ref={popoverRef} popover="manual" tabIndex={-1}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          setOpen(false)
          buttonRef.current?.focus({ preventScroll: true })
        }
      }} className="card-delete-popover app-floating-menu"
      role="dialog" aria-modal="false" aria-label={localize("确认删除卡片", "Confirm deleting card")} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("确认删除卡片", "Confirm deleting card")}</strong>
      <p>{occurrence
          ? formatLocalized('仅将本次任务“{title}”移到已删除，可恢复。后续任务不受影响。', 'Only this occurrence of “{title}” will move to Deleted. You can restore it later. Future tasks are unaffected.', { title })
          : childCount > 0
        ? formatLocalized('“{title}”将移到已删除，其 {count} 张子卡片会随之隐藏；恢复父卡片后，子卡片仍保持删除前的状态。', '“{title}” will be moved to Deleted, and its {count} child card(s) will be hidden. Restoring the parent preserves their previous states.', { title: title || localize('无标题', 'Untitled'), count: childCount })
        : formatLocalized('“{title}”将移到已删除，可在设置中恢复。', '“{title}” will be moved to Deleted and can be restored in Settings.', { title: title || localize('无标题', 'Untitled') })}</p>
      <div className="card-delete-popover-actions">
        <button onClick={() => setOpen(false)}>{localize("取消", "Cancel")}</button>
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
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? buttonRef : null, 'end', 'below')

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

  return <div className="assignment-action" ref={containerRef}>
    <button ref={buttonRef} className={open ? 'card-action-button icon-only active' : 'card-action-button icon-only'} onClick={toggleOpen}
      data-tooltip={mode === 'project' ? localize('分配项目', 'Assign project') : localize('分配看板', 'Assign kanban')}
      aria-label={mode === 'project' ? localize('分配项目', 'Assign project') : localize('分配看板', 'Assign kanban')}><AssignIcon /></button>
    {open && createPortal(<div ref={popoverRef} className="assignment-popover app-floating-menu app-floating-menu-portal" onPointerDown={(event) => event.stopPropagation()}>
      <strong>{mode === 'project' ? localize('分配项目', 'Assign project') : localize('分配看板', 'Assign kanban')}</strong>
      {availableProjects.length ? <>
        {mode === 'project' && <label>{localize("项目", "Project")}<select value={projectId} onChange={(event) => {
          const nextProjectId = event.target.value
          setProjectId(nextProjectId)
          setBoardId(boards.filter((board) => board.projectId === nextProjectId).sort((a, b) => a.sort - b.sort)[0]?.id || '')
        }}>{availableProjects.map((project) => <option key={project.id} value={project.id}>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</option>)}</select></label>}
        <label>{localize("看板", "Kanban")}<select value={boardId} onChange={(event) => setBoardId(event.target.value)}>
          {availableBoards.map((board) => <option key={board.id} value={board.id}>{localizeGeneratedName(board.title, board.titleAutoGenerated)}</option>)}
        </select></label>
        <button className="assignment-confirm" disabled={!boardId} onClick={() => { if (boardId) {
          onAssign(boardId)
          remember(mode === 'project' ? null : projectId, projectId, boardId)
          setOpen(false)
        } }}>{localize("分配", "Assign")}</button>
      </> : <span className="assignment-empty">{localize("请先在项目中创建看板", "Create a kanban in a project first")}</span>}
    </div>, document.body)}
  </div>
}

function CardTagAction({ tags, selectedIds, onAdd }: {
  tags: CardTag[]
  selectedIds: string[]
  onAdd: (tagId: string, parent?: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? buttonRef : null, 'center', 'below')
  const searchRef = useRef<HTMLInputElement | null>(null)
  const {create} = useContext(TagRules)
  const [creating,setCreating] = useState(false)
  const [parent,setParent] = useState('')
  const folds = useTagFolds(open)
  const recent=useTagFolds(open,'tag-recent',true)
  const pinned=useTagFolds(open,'tag-pin')
  const choose=(id:string)=>{if(!selectedIds.includes(id))recent.toggle(id);onAdd(id)}
  const paths = useMemo(() => new Map(tags.map(tag => [tag.id, tag])), [tags])
  const visibleTagIds = useMemo(() => matchingTags(tags, paths, query, localizeGeneratedName), [tags, paths, query])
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
    const closeOnViewportChange = (event: Event): void => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [open])

  useEffect(() => {
    if (open) searchRef.current?.focus()
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); return }
    setQuery('')
    setOpen(true)
  }

  const renderBranch = (parentId: string | null, depth: number): React.ReactNode => (childrenByParentId.get(parentId) || []).map((tag) => {
    const hasChildren = (childrenByParentId.get(tag.id)?.length || 0) > 0
    const selected = selectedIds.includes(tag.id)
    return <div key={tag.id}>
      <div className="card-tag-branch" style={{ '--tag-depth': depth } as React.CSSProperties}>
      {!visibleTagIds && (hasChildren
        ? <TagDisclosure title={localizeGeneratedName(tag.title, tag.titleAutoGenerated)} folded={folds.folded(tag.id)} ready={folds.ready} toggle={() => folds.toggle(tag.id)} />
        : <span className="tag-disclosure-space" />)}
      <button className={selected ? 'card-tag-option selected' : 'card-tag-option'}
        title={tagPath(tag, paths, localizeGeneratedName)} aria-pressed={selected} onClick={() => choose(tag.id)}>
        <input type="checkbox" tabIndex={-1} readOnly checked={selected} />
        <span>{localizeGeneratedName(tag.title, tag.titleAutoGenerated)}</span>

      </button>
      </div>
      {(visibleTagIds || !folds.folded(tag.id)) && renderBranch(tag.id, depth + 1)}
    </div>
  })

  return <div className="card-tag-action" ref={containerRef}>
    <button ref={buttonRef} className={open ? 'card-action-button card-tag-action-button icon-only active' : 'card-action-button card-tag-action-button icon-only'}
      onClick={toggle} data-tooltip={localize("添加 Tag", "Add tag")} aria-label={localize("添加 Tag", "Add tag")}><TagOutlined /></button>
    {open && createPortal(<div ref={popoverRef} className="card-tag-popover app-floating-menu" onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("添加 Tag", "Add tag")}</strong>
      <input ref={searchRef} className="card-tag-search" type="search" value={query} placeholder={localize("搜索标签", "Search tags")}
        aria-label={localize("搜索标签", "Search tags")} onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') setOpen(false)
        }} />
      {query.trim() && create && <div className="tag-create">
        <select aria-label={localize('上级标签','Parent tag')} value={parent} onChange={e=>setParent(e.target.value)}>
          <option value="">{localize('顶级','Root')}</option>
          {tags.filter(t=>!t.parentId || !paths.get(t.parentId)?.parentId).map(t=><option key={t.id} value={t.id}>{tagPath(t,paths, localizeGeneratedName)}</option>)}
        </select>
        <button disabled={creating || tags.some(t=>t.parentId===(parent||null) && t.title.trim().toLowerCase()===query.trim().toLowerCase())} onClick={async ()=>{
          setCreating(true)
          const id = await create(query.trim(),parent||null)
          setCreating(false)
          if(id){ recent.toggle(id);onAdd(id,parent); setQuery('') }
        }}>{localize('新建并选中','Create and select')}</button>
      </div>}
      {!query && <div className="tag-shortcuts">{[...new Set([...pinned.ids,...recent.ids])].map(id=>{
        const item=paths.get(id)
        return item && <button key={id} title={tagPath(item,paths, localizeGeneratedName)} aria-pressed={selectedIds.includes(id)} onClick={()=>choose(id)}>{item.title}</button>
      })}</div>}
      <div className="card-tag-options">{!tags.length
        ? <span className="card-tag-options-empty">{localize("暂无可用 Tag", "No tags available")}</span>
        : visibleTagIds?.size === 0
          ? <span className="card-tag-options-empty">{localize("未找到匹配的标签", "No matching tags")}</span>
          : renderBranch(null, 1)}</div>
    </div>, document.body)}
  </div>
}

export function EditableCardItem(props: Omit<CardItemProps, 'autoEditField' | 'onAutoEditComplete'>): React.JSX.Element {
  const { request, finish } = useInlineEdit(props.card.id)
  return <CardItem {...props} autoEditField={request?.field ?? null} onAutoEditComplete={finish} />
}

export default function CardItem(props: CardItemProps): React.JSX.Element {
  const shortcuts = useShortcutSettings()
  const editShortcut = formatShortcut(shortcuts.editCardContent)
  const editLabel = localize('编辑内容', 'Edit details')
  const editTooltip = editShortcut ? formatLocalized('编辑内容 · {shortcut}', 'Edit details · {shortcut}', { shortcut: editShortcut }) : editLabel
  const openFocusPanel = useCardFocusPanel()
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
  // Keep the component mounted while validation and the versioned write run.
  // A rejected or cancelled action clears optimisticStatus and restores the row.
  const [feedbackElapsed, setFeedbackElapsed] = useState(false)
  const pendingHide = props.hidePendingCompletion && displayedStatus === 'done'
    && (optimisticStatus === 'done' || statusFeedback.cardIds.has(card.id))
  useEffect(() => {
    if (!pendingHide) {
      setFeedbackElapsed(false)
      return
    }
    const timer = window.setTimeout(() => setFeedbackElapsed(true), STATUS_FEEDBACK_MS)
    return () => window.clearTimeout(timer)
  }, [pendingHide, card.id])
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
    const completing = nextCardControlStatus(card) === 'done' && !props.startBlockers.length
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
  const titles = useTitleEdits()
  const titleValue = titles.display(card.id, hasCardText(card.title) ? localizeGeneratedName(card.title, card.titleAutoGenerated) : '')
  const displayTitle = titleValue || localize('无标题', 'Untitled')
  const repeatUnitLabel = ({ minute: localize('分钟', 'minute(s)'), hour: localize('小时', 'hour(s)'), day: localize('天', 'day(s)'), week: localize('周', 'week(s)'), month: localize('月', 'month(s)') } as Record<RepeatUnit, string>)[card.repeatUnit]
  const instanceTriggerTime = card.repeatInstance ? (card.triggerAt || card.dueAt) : null
  const instanceTriggerLabel = instanceTriggerTime
    ? formatTriggerDateTime(instanceTriggerTime, card.repeatCycleUnit || card.repeatUnit)
    : ''
  const hasFocusStats = card.focusMinutes > 0 || card.pomodoroCount > 0
  const focusValue = props.focus?.untimed ? <span>{localize('不计时', 'Untimed')}</span>
    : props.focus ? <CardClock session={props.focus} /> : hasFocusStats && <span>{card.focusMinutes > 0
      ? formatFocusTime(card.focusMinutes) : formatLocalized('{n} 次', '{n} sessions', { n: card.pomodoroCount })}</span>
  const focusMinutesText = Number.isInteger(card.focusMinutes) ? String(card.focusMinutes) : card.focusMinutes.toFixed(1)
  const focusTooltip = props.focus ? localize('查看推进', 'View focus') : hasFocusStats
    ? formatLocalized('开始推进 · 累计用时 {minutes} 分钟', 'Start focus · Time spent: {minutes} min', { minutes: focusMinutesText })
    : localize('开始推进', 'Start focus')
  const waitingHint = displayedStatus === 'in_progress' && props.startBlockers.length
    ? formatLocalized('等待：\n{reasons}', 'Waiting:\n{reasons}', {
      reasons: props.startBlockers.map((reason) => `• ${reason}`).join('\n')
    })
    : ''
  const focusHint = waitingHint
    ? localize('无法开始推进', 'Cannot start focus') + '\n' + waitingHint
    : focusTooltip
  const statusMark = <TaskStateIcon state={waitingHint ? 'waiting' : displayedStatus} />
  const currentStatusLabel = waitingHint ? localizeCardStatus('waiting') : localizeCardStatus(displayedStatus)
  const targetStatusLabel = localizeCardStatus(nextCardControlStatus(card, displayedStatus))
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
  const {prefs: tagPrefs,visit} = useContext(TagRules)
  const [activeChip,setActiveChip]=useState<string>()
  const [expandedTags,setExpandedTags] = useState(false)
  const assignedTags = props.tags.filter((tag) => card.tagIds.includes(tag.id))
  const hiddenTagCount = assignedTags.length - collapsedTagLimit
  const tagToggleLabel = hiddenTagCount <= 0 ? '' : expandedTags
    ? localize('收起标签', 'Collapse tags')
    : formatLocalized('还有 {count} 个标签', hiddenTagCount === 1 ? '{count} more tag' : '{count} more tags', { count: hiddenTagCount })
  const selectedChip=assignedTags.find(t=>t.id===activeChip)
  // New rows can mount their editor immediately. The effect below also
  // handles edit requests targeting an already mounted row.
  const [editingField, setEditingField] = useState<'title' | 'content' | null>(props.autoEditField)
  // Bridge the blur-to-commit gap without changing persisted state or undo history.
  const [pendingContent, setPendingContent] = useState<{ id: string; content: string } | null>(null)
  const visibleContent = pendingContent?.id === card.id ? pendingContent.content : card.content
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
  const previewRef = useFloatingMenu<HTMLElement>(referencePreview?.anchor)
  const referencePreviewTimerRef = useRef<number | null>(null)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const contentInputRef = useRef<TaskInput | null>(null)
  const dropped = useRef<File[] | undefined>(undefined)
  const contentDisplayRef = useRef<HTMLElement | null>(null)
  const contentScrollRef = useRef<{ container: HTMLElement; scrollTop: number } | null>(null)
  const closeDraftRef = useRef<{ cardId: string; field: 'title' | 'content'; value: string } | null>(null)

  useLayoutEffect(() => {
    if (!editingField) return
    const submitDraft = (): void => {
      // Closing a native window/Command+Q need not blur the active input.
      // Keep the editor open so a failed save can be retried without losing it.
      if (editingField === 'title') {
        const title = (titleInputRef.current?.value ?? titleValue).trim()
        const previous = closeDraftRef.current
        if (hasCardText(title) && (title !== titleValue || previous?.cardId === card.id && previous.field === 'title')) {
          closeDraftRef.current = { cardId: card.id, field: 'title', value: title }
          props.onUpdateText({ title })
        }
      } else if (editingField === 'content') {
        contentInputRef.current?.flush(value => {
          const content = value.trim()
          const previous = closeDraftRef.current
          if (content !== card.content || previous?.cardId === card.id && previous.field === 'content') {
            closeDraftRef.current = { cardId: card.id, field: 'content', value: content }
            props.onUpdateText({ content })
          }
        })
      }
    }
    window.addEventListener('yishankanban:flush-before-close', submitDraft)
    return () => window.removeEventListener('yishankanban:flush-before-close', submitDraft)
  }, [editingField, titleValue, card.id, card.content, props.onUpdateText])

  useEffect(() => () => {
    if (referencePreviewTimerRef.current !== null) window.clearTimeout(referencePreviewTimerRef.current)
  }, [])

  useEffect(() => { setContentExpanded(false) }, [card.content, editingField])
  useEffect(() => {
    if (props.autoEditField) setEditingField(props.autoEditField)
  }, [card.id, props.autoEditField])

  useLayoutEffect(() => {
    if (props.autoEditField !== 'title' || editingField !== 'title' || !titleInputRef.current) return
    titleInputRef.current.focus()
    titleInputRef.current.setSelectionRange(0, titleInputRef.current.value.length)
  }, [editingField, props.autoEditField])

  useLayoutEffect(() => {
    if (editingField !== 'content' || !contentInputRef.current) return
    contentInputRef.current.focusEnd()
    dropped.current = undefined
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
  }, [visibleContent, contentExpanded, editingField])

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

  function finishTitleEdit(event: React.FocusEvent<HTMLInputElement>): void {
    const title = event.currentTarget.value.trim()
    if (hasCardText(title) && title !== titleValue) void titles.save(card.id, title, () => props.onUpdateText({ title }))
    setEditingField(null)
    if (props.autoEditField) props.onAutoEditComplete()
  }

  function finishContentEdit(value: string): void {
    const content = value.trim()
    if (content !== visibleContent) {
      const pending = { id: card.id, content }
      setPendingContent(pending)
      const settle = () => setPendingContent(current => current === pending ? null : current)
      void Promise.resolve(props.onUpdateText({ content })).then(settle, settle)
    }
    setEditingField(null)
    if (props.autoEditField) props.onAutoEditComplete()
  }

  const draggable = !props.virtualNoteGroup && !props.minimal && !editingField && !props.disableDrag
    && (props.todayOrderOnly || !card.repeatInstance)
  if (feedbackElapsed && props.hidePendingCompletion && displayedStatus === 'done'
    && !editingField && !props.dragging && !props.focus?.running) return <></>
  return <article data-today-drop={props.todayDropEdge} data-search-key={`card:${card.id}`} data-page-focus-type="card" data-page-focus-id={card.id}
    data-card-editor-trigger={props.minimal ? '' : undefined} className={`card-item status-${displayedStatus}${statusFeedback.cardIds.has(card.id) ? ' status-change-feedback' : ''}${card.kind === 'note' ? ' note-card' : ''}${props.virtualNoteGroup ? ' virtual-note-task-group-card' : ''}${props.minimal ? ' minimal' : ''}${props.embedded ? ' embedded-child' : ''}${props.focus?.untimed || props.focus?.running ? ' focusing' : ''}${props.dragging ? ' dragging' : ''}${props.dragTarget ? ' drag-target' : ''}${props.selected ? ' current-page-focus' : ''}`}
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
    onDragEnter={(event) => { event.preventDefault(); event.stopPropagation(); if (!event.dataTransfer.types.includes('Files')) props.onDragEnter() }}
    onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = event.dataTransfer.types.includes('Files') ? 'copy' : 'move' }}
    onDrop={(event) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer.types.includes('Files')) {
        const files = imageFiles(event.dataTransfer)
        if (files.length && card.kind === 'task' && !editingField && !props.minimal) {
          dropped.current = files
          startContentEdit(event.currentTarget)
        }
        return
      }
      props.onDrop()
    }}>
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
        ? <button type="button" className={`card-kind-status recurrence-rule status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`}
          title={specialCardStatusTooltip} onClick={cycleWithImmediateFeedback}
          aria-label={formatLocalized('重复规则：{current}，点击切换到{target}', 'Recurrence rule: {current}, switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })}>
          <RecurrenceRuleIcon className="card-kind-symbol" />
        </button>
        : card.isDirectory
        ? <span className="card-kind-status directory" title={specialCardStatusTooltip}>
          <FolderOutlined className="card-kind-symbol" />
          <button className={`status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`} onClick={cycleWithImmediateFeedback}
            aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })}>{statusMark}</button>
        </span>
        : card.kind === 'note'
          ? <span className="card-kind-status note" title={specialCardStatusTooltip}>
            <FileTextOutlined className="card-kind-symbol" />
            <button className={`status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`} onClick={cycleWithImmediateFeedback}
              aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })}>{statusMark}</button>
          </span>
          : <button className={`status-check ${displayedStatus}${waitingHint ? ' waiting' : ''}`}
            onClick={(event) => { if (props.minimal) event.stopPropagation(); cycleWithImmediateFeedback() }}
            title={statusTransitionTooltip} aria-label={formatLocalized('{current}，点击切换到{target}', '{current}; click to switch to {target}', { current: currentStatusLabel, target: targetStatusLabel })}>{statusMark}</button>}
      <div className="card-copy">
        {props.minimal
          ? <span className="card-inline-display title">{displayTitle}</span>
          : editingField === 'title'
          ? <input ref={titleInputRef} className="card-inline-input title" autoFocus defaultValue={titles.draft(card.id, titleValue)} placeholder={titleValue ? undefined : displayTitle} maxLength={100} aria-label={localize("编辑卡片标题", "Edit card title")}
            onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
            onBlur={finishTitleEdit}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') {
                setEditingField(null)
                if (props.autoEditField) props.onAutoEditComplete()
              }
            }} />
          : <button className="card-inline-display title" onClick={(event) => {
            event.stopPropagation()
            if (props.onActivate) { props.onActivate(); return }
            if (props.virtualNoteGroup && card.sourceNoteId) {
              navigateToReference({ targetType: 'note', targetId: card.sourceNoteId, taskSource: { noteId: card.sourceNoteId } })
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
          navigateToReference({ targetType: 'note', targetId: card.sourceNoteId as string, taskSource: { noteId: card.sourceNoteId } })
        }}><FileTextOutlined /></button>}
      {!props.minimal && !props.virtualNoteGroup && <button className="icon-button card-edit-button" data-card-editor-trigger
        onClick={(event) => props.onEdit(event.currentTarget.getBoundingClientRect())} title={localize("编辑卡片", "Edit card")} aria-label={localize("编辑卡片", "Edit card")}><MoreIcon /></button>}
      {!props.minimal && !props.virtualNoteGroup && !card.isDirectory && <button className={card.flagged ? 'flag-button active' : 'flag-button'} onClick={props.onFlag} title={localize("重要", "Important")} aria-label={localize("重要", "Important")}><FlagIcon filled={card.flagged} /></button>}
    </div>
    {!props.minimal && (editingField === 'content' || visibleContent) && <div className="card-content-row">
      {editingField === 'content'
        ? <TaskImageEditor input={contentInputRef} initial={visibleContent} dropped={dropped.current}
            commit={finishContentEdit} cancel={() => {
              setEditingField(null)
              if (props.autoEditField) props.onAutoEditComplete()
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
            }} onDoubleClick={(event) => event.stopPropagation()}><TaskBody value={visibleContent} remove={finishContentEdit} /></button>}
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
      {(expandedTags ? assignedTags : assignedTags.slice(0, collapsedTagLimit)).map(tag=>{
        const color=tagPrefs[tag.id]?.split('|')[0] || tagPrefs[rootOf(tag.id,props.tags)]?.split('|')[0] || '#168578'
        return <span className="card-tag-chip" key={tag.id} title={tagPath(tag,new Map(props.tags.map(t=>[t.id,t])))} style={{color}}>
          <button className="card-tag-chip-title" type="button" aria-expanded={activeChip===tag.id}
            onClick={e=>{e.stopPropagation();setActiveChip(activeChip===tag.id?undefined:tag.id)}}>{localizeGeneratedName(tag.title,tag.titleAutoGenerated)}</button>
        </span>
      })}
      {hiddenTagCount > 0 && <button type="button" className="card-tag-toggle"
        aria-label={tagToggleLabel} data-tooltip={tagToggleLabel} aria-expanded={expandedTags}
        onClick={event => {
          event.stopPropagation()
          setActiveChip(undefined)
          setExpandedTags(open => !open)
        }}>
        {expandedTags ? <Up /> : <MoreIcon />}
      </button>}
      {selectedChip && <div className="tag-tools card-tag-inline" onClick={e=>e.stopPropagation()}>
        <button onClick={()=>{setActiveChip(undefined);visit?.(selectedChip.id)}}>{localize('查看标签卡片','View tagged cards')}</button>
        <button onClick={()=>{setActiveChip(undefined);props.onSetTags(card.tagIds.filter(id=>id!==selectedChip.id))}}>{localize('移除此标签','Remove this tag')}</button>
        {props.tags.filter(t=>t.parentId===selectedChip.parentId&&t.id!==selectedChip.id).map(peer=>
          <button key={peer.id} onClick={()=>{setActiveChip(undefined);props.onSetTags(addChoice(card.tagIds.filter(id=>id!==selectedChip.id),peer.id,props.tags,tagPrefs))}}>{peer.title}</button>)}
      </div>}
    </div>}
    {!props.minimal && !props.virtualNoteGroup && <div className="card-actions">
      <div className="card-actions-left">
        {card.kind === 'task' && card.sourceNoteBlockId && <SourceNoteBadge card={card} />}
        {props.showRepeatTaskBadge
          ? <RepeatInstanceBadge details={props.repeatTaskBadgeDetails} fallback={repeatTaskBadgeTooltip} ruleId={generatedRecurrenceRuleIdOf(card)} />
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
            {card.kind === 'task' && !card.isDirectory && (<>
              <button className={`card-action-button focus-action${props.focus ? (props.focus.untimed || props.focus.running ? ' focus-live has-value' : ' focus-parked has-value') : hasFocusStats ? ' has-value' : ' icon-only'}`} onClick={event => {
                if (!openFocusPanel) props.onStartFocus()
                else openFocusPanel({ id: card.id, title: displayTitle, anchor: event.currentTarget })
              }} aria-haspopup="dialog" disabled={Boolean(props.executionCheck || waitingHint)}
                data-tooltip={focusHint} aria-label={focusHint}>
                {props.focus && !props.focus.running && !props.focus.untimed ? <Pause className="focus-resume-icon" /> : <CardActionIcon name="focus" />}
                {!props.focusIconOnly && focusValue}
              </button>
              {props.focusIconOnly && focusValue && <span className="today-focus-value">{focusValue}</span>}
            </>)}
            <button className="card-action-button icon-only content-action" onClick={(event) => card.kind === 'note' ? props.onEditContent(event.currentTarget.getBoundingClientRect()) : startContentEdit(event.currentTarget)} data-tooltip={editTooltip} aria-label={editLabel}><CardTextIcon /></button>
          </div>
          <div className="card-actions-tag">
            <CardTagAction tags={props.tags} selectedIds={card.tagIds} onAdd={(id,parent) => {
              const ids = card.tagIds
              if(ids.includes(id)) props.onSetTags(ids.filter(t=>t!==id))
              else if(parent && tagPrefs[rootOf(parent,props.tags)]?.endsWith('|1'))
                props.onSetTags([...ids.filter(t=>rootOf(t,props.tags)!==rootOf(parent,props.tags)),id])
              else props.onSetTags(addChoice(ids,id,props.tags,tagPrefs))
            }} />
          </div>
        </div>
        <DeleteCardAction occurrence={!!(card.repeatInstance || card.generatedByRuleId)} title={displayTitle} childCount={props.childCount} onDelete={props.onDelete} />
        {props.onAssign && props.assignmentProjects && props.assignmentBoards && <AssignmentAction
          projects={props.assignmentProjects} boards={props.assignmentBoards} mode={props.assignmentMode || 'board'} onAssign={props.onAssign} />}
        {props.supplementaryActions}
      </div>
      <div className="card-actions-right">
        {card.kind === 'task' && !props.hideDueDateAction && !card.isDirectory && !card.repeatEnabled && <CardTimeAction card={card} onChange={props.onSetTime} iconOnly={props.compactTimeAction} />}
      </div>
    </div>}
    {!props.minimal && (props.childCount > 0 || card.isDirectory || card.repeatEnabled && props.onSetChildMode) && <div className="child-section-header">
      <div className="child-stats">
        {card.repeatEnabled && <span className="repeat-frequency">{localize("↻ 每", "↻ Every")}{card.repeatInterval} {repeatUnitLabel}</span>}
        <span>{localize("共", "Total")}{props.childCount}</span>
        {(card.isDirectory || card.kind === 'task') && <span className="child-completed">{localize("完成", "Done")}{props.completedChildCount}</span>}
        {(card.isDirectory || card.kind === 'task') && <span className="child-overdue">{localize("过期", "Overdue")}{props.overdueChildCount}</span>}
        {(card.isDirectory || card.kind === 'task') && <div className="child-stat-controls">
          {!props.hideChildDisplayControl && <ChildDisplayAction value={props.childDisplay} onChange={props.onSetChildDisplay} />}
          {props.onSetChildMode && <ChildModeButton mode={card.childMode} onChange={props.onSetChildMode} />}
        </div>}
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
      ref={previewRef}>
      <small>{referencePreview.reference.targetType === 'note_block' ? localize('笔记内容块', 'Note block')
        : referencePreview.reference.targetType === 'note' ? localize('笔记', 'Note') : localize('任务卡片', 'Task card')}</small>
      <strong>{referencePreview.reference.title || localize('引用目标不可用', 'Reference unavailable')}</strong>
      {referencePreview.reference.preview && <p>{referencePreview.reference.preview}</p>}
    </aside>, document.body)}
  </article>
}


function CardClock({ session }: { session: FocusSession }): React.JSX.Element {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!session.running) return
    const timer = window.setInterval(() => tick(value => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [session.running])
  return <span>{formatDuration(focusDisplayMs(session, Date.now()))}</span>
}
