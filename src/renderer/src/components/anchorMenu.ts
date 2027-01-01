import { trackFloatingMenu } from '../hooks/useContextMenuPosition'

// Use the browser's top layer without changing DOM ancestry or outside-click handling.
export function anchorMenu(menu: HTMLDivElement | null): (() => void) | undefined {
  const trigger = menu?.previousElementSibling
  if (!menu || !trigger) return
  const side = menu.classList.contains('sidebar-more-menu')
  const gap = 8
  Object.assign(menu.style, { position: 'fixed', inset: 'auto', margin: '0', boxSizing: 'border-box',
    maxWidth: 'calc(100vw - 16px)', overflowY: 'auto' })
  if (!menu.matches(':popover-open')) menu.showPopover()
  if (menu.classList.contains('project-options')) menu.style.maxHeight = 'min(260px, calc(100vh - 16px))'
  return trackFloatingMenu(menu, trigger, 'start', side ? 'side' : 'below', side ? gap : 6)
}
