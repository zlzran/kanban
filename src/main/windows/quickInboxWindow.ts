// Quick-inbox floating window plus open/restore state transitions.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { configureWindowsInbox, inboxSize } from './windowsInboxSize'
import { is } from '@electron-toolkit/utils'
import {
  appQuitting,
  mainWindow,
  quickInboxOrigin,
  quickInboxWindow,
  setQuickInboxOrigin,
  setQuickInboxWindow
} from '../system/appState'

export function createQuickInboxWindow(appIconPath: string): void {
  const created = new BrowserWindow({
    ...inboxSize,
    ...(process.platform === 'win32' ? {} : { minWidth: 460, minHeight: 340, maxWidth: 460, maxHeight: 340 }),
    show: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    titleBarStyle: process.platform === 'win32' ? 'default' : 'hiddenInset',
    useContentSize: process.platform === 'win32',
    // Match the quick-capture panel during the first paint; the renderer then
    // applies the active theme across the title-bar drag region as well.
    backgroundColor: '#fbfbfa',
    icon: existsSync(appIconPath) ? appIconPath : undefined,
    webPreferences: {
      devTools: !app.isPackaged,
      // electron-vite bundles this module into out/main/index.js.
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  configureWindowsInbox(created)
  setQuickInboxWindow(created)
  created.on('ready-to-show', () => {
    created.show()
    created.focus()
    if (process.platform === 'darwin') app.focus({ steal: true })
  })
  created.on('closed', () => {
    if (quickInboxWindow === created) setQuickInboxWindow(null)
    restoreAfterQuickInbox()
  })
  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    void created.loadURL(`${process.env.ELECTRON_RENDERER_URL}?mode=quick-inbox`)
  } else {
    void created.loadFile(join(__dirname, '../renderer/index.html'), { query: { mode: 'quick-inbox' } })
  }
}

export function openInbox(appIconPath: string): void {
  if (quickInboxWindow && !quickInboxWindow.isDestroyed()) {
    quickInboxWindow.show()
    quickInboxWindow.focus()
    return
  }
  setQuickInboxOrigin({
    mainVisible: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
    mainFocused: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
    mainMinimized: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMinimized())
  })
  createQuickInboxWindow(appIconPath)
}

export function restoreAfterQuickInbox(): void {
  const origin = quickInboxOrigin
  setQuickInboxOrigin(null)
  if (!origin || appQuitting) return
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (!window) {
    if (process.platform === 'darwin') app.hide()
    return
  }
  if (origin.mainMinimized) {
    window.minimize()
    return
  }
  if (!origin.mainVisible) {
    window.hide()
    if (process.platform === 'darwin') app.hide()
    return
  }
  if (origin.mainFocused) {
    window.show()
    window.focus()
    return
  }
  // The shortcut came from another application. Keep YishanKanban from taking over
  // after the capture window closes; macOS then returns focus to that app.
  if (process.platform === 'darwin') app.hide()
}
