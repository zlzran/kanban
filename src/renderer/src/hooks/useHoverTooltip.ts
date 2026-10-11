// Document-level hover tooltip using the native [title] attribute as source.
// Fully self-contained — no reference to app state.
import { useEffect, useRef, useState } from 'react'

export interface HoverTooltip { text: string; left: number; top: number; above: boolean; rightOfSidebar: boolean }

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
      // A nested data-tooltip owns the hovered area. Do not also resolve an
      // ancestor title (for example, a board header behind one of its icons).
      if (origin?.closest<HTMLElement>('[data-tooltip]')) {
        clearTooltip()
        return
      }
      const target = origin?.closest<HTMLElement>('[title]') ?? null
      if (!target || target === hoverTooltipTargetRef.current) return
      clearTooltip()
      const text = target.getAttribute('title')?.trim()
      if (!text) return
      target.dataset.hoverTooltipTitle = text
      target.removeAttribute('title')
      hoverTooltipTargetRef.current = target
      hoverTooltipTimerRef.current = window.setTimeout(() => {
        if (hoverTooltipTargetRef.current !== target || !target.isConnected || !target.matches(':hover')) return
        const rect = target.getBoundingClientRect()
        const sidebar = target.closest<HTMLElement>('.sidebar')
        if (sidebar) {
          const sidebarRect = sidebar.getBoundingClientRect()
          setHoverTooltip({
            text,
            left: sidebarRect.right + 8,
            top: rect.top + rect.height / 2,
            above: false,
            rightOfSidebar: true
          })
          hoverTooltipTimerRef.current = null
          return
        }
        const estimatedWidth = Math.min(280, Math.max(54, text.length * 12 + 16))
        const left = Math.max(estimatedWidth / 2 + 8, Math.min(window.innerWidth - estimatedWidth / 2 - 8, rect.left + rect.width / 2))
        const above = rect.bottom + 38 > window.innerHeight
        setHoverTooltip({ text, left, top: above ? rect.top - 7 : rect.bottom + 7, above, rightOfSidebar: false })
        hoverTooltipTimerRef.current = null
      }, 1200)
    }
    const endTooltip = (event: PointerEvent): void => {
      const target = hoverTooltipTargetRef.current
      if (!target || (event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) return
      clearTooltip()
    }
    document.addEventListener('pointerover', beginTooltip, true)
    document.addEventListener('pointerout', endTooltip, true)
    document.addEventListener('pointerdown', clearTooltip, true)
    document.addEventListener('scroll', clearTooltip, true)
    window.addEventListener('resize', clearTooltip)
    return () => {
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
