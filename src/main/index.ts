// App entry: lifecycle orchestration. No ipcMain.handle calls, no SQL, no
// direct window construction — those live in ipc/, storage/, windows/*, and
// system/* modules. This file wires them together.
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { app, dialog, nativeImage, net, protocol } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import {
  closeStorage,
  initializeStorage,
  loadStartupState,
  getDatabaseInfo,
  loadTagRecordVersion,
  loadProjectRecordVersion,
  loadKanbanRecordVersion,
  loadCardKernelMutationMetadata,
  loadHabitRecordVersion,
  resolveNoteImage as storageResolveNoteImage,
  completeFocusSession,
  saveFocusState
} from './storage'
import { createMainWindow, showMainWindow } from './windows/mainWindow'
import { openInbox } from './windows/quickInboxWindow'
import {
  buildDockFocusAction,
  createStatusBarIcon,
  setDockFocusMenu,
  showFocusCompletionNotification,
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
import { initializePurchaseManager, refreshPurchaseEntitlement } from './system/purchaseManager'
import { configureICloudSync, configureS3Sync, deleteRemoteSyncWorkspace, disconnectSyncConnection, disposeSyncRuntime, importRemoteSyncWorkspace, initializeSyncRuntime, listRemoteSyncWorkspaces, loadSyncConnectionInfo, loadSyncRuntimeState, loadWorkspaceSyncSettings, noteSyncBackgroundTransition, noteSyncForegroundTransition, refreshConfiguredSyncTransport, requestSyncNow, setWorkspaceSyncEnabled, suspendSyncTransport } from './sync/runtime'
import { runKernelShadowRead } from './kernel/shadowRead'
import { KernelWriteRuntime } from './kernel/kernelWriteRuntime'
import { refreshReminderScheduler, startReminderScheduler, stopReminderScheduler } from './system/reminderScheduler'
import { initializeMacReminderNotifications } from './system/macReminderNotifications'

const APP_DISPLAY_NAME = '移山看板'
// In development macOS launches the Electron host bundle, whose executable
// name is otherwise exposed by the Dock. Keep both Electron's application
// name and the native process title aligned with the packaged display name.
app.setName(APP_DISPLAY_NAME)
process.title = APP_DISPLAY_NAME
if (process.platform === 'darwin') initializeMacReminderNotifications()
protocol.registerSchemesAsPrivileged([{
  scheme: 'yishankanban-attachment',
  privileges: { standard: true, secure: true, supportFetchAPI: true }
}])
const appIconPath = join(app.getAppPath(), 'build/icon.png')
let kernelWriter: KernelWriteRuntime | null = null
let kernelRecurrenceMinuteTimer: ReturnType<typeof setTimeout> | null = null
let kernelRecurrenceForegroundTimer: ReturnType<typeof setTimeout> | null = null
let kernelRecurrenceRunning = false
const KERNEL_RECURRENCE_FOREGROUND_GRACE_MS = 1_200
const KERNEL_RECURRENCE_MINUTE_GRACE_MS = 250

function recurrenceCheckTime(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function runKernelRecurrenceCheck(): Promise<void> {
  if (!kernelWriter || kernelRecurrenceRunning || !mainWindow || mainWindow.isDestroyed()
    || !mainWindow.isVisible() || !mainWindow.isFocused()) return
  kernelRecurrenceRunning = true
  try {
    await kernelWriter.expandDueRecurrenceRules(recurrenceCheckTime())
  } catch (error) {
    console.error('[kernel] recurrence maintenance failed', error)
  } finally {
    kernelRecurrenceRunning = false
  }
}

function scheduleKernelRecurrenceForegroundCheck(): void {
  if (!kernelWriter || kernelRecurrenceForegroundTimer) return
  kernelRecurrenceForegroundTimer = setTimeout(() => {
    kernelRecurrenceForegroundTimer = null
    void runKernelRecurrenceCheck()
  }, KERNEL_RECURRENCE_FOREGROUND_GRACE_MS)
}

function scheduleKernelRecurrenceMinuteCheck(): void {
  if (!kernelWriter) return
  if (kernelRecurrenceMinuteTimer) clearTimeout(kernelRecurrenceMinuteTimer)
  const now = Date.now()
  kernelRecurrenceMinuteTimer = setTimeout(() => {
    kernelRecurrenceMinuteTimer = null
    void runKernelRecurrenceCheck()
    scheduleKernelRecurrenceMinuteCheck()
  }, 60_000 - (now % 60_000) + KERNEL_RECURRENCE_MINUTE_GRACE_MS)
}

function stopKernelRecurrenceScheduler(): void {
  if (kernelRecurrenceForegroundTimer) clearTimeout(kernelRecurrenceForegroundTimer)
  if (kernelRecurrenceMinuteTimer) clearTimeout(kernelRecurrenceMinuteTimer)
  kernelRecurrenceForegroundTimer = null
  kernelRecurrenceMinuteTimer = null
}

// Set both Chromium and application storage before acquiring the instance lock.
// A separate parent also prevents discovery of the user's legacy Vistask index.
const checkout = join(__dirname, '../..')
if (!app.isPackaged && statSync(join(checkout, '.git'), { throwIfNoEntry: false })?.isFile()
  && !(process.env.YISHANKANBAN_E2E === '1' && app.commandLine.hasSwitch('user-data-dir'))) {
  const key = createHash('sha256').update(checkout).digest('hex').slice(0, 16)
  const profile = join(app.getPath('appData'), 'Cardex-Worktrees', key, 'profile')
  mkdirSync(profile, { recursive: true })
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.setAppLogsPath(join(profile, 'logs'))
}
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return
  const startupReadyAt = performance.now()
  electronApp.setAppUserModelId('com.seanran.yishankanban')
  if (process.platform === 'darwin' && app.dock && existsSync(appIconPath)) {
    const icon = nativeImage.createFromPath(appIconPath)
    if (!icon.isEmpty()) app.dock.setIcon(icon)
  }
  await initializeStorage(app.getPath('userData'))
  if (!app.isPackaged) console.info(`[startup] storage ready in ${(performance.now() - startupReadyAt).toFixed(1)}ms`)
  protocol.handle('yishankanban-attachment', (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'image') return new Response(null, { status: 404 })
      const fileName = decodeURIComponent(url.pathname.replace(/^\//, ''))
      const path = storageResolveNoteImage(fileName)
      return path ? net.fetch(pathToFileURL(path).toString()) : new Response(null, { status: 404 })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
  // The locally cached entitlement is sufficient for the first paint. StoreKit
  // product lookup and entitlement verification continue without blocking the
  // window or workspace load.
  void initializePurchaseManager(app.getPath('userData')).catch((error) => {
    console.error('Failed to initialize purchase status', error)
  })
  const initialState = loadStartupState()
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
    const recordId = randomUUID()
    showFocusCompletionNotification(showWindow)
    const target = mainWindow
    const completion = { cardId: focus.cardId, targetType: focus.targetType || 'card' as const,
      endsAt: focus.endsAt, durationMs: focus.durationMs, completedAt, recordId }
    const notifyRenderer = (): void => {
      if (target && !target.isDestroyed() && !target.webContents.isLoadingMainFrame()) {
        target.webContents.send('focus:completed', { ...focus, completedAt, recordId })
      }
    }
    if (!kernelWriter) {
      if (completeFocusSession(completion)) notifyRenderer()
      return
    }
    void kernelWriter.completeFocusSession(completion).then((applied) => {
      if (applied || completeFocusSession(completion)) notifyRenderer()
    }).catch(() => { if (completeFocusSession(completion)) notifyRenderer() })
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
    () => loadStartupState().focus,
    (focus) => {
      if (kernelWriter?.canSaveFocusState(focus)) {
        void kernelWriter.saveFocusState(focus).catch(() => saveFocusState(focus))
        return true
      }
      return saveFocusState(focus)
    }
  )
  const openQuickInbox = (): void => openInbox(appIconPath)

  if (!app.isPackaged && process.env.YISHANKANBAN_KERNEL_WRITES === '1') {
    kernelWriter = new KernelWriteRuntime({
      executable: join(app.getAppPath(), 'build/native/yishankanban-kernel'),
      getWorkspacePath: () => getDatabaseInfo().path,
      getTagRecordVersion: (tagId) => loadTagRecordVersion(tagId),
      getProjectRecordVersion: (projectId) => loadProjectRecordVersion(projectId),
      getKanbanRecordVersion: (kanbanId) => loadKanbanRecordVersion(kanbanId),
      getCardMutationMetadata: (cardId) => loadCardKernelMutationMetadata(cardId),
      getHabitRecordVersion: (habitId) => loadHabitRecordVersion(habitId),
      onEvent: (event) => {
        const target = mainWindow
        if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
        target.webContents.send('workspace:entities-changed', [{
          entityType: event.entityType === 'kanban' ? 'board' : event.entityType,
          entityId: event.entityId,
          operation: event.operation === 'created' ? 'upsert' : event.operation === 'updated' ? 'patch' : 'delete',
          projectId: event.projectId,
          boardId: event.kanbanId,
          fields: event.changedFields
        }], true)
      }
    })
    console.info('[kernel] development project, kanban, Tag, and ordinary task writes enabled')
  }

  // IPC must exist before renderer code starts. Once registered, let the
  // window parse and paint in parallel with nonessential Dock/status setup.
  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
  registerIpcHandlers({
    setDockMenu: (state) => setDockFocusMenu(state, performDockAction),
    syncFocus: refreshStatusBarFocus,
    registerShortcut: (accelerator) => registerInboxShortcut(accelerator, openQuickInbox),
    unregisterShortcutForCapture: unregisterInboxShortcutForCapture,
    restoreShortcutAfterCapture: () => restoreInboxShortcutAfterCapture(openQuickInbox),
    appIconPath,
    refreshReminders: refreshReminderScheduler,
    refreshSyncTransport: refreshConfiguredSyncTransport,
    suspendSyncTransport,
    loadSyncConnection: loadSyncConnectionInfo,
    configureS3Sync,
    configureICloudSync,
    listRemoteSyncWorkspaces,
    importRemoteSyncWorkspace,
    deleteRemoteSyncWorkspace,
    loadWorkspaceSyncSettings,
    setWorkspaceSyncEnabled,
    requestSyncNow,
    loadSyncRuntimeState,
    disconnectSyncConnection,
    ...(kernelWriter ? { kernelWriter } : {})
  })
  initializeSyncRuntime((changes) => {
    if (changes.some((change) => change.entityType === 'card' || change.entityType === 'board'
      || change.entityType === 'project' || change.entityType === 'reminder_settings')) {
      refreshReminderScheduler()
    }
    const target = mainWindow
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
    target.webContents.send('workspace:entities-changed', changes)
  }, (state) => {
    const target = mainWindow
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
    target.webContents.send('sync:state-changed', state)
  }, app.getPath('userData'), kernelWriter || undefined)
  createMainWindow(appIconPath)
  startReminderScheduler((cardId) => {
    showMainWindow(() => createMainWindow(appIconPath))
    const target = mainWindow
    if (!target || target.isDestroyed()) return
    const send = (): void => target.webContents.send('reminder:open-card', cardId)
    if (target.webContents.isLoadingMainFrame()) target.webContents.once('did-finish-load', send)
    else send()
  }, () => {
    const target = mainWindow
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
    target.webContents.send('reminder:activity-changed')
  })
  scheduleKernelRecurrenceForegroundCheck()
  scheduleKernelRecurrenceMinuteCheck()
  if (!app.isPackaged && process.env.YISHANKANBAN_KERNEL_SHADOW_READ === '1') {
    const kernelExecutable = join(app.getAppPath(), 'build/native/yishankanban-kernel')
    setTimeout(() => {
      void runKernelShadowRead(kernelExecutable)
        .then(() => console.info('[kernel] shadow read passed'))
        .catch((error) => console.error('[kernel] shadow read failed', error))
    }, 3_000)
  }
  // Credential lookup and transport setup are deliberately after first-window
  // creation. Installing a transport schedules, rather than awaits, network I/O.
  void refreshConfiguredSyncTransport().catch((error) => console.error('Could not configure workspace sync', error))
  if (!app.isPackaged) console.info(`[startup] main window requested in ${(performance.now() - startupReadyAt).toFixed(1)}ms`)

  registerInboxShortcut(initialState.shortcuts.inbox, openQuickInbox)
  const initialFocusDockState = initialState.focus
    ? initialState.focus.running ? 'running' : 'paused'
    : 'none'
  setDockFocusMenu(initialFocusDockState, performDockAction)
  refreshStatusBarFocus(initialState.focus)
  let foregroundSettlingUntil = 0
  setStatusBarTimer(setInterval(() => {
    const timestamp = Date.now()
    if (timestamp < foregroundSettlingUntil) return
    refreshFocusSurfaces()
    if (statusBarFocus?.running && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.webContents.send('focus:tick', timestamp)
    }
  }, 1000))

  let purchaseFocusRefreshTimer: ReturnType<typeof setTimeout> | null = null
  app.on('browser-window-focus', () => {
    foregroundSettlingUntil = Date.now() + 300
    noteSyncForegroundTransition()
    scheduleKernelRecurrenceForegroundCheck()
    // Notification actions can be performed while the app is backgrounded or
    // closed. Drain them as soon as the app returns, and refill macOS's bounded
    // pending-notification queue after any reminders that fired meanwhile.
    refreshReminderScheduler()
    if (purchaseFocusRefreshTimer) clearTimeout(purchaseFocusRefreshTimer)
    // StoreKit verification is not needed to paint a returning window. Delay
    // it until the foreground transition and immediate user input have settled.
    purchaseFocusRefreshTimer = setTimeout(() => {
      purchaseFocusRefreshTimer = null
      void refreshPurchaseEntitlement()
    }, 5_000)
  })
  app.on('browser-window-blur', () => {
    noteSyncBackgroundTransition()
    if (kernelRecurrenceForegroundTimer) clearTimeout(kernelRecurrenceForegroundTimer)
    kernelRecurrenceForegroundTimer = null
    if (!purchaseFocusRefreshTimer) return
    clearTimeout(purchaseFocusRefreshTimer)
    purchaseFocusRefreshTimer = null
  })

  app.on('second-instance', () => showMainWindow(() => createMainWindow(appIconPath)))

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow(appIconPath)
    refreshReminderScheduler()
  })
}).catch((error) => {
  console.error('Failed to initialize application storage', error)
  dialog.showErrorBox('无法启动移山看板', '无法打开工作空间数据。请确认工作空间文件夹仍然存在，并允许移山看板访问该文件夹，然后重新启动应用。')
  app.quit()
})

app.on('before-quit', () => {
  setAppQuitting(true)
})

app.on('will-quit', () => {
  // The save handshake may cancel quitting. Keep writers and schedulers alive
  // until closure is actually approved, including while final drafts drain.
  stopKernelRecurrenceScheduler()
  stopReminderScheduler()
  if (kernelWriter) void kernelWriter.dispose()
  const { statusBarTimer: liveTimer } = { statusBarTimer: statusBarTimer }
  if (liveTimer) { clearInterval(liveTimer); setStatusBarTimer(null) }
  statusBarTray?.destroy()
  setStatusBarTray(null)
  setStatusBarFocus(null)
  disposeGlobalShortcuts()
  disposeSyncRuntime()
  closeStorage()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
