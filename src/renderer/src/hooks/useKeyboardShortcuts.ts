import { hasPendingAppDialog } from '../components/feedback/AppDialogPopover'
import { primaryModifier } from '../utils/desktopShortcuts'
// Global app keyboard shortcuts — only Cmd/Ctrl-based chords, never fires while
// the user is typing in a text field (input/textarea/contenteditable). Fires the
// matching view/UI-state setter for each configured accelerator; falls back to
// indexed shortcuts (numbered tabs) when the view is `boards` or `overdue`.
import { useEffect } from 'react'
import type { BoardState, ShortcutSettings } from '../../../shared/types'
import { indexedShortcutMatches, shortcutMatches } from '../utils/shortcuts'
import type { Project } from '../../../shared/types'
import { NOTES_VIEW_ID, STATUS_VIEW_ID } from '../../../shared/constants'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'

type AppView = 'boards' | 'inbox' | 'now' | 'flagged' | 'overdue' | 'habits' | 'tags' | 'statistics' | 'settings'
type ScheduleTab = 'calendar' | 'schedule' | 'overdue'

export interface UseKeyboardShortcutsParams {
  shortcuts: ShortcutSettings
  view: AppView
  activeProjects: Project[]
  projectHasNotes: boolean
  activeProjectId: string | null
  setSearchOpen: (value: boolean) => void
  setView: React.Dispatch<React.SetStateAction<AppView>>
  setScheduleTab: React.Dispatch<React.SetStateAction<ScheduleTab>>
  setActiveProjectId: React.Dispatch<React.SetStateAction<string | null>>
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>
  undo: () => void
  redo: () => void
  onNewSiblingCard: () => void
  onNewChildCard: () => void
  onEditCardContent: () => void
  onDeleteSelectedCard: () => boolean
  onNavigatePage: (direction: -1 | 1) => void
  onMoveCardSelection: (direction: 'up' | 'down' | 'left' | 'right') => boolean
}

export function useKeyboardShortcuts(params: UseKeyboardShortcutsParams): void {
  const {
    shortcuts, view, projectHasNotes, activeProjects, activeProjectId, setSearchOpen, setView, setScheduleTab,
    setActiveProjectId, setState, undo, redo, onNewSiblingCard, onNewChildCard, onEditCardContent,
    onDeleteSelectedCard, onNavigatePage, onMoveCardSelection
  } = params

  useEffect(() => {
    const handleAppShortcut = (event: KeyboardEvent): void => {
      const editingText = event.composedPath().some((node) => node instanceof HTMLInputElement
        || node instanceof HTMLTextAreaElement
        || (node instanceof HTMLElement && (node.isContentEditable || node.classList.contains('note-block-editor'))))
      if (!editingText && shortcutMatches(event, shortcuts.undo)) {
        event.preventDefault()
        undo()
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.redo)) {
        event.preventDefault()
        redo()
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.search)) {
        event.preventDefault()
        setSearchOpen(true)
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.newSiblingCard)) {
        event.preventDefault()
        onNewSiblingCard()
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.newChildCard)) {
        event.preventDefault()
        onNewChildCard()
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.editCardContent)) {
        event.preventDefault()
        onEditCardContent()
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.boards)) {
        event.preventDefault()
        setView('boards')
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.inboxView)) {
        event.preventDefault()
        setView('inbox')
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.important)) {
        event.preventDefault()
        setView('flagged')
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.habits)) {
        event.preventDefault()
        setView('habits')
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.tags)) {
        event.preventDefault()
        setView('tags')
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.settings)) {
        event.preventDefault()
        setView('settings')
        return
      }
      if (!editingText && shortcutMatches(event, shortcuts.plan)) {
        event.preventDefault()
        setView('overdue')
        return
      }
      if (editingText) return
      if (primaryModifier(event) && !event.altKey && !event.shiftKey &&
        (event.code === 'BracketLeft' || event.code === 'BracketRight' || event.key === '[' || event.key === ']')) {
        if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open], .modal-backdrop, [aria-modal="true"]')) return
        event.preventDefault()
        if (!event.repeat) onNavigatePage(event.code === 'BracketLeft' || event.key === '[' ? -1 : 1)
        return
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        if (event.key === 'Backspace') {
          // A prompt may already be queued before React mounts its dialog.
          if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
            || hasPendingAppDialog() || document.querySelector('dialog[open], .modal-backdrop, [aria-modal="true"], [popover]:popover-open:not([role="tooltip"])')
            || event.composedPath().some(node => node instanceof Element && node.matches(
              'select, [role="textbox"], [role="dialog"], [role="alertdialog"], [role="menu"], .note-editor-host'
            ))) return
          if (onDeleteSelectedCard()) event.preventDefault()
          return
        }
        const direction = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' } as const)[event.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight']
        if (direction && onMoveCardSelection(direction)) {
          event.preventDefault()
          return
        }
      }
      if (view === 'overdue') {
        const index = indexedShortcutMatches(event, shortcuts.planTabs, 3)
        if (!index) return
        const tab = (['calendar', 'schedule', 'overdue'] as const)[index - 1]
        if (!tab) return
        event.preventDefault()
        setScheduleTab(tab)
        return
      }
      if (view !== 'boards') return
      const viewIndex = indexedShortcutMatches(event, shortcuts.projectViews, 9)
      if (viewIndex && activeProjectId) {
        event.preventDefault()
        setState((current) => {
          if (!current) return current
          const projectViews = current.tagViewSettings[activeProjectId] || { activeViewId: null, projectInboxVisible: true, taskViewPinned: true, statusViewPinned: false, notesViewPinned: false, notesShowArchived: false, notesHideEmptyContainers: false, views: [], statusViewBoardOrder: [], statusViewBoardHeights: {}, statusViewWaitingMergeRepeats: true }
          const orderedViewIds: Array<string | null> = [
            ...(projectViews.taskViewPinned ? [null] : []),
            ...(projectViews.statusViewPinned ? [STATUS_VIEW_ID] : []),
            ...(projectViews.notesViewPinned || projectHasNotes ? [NOTES_VIEW_ID] : []),
            ...projectViews.views.filter((item) => item.pinned).map((item) => item.id)
          ]
          const activeViewId = orderedViewIds[viewIndex - 1]
          if (activeViewId === undefined) return current
          const next = { ...current, tagViewSettings: { ...current.tagViewSettings, [activeProjectId]: { ...projectViews, activeViewId } } }
          void workspaceRepository.patchViewSettings({ [activeProjectId]: next.tagViewSettings[activeProjectId] }).catch((error) => console.error('保存快捷键切换视图失败', error))
          return next
        })
        return
      }
      const index = indexedShortcutMatches(event, shortcuts.projectTabs, 9)
      if (!index) return
      const project = activeProjects[index - 1]
      if (!project) return
      event.preventDefault()
      setActiveProjectId(project.id)
      setState((current) => {
        if (!current) return current
        const next = { ...current, lastProjectId: project.id }
        void workspaceRepository.saveNavigation(project.id, current.lastView).catch((error) => console.error('保存快捷键切换项目失败', error))
        return next
      })
    }
    window.addEventListener('keydown', handleAppShortcut)
    return () => window.removeEventListener('keydown', handleAppShortcut)
  }, [activeProjectId, activeProjects, projectHasNotes, onDeleteSelectedCard, onEditCardContent, onNavigatePage, onMoveCardSelection, onNewChildCard, onNewSiblingCard, redo, setActiveProjectId, setScheduleTab, setSearchOpen, setState, setView, shortcuts, undo, view])
}
