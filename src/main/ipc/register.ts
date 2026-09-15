// Central IPC registration — every ipcMain.handle that this app exposes
// registers here. Dependencies come in as explicit capability parameters so
// this file stays unit-testable and import-safe from the lifecycle orchestrator.
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { mainWindow, setAppLanguage, setFocusDisplaySettings, statusBarTray } from '../system/appState'
import { mainLocalize } from '../system/localize'
import type { DockFocusState, StatusBarFocus } from '../system/appState'
import * as storage from '../storage'

export interface IpcCapabilities {
  setDockMenu: (state: DockFocusState) => void
  syncFocus: (value: unknown) => StatusBarFocus | null
  registerShortcut: (accelerator: string) => { success: boolean; error?: string }
  unregisterShortcutForCapture: () => void
  restoreShortcutAfterCapture: () => boolean
  appIconPath: string
}

// eslint-disable-next-line max-lines-per-function
export function registerIpcHandlers(capabilities: IpcCapabilities): void {
  const { setDockMenu, syncFocus, registerShortcut, unregisterShortcutForCapture, restoreShortcutAfterCapture, appIconPath } = capabilities

  ipcMain.handle('app:get-system-info', () => ({
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch
  }))

  ipcMain.handle('app:set-dock-icon', (_event, dataUrl: unknown) => {
    if (process.platform !== 'darwin' || !app.dock) return false
    if (typeof dataUrl !== 'string' || dataUrl.length > 2_000_000) return false
    const icon = dataUrl === ''
      ? nativeImage.createFromPath(is.dev ? appIconPath : join(process.resourcesPath, 'icon.icns'))
      : dataUrl.startsWith('data:image/png;base64,') ? nativeImage.createFromDataURL(dataUrl) : nativeImage.createEmpty()
    if (icon.isEmpty()) return false
    app.dock.setBadge('')
    app.dock.setIcon(icon)
    return true
  })

  ipcMain.handle('focus:set-dock-state', (_event, state: unknown, language: unknown) => {
    if (state !== 'none' && state !== 'running' && state !== 'paused') return false
    setAppLanguage(language === 'en' ? 'en' : 'zh-CN')
    setDockMenu(state as DockFocusState)
    return true
  })

  ipcMain.handle('focus:set-status-bar', (_event, focus: unknown, language: unknown, settings: unknown) => {
    setAppLanguage(language === 'en' ? 'en' : 'zh-CN')
    const display = settings as { dockTimerEnabled?: unknown; statusBarTimerEnabled?: unknown } | null
    setFocusDisplaySettings({
      dockTimerEnabled: display?.dockTimerEnabled !== false,
      statusBarTimerEnabled: display?.statusBarTimerEnabled !== false
    })
    storage.saveFocusState(focus)
    syncFocus(focus)
    return process.platform === 'darwin' && Boolean(statusBarTray && !statusBarTray.isDestroyed())
  })

  ipcMain.handle('shortcut:capture-start', () => {
    unregisterShortcutForCapture()
    return true
  })

  ipcMain.handle('shortcut:capture-cancel', () => {
    return restoreShortcutAfterCapture()
  })

  ipcMain.handle('shortcut:set-inbox', (_event, accelerator: unknown) => {
    if (typeof accelerator !== 'string' || accelerator.length > 80) return { success: false, error: mainLocalize('快捷键格式无效', 'Invalid shortcut format') }
    return registerShortcut(accelerator)
  })

  ipcMain.handle('inbox:quick-add', (event, title: unknown, content: unknown) => {
    if (typeof title !== 'string' || typeof content !== 'string') throw new TypeError(mainLocalize('快速收件内容格式无效', 'Invalid Quick Inbox content'))
    const card = storage.addQuickInboxCard(title, content)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('inbox:quick-added', card)
    BrowserWindow.fromWebContents(event.sender)?.close()
    return card
  })

  ipcMain.handle('inbox:quick-close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
    return true
  })

  ipcMain.handle('boards:load', () => storage.loadBoardState())

  ipcMain.handle('boards:save', (_event, state: unknown) => {
    const saved = storage.saveBoardState(state)
    const candidate = state as { focus?: { running?: unknown } | null; shortcuts?: { inbox?: unknown }; displaySettings?: { dockTimerEnabled?: unknown; statusBarTimerEnabled?: unknown } } | null
    const accelerator = candidate?.shortcuts?.inbox
    if (typeof accelerator === 'string' && accelerator) void registerShortcut(accelerator)
    const nextFocusState: DockFocusState = candidate?.focus
      ? candidate.focus.running === true ? 'running' : 'paused'
      : 'none'
    setDockMenu(nextFocusState)
    setFocusDisplaySettings({
      dockTimerEnabled: candidate?.displaySettings?.dockTimerEnabled !== false,
      statusBarTimerEnabled: candidate?.displaySettings?.statusBarTimerEnabled !== false
    })
    syncFocus(candidate?.focus)
    return saved
  })

  ipcMain.handle('database:get-info', () => storage.getDatabaseInfo())

  ipcMain.handle('workspace:create', async (_event, name: string) => { const state = await storage.createWorkspace(name); return { info: storage.getDatabaseInfo(), state } })
  ipcMain.handle('workspace:switch', async (_event, id: string) => { const state = await storage.switchWorkspace(id); return { info: storage.getDatabaseInfo(), state } })
  ipcMain.handle('workspace:rename', async (_event, id: string, name: string) => { await storage.renameWorkspace(id, name); return storage.getDatabaseInfo() })
  ipcMain.handle('workspace:import', async (_event, name: string) => {
    const result = await dialog.showOpenDialog({
      title: mainLocalize('导入工作空间备份', 'Import workspace backup'), buttonLabel: mainLocalize('导入为新工作空间', 'Import as new workspace'),
      properties: ['openFile'],
      filters: [{ name: mainLocalize('工作空间备份', 'Workspace backup'), extensions: ['circlebackup'] }]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const state = await storage.importWorkspace(result.filePaths[0], name); return { info: storage.getDatabaseInfo(), state }
  })
  ipcMain.handle('workspace:export', async () => {
    const result = await dialog.showSaveDialog({ title: mainLocalize('导出工作空间备份', 'Export workspace backup'), defaultPath: storage.suggestedBackupName(), filters: [{ name: mainLocalize('工作空间备份', 'Workspace backup'), extensions: ['circlebackup'] }] })
    if (result.canceled || !result.filePath) return null
    await storage.exportCurrentWorkspace(result.filePath); return result.filePath
  })

  ipcMain.handle('database:reveal', () => {
    shell.showItemInFolder(dirname(storage.getDatabaseInfo().path))
    return true
  })
}
