// Navigation and search location inside the project viewport.
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { SearchResultType } from '../../../shared/types'

type AppView = 'boards' | 'inbox' | 'now' | 'flagged' | 'overdue' | 'habits' | 'tags' | 'statistics' | 'settings'

export interface UseBoardsViewportParams {
  boardsViewportRef: React.MutableRefObject<HTMLDivElement | null>
  view: AppView
  activeProjectId: string | null
  viewportKey: string | null
  boardColumns: number | 'auto' | undefined
  boardWidth: 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide' | undefined
  locatedSearchResult: { type: SearchResultType; id: string; returnable?: boolean } | null
  setLocatedSearchResult: React.Dispatch<React.SetStateAction<{ type: SearchResultType; id: string; returnable?: boolean } | null>>
  onLocatedCardVisible?: (cardId: string) => void
}

export function useBoardsViewport(params: UseBoardsViewportParams): void {
  const {
    boardsViewportRef, view, activeProjectId, viewportKey, boardColumns, boardWidth,
    locatedSearchResult,
    setLocatedSearchResult, onLocatedCardVisible
  } = params

  // Search result locate: scroll the matching card/board/project into view.
  useEffect(() => {
    if (!locatedSearchResult) return
    let attempts = 0
    let timer = 0
    let cleanup: (() => void) | undefined
    const locate = (): void => {
      // Today stays mounted in the background, sometimes with the same card.
      const root = view === 'boards' && locatedSearchResult.type === 'card' ? boardsViewportRef.current : document
      const element = root?.querySelector<HTMLElement>(
        `[data-search-key="${locatedSearchResult.type}:${CSS.escape(locatedSearchResult.id)}"]`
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
      const projectCard = view === 'boards' && locatedSearchResult.type === 'card'
      const center = () => element.scrollIntoView({ behavior: projectCard ? 'instant' : 'smooth', block: 'center', inline: 'center' })
      center()
      element.classList.add('search-located-target')
      // Pages arriving above the target can push it outside a nested card
      // scroller. Follow it only during the reveal and yield to user input.
      const input = new AbortController()
      const observer = projectCard ? new IntersectionObserver(([entry]) => {
        if (!input.signal.aborted && element.isConnected && !entry.isIntersecting) center()
      }) : null
      const stop = () => {
        observer?.disconnect()
        input.abort()
      }
      if (observer) {
        observer.observe(element)
        for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart']) {
          window.addEventListener(event, stop, { capture: true, passive: true, signal: input.signal })
        }
      }
      cleanup = () => {
        stop()
        element.classList.remove('search-located-target')
      }
      timer = window.setTimeout(() => {
        cleanup?.()
      }, 2200)
    }
    timer = window.setTimeout(locate, 40)
    return () => { window.clearTimeout(timer); cleanup?.() }
  }, [activeProjectId, boardsViewportRef, locatedSearchResult, onLocatedCardVisible, setLocatedSearchResult, view])

  // Use the rendered project, since the previous kanbans can remain visible while switching.
  const positions = useRef(new Map<string, { left: number; top: number }>())
  useLayoutEffect(() => { positions.current.clear() }, [boardColumns, boardWidth])
  useLayoutEffect(() => {
    const viewport = boardsViewportRef.current
    if (view !== 'boards' || !viewport || !viewportKey) return
    viewport.scrollTo(positions.current.get(viewportKey) ?? { left: 0, top: 0 })
    const remember = (): void => {
      positions.current.set(viewportKey, { left: viewport.scrollLeft, top: viewport.scrollTop })
    }
    viewport.addEventListener('scroll', remember, { passive: true })
    return () => viewport.removeEventListener('scroll', remember)
  }, [viewportKey, boardColumns, boardWidth, boardsViewportRef, view])
}
