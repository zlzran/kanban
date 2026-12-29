// Document-level hover tooltip for native titles and application hints.
// Fully self-contained — no reference to app state.
import { useEffect, useRef, useState } from 'react'

export interface HoverTooltip { text: string; left: number; top: number; anchorTop: number; rightOfSidebar: boolean }

export function useHoverTooltip(): HoverTooltip | null {
  const [hoverTooltip, setHoverTooltip] = useState<HoverTooltip | null>(null)
  const hoverTooltipTargetRef = useRef<HTMLElement | null>(null)
  const hoverTooltipTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const clearTooltip = (): void => {
      if (hoverTooltipTimerRef.current !== null) {
        window.clearTimeout(hoverTooltipTimerRef.current)
        hoverTooltipTimerRef.current = null
      }
      const target = hoverTooltipTargetRef.current
      if (target) {
        const title = target.dataset.hoverTooltipTitle
        if (title && !target.hasAttribute('title')) target.setAttribute('title', title)
        delete target.dataset.hoverTooltipTitle
      }
      hoverTooltipTargetRef.current = null
      setHoverTooltip(null)
    }
    const beginTooltip = (event: PointerEvent): void => {
      const origin = event.target instanceof Element ? event.target : null
      const explicit = origin?.closest<HTMLElement>('[data-tooltip],[title],[data-hover-tooltip-title]')
      const header = origin?.closest<HTMLElement>('.board-header')
      const boardTitle = header && origin?.closest<HTMLElement>('button.board-title')
      const drag = header && !origin?.closest('button,input,.board-mode-indicator,.board-focus-stat,.board-menu')
        ? header : null
      const target = explicit || boardTitle || drag
      if (target === hoverTooltipTargetRef.current) return
      if (hoverTooltipTargetRef.current) clearTooltip()
      if (!target) return
      const title = target.getAttribute('title')
      const text = (explicit ? target.dataset.tooltip ?? title
        : boardTitle ? header?.dataset.selectionTooltip : header?.dataset.dragTooltip)?.trim()
      if (!text) return
      if (title) {
        target.dataset.hoverTooltipTitle = title
        target.removeAttribute('title')
      }
      hoverTooltipTargetRef.current = target
      hoverTooltipTimerRef.current = window.setTimeout(() => {
        if (hoverTooltipTargetRef.current !== target) return
        if (!target.isConnected || !target.matches(':hover')) return clearTooltip()
        const rect = target.getBoundingClientRect()
        const sidebar = target.closest<HTMLElement>('.sidebar')
        if (sidebar) {
          const sidebarRect = sidebar.getBoundingClientRect()
          setHoverTooltip({
            text,
            left: sidebarRect.right + 8,
            top: rect.top + rect.height / 2,
            anchorTop: rect.top,
            rightOfSidebar: true
          })
          hoverTooltipTimerRef.current = null
          return
        }
        setHoverTooltip({ text, left: rect.left + rect.width / 2, top: rect.bottom + 7, anchorTop: rect.top, rightOfSidebar: false })
        hoverTooltipTimerRef.current = null
      }, 1200)
    }
    const endTooltip = (event: PointerEvent): void => {
      const target = hoverTooltipTargetRef.current
      if (!target || (event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) return
      clearTooltip()
    }
    window.addEventListener('blur', clearTooltip)
    document.addEventListener('keydown', clearTooltip, true)
    document.addEventListener('pointerover', beginTooltip, true)
    document.addEventListener('pointerout', endTooltip, true)
    document.addEventListener('pointerdown', clearTooltip, true)
    document.addEventListener('scroll', clearTooltip, true)
    window.addEventListener('resize', clearTooltip)
    return () => {
      window.removeEventListener('blur', clearTooltip)
      document.removeEventListener('keydown', clearTooltip, true)
      document.removeEventListener('pointerover', beginTooltip, true)
      document.removeEventListener('pointerout', endTooltip, true)
      document.removeEventListener('pointerdown', clearTooltip, true)
      document.removeEventListener('scroll', clearTooltip, true)
      window.removeEventListener('resize', clearTooltip)
      clearTooltip()
    }
  }, [])

  return hoverTooltip
}
