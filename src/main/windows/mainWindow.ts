// Main (application) BrowserWindow factory. Knows nothing about IPC.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { appQuitting, setMainWindow, mainWindow } from '../system/appState'

const closeStates = new WeakMap<BrowserWindow, { approved: boolean; pending: boolean; timeout: ReturnType<typeof setTimeout> | null }>()

function shouldKeepTestWindowHidden(): boolean {
  return process.env.VISTASK_E2E === '1' && process.env.VISTASK_E2E_VISIBLE !== '1'
}

export function finishMainWindowClose(window: BrowserWindow): void {
  const state = closeStates.get(window)
  if (!state || window.isDestroyed()) return
  state.approved = true
  state.pending = false
  if (state.timeout) clearTimeout(state.timeout)
  state.timeout = null
  window.close()
  if (appQuitting) app.quit()
}

function createWindow(appIconPath: string): BrowserWindow {
  const created = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    show: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#f3f3f2',
    icon: existsSync(appIconPath) ? appIconPath : undefined,
    webPreferences: {
      // electron-vite bundles this module into out/main/index.js, so runtime
      // asset paths must remain relative to that bundle.
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  setMainWindow(created)
  const closeState = { approved: false, pending: false, timeout: null as ReturnType<typeof setTimeout> | null }
  closeStates.set(created, closeState)
  created.on('close', (event) => {
    if (closeState.approved || created.webContents.isDestroyed()) return
    if (created.webContents.getURL().startsWith('data:')) {
      closeState.approved = true
      return
    }
    event.preventDefault()
    if (closeState.pending) return
    closeState.pending = true
    created.webContents.send('app:prepare-close')
    // A broken renderer must not make the application impossible to close.
    closeState.timeout = setTimeout(() => finishMainWindowClose(created), 5_000)
  })
  created.on('closed', () => {
    if (closeState.timeout) clearTimeout(closeState.timeout)
    closeStates.delete(created)
    if (mainWindow === created) setMainWindow(null)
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
