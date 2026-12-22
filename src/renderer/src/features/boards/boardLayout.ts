import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'
import type { BoardState } from '../../../../shared/types'

export interface BoardLayoutOptions {
  displaySettings: BoardState['displaySettings']
  fixedBoardWidthPixels: number | null
  fixedBoardColumns: number | null
  tunedBoardWidthPixels?: number | null
  tunedBoardGapPixels?: number | null
}

export interface BoardHeightLimitOptions {
  availableHeight: number
  heightMode: BoardState['displaySettings']['boardHeight']
  persistedHeight?: number | null
  virtual: boolean
}

/**
 * Virtual status/tag kanbans live in a horizontally scrolling viewport whose
 * vertical overflow is intentionally clipped. They must therefore fit the
 * viewport and let their own card list scroll; applying a persisted ordinary
 * kanban height can strand the pagination sentinel below the reachable area.
 */
export function resolveBoardHeightLimit({
  availableHeight,
  heightMode,
  persistedHeight,
  virtual
}: BoardHeightLimitOptions): number {
  const safeAvailableHeight = Math.max(0, Math.floor(availableHeight))
  if (virtual) return safeAvailableHeight
  const multiplier = heightMode === 'small' ? 1 / 3
    : heightMode === 'medium' ? 1 / 2
      : heightMode === 'extra-large' ? 3 : 1
  return persistedHeight ?? Math.floor(safeAvailableHeight * multiplier)
}

/** Shared layout variables for every surface that renders ordinary kanbans. */
export function boardLayoutStyle({
  displaySettings,
  fixedBoardWidthPixels,
  fixedBoardColumns,
  tunedBoardWidthPixels,
  tunedBoardGapPixels
}: BoardLayoutOptions): CSSProperties {
  const boardGap = tunedBoardGapPixels ?? 10
  const effectiveBoardWidth = tunedBoardWidthPixels ?? fixedBoardWidthPixels ?? 276
  const boardWidth = tunedBoardWidthPixels !== null && tunedBoardWidthPixels !== undefined
    ? `${tunedBoardWidthPixels}px`
    : displaySettings.boardWidth === 'auto' && fixedBoardColumns
      ? `calc((100% - ${(fixedBoardColumns - 1) * boardGap}px) / ${fixedBoardColumns})`
      : `${fixedBoardWidthPixels ?? 276}px`
  const boardRowWidth = displaySettings.boardWidth === 'auto' || displaySettings.boardColumns === 'auto'
    ? '100%'
    : `${displaySettings.boardColumns * effectiveBoardWidth + (displaySettings.boardColumns - 1) * boardGap}px`

  return {
    '--board-width': boardWidth,
    '--board-row-width': boardRowWidth,
    '--board-gap': `${boardGap}px`
  } as CSSProperties
}

/** Tracks the same available height used by every ordinary kanban column. */
export function useBoardViewportHeight(viewportRef: RefObject<HTMLDivElement | null>): number {
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const update = (): void => setHeight(viewport.clientHeight)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [viewportRef])
  return height
}
