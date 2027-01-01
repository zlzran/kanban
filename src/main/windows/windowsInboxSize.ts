import { screen, type BrowserWindow } from 'electron'

export const inboxSize = { width: 460, height: 340 }

export function configureWindowsInbox(window: BrowserWindow): void {
  if (process.platform !== 'win32') return
  // The native fixed frame and the default Electron menu change the initial
  // client area. Size the content after frame creation, in logical pixels.
  window.removeMenu()
  let pending: ReturnType<typeof setTimeout> | undefined
  let lastDisplay: number | undefined
  function fit(): void {
    if (window.isDestroyed() || window.isMinimized()) return
    const [width, height] = window.getContentSize()
    if (Math.abs(width - inboxSize.width) > 2 || Math.abs(height - inboxSize.height) > 2) {
      window.setContentSize(inboxSize.width, inboxSize.height)
    }
    const bounds = window.getBounds()
    const display = screen.getDisplayMatching(bounds)
    lastDisplay = display.id
    const area = display.workArea
    const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width))
    const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height))
    if (x !== bounds.x || y !== bounds.y) window.setPosition(x, y)
  }
  function schedule(): void {
    clearTimeout(pending)
    pending = setTimeout(fit, 120)
  }
  window.once('ready-to-show', fit)
  window.on('show', schedule)
  window.on('moved', () => {
    if (screen.getDisplayMatching(window.getBounds()).id !== lastDisplay) schedule()
  })
  screen.on('display-metrics-changed', schedule)
  screen.on('display-removed', schedule)
  window.once('closed', () => {
    clearTimeout(pending)
    screen.off('display-metrics-changed', schedule)
    screen.off('display-removed', schedule)
  })
}
