import type { HoverTooltip } from '../hooks/useHoverTooltip'
import { createPortal } from 'react-dom'

export interface HoverTooltipPortalProps {
  hoverTooltip: HoverTooltip | null
}

export function HoverTooltipPortal({ hoverTooltip }: HoverTooltipPortalProps): React.JSX.Element | null {
  if (!hoverTooltip) return null
  const className = `global-hover-tooltip${hoverTooltip.above ? ' above' : ''}${hoverTooltip.rightOfSidebar ? ' right-of-sidebar' : ''}${hoverTooltip.text.includes('\n') ? ' multiline' : ''}`
  return createPortal(<div className={className}
    style={{ left: hoverTooltip.left, top: hoverTooltip.top }} role="tooltip">{hoverTooltip.text}</div>, document.body)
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
