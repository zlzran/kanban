import { remindersMuted } from './reminderMute'
import { finishFocus } from '../../shared/utils/focusSessions'
import { focusDisplayMs, toggleFocusClock } from '../../shared/utils/focusClock'
// macOS Dock menu + status-bar (Tray) focus-timer integration. All platform
// guards live inside — callers can invoke on every OS safely.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, Menu, nativeImage, Notification, Tray } from 'electron'
import { focusDisplaySettings, mainWindow, statusBarFocus, statusBarTray, setStatusBarFocus, setStatusBarTray, type DockFocusState, type StatusBarFocus } from './appState'
import { mainLocalize } from './localize'

export function createStatusBarIcon(appIconPath: string): Electron.NativeImage {
  const packagedIconPath = join(process.resourcesPath, 'icon.icns')
  const iconPath = existsSync(appIconPath) ? appIconPath : packagedIconPath
  if (existsSync(iconPath)) {
    const appIcon = nativeImage.createFromPath(iconPath)
    if (!appIcon.isEmpty()) return appIcon.resize({ width: 18, height: 18 })
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><g fill="none" stroke="#000" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 7.2c-1 1.1-1.5 2.5-1.3 4 .3 2.7 2.7 4.7 6.1 4.7s5.8-2 6.1-4.7c.2-1.5-.3-2.9-1.3-4"/><path d="m9 7.3-2.4 1.2.7-2.4-2.4-.7 2.5-.7-1.2-2 2.5 1L9.4 1l.8 2.7 2.5-1-1.3 2 2.6.7-2.5.7.7 2.4L9 7.3Z"/></g></svg>`
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`).resize({ width: 18, height: 18 })
  icon.setTemplateImage(true)
  return icon
}

export function showFocusCompletionNotification(showWindow: () => void): void {
  if (remindersMuted() || !Notification.isSupported()) return
  const notification = new Notification({
    title: mainLocalize('推进完成', 'Focus completed'),
    body: mainLocalize('本次推进已经完成并记录。', 'This focus session has been completed and recorded.'),
    silent: false
  })
  notification.on('click', showWindow)
  notification.show()
}

function formatStatusBarDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

let requestedDockLabel: string | null = null
let dockIconRenderer: BrowserWindow | null = null
let dockIconRendererReady: Promise<BrowserWindow> | null = null
let dockRenderQueue = Promise.resolve()

const dockIconRendererHtml = `<!doctype html><html><body><canvas id="icon" width="512" height="512"></canvas><script>
window.renderDockIcon = (label) => {
  const canvas = document.getElementById('icon'); const context = canvas.getContext('2d'); context.clearRect(0, 0, 512, 512)
  const gradient = context.createLinearGradient(58, 38, 455, 474); gradient.addColorStop(0, '#59d4c4'); gradient.addColorStop(.55, '#35bead'); gradient.addColorStop(1, '#1e9f91')
  context.fillStyle = gradient; context.beginPath(); context.roundRect(10, 10, 492, 492, 126); context.fill()
  context.fillStyle = '#fbfbf9'; context.textAlign = 'center'; context.textBaseline = 'alphabetic'
  const paused = label.startsWith('Ⅱ'); const parts = label.replace(/^Ⅱ/, '').split(':'); const minutes = parts[0] || '00'; const seconds = parts[1] || '00'
  context.font = '800 226px -apple-system, BlinkMacSystemFont, sans-serif'; const minuteWidth = context.measureText(minutes).width
  if (minuteWidth > 454) context.font = '800 ' + Math.floor(226 * 454 / minuteWidth) + 'px -apple-system, BlinkMacSystemFont, sans-serif'
  context.fillText(minutes, 256, 270); context.globalAlpha = .92; context.font = '750 150px -apple-system, BlinkMacSystemFont, sans-serif'; context.fillText(seconds, 256, 438)
  if (paused) {
    const path = new Path2D('M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448 448-200.6 448-448S759.4 64 512 64zm144.1 454.9L437.7 677.8a8.02 8.02 0 01-12.7-6.5V353.7a8 8 0 0112.7-6.5L656.1 506a7.9 7.9 0 010 12.9z'); const size = 336; const scale = size / 896
    context.save(); context.globalAlpha = 1; context.fillStyle = 'rgba(10,82,73,.86)'; context.beginPath(); context.arc(256, 256, size / 2, 0, Math.PI * 2); context.fill()
    context.fillStyle = 'rgba(255,255,255,.97)'; context.translate((512 - size) / 2 - 64 * scale, (512 - size) / 2 - 64 * scale); context.scale(scale, scale); context.fill(path); context.restore()
  }
  return canvas.toDataURL('image/png')
}
</script></body></html>`

async function getDockIconRenderer(): Promise<BrowserWindow> {
  if (dockIconRenderer && !dockIconRenderer.isDestroyed()) return dockIconRenderer
  if (dockIconRendererReady) return dockIconRendererReady
  dockIconRendererReady = (async () => {
    const renderer = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    await renderer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(dockIconRendererHtml)}`)
    dockIconRenderer = renderer
    renderer.on('closed', () => { if (dockIconRenderer === renderer) dockIconRenderer = null })
    return renderer
  })().finally(() => { dockIconRendererReady = null })
  return dockIconRendererReady
}

function updateDockIcon(appIconPath: string, label: string): void {
  if (process.platform !== 'darwin' || !app.dock || label === requestedDockLabel) return
  requestedDockLabel = label
  app.dock.setBadge('')
  const packagedIconPath = join(process.resourcesPath, 'icon.icns')
  const baseIconPath = existsSync(appIconPath) ? appIconPath : packagedIconPath
  if (!label) {
    const icon = nativeImage.createFromPath(baseIconPath)
    if (!icon.isEmpty()) app.dock.setIcon(icon)
    dockIconRenderer?.destroy()
    dockIconRenderer = null
    return
  }
  dockRenderQueue = dockRenderQueue.then(async () => {
    if (requestedDockLabel !== label) return
    try {
      const renderer = await getDockIconRenderer()
      const dataUrl = await renderer.webContents.executeJavaScript(`window.renderDockIcon(${JSON.stringify(label)})`, true) as string
      if (requestedDockLabel !== label) return
      const icon = nativeImage.createFromDataURL(dataUrl)
      if (!icon.isEmpty()) app.dock?.setIcon(icon)
    } catch (error) {
      console.error('更新 Dock 推进计时失败', error)
    }
  })
}

export function updateFocusSurfaces(
  statusBarIcon: Electron.NativeImage,
  appIconPath: string,
  performAction: (action: 'pause' | 'resume') => void,
  showWindow: () => void,
  onComplete: (focus: StatusBarFocus) => void
): void {
  if (!statusBarFocus || statusBarFocus.untimed) {
    if (process.platform === 'darwin') {
      statusBarTray?.destroy()
      setStatusBarTray(null)
    }
    updateDockIcon(appIconPath, '')
    return
  }
  const focus = statusBarFocus
  const remainingMs = focusDisplayMs(focus, Date.now())
  if (focus.elapsedMs == null && focus.running && remainingMs <= 0) {
    setStatusBarFocus(finishFocus(focus, focus))
    if (process.platform !== 'win32') {
      statusBarTray?.destroy()
      setStatusBarTray(null)
    }
    updateDockIcon(appIconPath, '')
    onComplete(focus)
    return
  }
  if (process.platform !== 'darwin') return
  const time = formatStatusBarDuration(remainingMs)
  updateDockIcon(appIconPath, focusDisplaySettings.dockTimerEnabled ? `${focus.running ? '' : 'Ⅱ'}${time}` : '')
  if (!focusDisplaySettings.statusBarTimerEnabled) {
    statusBarTray?.destroy()
    setStatusBarTray(null)
    return
  }
  try {
    if (!statusBarTray || statusBarTray.isDestroyed()) {
      setStatusBarTray(new Tray(statusBarIcon))
      statusBarTray?.on('click', showWindow)
    }
    statusBarTray?.setTitle(` ${focus.running ? '' : 'Ⅱ '}${time}`)
    statusBarTray?.setToolTip(mainLocalize(
      `移山看板推进计时 · ${focus.running ? '正在推进' : '已暂停'} · ${time}`,
      `Yishan Kanban Focus Timer · ${focus.running ? 'Focusing' : 'Paused'} · ${time}`
    ))
    const openList = (item?: StatusBarFocus, end = false): void => {
      showWindow()
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('focus:list-action',
        item ? { cardId: item.cardId, targetType: item.targetType, endsAt: item.endsAt, end } : undefined)
    }
    statusBarTray?.setContextMenu(Menu.buildFromTemplate([
      focus.running
        ? { label: mainLocalize('暂停推进', 'Pause Focus'), click: () => performAction('pause') }
        : { label: mainLocalize('继续推进', 'Resume Focus'), click: () => performAction('resume') },
      { label: mainLocalize('结束推进', 'End Focus'), click: () => openList(focus, true) },
      { type: 'separator' },
      ...(focus.pausedSessions || []).flatMap((item, index) => item.untimed ? [] : [{
        label: mainLocalize('继续', 'Resume') + ' · ' + (focusDisplaySettings.pausedTitles?.[index] || mainLocalize('任务', 'Task'))
          + '  ' + formatStatusBarDuration(focusDisplayMs(item, Date.now())),
        click: () => openList(item)
      }]),
      { label: mainLocalize('打开推进列表', 'Open focus list'), click: () => openList() },
      { label: mainLocalize('显示移山看板', 'Show Yishan Kanban'), click: showWindow }
    ]))
  } catch (error) {
    console.error('更新状态栏推进计时失败', error)
  }
}

export function syncStatusBarFocus(value: unknown): StatusBarFocus | null {
  if (!value || typeof value !== 'object') {
    setStatusBarFocus(null)
    return null
  }
  const focus = value as Partial<StatusBarFocus>
  if (typeof focus.cardId !== 'string' || !focus.cardId || typeof focus.running !== 'boolean'
    || !Number.isFinite(focus.startedAt) || !Number.isFinite(focus.endsAt)
    || !Number.isFinite(focus.remainingMs) || !Number.isFinite(focus.durationMs)) {
    return statusBarFocus
  }
  setStatusBarFocus({
    cardId: focus.cardId,
    targetType: focus.targetType === 'board' || focus.targetType === 'project' || focus.targetType === 'global' ? focus.targetType : 'card',
    ...(focus.sessionId ? { sessionId: focus.sessionId } : {}),
    ...(focus.untimed ? { untimed: true } : {}),
    ...(focus.pausedSessions?.length ? { pausedSessions: focus.pausedSessions } : {}),
    ...(focus.elapsedMs != null ? { elapsedMs: focus.elapsedMs } : {}),
    startedAt: Number(focus.startedAt), endsAt: Number(focus.endsAt),
    remainingMs: Number(focus.remainingMs), durationMs: Number(focus.durationMs), running: focus.running
  })
  return statusBarFocus
}

export function setDockFocusMenu(state: DockFocusState, performAction: (action: 'pause' | 'resume') => void): void {
  if (process.platform !== 'darwin' || !app.dock) return
  const template = state === 'running'
    ? [{ label: mainLocalize('暂停推进', 'Pause Focus'), click: () => performAction('pause') }]
    : state === 'paused'
      ? [{ label: mainLocalize('继续推进', 'Resume Focus'), click: () => performAction('resume') }]
      : []
  app.dock.setMenu(Menu.buildFromTemplate(template))
}

export type LoadFocusStateFn = () => StatusBarFocus | null
export type SaveFocusStateFn = (focus: StatusBarFocus | null) => boolean

// Build the Dock/menu action handler once at bootstrap. Mutates dock focus
// state; also persists via storage when the main window isn't available.
export function buildDockFocusAction(
  setDockMenu: (state: DockFocusState) => void,
  syncFocus: (value: unknown) => void,
  loadFocus: LoadFocusStateFn,
  saveFocus: SaveFocusStateFn
): (action: 'pause' | 'resume') => void {
  return function performDockFocusAction(action): void {
    const target = mainWindow
    if (target && !target.isDestroyed()) {
      target.webContents.send('focus:dock-action', action)
      setDockMenu(action === 'pause' ? 'paused' : 'running')
      if (statusBarFocus && statusBarFocus.running === (action === 'pause')) {
        syncFocus(toggleFocusClock(statusBarFocus, Date.now()))
      }
      return
    }
    const stored = loadFocus()
    if (!stored || stored.untimed) { setDockMenu('none'); return }
    if (stored.running !== (action === 'pause')) return
    const focus = toggleFocusClock(stored, Date.now())
    saveFocus(focus)
    setDockMenu(focus.running ? 'running' : 'paused')
    syncFocus(focus)
  }
}

// Window helper (kept here because focus menu/actions reference it).
export function getMainWindowOrNull(): BrowserWindow | null {
  return mainWindow
}
