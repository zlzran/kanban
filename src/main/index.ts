import { guardConsoleOutput } from './system/consoleOutput'
import { requestLegalAcceptance } from './windows/legalWindow'
import { createWindowsTray } from './system/windowsTray'
import { mainLocalize } from './system/localize'
import { kernelExecutable } from './kernel/kernelExecutable'
// App entry: lifecycle orchestration. No ipcMain.handle calls, no SQL, no
// direct window construction — those live in ipc/, storage/, windows/*, and
// system/* modules. This file wires them together.
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { app, dialog, nativeImage, net, powerMonitor, protocol } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import {
  closeStorage,
  WorkspaceUpgradeCancelled, configureWorkspacePreparation, initializeStorage,
  loadStartupState,
  getDatabaseInfo,
  loadTagRecordVersion,
  loadProjectRecordVersion,
  loadKanbanRecordVersion,
  loadCardKernelMutationMetadata,
  loadHabitRecordVersion,
  resolveNoteImage as storageResolveNoteImage
} from './storage'
import { createMainWindow, showMainWindow } from './windows/mainWindow'
import { openInbox } from './windows/quickInboxWindow'
import { installMacHelpMenu } from './windows/helpWindow'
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
import { getPurchaseStatus, initializePurchaseManager, onEntitlementChanged, refreshPurchaseEntitlement } from './system/purchaseManager'
import { configureS3Sync, deleteRemoteSyncWorkspace, disconnectSyncConnection, disposeSyncRuntime, importRemoteSyncWorkspace, initializeSyncRuntime, listRemoteSyncWorkspaces, loadSyncConnectionInfo, loadSyncRuntimeState, loadWorkspaceSyncSettings, noteSyncActivity, noteSyncBackgroundTransition, noteSyncForegroundTransition, noteSyncSystemResume, refreshConfiguredSyncTransport, requestSyncNow, setWorkspaceSyncEnabled, suspendSyncTransport } from './sync/runtime'
import type { RemoteEntityChange } from '../shared/types/app'
import { KernelWriteRuntime } from './kernel/kernelWriteRuntime'
import { refreshReminderScheduler, startReminderScheduler, stopReminderScheduler } from './system/reminderScheduler'
import { initializeMacReminderNotifications } from './system/macReminderNotifications'

guardConsoleOutput(process.stdout)
guardConsoleOutput(process.stderr)

const APP_DISPLAY_NAME = '移山看板'
const macDev = process.platform === 'darwin' && !app.isPackaged
// Resolve the existing profile first. The development label must not move workspace data.
app.setName(APP_DISPLAY_NAME)
if (macDev) {
  const profile = app.getPath('userData')
  const session = app.getPath('sessionData')
  app.setName('移山看板（测试版）')
  if (app.getPath('userData') !== profile) app.setPath('userData', profile)
  if (app.getPath('sessionData') !== session) app.setPath('sessionData', session)
}
process.title = app.getName()
protocol.registerSchemesAsPrivileged([{
  scheme: 'yishankanban-attachment',
  privileges: { standard: true, secure: true, supportFetchAPI: true }
}])
const devIconPath = join(app.getAppPath(), 'build/native/dev.png')
const appIconPath = process.platform === 'win32' && app.isPackaged ? join(process.resourcesPath, 'icon.png')
  : macDev && existsSync(devIconPath) ? devIconPath : join(app.getAppPath(), 'build/icon.png')
let kernelWriter: KernelWriteRuntime
let recurrenceMinuteTimer: ReturnType<typeof setTimeout> | null = null
let recurrenceForegroundTimer: ReturnType<typeof setTimeout> | null = null
let recurrenceRunning = false
const RECURRENCE_FOREGROUND_GRACE_MS = 1_200
const RECURRENCE_MINUTE_GRACE_MS = 250

async function runRecurrenceCheck(): Promise<void> {
  if (recurrenceRunning) return scheduleRecurrenceForegroundCheck()
  recurrenceRunning = true
  try {
    if (await kernelWriter.expandDueRecurrenceRules(new Date().toISOString())) refreshReminderScheduler()
  } catch (error) {
    console.error('Recurrence maintenance failed', error)
  } finally {
    recurrenceRunning = false
  }
}

function scheduleRecurrenceForegroundCheck(): void {
  if (recurrenceForegroundTimer) return
  recurrenceForegroundTimer = setTimeout(() => {
    recurrenceForegroundTimer = null
    void runRecurrenceCheck()
  }, RECURRENCE_FOREGROUND_GRACE_MS)
}

function scheduleRecurrenceMinuteCheck(): void {
  if (recurrenceMinuteTimer) clearTimeout(recurrenceMinuteTimer)
  const now = Date.now()
  recurrenceMinuteTimer = setTimeout(() => {
    recurrenceMinuteTimer = null
    void runRecurrenceCheck()
    scheduleRecurrenceMinuteCheck()
  }, 60_000 - (now % 60_000) + RECURRENCE_MINUTE_GRACE_MS)
}

function handleSystemResume(): void {
  noteSyncSystemResume()
  scheduleRecurrenceMinuteCheck()
  scheduleRecurrenceForegroundCheck()
  refreshReminderScheduler()
}

function stopRecurrenceScheduler(): void {
  if (recurrenceForegroundTimer) clearTimeout(recurrenceForegroundTimer)
  if (recurrenceMinuteTimer) clearTimeout(recurrenceMinuteTimer)
  recurrenceForegroundTimer = null
  recurrenceMinuteTimer = null
}

// Set both Chromium and application storage before acquiring the instance lock.
// A separate parent also prevents discovery of the user's legacy workspace index.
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
if (hasSingleInstanceLock && process.platform === 'darwin') {
  // Multiple development checkouts can share a bundle ID but own different queues.
  const separateProfile = macDev && (app.commandLine.hasSwitch('user-data-dir') ||
    statSync(join(checkout, '.git'), { throwIfNoEntry: false })?.isFile())
  process.env.YISHAN_REMINDER_PROFILE = separateProfile
    ? createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 16) : ''
  initializeMacReminderNotifications(refreshReminderScheduler)
}

app.on('web-contents-created', (_, contents) => {
  contents.on('before-input-event', noteSyncActivity)
  contents.on('before-mouse-event', noteSyncActivity)
})

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return
  // Workspace preferences become available only after storage opens.
  setAppLanguage(app.getLocale().startsWith('zh') ? 'zh-CN' : 'en')
  // A dev-server restart during offline migration must not reopen SQLite.
  const maintenance = statSync(join(app.getPath('userData'), '.v2-cutover'), { throwIfNoEntry: false })
  if (maintenance?.isFile() && Date.now() - maintenance.mtimeMs < 30 * 60_000) {
    console.info('移山正在切换同步协议，请在迁移结束后重新打开。')
    app.quit()
    return
  }
  const startupReadyAt = performance.now()
  electronApp.setAppUserModelId('com.seanran.yishankanban')
  if (process.platform === 'darwin' && app.dock && existsSync(appIconPath)) {
    const icon = nativeImage.createFromPath(appIconPath)
    if (!icon.isEmpty()) app.dock.setIcon(icon)
  }
  const closeWelcome = await requestLegalAcceptance()
  if (!closeWelcome) { app.quit(); return }
  let startupStage: 'kernel' | 'storage' = 'kernel'
  try {
    kernelExecutable()
    startupStage = 'storage'
    await initializeStorage(app.getPath('userData'))
  } catch (error) {
    if (error instanceof WorkspaceUpgradeCancelled) { app.quit(); return }
    console.error('Workspace startup failed', startupStage, error)
    const result = await dialog.showMessageBox({
      type: 'error', message: mainLocalize('无法打开工作空间', 'Could not open workspace'),
      detail: error instanceof Error && error.name === 'WorkspaceSchemaTooNewError' ? error.message : startupStage === 'kernel'
        ? mainLocalize('本地服务不可用。请检查应用是否安装完整。', 'Local service unavailable. Check the app installation.')
        : mainLocalize('无法读取工作空间，请检查文件位置、访问权限和可用空间。', 'Check file location, permissions and available space.'),
      buttons: [mainLocalize('重新启动', 'Restart'), mainLocalize('退出', 'Quit')], cancelId: 1
    })
    if (result.response === 0) app.relaunch()
    app.quit()
    return
  }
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
    const workspacePath = getDatabaseInfo().path
    const completedAt = new Date(focus.endsAt).toISOString()
    const recordId = focus.sessionId ?? randomUUID()
    const target = mainWindow
    const completion = { cardId: focus.cardId, targetType: focus.targetType || 'card' as const,
      endsAt: focus.endsAt, durationMs: focus.durationMs, completedAt, recordId }
    const notifyRenderer = (): void => {
      if (target && !target.isDestroyed() && !target.webContents.isLoadingMainFrame()) {
        target.webContents.send('focus:completed', { ...focus, completedAt, recordId })
      }
    }
    void kernelWriter.completeFocusSession(completion).then((applied) => {
      if (!applied) return
      notifyRenderer()
      showFocusCompletionNotification(() => {
        showWindow()
        const window = mainWindow
        if (!window || window.isDestroyed()) return
        const send = (): void => window.webContents.send('reminder:open-card', completion.cardId, 'open',
          workspacePath === getDatabaseInfo().path ? completion.targetType : 'otherWorkspace')
        if (window.webContents.isLoadingMainFrame()) window.webContents.once('did-finish-load', send)
        else send()
      })
    }).catch(error => console.error('Could not complete focus session', error))
  }
  const refreshWindowsTray = createWindowsTray(dockStatusBarIcon, showWindow, () => openInbox(appIconPath),
    action => performDockAction(action))
  const refreshFocusSurfaces = (): void => {
    updateFocusSurfaces(dockStatusBarIcon, appIconPath, performDockAction, showWindow, completeFocus)
    refreshWindowsTray()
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
      if (!kernelWriter.canSaveFocusState(focus)) return false
      void kernelWriter.saveFocusState(focus).catch(error => console.error('Could not persist focus session', error))
      return true
    }
  )
  const openQuickInbox = (): void => openInbox(appIconPath)

  // The kernel delivers one event per occurrence in a synchronous loop.
  // Preserve order, but let the renderer hydrate the entire delivery once.
  let pendingRecurrence: { target: NonNullable<typeof mainWindow>; path: string; changes: RemoteEntityChange[] } | undefined
  const flushRecurrence = (): void => {
    const batch = pendingRecurrence
    pendingRecurrence = undefined
    if (!batch || batch.target !== mainWindow || batch.target.isDestroyed() ||
        batch.target.webContents.isDestroyed() || batch.path !== getDatabaseInfo().path) return
    batch.target.webContents.send('workspace:entities-changed', batch.changes, false)
  }
  kernelWriter = new KernelWriteRuntime({
    freeEdition: () => !getPurchaseStatus().isPro,
    executable: kernelExecutable(),
    getWorkspacePath: () => getDatabaseInfo().path,
    getTagRecordVersion: (tagId) => loadTagRecordVersion(tagId),
    getProjectRecordVersion: (projectId) => loadProjectRecordVersion(projectId),
    getKanbanRecordVersion: (kanbanId) => loadKanbanRecordVersion(kanbanId),
    getCardMutationMetadata: (cardId) => loadCardKernelMutationMetadata(cardId),
    getHabitRecordVersion: (habitId) => loadHabitRecordVersion(habitId),
    onEventGap: () => {
      scheduleRecurrenceForegroundCheck()
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('workspace:entities-changed', [{
          entityType: 'app_state', entityId: 'kernel-event-gap', operation: 'patch', fields: ['*']
        }])
      }
    },
    onEvent: (event) => {
      // A rule may change after its page was scanned. Coalesce commits, including while hidden.
      if (!event.commandId?.startsWith('desktop-recurrence:') &&
          ['card', 'project', 'kanban'].includes(event.entityType) &&
          (event.operation === 'created' || event.changedFields.some(field =>
            /^(?:[*]|repeat|cardType|status|executionStatus|lifecycleStatus|deletedAt|archivedAt)/.test(field)))) {
        scheduleRecurrenceForegroundCheck()
      }
      // The note IPC already returns the committed revision and invalidates
      // projections. Echoing that same save remounts the active editor.
      if (event.entityType === 'note_document' && event.commandId?.startsWith('desktop-note:')) return
      const target = mainWindow
      if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
      const change: RemoteEntityChange = {
        entityType: event.entityType === 'kanban' ? 'board' : event.entityType,
        entityId: event.entityId,
        operation: event.operation === 'created' ? 'upsert' : event.operation === 'updated' ? 'patch' : 'delete',
        projectId: event.projectId,
        boardId: event.kanbanId,
        fields: event.changedFields
      }
      if (!event.commandId?.startsWith('desktop-recurrence:')) {
        flushRecurrence()
        target.webContents.send('workspace:entities-changed', [change], true)
        return
      }
      if (event.entityType === 'card' && event.operation === 'created') change.generatedOccurrence = true
      const path = getDatabaseInfo().path
      if (pendingRecurrence?.target !== target || pendingRecurrence.path !== path) {
        pendingRecurrence = { target, path, changes: [] }
        queueMicrotask(flushRecurrence)
      }
      pendingRecurrence.changes.push(change)
    }
  })
  configureWorkspacePreparation(path => kernelWriter.prepareWorkspace(path))
  console.info('[kernel] Go workspace runtime selected')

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
    scheduleRecurrenceCheck: scheduleRecurrenceForegroundCheck,
    refreshReminders: refreshReminderScheduler,
    refreshSyncTransport: refreshConfiguredSyncTransport,
    suspendSyncTransport,
    loadSyncConnection: loadSyncConnectionInfo,
    configureS3Sync,
    listRemoteSyncWorkspaces,
    importRemoteSyncWorkspace,
    deleteRemoteSyncWorkspace,
    loadWorkspaceSyncSettings,
    setWorkspaceSyncEnabled,
    requestSyncNow,
    loadSyncRuntimeState,
    disconnectSyncConnection,
    kernelWriter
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
  }, app.getPath('userData'), kernelWriter, () => getPurchaseStatus().isPro)
  onEntitlementChanged(isPro => {
    if (!isPro) suspendSyncTransport()
    else void refreshConfiguredSyncTransport().catch(error => console.error('Could not resume sync', error))
  })
  installMacHelpMenu(() => kernelWriter.loadSyncStatus())
  createMainWindow(appIconPath)
  closeWelcome()
  startReminderScheduler((cardId, action) => {
    showMainWindow(() => createMainWindow(appIconPath))
    const target = mainWindow
    if (!target || target.isDestroyed()) return
    const send = (): void => target.webContents.send('reminder:open-card', cardId, action)
    if (target.webContents.isLoadingMainFrame()) target.webContents.once('did-finish-load', send)
    else send()
  }, () => {
    const target = mainWindow
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
    target.webContents.send('reminder:activity-changed')
  }, kernelWriter)
  scheduleRecurrenceForegroundCheck()
  scheduleRecurrenceMinuteCheck()
  // Credential lookup and transport setup are deliberately after first-window
  // creation. Installing a transport schedules, rather than awaits, network I/O.
  void refreshConfiguredSyncTransport().catch((error) => console.error('Could not configure workspace sync', error))
  if (!app.isPackaged) console.info(`[startup] main window requested in ${(performance.now() - startupReadyAt).toFixed(1)}ms`)

  registerInboxShortcut(initialState.shortcuts.inbox, openQuickInbox)
  const initialFocusDockState = initialState.focus && !initialState.focus.untimed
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

  powerMonitor.on('resume', handleSystemResume)
  let purchaseFocusRefreshTimer: ReturnType<typeof setTimeout> | null = null
  app.on('browser-window-focus', () => {
    foregroundSettlingUntil = Date.now() + 300
    noteSyncForegroundTransition()
    scheduleRecurrenceForegroundCheck()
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
    if (recurrenceForegroundTimer) clearTimeout(recurrenceForegroundTimer)
    recurrenceForegroundTimer = null
    if (!purchaseFocusRefreshTimer) return
    clearTimeout(purchaseFocusRefreshTimer)
    purchaseFocusRefreshTimer = null
  })

  app.on('second-instance', () => showMainWindow(() => createMainWindow(appIconPath)))

  app.on('activate', () => {
    showWindow()
    refreshReminderScheduler()
  })
}).catch((error) => {
  console.error('Failed to initialize application storage', error)
  dialog.showErrorBox(
    mainLocalize('无法启动移山看板', 'Could not start Yishan Kanban'),
    mainLocalize('无法打开工作空间数据。请确认工作空间文件夹仍然存在，并允许移山看板访问该文件夹，然后重新启动应用。',
      'Check that the workspace folder exists and Yishan Kanban has permission to open it, then restart the app.')
  )
  app.quit()
})

app.on('before-quit', () => {
  setAppQuitting(true)
})

app.on('will-quit', () => {
  // The save handshake may cancel quitting. Keep writers and schedulers alive
  // until closure is actually approved, including while final drafts drain.
  powerMonitor.off('resume', handleSystemResume)
  stopRecurrenceScheduler()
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
