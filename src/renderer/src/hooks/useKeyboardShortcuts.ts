// Global app keyboard shortcuts — only Cmd/Ctrl-based chords, never fires while
// the user is typing in a text field (input/textarea/contenteditable). Fires the
// matching view/UI-state setter for each configured accelerator; falls back to
// indexed shortcuts (numbered tabs) when the view is `boards` or `overdue`.
import { useEffect } from 'react'
import type { BoardState, ShortcutSettings } from '../../../shared/types'
import { indexedShortcutMatches, shortcutMatches } from '../utils/shortcuts'
import type { Project } from '../../../shared/types'
import { STATUS_VIEW_ID } from '../../../shared/constants'

type AppView = 'boards' | 'inbox' | 'flagged' | 'overdue' | 'tags' | 'statistics' | 'settings'
type ScheduleTab = 'calendar' | 'schedule' | 'overdue'

export interface UseKeyboardShortcutsParams {
  shortcuts: ShortcutSettings
  view: AppView
  activeProjects: Project[]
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
  onMoveCardSelection: (direction: 'up' | 'down' | 'left' | 'right') => boolean
}

export function useKeyboardShortcuts(params: UseKeyboardShortcutsParams): void {
  const {
    shortcuts, view, activeProjects, activeProjectId, setSearchOpen, setView, setScheduleTab,
    setActiveProjectId, setState, undo, redo, onNewSiblingCard, onNewChildCard, onMoveCardSelection
  } = params

  useEffect(() => {
    const handleAppShortcut = (event: KeyboardEvent): void => {
      const target = event.target
      const editingText =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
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
      if (!editingText && shortcutMatches(event, shortcuts.boards)) {
        event.preventDefault()
        setView('boards')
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
      if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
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
          const projectViews = current.tagViewSettings[activeProjectId] || { activeViewId: null, views: [], statusViewBoardOrder: [], statusViewBoardHeights: {}, statusViewWaitingMergeRepeats: true }
          const orderedViewIds: Array<string | null> = [null, STATUS_VIEW_ID, ...projectViews.views.filter((item) => item.pinned).map((item) => item.id)]
          const activeViewId = orderedViewIds[viewIndex - 1]
          if (activeViewId === undefined) return current
          const next = { ...current, tagViewSettings: { ...current.tagViewSettings, [activeProjectId]: { ...projectViews, activeViewId } } }
          void window.api.saveBoards(next).catch((error) => console.error('保存快捷键切换视图失败', error))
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
        void window.api.saveBoards(next).catch((error) => console.error('保存快捷键切换项目失败', error))
        return next
      })
    }
    window.addEventListener('keydown', handleAppShortcut)
    return () => window.removeEventListener('keydown', handleAppShortcut)
  }, [activeProjectId, activeProjects, onMoveCardSelection, onNewChildCard, onNewSiblingCard, redo, setActiveProjectId, setScheduleTab, setSearchOpen, setState, setView, shortcuts, undo, view])
}
