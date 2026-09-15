// App entry: lifecycle orchestration. No ipcMain.handle calls, no SQL, no
// direct window construction — those live in ipc/, storage/, windows/*, and
// system/* modules. This file wires them together.
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, nativeImage } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import {
  closeStorage,
  initializeStorage,
  loadBoardState,
  saveBoardState
} from './storage'
import { createMainWindow, showMainWindow } from './windows/mainWindow'
import { openInbox } from './windows/quickInboxWindow'
import {
  buildDockFocusAction,
  createStatusBarIcon,
  setDockFocusMenu,
  syncStatusBarFocus,
  updateFocusSurfaces
} from './system/focusBar'
import {
  disposeGlobalShortcuts,
  registerInboxShortcut,
  restoreInboxShortcutAfterCapture,
  unregisterInboxShortcutForCapture
} from './system/shortcuts'
import { mainWindow, setAppLanguage, setAppQuitting, setCurrentInboxShortcut, setFocusDisplaySettings, setStatusBarTimer, setStatusBarFocus, setStatusBarTray, statusBarFocus, statusBarTray, statusBarTimer, type StatusBarFocus } from './system/appState'
import { registerIpcHandlers } from './ipc/register'

app.setName('Vistask')
const appIconPath = join(app.getAppPath(), 'build/icon.png')
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return
  electronApp.setAppUserModelId('com.seanran.vistask')
  if (process.platform === 'darwin' && app.dock && existsSync(appIconPath)) {
    const icon = nativeImage.createFromPath(appIconPath)
    if (!icon.isEmpty()) app.dock.setIcon(icon)
  }
  await initializeStorage(app.getPath('userData'))
  const initialState = loadBoardState()
  setAppLanguage(initialState.displaySettings.language)
  setFocusDisplaySettings({
    dockTimerEnabled: initialState.displaySettings.dockTimerEnabled,
    statusBarTimerEnabled: initialState.displaySettings.statusBarTimerEnabled
  })
  setCurrentInboxShortcut(initialState.shortcuts.inbox)

  const dockStatusBarIcon = createStatusBarIcon(appIconPath)
  const showWindow = (): void => showMainWindow(() => createMainWindow(appIconPath))
  let performDockAction: (action: 'pause' | 'resume') => void
  const completeFocus = (focus: StatusBarFocus): void => {
    const completedAt = new Date(focus.endsAt).toISOString()
    const target = mainWindow
    if (target && !target.isDestroyed() && !target.webContents.isLoadingMainFrame()) {
      target.webContents.send('focus:completed', { ...focus, completedAt })
      return
    }
    const state = loadBoardState()
    if (!state.focus || state.focus.cardId !== focus.cardId || state.focus.endsAt !== focus.endsAt) return
    const targetType = focus.targetType || 'card'
    const projectId = targetType === 'project'
      ? focus.cardId
      : targetType === 'board'
        ? state.boards.find((board) => board.id === focus.cardId)?.projectId || null
        : state.boards.find((board) => board.cards.some((card) => card.id === focus.cardId))?.projectId || null
    const completedMinutes = focus.durationMs / 60_000
    state.focus = null
    state.focusRecords.push({ id: randomUUID(), targetType, targetId: focus.cardId, projectId, completedAt, minutes: completedMinutes, pomodoros: 1 })
    if (targetType === 'project') state.projects = state.projects.map((project) => project.id === focus.cardId
      ? { ...project, focusMinutes: project.focusMinutes + completedMinutes, pomodoroCount: project.pomodoroCount + 1 }
      : project)
    state.boards = state.boards.map((board) => ({
      ...board,
      ...(targetType === 'board' && board.id === focus.cardId
        ? { focusMinutes: board.focusMinutes + completedMinutes, pomodoroCount: board.pomodoroCount + 1 }
        : {}),
      cards: board.cards.map((card) => targetType === 'card' && card.id === focus.cardId
        ? { ...card, focusMinutes: card.focusMinutes + completedMinutes, pomodoroCount: card.pomodoroCount + 1 }
        : card)
    }))
    saveBoardState(state)
  }
  const refreshFocusSurfaces = (): void => {
    updateFocusSurfaces(dockStatusBarIcon, appIconPath, performDockAction, showWindow, completeFocus)
  }
  const refreshStatusBarFocus = (value: unknown): ReturnType<typeof syncStatusBarFocus> => {
    const focus = syncStatusBarFocus(value)
    refreshFocusSurfaces()
    return focus
  }
  performDockAction = buildDockFocusAction(
    (state) => setDockFocusMenu(state, performDockAction),
    refreshStatusBarFocus,
    loadBoardState,
    saveBoardState
  )
  const openQuickInbox = (): void => openInbox(appIconPath)

  registerInboxShortcut(initialState.shortcuts.inbox, openQuickInbox)
  const initialFocusDockState = initialState.focus
    ? initialState.focus.running ? 'running' : 'paused'
    : 'none'
  setDockFocusMenu(initialFocusDockState, performDockAction)
  refreshStatusBarFocus(initialState.focus)
  setStatusBarTimer(setInterval(() => {
    refreshFocusSurfaces()
    if (statusBarFocus?.running && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('focus:tick', Date.now())
  }, 1000))

  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))

  registerIpcHandlers({
    setDockMenu: (state) => setDockFocusMenu(state, performDockAction),
    syncFocus: refreshStatusBarFocus,
    registerShortcut: (accelerator) => registerInboxShortcut(accelerator, openQuickInbox),
    unregisterShortcutForCapture: unregisterInboxShortcutForCapture,
    restoreShortcutAfterCapture: () => restoreInboxShortcutAfterCapture(openQuickInbox),
    appIconPath
  })

  createMainWindow(appIconPath)

  app.on('second-instance', () => showMainWindow(() => createMainWindow(appIconPath)))

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow(appIconPath)
  })
})

app.on('before-quit', () => setAppQuitting(true))

app.on('will-quit', () => {
  const { statusBarTimer: liveTimer } = { statusBarTimer: statusBarTimer }
  if (liveTimer) { clearInterval(liveTimer); setStatusBarTimer(null) }
  statusBarTray?.destroy()
  setStatusBarTray(null)
  setStatusBarFocus(null)
  disposeGlobalShortcuts()
  closeStorage()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
