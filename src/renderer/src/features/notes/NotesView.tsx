import { useTitleEdits } from '../../hooks/useTitleEdits'
import { NoteVersionPanel } from './NoteVersionPanel'
import { NoteFavorites, useFavoritesLayout } from './NoteFavorites'
import { NoteWorkbench } from './NoteWorkbench'
import { navigateToReference } from './referenceNavigation'
import { homeDocumentId, homeOwner } from '../../../../shared/noteHome'
import type { NoteEntry, NoteKanban } from '../../../../shared/types/note'
import { orderedNoteRows } from '../../domain/noteOutline'
import { EyeInvisibleOutlined, FileTextOutlined, FolderOutlined, MenuFoldOutlined, MenuUnfoldOutlined, MoreOutlined, PlusOutlined, RightOutlined } from '../../components/icons/Glyph'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { AddKanbanIcon, NoteRecentsIcon, NoteOutlineIcon, KanbanIcon, OverflowIcon, VersionHistoryIcon } from '../../components/icons/AppIcons'
import { BoardManagementMenu } from '../boards/BoardManagementMenu'
import { isProjectInboxBoardId } from '../../../../shared/constants'
import { NoteEditorHost, useNoteTitleEnter } from './NoteEditorHost'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { CompactCreateMenu } from '../boards/CompactCreateMenu'

import { useInlineEdit } from '../../contexts/InlineEditContext'

export interface NotesViewProps {
  initialBoardId?: string
  onSelectBoard: (id: string) => void
  projectId: string
  boards: NoteKanban[]
  projects: Project[]
  hasMoreNotesByBoardId: Set<string>
  onLoadMoreNotes: (boardId: string) => void
  onLoadMoreChildren: (parentId: string, onFirstPage?: () => void, onSettled?: (hasMore?: boolean) => void) => void
  selectedNoteId?: string | null
  onSelectNote?: (noteId: string | null) => void
  autoEditBoardId?: string | null
  onAddBoard: () => void
  hideEmptyContainers: boolean
  onToggleHideEmptyContainers: () => void
  onRenameBoard: (boardId: string, title: string) => void
  onAutoEditBoardComplete: () => void
  openBoardMenuId: string | null
  onToggleBoardMenu: (boardId: string) => void
  onCloseBoardMenu: () => void
  onBatchAddNotes: (boardId: string) => void
  onRequestRenameBoard: (boardId: string) => void
  onSetBoardStatus: (boardId: string, status: 'archived' | 'deleted') => void
  onSetBoardProject: (boardId: string, projectId: string) => void
  onAddNote: (boardId: string, parentId?: string | null) => string
  onAddDirectory: (boardId: string, parentId?: string | null) => string
  onRenameNote: (noteId: string, title: string) => Promise<boolean>
  onCreateReferencedNote: (boardId: string, title: string) => Promise<string | null>
  onCreateBoundTask: (title: string, content: string, boardId: string, parentId: string | null, noteId: string, blockId: string) => BoardCard
  onMoveBoundTask: (taskId: string, boardId: string, parentId: string | null) => Promise<boolean>
  onVersionRestored: (noteId: string, markdown: string) => void
  renderNoteManagement: (note: NoteEntry, close: () => void) => React.ReactNode
  onManageNote: (id: string, anchor: DOMRect) => void
  onMoveNote: (noteId: string, targetBoardId: string, beforeId: string | null, parentId: string | null) => Promise<boolean>
  onReorderBoard: (draggedId: string, targetId: string) => void
}

function useNotesScroll(root: React.RefObject<HTMLElement | null>, selector: string, key: string | null): void {
  useLayoutEffect(() => {
    const host = root.current
    if (!host || !key) return
    let top = 0
    try { top = Number(localStorage.getItem(key)) || 0 } catch { /* Device storage unavailable. */ }
    let pane: HTMLElement | null = null
    let pending = true
    const stop = (): void => {
      pending = false
      host.removeEventListener('notes-editor-ready', restore)
      observer.disconnect()
      host.removeEventListener('load', restore, true)
    }
    const save = (): void => {
      if (!pane?.isConnected || pending) return
      try { localStorage.setItem(key, String(pane.scrollTop)) } catch { /* Device storage unavailable. */ }
    }
    function restore(): void {
      if (!pending || !host) return
      if (!pane) {
        pane = host.querySelector<HTMLElement>(selector)
        if (!pane) return
        observer.observe(pane)
        for (const child of pane.children) observer.observe(child)
        pane.addEventListener('scroll', save)
        pane.addEventListener('wheel', stop)
        pane.addEventListener('pointerdown', stop)
        pane.addEventListener('keydown', stop)
      }
      pane.scrollTop = top
      if (Math.abs(pane.scrollTop - top) < 1) stop()
    }
    const observer = new ResizeObserver(restore)
    host.addEventListener('notes-editor-ready', restore)
    window.addEventListener('pagehide', save)
    host.addEventListener('load', restore, true)
    restore()
    return () => {
      window.removeEventListener('pagehide', save)
      save()
      stop()
      pane?.removeEventListener('scroll', save)
      pane?.removeEventListener('wheel', stop)
      pane?.removeEventListener('pointerdown', stop)
      pane?.removeEventListener('keydown', stop)
    }
  }, [root, selector, key])
}

export function NotesView({ initialBoardId, onSelectBoard, projectId, boards, projects, hasMoreNotesByBoardId, onLoadMoreNotes, onLoadMoreChildren, selectedNoteId: controlledSelectedId, onSelectNote, autoEditBoardId, onAddBoard, hideEmptyContainers, onToggleHideEmptyContainers, onRenameBoard, onAutoEditBoardComplete, openBoardMenuId, onToggleBoardMenu, onCloseBoardMenu, onBatchAddNotes, onRequestRenameBoard, onSetBoardStatus, onSetBoardProject, onAddNote, onAddDirectory, onRenameNote, onCreateReferencedNote, onCreateBoundTask, onMoveBoundTask, onVersionRestored, renderNoteManagement, onManageNote, onMoveNote, onReorderBoard }: NotesViewProps): React.JSX.Element {
  const { request, finish: onAutoEditEntryComplete } = useInlineEdit(null)
  const entryTitles = useTitleEdits()
  const boardTitles = useTitleEdits()
  const autoEditEntryId = request?.field === 'title' ? request.id : null
  const editBodyId = request?.field === 'content' ? request.id : null
  const workspaceRef = useRef<HTMLElement>(null)
  const resizeStart = useRef<number | null>(null)
  const widthKey = 'notes-outline-width:' + projectId
  useLayoutEffect(() => {
    const workspace = workspaceRef.current!
    resizeStart.current = null
    workspace.style.removeProperty('--outline-width')
    try {
      const width = Number(localStorage.getItem(widthKey))
      if (width >= 160 && width <= 600) workspace.style.setProperty('--outline-width', width + 'px')
    } catch { /* Use the responsive default when device storage is unavailable. */ }
  }, [widthKey])
  const resizeOutline = (width: number, persist: boolean): void => {
    const workspace = workspaceRef.current!
    const limit = Math.min(600, Math.floor(workspace.clientWidth * .5))
    const next = Math.min(limit, Math.max(160, Math.round(width)))
    workspace.style.setProperty('--outline-width', next + 'px')
    if (persist) {
      try { localStorage.setItem(widthKey, String(next)) } catch { /* Keep the current layout. */ }
    }
  }
  const notes = useMemo(() => boards.flatMap((board) => board.entries), [boards])
  // Empty containers created during this Notes-view visit stay discoverable
  // after inline editing/selection moves elsewhere. These exemptions are
  // deliberately local UI state: leaving Notes view unmounts the component,
  // while explicitly toggling the empty-container filter clears them.
  const [visibleEmptyBoardIds, setVisibleEmptyBoardIds] = useState<Set<string>>(new Set())
  const [createdNoteIds, setCreatedNoteIds] = useState<Set<string>>(new Set())
  const notesById = useMemo(() => new Map(notes.map((note) => [note.id, note])), [notes])
  const noteDepths = useMemo(() => {
    const depths = new Map<string, number>()
    const depthOf = (note: NoteEntry, trail = new Set<string>()): number => {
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
    const result = new Map<string, NoteEntry[]>()
    for (const note of notes) {
      if (!note.parentId) continue
      const children = result.get(note.parentId) || []
      children.push(note)
      result.set(note.parentId, children)
    }
    return result
  }, [notes])
  const [homeIds, setHomeIds] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!hideEmptyContainers) return
    let active = true
    void workspaceRepository.loadNoteHomeIds(projectId).then(ids => {
      if (active) setHomeIds(current => new Set([...current, ...ids]))
    }).catch(() => undefined)
    const remember = (event: Event): void => {
      const ids = (event as CustomEvent<Array<{ id: string }>>).detail.filter(row => homeOwner(row.id)).map(row => row.id)
      if (ids.length) setHomeIds(current => new Set([...current, ...ids]))
    }
    window.addEventListener('yishankanban:card-entities-refreshed', remember)
    return () => {
      active = false
      window.removeEventListener('yishankanban:card-entities-refreshed', remember)
    }
  }, [hideEmptyContainers, projectId])
  const visibleBoards = useMemo(() => {
    if (!hideEmptyContainers) return boards
    return boards.flatMap((board) => {
      const entries = board.entries.filter((card) => {
        const isDirectory = card.kind === 'directory'
        // A selected empty directory remains temporarily visible so its title
        // can be edited and its first child can be added without disabling the
        // user's saved empty-container filter.
        return !isDirectory || (card.directChildCount || 0) > 0 || childrenByNoteId.has(card.id) || controlledSelectedId === card.id
          || createdNoteIds.has(card.id) || homeIds.has(homeDocumentId('directory', card.id))
      })
      return entries.length || homeIds.has(homeDocumentId('kanban', board.id)) || autoEditBoardId === board.id || visibleEmptyBoardIds.has(board.id)
        || hasMoreNotesByBoardId.has(board.id) ? [{ ...board, entries }] : []
    })
  }, [autoEditBoardId, boards, childrenByNoteId, controlledSelectedId, createdNoteIds, hasMoreNotesByBoardId, hideEmptyContainers, homeIds, visibleEmptyBoardIds])
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(controlledSelectedId || notes[0]?.id || null)
  const targetId = controlledSelectedId === undefined ? localSelectedId : controlledSelectedId
  const targetHome = targetId ? homeOwner(targetId) : null
  const selectedId = targetHome ? (targetHome.kind === 'directory' ? targetHome.id : null) : targetId
  const selectedEntry = selectedId ? notesById.get(selectedId) || null : null
  const selectedDirectory = selectedEntry?.kind === 'directory' ? selectedEntry : null
  const selectedNote = selectedEntry?.kind === 'note' ? selectedEntry : null
  const nearestDirectoryId = useMemo(() => {
    if (!selectedId) return null
    let current = notesById.get(selectedId)
    const visited = new Set<string>()
    while (current?.parentId && !visited.has(current.id)) {
      visited.add(current.id)
      const parent = notesById.get(current.parentId)
      if (!parent) return null
      if (parent.kind === 'directory') return parent.id
      current = parent
    }
    return null
  }, [notesById, selectedId])
  const selectedNoteBoardId = selectedEntry?.boardId || (targetHome?.kind === 'kanban' ? targetHome.id : null)
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(selectedNoteBoardId || initialBoardId || boards[0]?.id || null)
  const outlineProjectId = boards.find((board) => board.projectId)?.projectId || null
  const [collapsedBoardIds, setCollapsedBoardIds] = useState<Set<string>>(new Set())
  const [collapsedNoteIds, setCollapsedNoteIds] = useState<Set<string>>(new Set())
  const [expandedNoteIds, setExpandedNoteIds] = useState<Set<string>>(new Set())
  const collapsedBoardIdsRef = useRef(collapsedBoardIds)
  const collapsedNoteIdsRef = useRef(collapsedNoteIds)
  const expandedNoteIdsRef = useRef(expandedNoteIds)
  const loadingExpandedNoteIdsRef = useRef<Set<string>>(new Set())
  const loadedOutlineProjectRef = useRef<string | null>(null)
  const selectedBoard = boards.find((board) => board.id === (selectedNoteBoardId || selectedBoardId)) || null
  const [emptyProject, setEmptyProject] = useState<string | null>(null)
  const needsEmptyHint = !selectedBoard && notes.length === 0 && Boolean(projectId)
  useEffect(() => {
    setEmptyProject(null)
    if (!needsEmptyHint) return
    let active = true
    void workspaceRepository.hasActiveProjectNotes(projectId).then(exists => {
      if (active && !exists) setEmptyProject(projectId)
    }).catch(() => undefined)
    return () => { active = false }
  }, [needsEmptyHint, projectId])

  const documentId = selectedNote?.id ?? (selectedDirectory ? homeDocumentId('directory', selectedDirectory.id)
    : selectedBoard && !selectedId ? homeDocumentId('kanban', selectedBoard.id) : null)
  const { onTitleKeyDown, onTitleEnter } = useNoteTitleEnter(selectedNote?.id)
  const taskRoot = selectedDirectory?.id ?? nearestDirectoryId
  useEffect(() => {
    if (selectedNoteBoardId || initialBoardId) setSelectedBoardId(selectedNoteBoardId || initialBoardId || null)
  }, [selectedNoteBoardId, initialBoardId])
  const favoritesLayout = useFavoritesLayout(projectId)
  const [previewSlot, setPreviewSlot] = useState<HTMLDivElement | null>(null)
  const [outlineSlot, setOutlineSlot] = useState<HTMLDivElement | null>(null)
  const { visible, panel, togglePanel } = favoritesLayout
  const [quickActions, setQuickActions] = useState<HTMLDivElement | null>(null)
  const [saveSlot, setSaveSlot] = useState<HTMLSpanElement | null>(null)
  const [outlineHidden, setOutlineHidden] = useState(false)
  const [titleDraft, setTitleDraft] = useState(selectedNote?.title || '')
  const outlineTitleInput = useRef<HTMLInputElement | null>(null)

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
    const board = visibleBoards.find((candidate) => candidate.entries.length === 0 && hasMoreNotesByBoardId.has(candidate.id))
    if (!board) return
    let cancelled = false
    // The selected Notes view cannot become usable until its first page is
    // loaded. Do not rely on an idle callback here: background rendering can
    // continuously postpone it and leave a persisted non-empty kanban looking
    // empty after navigation.
    const timerHandle = window.setTimeout(() => {
      if (!cancelled) onLoadMoreNotes(board.id)
    }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timerHandle)
    }
  }, [hasMoreNotesByBoardId, onLoadMoreNotes, visibleBoards])
  const [rightBoardTitle, setRightBoardTitle] = useState(selectedBoard ? localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated) : '')
  const [boardTitleDraft, setBoardTitleDraft] = useState('')
  const boardTitleInputRef = useRef<HTMLInputElement | null>(null)
  const outlineRef = useRef<HTMLDivElement | null>(null)
  useNotesScroll(workspaceRef, '.notes-outline', 'notes-tree:' + projectId)
  useNotesScroll(workspaceRef, '.note-block-editor',
    selectedId && !selectedEntry ? null : JSON.stringify(['notes-reading', projectId, selectedId || selectedBoardId]))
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
    if (selectedEntry) {
      if (selectedEntry.boardId !== selectedBoardId) setSelectedBoardId(selectedEntry.boardId)
      if (collapsedBoardIdsRef.current.has(selectedEntry.boardId)) {
        setCollapsedBoardIds((current) => {
          if (!current.has(selectedEntry.boardId)) return current
          const next = new Set(current)
          next.delete(selectedEntry.boardId)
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
  }, [onSelectNote, selectedBoardId, selectedEntry, visibleBoards])

  useEffect(() => {
    if (!selectedDirectory || (selectedDirectory.directChildCount || 0) <= 0
      || childrenByNoteId.has(selectedDirectory.id) || loadingExpandedNoteIdsRef.current.has(selectedDirectory.id)) return
    loadingExpandedNoteIdsRef.current.add(selectedDirectory.id)
    onLoadMoreChildren(selectedDirectory.id, undefined, () => loadingExpandedNoteIdsRef.current.delete(selectedDirectory.id))
  }, [childrenByNoteId, onLoadMoreChildren, selectedDirectory])

  useEffect(() => {
    setTitleDraft(selectedNote ? entryTitles.draft(selectedNote.id, selectedNote.title) : '')
  }, [selectedNote?.id, selectedNote?.title])

  useEffect(() => {
    if (selectedBoard) setRightBoardTitle(boardTitles.draft(selectedBoard.id, localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated)))
  }, [selectedBoard?.id, selectedBoard?.title, selectedBoard?.titleAutoGenerated])

  useEffect(() => {
    if (!autoEditBoardId) return
    const board = boards.find((candidate) => candidate.id === autoEditBoardId)
    if (!board) return
    setBoardTitleDraft(boardTitles.draft(board.id, localizeGeneratedName(board.title, board.titleAutoGenerated)))
    requestAnimationFrame(() => {
      boardTitleInputRef.current?.focus()
      boardTitleInputRef.current?.select()
    })
  }, [autoEditBoardId, boards])

  const orderedNotesByBoard = useMemo(() => new Map(visibleBoards.map(board => [
    board.id, orderedNoteRows(board.entries, collapsedNoteIds).map(row => row.note)
  ])), [collapsedNoteIds, visibleBoards])

  const rightPaneItems = useMemo(() => selectedBoard
    ? orderedNoteRows(selectedBoard.entries, collapsedNoteIds, selectedDirectory?.id) : [],
  [collapsedNoteIds, selectedBoard, selectedDirectory])

  const selectNote = (note: NoteEntry): void => {
    setSelectedBoardId(note.boardId)
    setLocalSelectedId(note.id)
    onSelectNote?.(note.id)
  }

  const selectBoard = (board: NoteKanban): void => {
    setSelectedBoardId(board.id)
    setLocalSelectedId(null)
    onSelectBoard(board.id)
  }

  // Inline creation can start under a folded parent through a shortcut or menu.
  useLayoutEffect(() => {
    if (!autoEditEntryId) return
    const entry = notesById.get(autoEditEntryId)
    if (!entry) return
    const groups = new Set(collapsedBoardIdsRef.current)
    const folded = new Set(collapsedNoteIdsRef.current)
    const expanded = new Set(expandedNoteIdsRef.current)
    let changed = groups.delete(entry.boardId)
    const seen = new Set<string>()
    for (let id = entry.parentId; id && !seen.has(id); id = notesById.get(id)?.parentId ?? null) {
      seen.add(id)
      if (folded.delete(id) || !expanded.has(id)) changed = true
      expanded.add(id)
    }
    if (!changed) return
    collapsedBoardIdsRef.current = groups
    collapsedNoteIdsRef.current = folded
    expandedNoteIdsRef.current = expanded
    setCollapsedBoardIds(groups)
    setCollapsedNoteIds(folded)
    setExpandedNoteIds(expanded)
    persistOutlineFolds(groups, folded, expanded)
  }, [autoEditEntryId, notesById])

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

  const toggleNote = (note: NoteEntry): void => {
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
    if (!selectedNote || titleDraft === selectedNote.title) return
    const title = titleDraft.trim() || localize('未命名', 'Untitled')
    setTitleDraft(title)
    if (title !== selectedNote.title) void entryTitles.save(selectedNote.id, title, () => onRenameNote(selectedNote.id, title))
  }

  useEffect(() => {
    const flushTitle = (): void => {
      saveTitle()
      const input = outlineTitleInput.current
      if (autoEditEntryId && input && input.value !== input.defaultValue) {
        void onRenameNote(autoEditEntryId, input.value.trim() || localize('未命名', 'Untitled'))
      }
    }
    window.addEventListener('yishankanban:flush-before-close', flushTitle)
    return () => window.removeEventListener('yishankanban:flush-before-close', flushTitle)
  }, [selectedNote?.id, selectedNote?.title, titleDraft, autoEditEntryId, onRenameNote])

  const finishBoardRename = (board: NoteKanban): void => {
    const title = boardTitleDraft.trim()
    if (title && (title !== board.title || board.titleAutoGenerated)) {
      void boardTitles.save(board.id, title, () => onRenameBoard(board.id, title))
    }
    onAutoEditBoardComplete()
  }

  const finishDrag = (): void => {
    draggedBoardIdRef.current = null
    lastPreviewKeyRef.current = null
    setDraggedNoteId(null)
    setDropTarget(null)
    setDragPreview(null)
  }

  const notePlacement = (board: NoteKanban, note: NoteEntry, position: 'before' | 'after' | 'child'): { beforeId: string | null; parentId: string | null } => {
    if (position === 'child') {
      return { beforeId: null, parentId: note.id }
    }
    const siblings = board.entries.filter((candidate) => (candidate.parentId || null) === (note.parentId || null))
      .sort((left, right) => left.sort - right.sort)
    const index = siblings.findIndex((candidate) => candidate.id === note.id)
    return { beforeId: position === 'before' ? note.id : siblings[index + 1]?.id || null, parentId: note.parentId || null }
  }

  const updatePointerDrag = (drag: { kind: 'note' | 'board'; id: string }, clientX: number, clientY: number, commit = false): void => {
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
      if (commit) {
        const placement = notePlacement(targetBoard, targetNote, position)
        void onMoveNote(drag.id, targetBoard.id, placement.beforeId, placement.parentId)
      }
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
    } else if (commit && drag.kind === 'note') {
      void onMoveNote(drag.id, targetBoardId, null, null)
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
          draggedBoardIdRef.current = null
          setDraggedNoteId(id)
        } else {
          draggedBoardIdRef.current = id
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
      if (kind === 'note') updatePointerDrag(drag, upEvent.clientX, upEvent.clientY, true)
      finishDrag()
      window.setTimeout(() => { suppressClickRef.current = false }, 0)
    }
    window.addEventListener('mousemove', move, true)
    window.addEventListener('mouseup', end, true)
  }

  const documentTitle = useCallback((id: string) => {
    const owner = homeOwner(id)
    if (owner?.kind !== 'kanban') return notesById.get(owner?.id || id)?.title
    const board = boards.find(b => b.id === owner.id)
    return board && localizeGeneratedName(board.title, board.titleAutoGenerated)
  }, [boards, notesById])

  function openDocument(id: string) {
    const owner = homeOwner(id)
    const board = owner?.kind === 'kanban' && boards.find(b => b.id === owner.id)
    const entry = notesById.get(owner?.id || id)
    if (board) selectBoard(board)
    else if (entry) selectNote(entry)
    else navigateToReference({ targetType: 'note', targetId: id })
  }

  return <section ref={workspaceRef} className={`notes-workspace page-content-region${outlineHidden ? ' outline-hidden' : ''}`}>
    {!outlineHidden && <div key={projectId} className="notes-outline-resizer" role="separator" tabIndex={0}
      aria-orientation="vertical" aria-label={localize('调整笔记目录宽度', 'Resize notes sidebar')}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        resizeStart.current = event.clientX - event.currentTarget.offsetLeft
      }}
      onPointerMove={event => {
        if (resizeStart.current !== null && event.currentTarget.hasPointerCapture(event.pointerId))
          resizeOutline(event.clientX - resizeStart.current, false)
      }}
      onLostPointerCapture={event => {
        if (resizeStart.current === null) return
        resizeStart.current = null
        resizeOutline(event.currentTarget.offsetLeft, true)
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        resizeOutline(event.currentTarget.offsetLeft + (event.key === 'ArrowLeft' ? -10 : 10), true)
      }} />}
    <button type="button" className="notes-outline-toggle" aria-expanded={!outlineHidden}
      aria-label={outlineHidden ? localize('展开笔记目录', 'Show notes sidebar') : localize('收起笔记目录', 'Hide notes sidebar')}
      onClick={() => setOutlineHidden(value => !value)}>
      {outlineHidden ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
    </button>
    <aside className="notes-sidebar" aria-label={localize('笔记目录', 'Notes outline')}>
      <div className="notes-outline" ref={outlineRef}>
        <div className="notes-outline-toolbar" role="toolbar" aria-label={localize('操作和筛选', 'Actions and filters')}>
          <button type="button" onClick={onAddBoard} data-tooltip={localize('添加看板', 'Add kanban')}
            aria-label={localize('添加看板', 'Add kanban')}><AddKanbanIcon /></button>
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
                <button type="button" className="notes-board-select"
                  onMouseDown={(event) => { if (!isProjectInboxBoardId(board.id)) beginPointerDrag(event, 'board', board.id) }}
                  onClick={() => { if (!suppressClickRef.current) selectBoard(board) }}
                  title={localizeGeneratedName(board.title, board.titleAutoGenerated)} aria-pressed={board.id === selectedBoardId}>
                  <i className="notes-kind-icon" style={{ color: board.color }} aria-hidden="true"><KanbanIcon /></i>
                  <strong>{boardTitles.display(board.id, localizeGeneratedName(board.title, board.titleAutoGenerated))}</strong>
                  <small data-tooltip={isProjectInboxBoardId(board.id)
                    ? localize('收件箱中的笔记总数', 'Total notes in the inbox')
                    : localize('当前看板的笔记总数', 'Total notes in this kanban')}>{board.noteCount}</small>
                </button>
                {board.entries.length > 0
                  ? <button type="button" className={`notes-tree-toggle${collapsedBoardIds.has(board.id) ? '' : ' expanded'}`}
                    onClick={() => toggleBoard(board.id)} aria-label={collapsedBoardIds.has(board.id) ? localize('展开看板', 'Expand kanban') : localize('折叠看板', 'Collapse kanban')}><RightOutlined /></button>
                  : <span className="notes-tree-toggle-spacer" />}
              </>}
            {board.entries.length === 0 && hasMoreNotesByBoardId.has(board.id) && <span className="cards-load-more board-level loading" role="status"
              aria-label={localize('正在加载笔记', 'Loading notes')}><OverflowIcon direction="down" /></span>}
            <CompactCreateMenu className="notes-board-add" title={localize('添加笔记', 'Add note')} options={[
              { label: localize('添加笔记', 'Add note'), onSelect: () => addNote(board.id) },
              { label: localize('添加目录', 'Add directory'), onSelect: () => addDirectory(board.id) }
            ]} />
            {!isProjectInboxBoardId(board.id) && <BoardManagementMenu board={board} projects={projects} open={openBoardMenuId === board.id} onToggle={() => onToggleBoardMenu(board.id)} onClose={onCloseBoardMenu}
              onBatchAdd={() => onBatchAddNotes(board.id)} onRename={() => onRequestRenameBoard(board.id)}
              onSetStatus={(status) => onSetBoardStatus(board.id, status)}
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
              return <div key={note.id} data-notes-note-id={note.id} data-section={hasChildren || note.kind === 'directory' || undefined} className={`notes-title-row depth-${visibleDepth}${note.id === selectedId ? ' active' : ''}${draggedNoteId === note.id ? ' dragging' : ''}${targetPosition ? ` drop-${targetPosition}` : ''}`}
                style={{ '--note-indent': `${visibleDepth * 12}px` } as React.CSSProperties}>
                {hasChildren
                  ? <button type="button" className={`notes-tree-toggle${isCollapsed ? '' : ' expanded'}`}
                    onClick={() => toggleNote(note)} aria-label={isCollapsed ? localize('展开子项', 'Expand children') : localize('折叠子项', 'Collapse children')}><RightOutlined /></button>
                  : <span className="notes-tree-toggle-spacer" />}
                {autoEditEntryId === note.id
                  ? <label className="notes-title-select notes-title-editing">
                    <input autoFocus ref={outlineTitleInput} defaultValue={entryTitles.draft(note.id, localizeGeneratedName(note.title || '未命名', note.titleAutoGenerated || !note.title))} maxLength={100}
                      onBlur={(event) => {
                        const input = event.currentTarget
                        const title = input.value.trim() || localize('未命名', 'Untitled')
                        if (title !== entryTitles.display(note.id, localizeGeneratedName(note.title || '未命名', note.titleAutoGenerated || !note.title))) {
                          void entryTitles.save(note.id, title, () => onRenameNote(note.id, title))
                        }
                        onAutoEditEntryComplete()
                      }} onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                        if (event.key === 'Enter') {
                          if (note.id === selectedNote?.id) onTitleKeyDown(event)
                          else event.currentTarget.blur()
                        }
                        if (event.key === 'Escape') {
                          event.preventDefault()
                          event.currentTarget.value = event.currentTarget.defaultValue
                          onAutoEditEntryComplete()
                        }
                      }} aria-label={localize('编辑标题', 'Edit title')} />
                  </label>
                  : <button type="button" className="notes-title-select"
                    onMouseDown={(event) => beginPointerDrag(event, 'note', note.id)}
                    onClick={() => { if (!suppressClickRef.current) selectNote(note) }}>
                    <i className="notes-kind-icon" aria-hidden="true">{note.kind === 'directory' ? <FolderOutlined /> : <FileTextOutlined />}</i>
                    <span>{entryTitles.display(note.id, localizeGeneratedName(note.title || '未命名', note.titleAutoGenerated || !note.title))}</span>
                  </button>}
                {autoEditEntryId !== note.id && <div className="notes-title-actions">
                  {note.kind === 'directory'
                    ? <CompactCreateMenu className="notes-title-add" title={localize('添加子级', 'Add child')} options={[
                        { label: localize('添加子笔记', 'Add child note'), onSelect: () => addNote(board.id, note.id) },
                        { label: localize('添加子目录', 'Add subdirectory'), onSelect: () => addDirectory(board.id, note.id) }
                      ]} />
                    : <button type="button" onClick={() => addNote(board.id, note.id)}
                      title={localize('添加子笔记', 'Add child note')} aria-label={localize('添加子笔记', 'Add child note')}><PlusOutlined /></button>}
                  <button type="button" data-card-editor-trigger onClick={(event) => onManageNote(note.id, event.currentTarget.getBoundingClientRect())}
                    title={note.kind === 'directory' ? localize('目录管理', 'Directory actions') : localize('笔记管理', 'Note actions')} aria-label={note.kind === 'directory' ? localize('目录管理', 'Directory actions') : localize('笔记管理', 'Note actions')}><MoreOutlined /></button>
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
    <main className="note-editor-pane" style={favoritesLayout.width
      ? { '--favorites-width': favoritesLayout.width + 'px' } as React.CSSProperties : undefined}>
      <NoteWorkbench key={projectId} projectId={projectId} id={documentId || ''}
        onHistory={() => { favoritesLayout.update({ panel: 'history' }); favoritesLayout.setVisible(true) }}
        renderManagement={selectedNote ? close => renderNoteManagement(selectedNote, close) : undefined}
        title={selectedEntry?.title || localizeGeneratedName(selectedBoard?.title || '', selectedBoard?.titleAutoGenerated)} boardId={selectedBoard?.id || ''}
        parentId={selectedDirectory?.id ?? selectedNote?.parentId ?? null}
        titleOf={documentTitle} open={openDocument}>
      {trigger => <>
      <div className="nw-history-slot" ref={setPreviewSlot} />
      {documentId && selectedBoard ? <article className="note-editor" data-note-document={documentId}
        style={selectedNote ? undefined : { '--home-hint': JSON.stringify(selectedDirectory
          ? localize('在这里记录目录说明、要点或总结…', 'Add an overview or summary for this directory…')
          : localize('在这里记录看板目标、计划或说明…', 'Add goals, plans or an overview for this kanban…')) } as React.CSSProperties}>
        {selectedNote ? <header>
          <input value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} onBlur={saveTitle}
            onKeyDown={onTitleKeyDown} aria-label={localize('笔记标题', 'Note title')} />
          <span className="note-save-slot" ref={setSaveSlot} />
          {trigger}
        </header> : <header className="note-home-heading">
          {selectedDirectory
            ? <div className="note-container-heading"><FolderOutlined />
              <input key={JSON.stringify([selectedDirectory.id, selectedDirectory.title])}
                aria-label={localize('目录名称', 'Directory name')}
                defaultValue={localizeGeneratedName(selectedDirectory.title || '未命名', selectedDirectory.titleAutoGenerated || !selectedDirectory.title)}
                onBlur={event => {
                  const input = event.currentTarget
                  const title = input.value.trim()
                  if (title && title !== input.defaultValue) {
                    void entryTitles.save(selectedDirectory.id, title, () => onRenameNote(selectedDirectory.id, title))
                  }
                  else input.value = input.defaultValue
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Escape') event.currentTarget.value = event.currentTarget.defaultValue
                  if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
                }} />
            </div>
            : isProjectInboxBoardId(selectedBoard.id)
              ? <div className="note-container-heading"><strong>{localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated)}</strong></div>
              : <input className="note-board-title-input" value={rightBoardTitle}
                onChange={(event) => setRightBoardTitle(event.target.value)}
                onBlur={() => {
                  const title = rightBoardTitle.trim()
                  if (title && title !== localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated)) void boardTitles.save(selectedBoard.id, title, () => onRenameBoard(selectedBoard.id, title))
                  else setRightBoardTitle(localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated))
                }}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
                aria-label={localize('看板名称', 'Kanban name')} />}
          <span className="note-save-slot" ref={setSaveSlot} />
          {trigger}
        </header>}
        <NoteEditorHost outlineSlot={outlineSlot} saveSlot={saveSlot} onTitleEnter={onTitleEnter} key={documentId} noteId={documentId}
          autoFocusAtEnd={editBodyId === documentId} onBodyFocused={onAutoEditEntryComplete}
          boundTaskRootParentId={taskRoot}
          onCreateBoundTask={(title, content, blockId, parentTaskId) => onCreateBoundTask(
            title, content, selectedBoard.id, parentTaskId || taskRoot, documentId, blockId
          )}
          onMoveBoundTask={(taskId, parentTaskId) => onMoveBoundTask(
            taskId, selectedBoard.id, parentTaskId || taskRoot
          )} onCreateReferencedNote={async (suggestedTitle) => {
            const title = suggestedTitle.trim() || localize('未命名笔记', 'Untitled note')
            if (!title) return null
            const createdId = await onCreateReferencedNote(selectedBoard.id, title)
            if (!createdId) return null
            return { targetType: 'note', targetId: createdId, noteId: createdId, title, preview: '',
              path: [localizeGeneratedName(selectedBoard.title, selectedBoard.titleAutoGenerated), title].filter(Boolean).join(' / ') }
          }} />
        {!selectedNote && <details className="note-home-children" key={`children:${documentId}`}>
          <summary>{localize('子目录与笔记', 'Subdirectories and notes')} <small>{selectedDirectory
            ? childrenByNoteId.get(selectedDirectory.id)?.length || 0 : selectedBoard.noteCount}</small></summary>
          <div className="note-container-outline">
            {rightPaneItems.map(({ note, depth }) => {
              const loadedChildCount = childrenByNoteId.get(note.id)?.length || 0
              const hasChildren = Math.max(note.directChildCount || 0, loadedChildCount) > 0
              const isCollapsed = collapsedNoteIds.has(note.id)
                || (hasChildren && loadedChildCount === 0 && !expandedNoteIds.has(note.id))
              const visibleDepth = Math.min(depth, 8)
              return <div key={note.id} className="notes-title-row" data-section={hasChildren || note.kind === 'directory' || undefined} style={{ '--note-indent': `${visibleDepth * 14}px` } as React.CSSProperties}>
                {hasChildren
                  ? <button type="button" className={`notes-tree-toggle${isCollapsed ? '' : ' expanded'}`}
                    onClick={() => toggleNote(note)} aria-label={isCollapsed ? localize('展开子级', 'Expand children') : localize('折叠子级', 'Collapse children')}><RightOutlined /></button>
                  : <span className="notes-tree-toggle-spacer" />}
                <button type="button" className="notes-title-select" onClick={() => selectNote(note)}>
                  <i className="notes-kind-icon" aria-hidden="true">{note.kind === 'directory' ? <FolderOutlined /> : <FileTextOutlined />}</i>
                  <span>{entryTitles.display(note.id, localizeGeneratedName(note.title || '未命名', note.titleAutoGenerated || !note.title))}</span>
                </button>
              </div>
            })}
            {rightPaneItems.length === 0 && <p>{localize('暂无笔记或目录', 'No notes or directories')}</p>}
          </div>
        </details>}
      </article> : <div className="note-editor-empty">
        <FileTextOutlined /><strong>{needsEmptyHint && emptyProject === projectId
          ? localize('当前项目还没有笔记', 'No notes in this project yet')
          : localize('选择一个看板', 'Select a kanban')}</strong><span>{localize('从左侧选择或新建看板', 'Select or create a kanban on the left')}</span>
      </div>}
      </>}
      </NoteWorkbench>
      <NoteFavorites key={projectId} projectId={projectId} current={documentId ?? undefined}
        historyContent={documentId && previewSlot && <NoteVersionPanel key={documentId} noteId={documentId}
          previewSlot={previewSlot} onClose={() => favoritesLayout.setVisible(false)}
          onRestored={markdown => onVersionRestored(documentId, markdown)} />}
        setOutlineSlot={setOutlineSlot} quickActions={quickActions} layout={favoritesLayout} titleOf={documentTitle} open={openDocument} />
      <div className="note-quick-actions" ref={setQuickActions}>
        <button type="button" className="note-outline-toggle" aria-label={localize('文档大纲', 'Document outline')}
        data-tooltip={localize('文档大纲', 'Document outline')} aria-expanded={visible && panel === 'outline'}
        disabled={!documentId} onClick={() => togglePanel('outline')}>
        <NoteOutlineIcon />
      </button>
        <button type="button" className="note-recents-toggle" aria-expanded={visible && panel === 'recent'}
          aria-label={localize('最近笔记', 'Recent notes')} data-tooltip={localize('最近笔记', 'Recent notes')}
          onClick={() => togglePanel('recent')}>
          <NoteRecentsIcon />
        </button>
        {documentId && <button type="button" className="note-version-history-button"
          aria-label={localize('版本历史', 'Version history')} data-tooltip={localize('版本历史', 'Version history')}
          aria-expanded={visible && panel === 'history'} onClick={() => togglePanel('history')}><VersionHistoryIcon /></button>}
      </div>
    </main>
    {dragPreview && createPortal(<div className={`notes-drag-preview ${dragPreview.kind}`}
      style={{ left: dragPreview.x + 12, top: dragPreview.y + 10 }} aria-hidden="true">
      {dragPreview.kind === 'note' && <FileTextOutlined />}<span>{dragPreview.title}</span>
    </div>, document.body)}
  </section>
}
