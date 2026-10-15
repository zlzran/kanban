export interface BottomAlignedMenuAnchor {
  left: number
  bottom: number
  width: number
}

export function positionMenuBelow(
  anchor: BottomAlignedMenuAnchor,
  viewportWidth: number,
  desiredWidth: number,
  viewportMargin = 8
): { left: number; top: number; width: number } {
  const width = Math.min(desiredWidth, Math.max(0, viewportWidth - viewportMargin * 2))
  return {
    left: Math.min(Math.max(viewportMargin, anchor.left), Math.max(viewportMargin, viewportWidth - width - viewportMargin)),
    top: anchor.bottom,
    width: Math.max(anchor.width, width)
  }
}
