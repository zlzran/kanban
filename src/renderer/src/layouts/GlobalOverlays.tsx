import { useLayoutEffect, useRef } from 'react'
import type { HoverTooltip } from '../hooks/useHoverTooltip'
import { createPortal } from 'react-dom'

export interface HoverTooltipPortalProps {
  hoverTooltip: HoverTooltip | null
}

export function HoverTooltipPortal({ hoverTooltip }: HoverTooltipPortalProps): React.JSX.Element | null {
  const tooltipRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = tooltipRef.current
    if (!element || !hoverTooltip) return
    // Measure the actual localized text at the active font size before first paint.
    const { width, height } = element.getBoundingClientRect()
    const { left, top, anchorTop, rightOfSidebar } = hoverTooltip
    const x = rightOfSidebar ? left : left - width / 2
    const y = rightOfSidebar ? top - height / 2
      : top + height > window.innerHeight - 8 ? anchorTop - height - 7 : top
    element.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`
    element.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`
  }, [hoverTooltip])

  if (!hoverTooltip) return null
  const className = `global-hover-tooltip${hoverTooltip.rightOfSidebar ? ' right-of-sidebar' : ''}${hoverTooltip.text.includes('\n') ? ' multiline' : ''}`
  return createPortal(<div ref={tooltipRef} className={className} role="tooltip">{hoverTooltip.text}</div>, document.body)
}

export interface HistoryNoticeProps {
  notice: string | null
  important?: boolean
}

export function HistoryNotice({ notice, important = false }: HistoryNoticeProps): React.JSX.Element | null {
  if (!notice) return null
  return <div className={important ? 'history-notice important' : 'history-notice'} role={important ? 'alert' : 'status'}>{notice}</div>
}

export default HoverTooltipPortal
