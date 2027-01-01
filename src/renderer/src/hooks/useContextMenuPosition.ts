import { useLayoutEffect, useRef, type RefObject } from 'react'

type Anchor = DOMRect | HTMLElement | RefObject<HTMLElement | null>
type Alignment = 'start' | 'end' | 'center'
type Direction = 'below' | 'above' | 'side' | 'pointer'
const margin = 8

function clamp(value: number, size: number, extent: number): number {
  return Math.max(margin, Math.min(extent - margin - size, value))
}

export function trackFloatingMenu(menu: HTMLElement, anchor: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'> | Element | null,
  align: Alignment = 'start', direction: Direction = 'below', gap = 6, onDetached?: () => void): () => void {
  const { maxHeight, maxWidth, overflowX, overflowY, overscrollBehavior } = menu.style
  const restoreLimits = () => Object.assign(menu.style, { maxHeight, maxWidth, overflowX, overflowY, overscrollBehavior })
  const place = () => {
    if (anchor instanceof Element && !anchor.isConnected) { onDetached?.(); return }
    const vw = window.innerWidth
    const vh = window.innerHeight
    let { width, height } = menu.getBoundingClientRect()
    if (width > vw - 2 * margin || height > vh - 2 * margin) {
      if (width > vw - 2 * margin) menu.style.maxWidth = 'calc(100vw - 16px)'
      if (height > vh - 2 * margin) menu.style.maxHeight = 'calc(100vh - 16px)'
      menu.style.overflow = 'auto'
      menu.style.overscrollBehavior = 'contain'
      const measured = menu.getBoundingClientRect()
      width = measured.width
      height = measured.height
    }
    if (!anchor) {
      menu.style.left = clamp((vw - width) / 2, width, vw) + 'px'
      menu.style.top = clamp((vh - height) / 2, height, vh) + 'px'
      return
    }
    const rect = anchor instanceof Element ? anchor.getBoundingClientRect() : anchor
    const after = rect.right + gap
    const before = rect.left - gap - width
    const start = rect.left
    const end = rect.right - width
    let x = align === 'center' ? (start + end) / 2 : align === 'end' ? end : start
    if (direction === 'side' || direction === 'pointer') {
      x = after + width <= vw - margin || (before < margin && vw - rect.right >= rect.left) ? after : before
    } else if (x + width > vw - margin && end >= margin) x = end
    else if (x < margin && start + width <= vw - margin) x = start
    const above = rect.top - gap - margin
    const below = vh - rect.bottom - gap - margin
    const up = direction === 'above' ? height <= above || above > below : height > below && above > below
    // Keep the trigger accessible when neither side fits the full dropdown.
    const available = Math.floor(Math.max(above, below))
    if ((direction === 'above' || direction === 'below') && available >= 100 && height > available) {
      menu.style.maxHeight = available + 'px'
      menu.style.overflowY = 'auto'
      menu.style.overscrollBehavior = 'contain'
      height = menu.getBoundingClientRect().height
    }
    const y = direction === 'side' ? rect.bottom - height : up ? rect.top - gap - height : rect.bottom + gap
    menu.style.left = clamp(x, width, vw) + 'px'
    menu.style.top = clamp(y, height, vh) + 'px'
  }
  const resize = () => {
    restoreLimits()
    place()
  }
  const scroll = (event: Event) => {
    if (event.target instanceof Node && !menu.contains(event.target)) place()
  }
  place()
  const observer = new ResizeObserver(place)
  observer.observe(menu, { box: 'border-box' })
  if (anchor instanceof Element) {
    observer.observe(anchor)
    window.addEventListener('scroll', scroll, true)
  }
  window.addEventListener('resize', resize)
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', resize)
    window.removeEventListener('scroll', scroll, true)
    restoreLimits()
  }
}

export function useFloatingMenu<T extends HTMLElement>(anchor: Anchor | null | undefined,
  align: Alignment = 'start', direction: Direction = 'below', gap = 6) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const menu = ref.current
    const target = anchor && 'current' in anchor ? anchor.current : anchor
    if (!menu || !target) return
    if (menu.hasAttribute('popover') && !menu.matches(':popover-open')) menu.showPopover()
    return trackFloatingMenu(menu, target, align, direction, gap)
  }, [anchor, align, direction, gap])
  return ref
}

export function useContextMenuPosition<T extends HTMLElement>(anchor?: DOMRect | null) {
  return useFloatingMenu<T>(anchor, 'start', 'pointer', 4)
}
