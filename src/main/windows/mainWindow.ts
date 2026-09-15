// Main (application) BrowserWindow factory. Knows nothing about IPC.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { setMainWindow, mainWindow } from '../system/appState'

export function createMainWindow(appIconPath: string): void {
  const created = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    show: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#eef8f6',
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

  created.on('ready-to-show', () => created.show())
  created.on('closed', () => { if (mainWindow === created) setMainWindow(null) })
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
