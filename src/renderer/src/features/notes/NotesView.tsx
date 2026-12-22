import { AppstoreAddOutlined, EyeInvisibleOutlined, FileTextOutlined, FolderOutlined, MenuFoldOutlined, MenuUnfoldOutlined, MoreOutlined, PlusOutlined, RightOutlined } from '../../components/icons/Glyph'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { OverflowIcon } from '../../components/icons/AppIcons'
import { BoardManagementMenu } from '../boards/BoardManagementMenu'
import { isProjectInboxBoardId } from '../../../../shared/constants'
import { NoteEditorHost } from './NoteEditorHost'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { CompactCreateMenu } from '../boards/CompactCreateMenu'

export interface NotesViewProps {
  boards: Board[]
  projects: Project[]
  hasMoreCardsByBoardId: Set<string>
  onLoadMoreCards: (boardId: string) => void
  onLoadMoreChildren: (parentId: string, onFirstPage?: () => void, onSettled?: (hasMore?: boolean) => void) => void
  selectedNoteId?: string | null
  onSelectNote?: (noteId: string | null) => void
  autoEditBoardId?: string | null
  autoEditCardId?: string | null
  onAddBoard: () => void
  hideEmptyContainers: boolean
  onToggleHideEmptyContainers: () => void
  onRenameBoard: (boardId: string, title: string) => void
  onAutoEditBoardComplete: () => void
  onAutoEditCardComplete: () => void
  openBoardMenuId: string | null
  onToggleBoardMenu: (boardId: string) => void
  onCloseBoardMenu: () => void
  onBatchAddNotes: (boardId: string) => void
  onRequestRenameBoard: (boardId: string) => void
  onSetBoardStatus: (boardId: string, status: 'archived' | 'deleted') => void
  onSetBoardExecutionMode: (boardId: string, mode: ChildMode) => void
  onSetBoardProject: (boardId: string, projectId: string) => void
  onAddNote: (boardId: string, parentId?: string | null) => string
  onAddDirectory: (boardId: string, parentId?: string | null) => string
  onUpdateNote: (noteId: string, patch: Partial<BoardCard>) => Promise<boolean>
  onCreateBoundTask: (title: string, content: string, boardId: string, parentId: string | null, noteId: string, blockId: string) => Promise<BoardCard | null>
  onMoveBoundTask: (taskId: string, boardId: string, parentId: string | null) => Promise<boolean>
  onOpenVersionHistory: (noteId: string) => void
  onManageNote: (note: BoardCard, anchor: DOMRect) => void
  onMoveNote: (noteId: string, targetBoardId: string, beforeId: string | null, parentId: string | null) => Promise<boolean>
  onReorderBoard: (draggedId: string, targetId: string) => void
}

export function NotesView({ boards, projects, hasMoreCardsByBoardId, onLoadMoreCards, onLoadMoreChildren, selectedNoteId: controlledSelectedId, onSelectNote, autoEditBoardId, autoEditCardId, onAddBoard, hideEmptyContainers, onToggleHideEmptyContainers, onRenameBoard, onAutoEditBoardComplete, onAutoEditCardComplete, openBoardMenuId, onToggleBoardMenu, onCloseBoardMenu, onBatchAddNotes, onRequestRenameBoard, onSetBoardStatus, onSetBoardExecutionMode, onSetBoardProject, onAddNote, onAddDirectory, onUpdateNote, onCreateBoundTask, onMoveBoundTask, onOpenVersionHistory, onManageNote, onMoveNote, onReorderBoard }: NotesViewProps): React.JSX.Element {
  const notes = useMemo(() => boards.flatMap((board) => board.cards), [boards])
  // Empty containers created during this Notes-view visit stay discoverable
  // after inline editing/selection moves elsewhere. These exemptions are
  // deliberately local UI state: leaving Notes view unmounts the component,
  // while explicitly toggling the empty-container filter clears them.
  const [visibleEmptyBoardIds, setVisibleEmptyBoardIds] = useState<Set<string>>(new Set())
  const [createdNoteIds, setCreatedNoteIds] = useState<Set<string>>(new Set())
  const [boardStatistics, setBoardStatistics] = useState<Record<string, import('../../../../shared/types').BoardStatistics>>({})
  const boardStatisticsKey = boards.map((board) => board.id).join('|')
  useEffect(() => {
    const boardIds = boardStatisticsKey ? boardStatisticsKey.split('|') : []
    if (!boardIds.length) { setBoardStatistics({}); return }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void workspaceRepository.loadBoardStatistics(boardIds)
        .then((statistics) => { if (!cancelled) setBoardStatistics(statistics) })
        .catch((error) => console.error('加载笔记看板统计失败', error))
    }, 60)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [boardStatisticsKey, boards])
  const notesById = useMemo(() => new Map(notes.map((note) => [note.id, note])), [notes])
  const noteDepths = useMemo(() => {
    const depths = new Map<string, number>()
    const depthOf = (note: BoardCard, trail = new Set<string>()): number => {
      const cached = depths.get(note.id)
      if (cached !== undefined) return cached
      if (!note.parentId || trail.has(note.id)) return 0
      const parent = notesById.get(note.parentId)
      if (!parent) return 0
      trail.add(note.id)
      const depth = Math.min(20, depthOf(parent, trail) + 1)
      depths.set(note.id, depth)
      return depth
    }
    notes.forEach((note) => depthOf(note))
    return depths
  }, [notes, notesById])
  const childrenByNoteId = useMemo(() => {
    const result = new Map<string, BoardCard[]>()
    for (const note of notes) {
      if (!note.parentId) continue
      const children = result.get(note.parentId) || []
      children.push(note)
      result.set(note.parentId, children)
    }
    return result
  }, [notes])
  const visibleBoards = useMemo(() => {
    if (!hideEmptyContainers) return boards
    return boards.flatMap((board) => {
      const cards = board.cards.filter((card) => {
        const isDirectory = card.cardType === 'directory' || card.isDirectory
        // A selected empty directory remains temporarily visible so its title
        // can be edited and its first child can be added without disabling the
        // user's saved empty-container filter.
        return !isDirectory || (card.directChildCount || 0) > 0 || childrenByNoteId.has(card.id) || controlledSelectedId === card.id
          || createdNoteIds.has(card.id)
      })
      return cards.length || autoEditBoardId === board.id || visibleEmptyBoardIds.has(board.id)
        || hasMoreCardsByBoardId.has(board.id) ? [{ ...board, cards }] : []
    })
  }, [autoEditBoardId, boards, childrenByNoteId, controlledSelectedId, createdNoteIds, hasMoreCardsByBoardId, hideEmptyContainers, visibleEmptyBoardIds])
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(controlledSelectedId || notes[0]?.id || null)
  const selectedId = controlledSelectedId === undefined ? localSelectedId : controlledSelectedId
  const selectedCard = selectedId ? notesById.get(selectedId) || null : null
  const selectedDirectory = selectedCard && (selectedCard.cardType === 'directory' || selectedCard.isDirectory) ? selectedCard : null
  const selectedNote = selectedCard && !selectedDirectory && (selectedCard.cardType === 'note' || selectedCard.kind === 'note') ? selectedCard : null
  const nearestDirectoryId = useMemo(() => {
    if (!selectedId) return null
    let current = notesById.get(selectedId)
    const visited = new Set<string>()
    while (current?.parentId && !visited.has(current.id)) {
      visited.add(current.id)
      const parent = notesById.get(current.parentId)
      if (!parent) return null
      if (parent.cardType === 'directory' || parent.isDirectory) return parent.id
      current = parent
    }
    return null
  }, [notesById, selectedId])
  const selectedNoteBoardId = selectedNote?.boardId || null
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(selectedNoteBoardId || boards[0]?.id || null)
  const outlineProjectId = boards.find((board) => board.projectId)?.projectId || null
  const [collapsedBoardIds, setCollapsedBoardIds] = useState<Set<string>>(new Set())
  const [collapsedNoteIds, setCollapsedNoteIds] = useState<Set<string>>(new Set())
  const [expandedNoteIds, setExpandedNoteIds] = useState<Set<string>>(new Set())
  const collapsedBoardIdsRef = useRef(collapsedBoardIds)
  const collapsedNoteIdsRef = useRef(collapsedNoteIds)
  const expandedNoteIdsRef = useRef(expandedNoteIds)
  const loadingExpandedNoteIdsRef = useRef<Set<string>>(new Set())
  const loadedOutlineProjectRef = useRef<string | null>(null)
  const selectedBoard = boards.find((board) => board.id === selectedBoardId) || null
  const [outlineHidden, setOutlineHidden] = useState(false)
  const [titleDraft, setTitleDraft] = useState(selectedNote?.title || '')
  const [outlineTitleDraft, setOutlineTitleDraft] = useState('')

  useEffect(() => {
    collapsedBoardIdsRef.current = collapsedBoardIds
  }, [collapsedBoardIds])
  useEffect(() => {
    collapsedNoteIdsRef.current = collapsedNoteIds
  }, [collapsedNoteIds])
  useEffect(() => {
    expandedNoteIdsRef.current = expandedNoteIds
  }, [expandedNoteIds])
  useEffect(() => {
    loadedOutlineProjectRef.current = null
    collapsedBoardIdsRef.current = new Set()
    collapsedNoteIdsRef.current = new Set()
    expandedNoteIdsRef.current = new Set()
    setCollapsedBoardIds(new Set())
    setCollapsedNoteIds(new Set())
    setExpandedNoteIds(new Set())
    if (!outlineProjectId) return
    let cancelled = false
    void workspaceRepository.loadNotesOutlineFolds(outlineProjectId).then((folds) => {
      if (cancelled) return
      const boardIds = new Set(boards.map((board) => board.id))
      const nextBoards = new Set(folds.collapsedBoardIds.filter((id) => boardIds.has(id)))
      const nextNotes = new Set(folds.collapsedNoteIds)
      const nextExpandedNotes = new Set(folds.expandedNoteIds)
      // Older workspaces persisted only collapsed ids. In that format every
      // resident parent not listed as collapsed was implicitly expanded.
      // Preserve that meaning while migrating to explicit expanded ids.
      for (const note of notes) {
        if ((note.directChildCount || 0) > 0 && !nextNotes.has(note.id)) nextExpandedNotes.add(note.id)
      }
      collapsedBoardIdsRef.current = nextBoards
      collapsedNoteIdsRef.current = nextNotes
      expandedNoteIdsRef.current = nextExpandedNotes
      setCollapsedBoardIds(nextBoards)
      setCollapsedNoteIds(nextNotes)
      setExpandedNoteIds(nextExpandedNotes)
      loadedOutlineProjectRef.current = outlineProjectId
    }).catch((error) => console.error('加载笔记大纲折叠状态失败', error))
    return () => { cancelled = true }
  }, [outlineProjectId])

  const persistOutlineFolds = (boardIds: Set<string>, noteIds: Set<string>, expandedIds = expandedNoteIdsRef.current): void => {
    if (!outlineProjectId || loadedOutlineProjectRef.current !== outlineProjectId) return
    void workspaceRepository.saveNotesOutlineFolds(outlineProjectId, {
      collapsedBoardIds: [...boardIds],
      collapsedNoteIds: [...noteIds],
      expandedNoteIds: [...expandedIds]
    }).catch((error) => console.error('保存笔记大纲折叠状态失败', error))
  }

  useEffect(() => {
    if (loadedOutlineProjectRef.current !== outlineProjectId) return
    for (const note of notes) {
      if (!expandedNoteIds.has(note.id) || collapsedNoteIds.has(note.id)
        || (note.directChildCount || 0) <= 0 || childrenByNoteId.has(note.id)
        || loadingExpandedNoteIdsRef.current.has(note.id)) continue
      loadingExpandedNoteIdsRef.current.add(note.id)
      onLoadMoreChildren(note.id, undefined, () => loadingExpandedNoteIdsRef.current.delete(note.id))
    }
  }, [childrenByNoteId, collapsedNoteIds, expandedNoteIds, notes, onLoadMoreChildren, outlineProjectId])

  useEffect(() => {
    const board = visibleBoards.find((candidate) => candidate.cards.length === 0 && hasMoreCardsByBoardId.has(candidate.id))
    if (!board) return
    let cancelled = false
    // The selected Notes view cannot become usable until its first page is
    // loaded. Do not rely on an idle callback here: background rendering can
    // continuously postpone it and leave a persisted non-empty kanban looking
    // empty after navigation.
    const timerHandle = window.setTimeout(() => {
      if (!cancelled) onLoadMoreCards(board.id)
    }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timerHandle)
    }
  }, [hasMoreCardsByBoardId, onLoadMoreCards, visibleBoards])
  const [rightBoardTitle, setRightBoardTitle] = useState(selectedBoard ? localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated) : '')
  const [boardTitleDraft, setBoardTitleDraft] = useState('')
  const boardTitleInputRef = useRef<HTMLInputElement | null>(null)
  const outlineRef = useRef<HTMLDivElement | null>(null)
  const [hasMoreOutlineAbove, setHasMoreOutlineAbove] = useState(false)

  useEffect(() => {
    if (!autoEditBoardId) return
    setVisibleEmptyBoardIds((current) => current.has(autoEditBoardId)
      ? current
      : new Set(current).add(autoEditBoardId))
  }, [autoEditBoardId])
  const [hasMoreOutlineBelow, setHasMoreOutlineBelow] = useState(false)
  const [draggedNoteId, setDraggedNoteId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ type: 'board' | 'note'; id: string; position?: 'before' | 'after' | 'child' } | null>(null)
  const [dragPreview, setDragPreview] = useState<{ kind: 'note' | 'board'; title: string; x: number; y: number } | null>(null)
  const draggedNoteIdRef = useRef<string | null>(null)
  const draggedBoardIdRef = useRef<string | null>(null)
  const lastPreviewKeyRef = useRef<string | null>(null)
  const suppressClickRef = useRef(false)

  useLayoutEffect(() => {
    const outline = outlineRef.current
    if (!outline) return
    let frame: number | null = null
    const measure = (): void => {
      frame = null
      setHasMoreOutlineAbove(outline.scrollTop > 2)
      setHasMoreOutlineBelow(outline.scrollHeight - outline.scrollTop - outline.clientHeight > 2)
    }
    const schedule = (): void => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(measure)
    }
    schedule()
    const observer = new ResizeObserver(schedule)
    observer.observe(outline)
    Array.from(outline.children).forEach((child) => observer.observe(child))
    outline.addEventListener('scroll', schedule, { passive: true })
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame)
      observer.disconnect()
      outline.removeEventListener('scroll', schedule)
    }
  }, [visibleBoards, collapsedBoardIds, collapsedNoteIds])

  useEffect(() => {
    if (selectedCard) {
      if (selectedCard.boardId !== selectedBoardId) setSelectedBoardId(selectedCard.boardId)
      if (collapsedBoardIdsRef.current.has(selectedCard.boardId)) {
        setCollapsedBoardIds((current) => {
          if (!current.has(selectedCard.boardId)) return current
          const next = new Set(current)
          next.delete(selectedCard.boardId)
          collapsedBoardIdsRef.current = next
          persistOutlineFolds(next, collapsedNoteIdsRef.current)
          return next
        })
      }
      return
    }
    const selectedVisibleBoard = visibleBoards.find((board) => board.id === selectedBoardId)
    const fallbackBoard = selectedVisibleBoard || visibleBoards[0] || null
    if (fallbackBoard?.id !== selectedBoardId) setSelectedBoardId(fallbackBoard?.id || null)
  }, [onSelectNote, selectedBoardId, selectedCard, visibleBoards])

  useEffect(() => {
    if (!selectedDirectory || (selectedDirectory.directChildCount || 0) <= 0
      || childrenByNoteId.has(selectedDirectory.id) || loadingExpandedNoteIdsRef.current.has(selectedDirectory.id)) return
    loadingExpandedNoteIdsRef.current.add(selectedDirectory.id)
    onLoadMoreChildren(selectedDirectory.id, undefined, () => loadingExpandedNoteIdsRef.current.delete(selectedDirectory.id))
  }, [childrenByNoteId, onLoadMoreChildren, selectedDirectory])

  useEffect(() => {
    setTitleDraft(selectedNote?.title || '')
  }, [selectedNote?.id, selectedNote?.title])

  useEffect(() => {
    if (!autoEditCardId) return
    const card = notesById.get(autoEditCardId)
    if (card) setOutlineTitleDraft(localizeGeneratedName(card.title || '未命名', card.titleAutoGenerated || !card.title))
  }, [autoEditCardId, notesById])

  useEffect(() => {
    if (selectedBoard) setRightBoardTitle(localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated))
  }, [selectedBoard?.id, selectedBoard?.title, selectedBoard?.titleAutoGenerated])

  useEffect(() => {
    if (!autoEditBoardId) return
    const board = boards.find((candidate) => candidate.id === autoEditBoardId)
    if (!board) return
    setBoardTitleDraft(localizeGeneratedName(board.title, board.titleAutoGenerated))
    requestAnimationFrame(() => {
      boardTitleInputRef.current?.focus()
      boardTitleInputRef.current?.select()
    })
  }, [autoEditBoardId, boards])

  // Outline rows must follow tree order (parents above children, siblings contiguous);
  // the stored card array order scatters subtrees after drags and insertions.
  const orderedNotesByBoard = useMemo(() => {
    const result = new Map<string, BoardCard[]>()
    for (const board of visibleBoards) {
      const idsInBoard = new Set(board.cards.map((note) => note.id))
      const childrenOf = new Map<string, BoardCard[]>()
      const roots: BoardCard[] = []
      for (const note of board.cards) {
        if (note.parentId && idsInBoard.has(note.parentId)) {
          const children = childrenOf.get(note.parentId) || []
          children.push(note)
          childrenOf.set(note.parentId, children)
        } else roots.push(note)
      }
      roots.sort((left, right) => left.sort - right.sort)
      const ordered: BoardCard[] = []
      const visited = new Set<string>()
      const walk = (note: BoardCard): void => {
        if (visited.has(note.id)) return
        visited.add(note.id)
        ordered.push(note)
        if (collapsedNoteIds.has(note.id)) return
        const children = childrenOf.get(note.id)
        if (!children) return
        children.slice().sort((left, right) => left.sort - right.sort).forEach(walk)
      }
      roots.forEach(walk)
      for (const note of board.cards) if (!visited.has(note.id)) {
        visited.add(note.id)
        ordered.push(note)
      }
      result.set(board.id, ordered)
    }
    return result
  }, [collapsedNoteIds, visibleBoards])

  const rightPaneItems = useMemo(() => {
    if (!selectedBoard) return []
    const cards = selectedBoard.cards
    const cardsById = new Map(cards.map((card) => [card.id, card]))
    const children = new Map<string, BoardCard[]>()
    const roots: BoardCard[] = []
    for (const card of cards) {
      if (card.parentId && cardsById.has(card.parentId)) {
        const siblings = children.get(card.parentId) || []
        siblings.push(card)
        children.set(card.parentId, siblings)
      } else roots.push(card)
    }
    roots.sort((left, right) => left.sort - right.sort)
    for (const siblings of children.values()) siblings.sort((left, right) => left.sort - right.sort)
    const result: Array<{ note: BoardCard; depth: number }> = []
    const visited = new Set<string>()
    const walk = (card: BoardCard, depth: number): void => {
      if (visited.has(card.id)) return
      visited.add(card.id)
      result.push({ note: card, depth })
      if (collapsedNoteIds.has(card.id)) return
      for (const child of children.get(card.id) || []) walk(child, depth + 1)
    }
    if (selectedDirectory) {
      for (const child of children.get(selectedDirectory.id) || []) walk(child, 0)
    } else {
      for (const root of roots) walk(root, 0)
      for (const card of cards) if (!visited.has(card.id)) walk(card, 0)
    }
    return result
  }, [collapsedNoteIds, selectedBoard, selectedDirectory])

  const selectNote = (note: BoardCard): void => {
    setSelectedBoardId(note.boardId)
    setLocalSelectedId(note.id)
    onSelectNote?.(note.id)
  }

  const selectBoard = (board: Board): void => {
    setSelectedBoardId(board.id)
    setLocalSelectedId(null)
    onSelectNote?.(null)
  }

  const toggleBoard = (boardId: string): void => {
    setCollapsedBoardIds((current) => {
      const next = new Set(current)
      if (next.has(boardId)) next.delete(boardId)
      else next.add(boardId)
      collapsedBoardIdsRef.current = next
      persistOutlineFolds(next, collapsedNoteIdsRef.current)
      return next
    })
  }

  const toggleNote = (note: BoardCard): void => {
    const loadedChildCount = childrenByNoteId.get(note.id)?.length || 0
    if ((note.directChildCount || 0) > 0 && loadedChildCount === 0) {
      const nextExpanded = new Set(expandedNoteIdsRef.current)
      nextExpanded.add(note.id)
      expandedNoteIdsRef.current = nextExpanded
      setExpandedNoteIds(nextExpanded)
      persistOutlineFolds(collapsedBoardIdsRef.current, collapsedNoteIdsRef.current, nextExpanded)
      loadingExpandedNoteIdsRef.current.add(note.id)
      onLoadMoreChildren(note.id, () => {
        setCollapsedNoteIds((current) => {
          const next = new Set(current)
          next.delete(note.id)
          collapsedNoteIdsRef.current = next
          persistOutlineFolds(collapsedBoardIdsRef.current, next, nextExpanded)
          return next
        })
      }, () => loadingExpandedNoteIdsRef.current.delete(note.id))
      return
    }
    setCollapsedNoteIds((current) => {
      const next = new Set(current)
      const nextExpanded = new Set(expandedNoteIdsRef.current)
      if (next.has(note.id)) {
        next.delete(note.id)
        nextExpanded.add(note.id)
      } else {
        next.add(note.id)
        nextExpanded.delete(note.id)
      }
      collapsedNoteIdsRef.current = next
      expandedNoteIdsRef.current = nextExpanded
      setExpandedNoteIds(nextExpanded)
      persistOutlineFolds(collapsedBoardIdsRef.current, next, nextExpanded)
      return next
    })
  }

  const addNote = (boardId: string, parentId: string | null = null): void => {
    const noteId = onAddNote(boardId, parentId)
    if (noteId) setCreatedNoteIds((current) => new Set(current).add(noteId))
    const note = notes.find((candidate) => candidate.id === noteId)
    if (note) selectNote(note)
    else if (noteId) {
      setLocalSelectedId(noteId)
      onSelectNote?.(noteId)
    }
  }

  const addDirectory = (boardId: string, parentId: string | null = null): void => {
    const directoryId = onAddDirectory(boardId, parentId)
    if (!directoryId) return
    setCreatedNoteIds((current) => new Set(current).add(directoryId))
    setLocalSelectedId(directoryId)
    onSelectNote?.(directoryId)
  }

  const saveTitle = (): void => {
    if (!selectedNote) return
    const title = titleDraft.trim() || localize('未命名', 'Untitled')
    setTitleDraft(title)
    if (title !== selectedNote.title || selectedNote.titleAutoGenerated) void onUpdateNote(selectedNote.id, { title, titleAutoGenerated: false })
  }

  useEffect(() => {
    const flushTitle = (): void => saveTitle()
    window.addEventListener('yishankanban:flush-before-close', flushTitle)
    return () => window.removeEventListener('yishankanban:flush-before-close', flushTitle)
  }, [selectedNote?.id, selectedNote?.title, selectedNote?.titleAutoGenerated, titleDraft])

  const finishBoardRename = (board: Board): void => {
    const title = boardTitleDraft.trim()
    if (title && (title !== board.title || board.titleAutoGenerated)) onRenameBoard(board.id, title)
    onAutoEditBoardComplete()
  }

  const finishDrag = (): void => {
    draggedNoteIdRef.current = null
    draggedBoardIdRef.current = null
    lastPreviewKeyRef.current = null
    setDraggedNoteId(null)
    setDropTarget(null)
    setDragPreview(null)
  }

  const notePlacement = (board: Board, note: BoardCard, position: 'before' | 'after' | 'child'): { beforeId: string | null; parentId: string | null } => {
    if (position === 'child') {
      return { beforeId: null, parentId: note.id }
    }
    const siblings = board.cards.filter((candidate) => (candidate.parentId || null) === (note.parentId || null))
      .sort((left, right) => left.sort - right.sort)
    const index = siblings.findIndex((candidate) => candidate.id === note.id)
    return { beforeId: position === 'before' ? note.id : siblings[index + 1]?.id || null, parentId: note.parentId || null }
  }

  const previewNoteOnCard = (board: Board, note: BoardCard, position: 'before' | 'after' | 'child'): void => {
    const noteId = draggedNoteIdRef.current
    if (!noteId || noteId === note.id) return
    const placement = notePlacement(board, note, position)
    const previewKey = `${noteId}:${board.id}:${placement.beforeId || ''}:${placement.parentId || ''}`
    if (lastPreviewKeyRef.current === previewKey) return
    lastPreviewKeyRef.current = previewKey
    onMoveNote(noteId, board.id, placement.beforeId, placement.parentId)
  }

  const updatePointerDrag = (drag: { kind: 'note' | 'board'; id: string }, clientX: number, clientY: number): void => {
    const target = document.elementFromPoint(clientX, clientY) as HTMLElement | null
    const noteRow = target?.closest<HTMLElement>('[data-notes-note-id]')
    if (drag.kind === 'note' && noteRow) {
      const targetNote = notesById.get(noteRow.dataset.notesNoteId || '')
      const targetBoard = targetNote ? boards.find((board) => board.id === targetNote.boardId) : null
      if (!targetNote || !targetBoard || targetNote.id === drag.id) return
      const rect = noteRow.getBoundingClientRect()
      const ratio = (clientY - rect.top) / rect.height
      const position = ratio < .28 ? 'before' : ratio > .72 ? 'after' : 'child'
      setDropTarget({ type: 'note', id: targetNote.id, position })
      previewNoteOnCard(targetBoard, targetNote, position)
      return
    }
    const boardHeading = target?.closest<HTMLElement>('[data-notes-board-id]')
    if (!boardHeading) return
    const targetBoardId = boardHeading.dataset.notesBoardId || ''
    if (!targetBoardId) return
    setDropTarget({ type: 'board', id: targetBoardId })
    if (drag.kind === 'board' && drag.id !== targetBoardId) {
      const previewKey = `board:${drag.id}:${targetBoardId}`
      if (lastPreviewKeyRef.current !== previewKey) {
        lastPreviewKeyRef.current = previewKey
        onReorderBoard(drag.id, targetBoardId)
      }
    } else if (drag.kind === 'note') {
      const previewKey = `${drag.id}:${targetBoardId}::`
      if (lastPreviewKeyRef.current !== previewKey) {
        lastPreviewKeyRef.current = previewKey
        onMoveNote(drag.id, targetBoardId, null, null)
      }
    }
  }

  const beginPointerDrag = (event: React.MouseEvent<HTMLElement>, kind: 'note' | 'board', id: string): void => {
    if (event.button !== 0) return
    const startX = event.clientX
    const startY = event.clientY
    let active = false
    const drag = { kind, id }
    const move = (moveEvent: MouseEvent): void => {
      if (!active) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5) return
        active = true
        suppressClickRef.current = true
        lastPreviewKeyRef.current = null
        if (kind === 'note') {
          draggedNoteIdRef.current = id
          draggedBoardIdRef.current = null
          setDraggedNoteId(id)
        } else {
          draggedBoardIdRef.current = id
          draggedNoteIdRef.current = null
          setDraggedNoteId(null)
        }
        const title = kind === 'note'
          ? localizeGeneratedName(notesById.get(id)?.title || '未命名', notesById.get(id)?.titleAutoGenerated || !notesById.get(id)?.title)
          : localizeGeneratedName(boards.find((board) => board.id === id)?.title || '未命名看板', boards.find((board) => board.id === id)?.titleAutoGenerated)
        setDragPreview({ kind, title, x: moveEvent.clientX, y: moveEvent.clientY })
      }
      moveEvent.preventDefault()
      setDragPreview((current) => current ? { ...current, x: moveEvent.clientX, y: moveEvent.clientY } : current)
      updatePointerDrag(drag, moveEvent.clientX, moveEvent.clientY)
    }
    const end = (upEvent: MouseEvent): void => {
      window.removeEventListener('mousemove', move, true)
      window.removeEventListener('mouseup', end, true)
      if (!active) return
      upEvent.preventDefault()
      finishDrag()
      window.setTimeout(() => { suppressClickRef.current = false }, 0)
    }
    window.addEventListener('mousemove', move, true)
    window.addEventListener('mouseup', end, true)
  }

  return <section className={`notes-workspace page-content-region${outlineHidden ? ' outline-hidden' : ''}`}>
    <button type="button" className="notes-outline-toggle" aria-expanded={!outlineHidden}
      aria-label={outlineHidden ? localize('展开笔记目录', 'Show notes sidebar') : localize('收起笔记目录', 'Hide notes sidebar')}
      onClick={() => setOutlineHidden(value => !value)}>
      {outlineHidden ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
    </button>
    <aside className="notes-sidebar" aria-label={localize('笔记目录', 'Notes outline')}>
      <div className="notes-outline" ref={outlineRef}>
        <div className="notes-outline-toolbar" role="toolbar" aria-label={localize('操作和筛选', 'Actions and filters')}>
          <strong>{localize('笔记', 'Notes')}</strong>
          <button type="button" onClick={onAddBoard} data-tooltip={localize('添加看板', 'Add kanban')}
            aria-label={localize('添加看板', 'Add kanban')}><AppstoreAddOutlined /></button>
          <button type="button" className={hideEmptyContainers ? 'active' : ''} onClick={() => {
            setVisibleEmptyBoardIds(new Set())
            setCreatedNoteIds(new Set())
            onToggleHideEmptyContainers()
          }}
            data-tooltip={hideEmptyContainers ? localize('显示空看板和空目录', 'Show empty kanbans and directories') : localize('隐藏空看板和空目录', 'Hide empty kanbans and directories')}
            aria-label={hideEmptyContainers ? localize('显示空看板和空目录', 'Show empty kanbans and directories') : localize('隐藏空看板和空目录', 'Hide empty kanbans and directories')}
            aria-pressed={hideEmptyContainers}><EyeInvisibleOutlined /></button>
        </div>
        {visibleBoards.map((board) => <section className={`notes-board-group${board.id === selectedBoardId ? ' active' : ''}${dropTarget?.type === 'board' && dropTarget.id === board.id ? ' drop-target' : ''}`} key={board.id}>
          <div className="notes-board-heading" data-notes-board-id={board.id}>
            {autoEditBoardId === board.id
              ? <input ref={boardTitleInputRef} value={boardTitleDraft} onChange={(event) => setBoardTitleDraft(event.target.value)}
                onBlur={() => finishBoardRename(board)} onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                  if (event.key === 'Escape') { event.preventDefault(); onAutoEditBoardComplete() }
                }} aria-label={localize('看板名称', 'Kanban name')} />
              : <>
                {board.cards.length > 0
                  ? <button type="button" className={`notes-tree-toggle${collapsedBoardIds.has(board.id) ? '' : ' expanded'}`}
                    onClick={() => toggleBoard(board.id)} aria-label={collapsedBoardIds.has(board.id) ? localize('展开看板', 'Expand kanban') : localize('折叠看板', 'Collapse kanban')}><RightOutlined /></button>
                  : <span className="notes-tree-toggle-spacer" />}
                <button type="button" className="notes-board-select"
                  onMouseDown={(event) => { if (!isProjectInboxBoardId(board.id)) beginPointerDrag(event, 'board', board.id) }}
                  onClick={() => { if (!suppressClickRef.current) selectBoard(board) }}
                  title={localizeGeneratedName(board.title, board.titleAutoGenerated)} aria-pressed={board.id === selectedBoardId}>
                  <span className="board-color" style={{ backgroundColor: board.color }} aria-hidden="true" />
                  <strong>{localizeGeneratedName(board.title, board.titleAutoGenerated)}</strong>
                  <small data-tooltip={isProjectInboxBoardId(board.id)
                    ? localize('收件箱中的笔记总数', 'Total notes in the inbox')
                    : localize('当前看板的笔记总数', 'Total notes in this kanban')}>{boardStatistics[board.id]?.noteCardCount
                      ?? board.cards.filter((card) => card.cardType === 'note' || card.kind === 'note').length}</small>
                </button>
              </>}
            {board.cards.length === 0 && hasMoreCardsByBoardId.has(board.id) && <span className="cards-load-more board-level loading" role="status"
              aria-label={localize('正在加载笔记', 'Loading notes')}><OverflowIcon direction="down" /></span>}
            <CompactCreateMenu className="notes-board-add" title={localize('添加笔记', 'Add note')} options={[
              { label: localize('添加笔记', 'Add note'), onSelect: () => addNote(board.id) },
              { label: localize('添加目录', 'Add directory'), onSelect: () => addDirectory(board.id) }
            ]} />
            {!isProjectInboxBoardId(board.id) && <BoardManagementMenu board={board} projects={projects} open={openBoardMenuId === board.id} hideExecutionMode onToggle={() => onToggleBoardMenu(board.id)} onClose={onCloseBoardMenu}
              onBatchAdd={() => onBatchAddNotes(board.id)} onRename={() => onRequestRenameBoard(board.id)}
              onSetStatus={(status) => onSetBoardStatus(board.id, status)}
              onSetExecutionMode={(mode) => onSetBoardExecutionMode(board.id, mode)}
              onSetProject={(projectId) => onSetBoardProject(board.id, projectId)} />}
          </div>
          {!collapsedBoardIds.has(board.id) && <div className="notes-title-list">
            {(orderedNotesByBoard.get(board.id) || []).map((note) => {
              const depth = noteDepths.get(note.id) || 0
              const visibleDepth = Math.min(depth, 6)
              const loadedChildCount = childrenByNoteId.get(note.id)?.length || 0
              const hasChildren = Math.max(note.directChildCount || 0, loadedChildCount) > 0
              const isCollapsed = collapsedNoteIds.has(note.id)
                || (hasChildren && loadedChildCount === 0 && !expandedNoteIds.has(note.id))
              const targetPosition = dropTarget?.type === 'note' && dropTarget.id === note.id ? dropTarget.position : undefined
              return <div key={note.id} data-notes-note-id={note.id} className={`notes-title-row depth-${visibleDepth}${note.id === selectedId ? ' active' : ''}${draggedNoteId === note.id ? ' dragging' : ''}${targetPosition ? ` drop-${targetPosition}` : ''}`}
                style={{ '--note-indent': `${visibleDepth * 14}px` } as React.CSSProperties}>
                {hasChildren
                  ? <button type="button" className={`notes-tree-toggle${isCollapsed ? '' : ' expanded'}`}
                    onClick={() => toggleNote(note)} aria-label={isCollapsed ? localize('展开子卡片', 'Expand child cards') : localize('折叠子卡片', 'Collapse child cards')}><RightOutlined /></button>
                  : <span className="notes-tree-toggle-spacer" />}
                {autoEditCardId === note.id
                  ? <label className="notes-title-select notes-title-editing">
                    {note.cardType === 'directory' || note.isDirectory
                      ? <FolderOutlined className="notes-title-icon" />
                      : <FileTextOutlined className="notes-title-icon" />}
                    <input autoFocus value={outlineTitleDraft} maxLength={100} onChange={(event) => setOutlineTitleDraft(event.target.value)}
                      onBlur={() => {
                        const title = outlineTitleDraft.trim() || localize('未命名', 'Untitled')
                        void onUpdateNote(note.id, { title, titleAutoGenerated: false })
                        onAutoEditCardComplete()
                      }} onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                        if (event.key === 'Escape') {
                          event.preventDefault()
                          setOutlineTitleDraft(localizeGeneratedName(note.title || '未命名', note.titleAutoGenerated || !note.title))
                          onAutoEditCardComplete()
                        }
                      }} aria-label={localize('编辑标题', 'Edit title')} />
                  </label>
                  : <button type="button" className="notes-title-select"
                    onMouseDown={(event) => beginPointerDrag(event, 'note', note.id)}
                    onClick={() => { if (!suppressClickRef.current) selectNote(note) }}>
                    {note.cardType === 'directory' || note.isDirectory
                      ? <FolderOutlined className="notes-title-icon" />
                      : <FileTextOutlined className="notes-title-icon" />}
                    <span>{localizeGeneratedName(note.title || '未命名', note.titleAutoGenerated || !note.title)}</span>
                  </button>}
                {autoEditCardId !== note.id && <div className="notes-title-actions">
                  {note.cardType === 'directory' || note.isDirectory
                    ? <CompactCreateMenu className="notes-title-add" title={localize('添加子级', 'Add child')} options={[
                        { label: localize('添加子笔记', 'Add child note'), onSelect: () => addNote(board.id, note.id) },
                        { label: localize('添加子目录', 'Add subdirectory'), onSelect: () => addDirectory(board.id, note.id) }
                      ]} />
                    : <button type="button" onClick={() => addNote(board.id, note.id)}
                      title={localize('添加子笔记', 'Add child note')} aria-label={localize('添加子笔记', 'Add child note')}><PlusOutlined /></button>}
                  <button type="button" data-card-editor-trigger onClick={(event) => onManageNote(note, event.currentTarget.getBoundingClientRect())}
                    title={localize('卡片管理', 'Card actions')} aria-label={localize('卡片管理', 'Card actions')}><MoreOutlined /></button>
                </div>}
              </div>
            })}
          </div>}
        </section>)}
      </div>
      {hasMoreOutlineAbove && <button type="button" className="boards-overflow-button up notes-outline-overflow notes-outline-overflow-up"
        title={localize('显示上方更多看板', 'Show more kanbans above')} aria-label={localize('显示上方更多看板', 'Show more kanbans above')}
        onClick={() => outlineRef.current?.scrollBy({ top: -Math.max(120, outlineRef.current.clientHeight * .72), behavior: 'smooth' })}>
        <OverflowIcon direction="down" />
      </button>}
      {hasMoreOutlineBelow && <button type="button" className="boards-overflow-button down notes-outline-overflow"
        title={localize('显示下方更多看板', 'Show more kanbans below')} aria-label={localize('显示下方更多看板', 'Show more kanbans below')}
        onClick={() => outlineRef.current?.scrollBy({ top: Math.max(120, outlineRef.current.clientHeight * .72), behavior: 'smooth' })}>
        <OverflowIcon direction="down" />
      </button>}
    </aside>
    <main className="note-editor-pane">
      {selectedNote ? <article className="note-editor">
        <header>
          <input value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} onBlur={saveTitle}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} aria-label={localize('笔记标题', 'Note title')} />
          <button type="button" data-card-editor-trigger onClick={(event) => onManageNote(selectedNote, event.currentTarget.getBoundingClientRect())}
            title={localize('笔记管理', 'Note actions')} aria-label={localize('笔记管理', 'Note actions')}><MoreOutlined /></button>
        </header>
        <NoteEditorHost key={selectedNote.id} noteId={selectedNote.id}
          boundTaskRootParentId={nearestDirectoryId}
          onOpenVersionHistory={() => onOpenVersionHistory(selectedNote.id)}
          onCreateBoundTask={(title, content, blockId, parentTaskId) => onCreateBoundTask(
            title, content, selectedNote.boardId, parentTaskId || nearestDirectoryId, selectedNote.id, blockId
          )}
          onMoveBoundTask={(taskId, parentTaskId) => onMoveBoundTask(
            taskId, selectedNote.boardId, parentTaskId || nearestDirectoryId
          )} onCreateReferencedNote={async (suggestedTitle) => {
            const title = suggestedTitle.trim() || localize('未命名笔记', 'Untitled note')
            if (!title) return null
            const createdId = onAddNote(selectedNote.boardId, null)
            if (!createdId) return null
            const saved = await onUpdateNote(createdId, { title, titleAutoGenerated: false })
            if (!saved) return null
            return { targetType: 'note', targetId: createdId, noteId: createdId, title, preview: '',
              path: [boards.find((board) => board.id === selectedNote.boardId)?.title, title].filter(Boolean).join(' / ') }
          }} />
      </article> : selectedBoard ? <section className="note-board-card-list">
        <header>{selectedDirectory
          ? <div className="note-container-heading"><FolderOutlined /><strong>{localizeGeneratedName(selectedDirectory.title || '未命名', selectedDirectory.titleAutoGenerated || !selectedDirectory.title)}</strong></div>
          : <input className="note-board-title-input" value={rightBoardTitle}
            onChange={(event) => setRightBoardTitle(event.target.value)}
            onBlur={() => {
              const title = rightBoardTitle.trim()
              if (title && (title !== selectedBoard.title || selectedBoard.titleAutoGenerated)) onRenameBoard(selectedBoard.id, title)
              else setRightBoardTitle(localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated))
            }}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
            aria-label={localize('看板名称', 'Kanban name')} />}
          <small>{selectedDirectory
            ? Math.max(selectedDirectory.directChildCount || 0, childrenByNoteId.get(selectedDirectory.id)?.length || 0)
            : boardStatistics[selectedBoard.id]?.noteCardCount
              ?? selectedBoard.cards.filter((card) => card.cardType === 'note' || card.kind === 'note').length}</small></header>
        <div className="note-container-outline">
          {rightPaneItems.map(({ note, depth }) => {
            const loadedChildCount = childrenByNoteId.get(note.id)?.length || 0
            const hasChildren = Math.max(note.directChildCount || 0, loadedChildCount) > 0
            const isCollapsed = collapsedNoteIds.has(note.id)
              || (hasChildren && loadedChildCount === 0 && !expandedNoteIds.has(note.id))
            const visibleDepth = Math.min(depth, 8)
            return <div key={note.id} className="notes-title-row" style={{ '--note-indent': `${visibleDepth * 18}px` } as React.CSSProperties}>
              {hasChildren
                ? <button type="button" className={`notes-tree-toggle${isCollapsed ? '' : ' expanded'}`}
                  onClick={() => toggleNote(note)} aria-label={isCollapsed ? localize('展开子级', 'Expand children') : localize('折叠子级', 'Collapse children')}><RightOutlined /></button>
                : <span className="notes-tree-toggle-spacer" />}
              <button type="button" className="notes-title-select" onClick={() => selectNote(note)}>
                {note.cardType === 'directory' || note.isDirectory
                  ? <FolderOutlined className="notes-title-icon" />
                  : <FileTextOutlined className="notes-title-icon" />}
                <span>{localizeGeneratedName(note.title || '未命名', note.titleAutoGenerated || !note.title)}</span>
              </button>
            </div>
          })}
          {rightPaneItems.length === 0 && <p>{localize('暂无笔记或目录', 'No notes or directories')}</p>}
        </div>
      </section> : <div className="note-editor-empty">
        <FileTextOutlined /><strong>{localize('选择一个看板', 'Select a kanban')}</strong><span>{localize('从左侧选择看板查看卡片', 'Select a kanban on the left to view its cards')}</span>
      </div>}
    </main>
    {dragPreview && createPortal(<div className={`notes-drag-preview ${dragPreview.kind}`}
      style={{ left: dragPreview.x + 12, top: dragPreview.y + 10 }} aria-hidden="true">
      {dragPreview.kind === 'note' && <FileTextOutlined />}<span>{dragPreview.title}</span>
    </div>, document.body)}
  </section>
}
