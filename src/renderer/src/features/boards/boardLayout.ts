import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'
import type { BoardState } from '../../../../shared/types'

export interface BoardLayoutOptions {
  displaySettings: BoardState['displaySettings']
  fixedBoardWidthPixels: number | null
  fixedBoardColumns: number | null
  tunedBoardWidthPixels?: number | null
  tunedBoardGapPixels?: number | null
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
