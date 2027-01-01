// Main (application) BrowserWindow factory. Knows nothing about IPC.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { statusBarTray, appQuitting, setAppQuitting, setMainWindow, mainWindow } from '../system/appState'
import { mainLocalize } from '../system/localize'
import { CloseHandshake } from '../../application/workspace/CloseHandshake'

type CloseState = CloseHandshake & { timeout: ReturnType<typeof setTimeout> | null; prompting: boolean }
const closeStates = new WeakMap<BrowserWindow, CloseState>()
const rendererRecoveryAttempts = new WeakMap<BrowserWindow, number[]>()

function shouldKeepTestWindowHidden(): boolean {
  return process.env.YISHANKANBAN_E2E === '1' && process.env.YISHANKANBAN_E2E_VISIBLE !== '1'
}

export function finishMainWindowClose(window: BrowserWindow, requestId: number, saved: boolean): void {
  const state = closeStates.get(window)
  if (!state || window.isDestroyed() || !state.pending || state.requestId !== requestId) return
  if (!saved) {
    void confirmUnsavedClose(window, state, requestId, true)
    return
  }
  if (!state.complete(requestId)) return
  if (state.timeout) clearTimeout(state.timeout)
  state.timeout = null
  if (process.platform === 'win32' && !appQuitting && statusBarTray && !statusBarTray.isDestroyed()) {
    state.approved = false
    window.hide()
    return
  }
  window.close()
  if (appQuitting) app.quit()
}

async function confirmUnsavedClose(window: BrowserWindow, state: CloseState, requestId: number, failed = false): Promise<void> {
  if (window.isDestroyed() || !state.pending || state.requestId !== requestId || state.prompting) return
  state.prompting = true
  if (state.timeout) clearTimeout(state.timeout)
  state.timeout = null
  try {
    const result = await dialog.showMessageBox(window, {
      type: 'warning',
      message: failed
        ? mainLocalize('部分修改尚未保存', 'Some changes have not been saved')
        : mainLocalize('仍在保存修改', 'Changes are still being saved'),
      detail: mainLocalize('强制关闭可能丢失未保存的内容。可返回应用检查保存状态，或继续等待。', 'Force closing may lose unsaved content. Return to the app to check saving, or keep waiting.'),
      buttons: [mainLocalize('返回应用', 'Return to app'), mainLocalize('继续等待', 'Keep waiting'), mainLocalize('强制关闭', 'Force close')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (window.isDestroyed() || !state.pending || state.requestId !== requestId) return
    if (result.response === 2) finishMainWindowClose(window, requestId, true)
    else if (result.response === 1) {
      state.timeout = setTimeout(() => { void confirmUnsavedClose(window, state, requestId, failed) }, 5_000)
    } else {
      state.cancel()
      setAppQuitting(false)
    }
  } catch {
    state.cancel()
    setAppQuitting(false)
  } finally {
    state.prompting = false
  }
}

function createWindow(appIconPath: string): BrowserWindow {
  const created = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    show: false,
    titleBarStyle: process.platform === 'win32' ? 'default' : 'hiddenInset',
    useContentSize: process.platform === 'win32',
    backgroundColor: '#f3f3f2',
    icon: existsSync(appIconPath) ? appIconPath : undefined,
    webPreferences: {
      devTools: !app.isPackaged,
      // electron-vite bundles this module into out/main/index.js, so runtime
      // asset paths must remain relative to that bundle.
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  setMainWindow(created)
  const closeState: CloseState = Object.assign(new CloseHandshake(), { timeout: null, prompting: false })
  closeStates.set(created, closeState)
  created.on('close', (event) => {
    if (closeState.approved || created.webContents.isDestroyed()) return
    if (created.webContents.getURL().startsWith('data:')) {
      closeState.approved = true
      return
    }
    event.preventDefault()
    if (closeState.pending) return
    const requestId = closeState.begin()
    created.webContents.send('app:prepare-close', requestId)
    // A slow/broken renderer may prompt, but must never silently discard drafts.
    closeState.timeout = setTimeout(() => { void confirmUnsavedClose(created, closeState, requestId) }, 5_000)
  })
  created.on('closed', () => {
    if (closeState.timeout) clearTimeout(closeState.timeout)
    closeStates.delete(created)
    rendererRecoveryAttempts.delete(created)
    if (mainWindow === created) setMainWindow(null)
  })
  created.webContents.on('render-process-gone', (_event, details) => {
    if (created.isDestroyed() || appQuitting || details.reason === 'clean-exit') return
    const now = Date.now()
    const recentAttempts = (rendererRecoveryAttempts.get(created) || []).filter((timestamp) => now - timestamp < 60_000)
    if (recentAttempts.length >= 2) {
      console.error(`Renderer repeatedly exited (${details.reason}); automatic recovery paused.`)
      return
    }
    recentAttempts.push(now)
    rendererRecoveryAttempts.set(created, recentAttempts)
    console.error(`Renderer exited (${details.reason}); reloading the main window.`)
    setTimeout(() => {
      if (!created.isDestroyed() && !created.webContents.isDestroyed()) created.webContents.reload()
    }, 250)
  })
  return created
}

export function createMainWindow(appIconPath: string): void {
  const created = mainWindow && !mainWindow.isDestroyed() ? mainWindow : createWindow(appIconPath)
  created.once('ready-to-show', () => {
    if (!shouldKeepTestWindowHidden()) created.show()
  })
  created.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  created.webContents.on('will-navigate', (event, url) => {
    const currentUrl = created.webContents.getURL()
    if (url !== currentUrl) event.preventDefault()
  })

  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    void created.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void created.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

export function showMainWindow(createFallback: () => void): void {
  if (shouldKeepTestWindowHidden()) return
  const target = mainWindow
  if (!target || target.isDestroyed()) {
    createFallback()
    return
  }
  if (target.isMinimized()) target.restore()
  target.show()
  target.focus()
  if (process.platform === 'darwin') app.focus({ steal: true })
}
