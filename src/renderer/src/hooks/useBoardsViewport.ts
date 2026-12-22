// Observe the horizontal boards viewport and publish whether there's more
// content hidden to the right (or below, for the wrap fallback) so the UI can
// show scroll affordance arrows. Also handles the `locatedSearchResult` scroll
// re-centre animation triggered after a search hit is chosen.
import { useEffect } from 'react'
import type { SearchResultType } from '../../../shared/types'

type AppView = 'boards' | 'inbox' | 'now' | 'flagged' | 'overdue' | 'habits' | 'tags' | 'statistics' | 'settings'

export interface UseBoardsViewportParams {
  boardsViewportRef: React.MutableRefObject<HTMLDivElement | null>
  view: AppView
  activeProjectId: string | null
  boardColumns: number | 'auto' | undefined
  boardWidth: 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide' | undefined
  visibleBoardLayoutKey: string
  locatedSearchResult: { type: SearchResultType; id: string; returnable?: boolean } | null
  setLocatedSearchResult: React.Dispatch<React.SetStateAction<{ type: SearchResultType; id: string; returnable?: boolean } | null>>
  setHasMoreBoardsRight: React.Dispatch<React.SetStateAction<boolean>>
  setHasMoreBoardsBelow: React.Dispatch<React.SetStateAction<boolean>>
  onLocatedCardVisible?: (cardId: string) => void
}

export function useBoardsViewport(params: UseBoardsViewportParams): void {
  const {
    boardsViewportRef, view, activeProjectId, boardColumns, boardWidth,
    visibleBoardLayoutKey, locatedSearchResult,
    setLocatedSearchResult, setHasMoreBoardsRight, setHasMoreBoardsBelow, onLocatedCardVisible
  } = params

  // Search result locate: scroll the matching card/board/project into view.
  useEffect(() => {
    if (!locatedSearchResult) return
    let attempts = 0
    let timer = 0
    const locate = (): void => {
      const element = document.querySelector<HTMLElement>(
        `[data-search-key="${locatedSearchResult.type}:${locatedSearchResult.id}"]`
      )
      if (!element && attempts < 60) {
        attempts += 1
        timer = window.setTimeout(locate, 70)
        return
      }
      // Location reveal is user-controlled. A query-backed card can take a
      // moment to enter the DOM; timing out must never send the user back.
      if (!element) return
      if (locatedSearchResult.type === 'card') onLocatedCardVisible?.(locatedSearchResult.id)
      element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' })
      element.classList.add('search-located-target')
      timer = window.setTimeout(() => {
        element.classList.remove('search-located-target')
      }, 2200)
    }
    timer = window.setTimeout(locate, 40)
    return () => window.clearTimeout(timer)
  }, [activeProjectId, locatedSearchResult, onLocatedCardVisible, setLocatedSearchResult, view])

  // Reset only for navigation/layout preferences, not mutations that hide a
  // now-empty kanban. Overflow observation must never move the viewport.
  useEffect(() => {
    if (view === 'boards') boardsViewportRef.current?.scrollTo({ left: 0, top: 0 })
  }, [activeProjectId, boardColumns, boardWidth, boardsViewportRef, view])

  // Publish horizontal/vertical overflow so scroll arrows render.
  useEffect(() => {
    if (view !== 'boards') {
      setHasMoreBoardsRight(false)
      setHasMoreBoardsBelow(false)
      return
    }
    const viewport = boardsViewportRef.current
    const row = viewport?.querySelector<HTMLElement>('.boards-row')
    if (!viewport || !row) return
    const updateOverflow = (): void => {
      const viewportRect = viewport.getBoundingClientRect()
      const contentItems = Array.from(row.children).filter(
        (element): element is HTMLElement =>
          element instanceof HTMLElement &&
          (element.classList.contains('board-column') || element.classList.contains('add-board'))
      )
      // The trailing add action can occupy an entire column without hiding a kanban.
      const remainingWidth = viewport.scrollWidth - viewport.clientWidth - viewport.scrollLeft
      setHasMoreBoardsRight(remainingWidth > 2 && contentItems.some((element) =>
        element.classList.contains('board-column') && element.getBoundingClientRect().right > viewportRect.right + 2
      ))
      setHasMoreBoardsBelow(contentItems.some((element) => element.getBoundingClientRect().bottom > viewportRect.bottom + 2))
    }
    const frame = window.requestAnimationFrame(updateOverflow)
    const observer = new ResizeObserver(updateOverflow)
    observer.observe(viewport)
    observer.observe(row)
    Array.from(row.children).forEach((child) => observer.observe(child))
    viewport.addEventListener('scroll', updateOverflow, { passive: true })
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      viewport.removeEventListener('scroll', updateOverflow)
    }
  }, [
    activeProjectId,
    boardColumns,
    boardWidth,
    boardsViewportRef,
    setHasMoreBoardsBelow,
    setHasMoreBoardsRight,
    view,
    visibleBoardLayoutKey
  ])
}
