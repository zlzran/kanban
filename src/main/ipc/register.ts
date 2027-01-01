import { IncompatibleKernelError } from '../kernel/kernelProcess'
import { deviceProfile } from '../system/deviceProfile'
import { findFocus } from '../../shared/utils/focusSessions'
import { focusElapsedMs, qualifiesForFocusCredit } from '../../shared/utils/focusClock'
import { interactionTiming } from '../../shared/interactionTiming'
import { withWorkspaceSyncBarrier } from '../sync/workspaceBarrier'
import { loadFocusHistory } from '../storage/focusHistory'
import { loadLocalUndo, saveLocalUndo } from '../storage/localUndo'
import { newCard } from '../../shared/normalizers/state'
import { missingVersionAssetNames } from '../storage/noteVersions'
import { createHash, randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dateTimeInputValue } from '../../shared/utils/datetime'
import { normalizeCardReminderSpecs } from '../../shared/types'
// Central IPC registration — every ipcMain.handle that this app exposes
// registers here. Dependencies come in as explicit capability parameters so
// this file stays unit-testable and import-safe from the lifecycle orchestrator.
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { mainWindow, setAppLanguage, setFocusDisplaySettings, statusBarTray } from '../system/appState'
import { mainLocalize } from '../system/localize'
import type { DockFocusState, StatusBarFocus } from '../system/appState'
import { noteLibrary } from '../storage/noteLibrary'
import { exportNotes } from './noteExport'
import * as storage from '../storage'
import { getPurchaseStatus, purchasePro, restorePurchases, loadTips, purchaseTip } from '../system/purchaseManager'
import { finishMainWindowClose } from '../windows/mainWindow'
import { newCommandId, type KernelWriteRuntime } from '../kernel/kernelWriteRuntime'
import { FREE_WORKSPACE_LIMIT, INBOX_BOARD_ID } from '../../shared/constants'
import * as projectPrivacy from '../privacy/projectPrivacy'
import { remindersMuted } from '../system/reminderMute'
import { setReminderMute, reminderSchedulingFailed } from '../system/reminderScheduler'
import { loadMacDeliveryReceipts, loadReminderSystemStatus, requestReminderPermission } from '../system/macReminderNotifications'
import { createFocusStateSync } from '../system/focusStateSync'

export interface IpcCapabilities {
  setDockMenu: (state: DockFocusState) => void
  syncFocus: (value: unknown) => StatusBarFocus | null
  registerShortcut: (accelerator: string) => { success: boolean; error?: string }
  unregisterShortcutForCapture: () => void
  restoreShortcutAfterCapture: () => boolean
  appIconPath: string
  refreshReminders: () => void
  scheduleRecurrenceCheck: () => void
  refreshSyncTransport: () => Promise<void>
  suspendSyncTransport: () => void
  loadSyncConnection: () => Promise<import('../../shared/types').SyncConnectionInfo>
  configureS3Sync: (settings: unknown) => Promise<import('../../shared/types').SyncConnectionInfo>
  listRemoteSyncWorkspaces: () => Promise<import('../../shared/types').RemoteSyncWorkspace[]>
  importRemoteSyncWorkspace: (workspaceId: unknown, progress: (value: import('../../shared/types').CloudImportProgress) => void) => Promise<string>
  deleteRemoteSyncWorkspace: (workspaceId: unknown) => Promise<boolean>
  loadWorkspaceSyncSettings: () => Promise<import('../../shared/types').WorkspaceSyncSetting[]>
  setWorkspaceSyncEnabled: (workspaceId: unknown, enabled: unknown) => Promise<boolean>
  requestSyncNow: () => Promise<boolean>
  loadSyncRuntimeState: () => import('../../shared/types').SyncRuntimeState
  disconnectSyncConnection: () => Promise<import('../../shared/types').SyncConnectionInfo>
  kernelWriter: Pick<KernelWriteRuntime, 'holdRecurrenceRule' | 'privacyAccess' | 'manageDeleted' | 'quickInbox' | 'withWorkspaceBarrier' | 'noteSnapshots' | 'mutateWorkspace' | 'loadProjectBoardShells' | 'loadBoardCardPage' | 'createProject' | 'patchProject' | 'saveProjectLifecycle' | 'permanentlyDeleteProject' | 'createKanban' | 'patchKanban' | 'restoreKanban' | 'permanentlyDeleteKanban' | 'createTag' | 'patchTag' | 'createTaskCards' | 'canPatchTaskCard' | 'patchTaskCard' | 'loadTaskStatistics' | 'loadGlobalFocusStatistics' | 'loadFocusStatistics' | 'loadCalendarCards' | 'loadScheduleCards' | 'loadOverdueCards' | 'loadImportantCards' | 'loadTagCards' | 'countTagCards' | 'loadProjectStatusCards' | 'searchWorkspace' | 'loadChildCards' | 'loadHierarchySummary' | 'loadHierarchyStatistics' | 'loadKanbanStatistics' | 'hasActiveProjectNotes' | 'delayReminder' | 'loadNoteTaskGroups' | 'loadWorkspaceCatalog' | 'loadWorkspaceSummary' | 'loadDeletionImpact' | 'loadDataManagementPage' | 'loadCardEntities' | 'loadCardContext' | 'loadCardExecutionContext' | 'loadCardExecutionContexts' | 'loadSyncConflicts' | 'loadSyncStatus' | 'resolveSyncConflict' | 'searchReferenceTargets' | 'loadBacklinks' | 'loadCardReferences' | 'resolveReference' | 'setCardReference' | 'patchAppState' | 'planTagMove' | 'assignFocus' | 'canRecordFocusCredit' | 'completeFocusSession' | 'recordFocusCredit' | 'canSaveFocusState' | 'saveFocusState' | 'reorderTaskCards' | 'restoreTaskCard' | 'permanentlyDeleteTaskCard' | 'reminderSpecs' | 'loadNowCards' | 'loadHabitStatistics' | 'loadHabitPage' | 'createHabit' | 'updateHabit' | 'setHabitLifecycle' | 'setHabitCheckin' | 'loadNoteBlockDocument' | 'noteHistory' | 'saveNoteBlockDocument'>
}

// eslint-disable-next-line max-lines-per-function
export function registerIpcHandlers(capabilities: IpcCapabilities): void {
  const { setDockMenu, syncFocus, registerShortcut, unregisterShortcutForCapture, restoreShortcutAfterCapture, appIconPath } = capabilities
  let pendingCreateLocation: { path: string; bookmark?: string } | null = null
  const syncAndPersistFocus = createFocusStateSync(syncFocus, async (focus) => {
    if (!capabilities.kernelWriter.canSaveFocusState(focus)) throw new TypeError('Invalid focus state')
    // Initial display setup must not publish an empty queue before the first cloud pull.
    if (focus === null && storage.loadStartupState().focus === null) return
    await capabilities.kernelWriter.saveFocusState(focus)
  })
  const notifyEntityChanges = (changes: import('../../shared/types').RemoteEntityChange[]): void => {
    if (changes.some(change => ['card', 'board', 'project'].includes(change.entityType)
      && change.fields?.some(field => /^(?:repeat|status|executionStatus|lifecycleStatus|deletedAt|archivedAt)/.test(field)))) {
      capabilities.scheduleRecurrenceCheck()
    }
    if (!changes.length || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
    // The second argument distinguishes the originating renderer's own commit
    // from background sync/kernel invalidations. Query surfaces still receive
    // the event, while resident state relies on the authoritative invoke result
    // and therefore records exactly one local history transition.
    mainWindow.webContents.send('workspace:entities-changed', changes, true)
  }
  let workspaceBusy = false
  function exclusiveWorkspaceOperation<Args extends unknown[], Result>(
    operation: (event: Electron.IpcMainInvokeEvent, ...args: Args) => Promise<Result>
  ) {
    return reserveWorkspaceOperation<Args, Result>((event, ...args) =>
      withWorkspaceSyncBarrier(capabilities, () => operation(event, ...args)))
  }
  // Keep native pickers mutually exclusive without suspending the live workspace.
  function reserveWorkspaceOperation<Args extends unknown[], Result>(
    operation: (event: Electron.IpcMainInvokeEvent, ...args: Args) => Promise<Result>
  ) {
    return async (event: Electron.IpcMainInvokeEvent, ...args: Args): Promise<Result> => {
      if (workspaceBusy) throw new Error(mainLocalize('请等待当前工作空间操作完成后重试。', 'Wait for the current workspace operation to finish and try again.'))
      workspaceBusy = true
      try { return await operation(event, ...args) }
      finally { workspaceBusy = false }
    }
  }
  ipcMain.handle('app:close-flush-complete', (event, requestId: unknown, saved: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window && typeof requestId === 'number' && typeof saved === 'boolean') finishMainWindowClose(window, requestId, saved)
    return true
  })

  ipcMain.handle('app:get-system-info', async () => ({
    ...await deviceProfile(app.getPath('userData')),
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch
  }))
  async function privacyAccess(input: Parameters<KernelWriteRuntime['privacyAccess']>[0]) {
    const state = await capabilities.kernelWriter.privacyAccess(input)
    const result = { ...projectPrivacy.acceptKernelPrivacy(state.unlocked), pending: state.pending }
    if (input.action !== 'state') capabilities.refreshReminders()
    return result
  }
  function unlock(password: unknown) {
    if (typeof password !== 'string') throw new Error('INVALID_PASSWORD')
    return privacyAccess({ action: 'unlock', password })
  }
  ipcMain.handle('diagnostics:interaction-samples', () => interactionTiming.snapshot())
  ipcMain.handle('privacy:get-state', () => privacyAccess({ action: 'state' }))
  ipcMain.handle('privacy:setup', async (_event, password: unknown, answers: unknown) => {
    if (!getPurchaseStatus().isPro) throw new Error(mainLocalize('隐私空间需要专业版。', 'Private space requires Pro.'))
    await projectPrivacy.setupProjectPrivacy(password, answers)
    return unlock(password)
  })
  ipcMain.handle('privacy:unlock', (_event, password: unknown, approve?: boolean) =>
    approve === true && typeof password === 'string' ? privacyAccess({ action: 'approve', password }) : unlock(password))
  ipcMain.handle('privacy:lock', () => {
    projectPrivacy.lockProjectPrivacy()
    return privacyAccess({ action: 'lock' })
  })
  ipcMain.handle('privacy:recover', async (_event, answers: unknown, password: unknown) => {
    await projectPrivacy.recoverProjectPrivacy(answers, password)
    return unlock(password)
  })
  ipcMain.handle('privacy:set-security-questions', (_event, password: unknown, answers: unknown) => projectPrivacy.setProjectPrivacySecurityQuestions(password, answers))
  ipcMain.handle('privacy:change-password', async (_event, currentPassword: unknown, newPassword: unknown) => {
    await projectPrivacy.changeProjectPrivacyPassword(currentPassword, newPassword)
    return unlock(newPassword)
  })
  ipcMain.handle('privacy:set-project', (_event, projectId: unknown, isPrivate: unknown) => {
    if (typeof projectId !== 'string' || typeof isPrivate !== 'boolean') throw new Error('INVALID_PROJECT')
    if (isPrivate && !getPurchaseStatus().isPro) throw new Error(mainLocalize('添加隐私项目需要专业版。', 'Adding private projects requires Pro.'))
    return privacyAccess({ action: 'set', projectId, isPrivate })
  })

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

  ipcMain.handle('focus:set-status-bar', async (_event, focus: unknown, language: unknown, settings: unknown) => {
    setAppLanguage(language === 'en' ? 'en' : 'zh-CN')
    const display = settings as { activeTitle?: string; pausedTitles?: unknown; dockTimerEnabled?: unknown; statusBarTimerEnabled?: unknown } | null
    setFocusDisplaySettings({
      activeCardId: (focus as { cardId?: string } | null)?.cardId,
      activeTitle: typeof display?.activeTitle === 'string' ? display.activeTitle.replace(/[\r\n]+/g, ' ').slice(0, 80) : undefined,
      pausedTitles: Array.isArray(display?.pausedTitles)
        ? display.pausedTitles.map(title => typeof title === 'string' ? title.slice(0, 80) : '') : [],
      dockTimerEnabled: display?.dockTimerEnabled !== false,
      statusBarTimerEnabled: display?.statusBarTimerEnabled !== false
    })
    await syncAndPersistFocus(focus)
    return (process.platform === 'darwin' || process.platform === 'win32') && Boolean(statusBarTray && !statusBarTray.isDestroyed())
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

  ipcMain.handle('inbox:quick-add', async (event, title: unknown, content: unknown) => {
    if (typeof title !== 'string' || typeof content !== 'string') throw new TypeError(mainLocalize('快速收件内容格式无效', 'Invalid Quick Inbox content'))
    if (!title.trim()) throw new Error(mainLocalize('标题不能为空', 'Title cannot be empty'))
    const card = await capabilities.kernelWriter.quickInbox({
      ...newCard(INBOX_BOARD_ID), title: title.trim(), titleAutoGenerated: false, content: content.trim(),
      startedAt: new Date().toISOString()
    })
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('inbox:quick-added', card)
    BrowserWindow.fromWebContents(event.sender)?.close()
    return card
  })

  ipcMain.handle('inbox:quick-close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
    return true
  })

  ipcMain.handle('boards:load', async () => {
    const startedAt = performance.now()
    const path = storage.getDatabaseInfo().path
    const catalog = await capabilities.kernelWriter.loadWorkspaceCatalog().catch(error => {
      console.error('Workspace startup failed during catalog read', error)
      throw new Error(error instanceof IncompatibleKernelError ? 'startup_incompatible' : 'startup_catalog')
    })
    if (path !== storage.getDatabaseInfo().path) throw new Error(mainLocalize('工作空间已切换，请重试。', 'Workspace changed. Please retry.'))
    const state = storage.loadInitialBoardState(catalog)
    if (is.dev) console.info(`[startup] initial workspace batch loaded in ${(performance.now() - startedAt).toFixed(1)}ms (${state.boards.length} kanbans; ${state.boards.reduce((count, board) => count + board.cards.length, 0)} cards; deferred=${state.deferredBoardIds?.length || 0}; cursors=${Object.values(state.boardPageCursors || {}).filter(Boolean).length})`)
    return state
  })
  ipcMain.handle('boards:save-visit-history', (_event, history: unknown) => storage.saveVisitHistory(history))

  ipcMain.handle('boards:load-project-board-shells', async (_event, projectId: unknown, idle?: boolean) => {
    if (typeof projectId === 'string') {
      return capabilities.kernelWriter.loadProjectBoardShells(projectId, idle === true)
    }
    throw new TypeError('Invalid input')
  })

  ipcMain.handle('boards:load-card-page', async (_event, boardId: unknown, cursor: unknown, limit: unknown, query: unknown) => {
    if (typeof boardId !== 'string') throw new TypeError('Invalid input')
    return await capabilities.kernelWriter.loadBoardCardPage(boardId,cursor as import('../../shared/types').BoardCardPageCursor|null,Number(limit)||30,query as import('../../shared/types').BoardCardPageQuery)
  })
  ipcMain.handle('cards:load-children', async (_event, parentId: unknown, cursor: unknown, limit: unknown, query: unknown) => {
    return await capabilities.kernelWriter.loadChildCards(String(parentId??''),cursor as import('../../shared/types').BoardCardPageCursor|null,Number(limit),query as import('../../shared/types').BoardCardPageQuery|null)
  })
  ipcMain.handle('notes:load-task-groups', (_event, boardId: unknown, now: unknown) => capabilities.kernelWriter.loadNoteTaskGroups(typeof boardId === 'string' ? boardId : '', typeof now === 'string' ? now : new Date().toISOString()))
  ipcMain.handle('notes:load-task-group-cards', (_event, noteId: unknown, boardId: unknown, cursor: unknown, limit: unknown, query: unknown) =>
    storage.loadNoteTaskGroupCards(noteId, boardId, cursor, limit, query))

  ipcMain.handle('workspace:search', async (_event, query: unknown, filters: unknown, cursor: unknown, limit: unknown) => {
    const scopedFilters = projectPrivacy.scopeProjectQuery(filters)
    return await capabilities.kernelWriter.searchWorkspace(String(query ?? ''), scopedFilters as import('../../shared/types').SearchFilterSettings, cursor as import('../../shared/types').SearchPageCursor | null, Number(limit))
  })
  ipcMain.handle('cards:load-context', async (_event, cardId: unknown) => {
    if (typeof cardId !== 'string') throw new TypeError('Invalid input')
    return await capabilities.kernelWriter.loadCardContext(cardId)
  })
  ipcMain.handle('cards:load-execution-context', async (_event, cardId: unknown) => {
    if (typeof cardId !== 'string') throw new TypeError('Invalid input')
    return await capabilities.kernelWriter.loadCardExecutionContext(cardId)
  })
  ipcMain.handle('cards:load-execution-contexts', async (_event, cardIds: unknown) => {
    if (!Array.isArray(cardIds)) throw new TypeError('Invalid input')
    return await capabilities.kernelWriter.loadCardExecutionContexts(cardIds.filter((id):id is string=>typeof id==='string'))
  })
  ipcMain.handle('tags:plan-move', (_event, input: import('../../shared/types').TagMove) => {
    return capabilities.kernelWriter.planTagMove(input)
  })
  ipcMain.handle('cards:load-entities', async (_event, cardIds: unknown) => {
    if (!Array.isArray(cardIds)) throw new TypeError('Invalid input')
    return await capabilities.kernelWriter.loadCardEntities(cardIds.filter((id):id is string=>typeof id==='string'))
  })
  ipcMain.handle('cards:load-hierarchy-summary', async (_event, cardId: unknown) => {
    return await capabilities.kernelWriter.loadHierarchySummary(String(cardId??''))
  })
  ipcMain.handle('cards:load-hierarchy-statistics', async (_event, cardIds: unknown, now: unknown) => {
    return await capabilities.kernelWriter.loadHierarchyStatistics(cardIds as string[],String(now??''))
  })
  ipcMain.handle('boards:load-statistics', async (_event, boardIds: unknown, idle?: boolean) => {
    if (idle === true) {
      // Speculative reads must never fall back to synchronous main-thread SQL.
      if (!Array.isArray(boardIds) || boardIds.length > 16) throw new Error('Idle read unavailable')
      return capabilities.kernelWriter.loadKanbanStatistics(boardIds, true)
    }
    return capabilities.kernelWriter.loadKanbanStatistics(boardIds as string[])
  })
  ipcMain.handle('projects:has-active-notes', async (_event, projectId: unknown) => {
    return await capabilities.kernelWriter.hasActiveProjectNotes(String(projectId??''))
  })
  ipcMain.handle('workspace:load-summary', async () => {
    return await capabilities.kernelWriter.loadWorkspaceSummary()
  })
  ipcMain.handle('sync:load-status', async () => {
    return await capabilities.kernelWriter.loadSyncStatus()
  })
  ipcMain.handle('sync:get-connection', () => capabilities.loadSyncConnection())
  ipcMain.handle('sync:configure-s3', (_event, settings: unknown) => capabilities.configureS3Sync(settings))
  ipcMain.handle('sync:list-remote-workspaces', () => capabilities.listRemoteSyncWorkspaces())
  ipcMain.handle('sync:import-remote-workspace', exclusiveWorkspaceOperation((_event, workspaceId: unknown) => {
    if (!storage.getWorkspaceSyncIdentities().some(space => space.remoteWorkspaceId === workspaceId)) requireWorkspaceSlot()
    return capabilities.importRemoteSyncWorkspace(workspaceId, progress => {
      if (!_event.sender.isDestroyed()) _event.sender.send('sync:import-progress', workspaceId, progress)
    })
  }))
  ipcMain.handle('sync:delete-remote-workspace', (_event, workspaceId: unknown) => capabilities.deleteRemoteSyncWorkspace(workspaceId))
  ipcMain.handle('sync:load-workspace-settings', () => capabilities.loadWorkspaceSyncSettings())
  ipcMain.handle('sync:set-workspace-enabled', (_event, workspaceId: unknown, enabled: unknown) => capabilities.setWorkspaceSyncEnabled(workspaceId, enabled))
  ipcMain.handle('sync:run-now', () => capabilities.requestSyncNow())
  ipcMain.handle('sync:get-runtime-state', () => capabilities.loadSyncRuntimeState())
  ipcMain.handle('sync:disconnect', () => capabilities.disconnectSyncConnection())
  ipcMain.handle('sync:load-conflicts', async (_event, limit: unknown) => {
    return await capabilities.kernelWriter.loadSyncConflicts(Number(limit)||50)
  })
  ipcMain.handle('sync:resolve-conflict', async (_event, id: unknown, resolution: unknown) => {
    let change: import('../../application/sync/types').SyncEntityChange|null
    if (typeof id !== 'string' || (resolution !== 'keep_local' && resolution !== 'use_remote')) throw new TypeError('Invalid resolution')
    change = await capabilities.kernelWriter.resolveSyncConflict(id, resolution)

    if (change && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('workspace:entities-changed', [change])
    return Boolean(change) || resolution === 'keep_local'
  })
  ipcMain.handle('data-management:load-page', async (_event, lifecycle: unknown, limit: unknown, locate: unknown, after?: import('../../shared/types').DataManagementCursor) => {
    if (lifecycle !== 'archived' && lifecycle !== 'deleted') throw new TypeError('Invalid input')
    return storage.attachManagedNotes(await capabilities.kernelWriter.loadDataManagementPage(lifecycle, Number(limit), locate as {type:'project'|'board'|'card'|'habit'|'tag';id:string}|null, after))
  })
  ipcMain.handle('notes:locate-inactive', (_event, id: unknown, lifecycle: unknown) => storage.locateInactiveNote(id, lifecycle))
  ipcMain.handle('notes:manage', async (_event, action: unknown, target: unknown) => {
    if ((action !== 'restore' && action !== 'purge') || !target || typeof target !== 'object') return false
    const saved = await capabilities.kernelWriter.mutateWorkspace({ cards: { patches: [], creates: [] },
      manage: { ...target as import('../../shared/types/search').ManagedNoteTarget, action } })
    const applied = saved.status === 'applied'
    if (applied) notifyEntityChanges([{ entityType: 'card', entityId: (target as { id: string }).id,
      operation: action === 'purge' ? 'delete' : 'patch' }])
    return applied
  })
  ipcMain.handle('data-management:deletion-impact', async (_event, type: unknown, id: unknown, mergeInto?: unknown) => {
    return await capabilities.kernelWriter.loadDeletionImpact(type as 'project'|'board'|'card'|'habit'|'tag',String(id??''), typeof mergeInto === 'string' ? mergeInto : undefined)
  })
  ipcMain.handle('statistics:load-focus', async (_event, projectIds: unknown, todayStart: unknown, weekStart: unknown, monthStart: unknown, yearStart: unknown, distribution?: import('../../shared/types').FocusDistributionRange) => {
    // Keep unassigned time in the global scope. Kernel excludes both historical
    // and current private owners, including targets moved across projects.
    if (distribution && (![distribution.start, distribution.end].every(value =>
      typeof value === 'string' && Number.isFinite(Date.parse(value))) || distribution.start >= distribution.end)) {
      throw new TypeError('Invalid focus range')
    }
    if (Array.isArray(projectIds) && projectIds.every((id) => typeof id === 'string')
      && [todayStart, weekStart, monthStart, yearStart].every((value) => typeof value === 'string')) {

      return await capabilities.kernelWriter.loadFocusStatistics(
        projectIds, todayStart as string, weekStart as string, monthStart as string, yearStart as string,
        distribution, projectPrivacy.lockedPrivateProjectIds()
      )
    }
    throw new TypeError('Invalid input')
  })
  ipcMain.handle('statistics:focus-history', (_event, query) => loadFocusHistory(query, projectPrivacy.lockedPrivateProjectIds()))
  ipcMain.handle('focus:load-active', () => storage.loadStartupState().focus)
  ipcMain.handle('statistics:load-global-focus', () => capabilities.kernelWriter.loadGlobalFocusStatistics())

  ipcMain.handle('statistics:load-tasks', async (_event, projectIds: unknown, now: unknown, todayStart: unknown, weekStart: unknown, monthStart: unknown, yearStart: unknown, trend?: import('../../shared/types').TaskTrendRequest) => {
    projectIds = projectPrivacy.scopeProjectIds(projectIds)
    if (Array.isArray(projectIds) && projectIds.every((id) => typeof id === 'string')
      && [now, todayStart, weekStart, monthStart, yearStart].every((value) => typeof value === 'string')) {

      return await capabilities.kernelWriter.loadTaskStatistics(
        projectIds, now as string, todayStart as string, weekStart as string, monthStart as string, yearStart as string, trend
      )
    }
    throw new TypeError('Invalid input')
  })
  ipcMain.handle('statistics:load-habits', (_event, projectIds: unknown, todayStart: unknown, weekStart: unknown, monthStart: unknown, yearStart: unknown) => {
    const ids = projectPrivacy.scopeProjectIds(projectIds)
    const days = [new Date().toISOString(), todayStart, weekStart, monthStart, yearStart].map(value => {
      if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new TypeError('Invalid statistics period')
      return dateTimeInputValue(new Date(value)).slice(0, 10)
    })
    return capabilities.kernelWriter.loadHabitStatistics(ids, days)
  })
  ipcMain.handle('reminders:muted', () => remindersMuted())
  ipcMain.handle('reminders:set-muted', (_event, value) => setReminderMute(value))
  ipcMain.handle('reminders:upcoming', (_event, cursor) => storage.loadUpcomingReminders(cursor))
  ipcMain.handle('reminders:delay', async (_event, input) => {
    if (!storage.canDelayReminder(input)) return false
    const { id, triggerAt, minutes } = input
    const changed = await capabilities.kernelWriter.delayReminder({ id, triggerAt, minutes })
    if (changed) capabilities.refreshReminders()
    return changed
  })
  ipcMain.handle('reminders:load-card', (_event, cardId: unknown) => {
    if (typeof cardId !== 'string') throw new TypeError('Invalid card')
    return capabilities.kernelWriter.reminderSpecs(cardId)
  })
  ipcMain.handle('reminders:load-activity', async (_event, limit: unknown, verifyDelivery: unknown) => {
    const receipts = verifyDelivery === true && process.platform === 'darwin' ? await loadMacDeliveryReceipts() : []
    return storage.loadReminderActivity(limit, receipts)
  })
  ipcMain.handle('reminders:mark-activity-read', (_event, scope) => storage.markReminderActivityRead(scope))
  ipcMain.handle('reminders:clear-activity', (_event, scope) => storage.clearReminderActivity(scope))
  ipcMain.handle('reminders:system-status', async () => ({ ...await loadReminderSystemStatus(), schedulingFailed: reminderSchedulingFailed() }))
  ipcMain.handle('reminders:request-permission', async () => {
    const result = await requestReminderPermission()
    capabilities.refreshReminders()
    return result
  })
  ipcMain.handle('reminders:open-system-settings', async () => {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return false
    await shell.openExternal(process.platform === 'win32'
      ? 'ms-settings:notifications'
      : 'x-apple.systempreferences:com.apple.Notifications-Settings.extension')
    return true
  })
  ipcMain.handle('reminders:save-card', async (_event, cardId: unknown, specs: unknown) => {
    if (typeof cardId !== 'string') throw new TypeError('Invalid card')
    const result = await capabilities.kernelWriter.reminderSpecs(cardId, normalizeCardReminderSpecs(specs))
    capabilities.refreshReminders()
    if (result && typeof cardId === 'string') notifyEntityChanges([{
      entityType: 'reminder_settings', entityId: cardId, operation: 'patch', fields: ['*']
    }])
    return result
  })
  ipcMain.handle('habits:load-page', async (_event, start: unknown, end: unknown, projectIds: unknown, statisticsRange: unknown, statisticsEnd: unknown, habitId: unknown) => {
    const includeUnassigned = Array.isArray(projectIds) && projectIds.length === 0
    const scopedIds = projectPrivacy.scopeProjectIds(projectIds)
    if (typeof start === 'string' && typeof end === 'string') {
      return capabilities.kernelWriter.loadHabitPage(start, end, statisticsRange, statisticsEnd, scopedIds, includeUnassigned, typeof habitId === 'string' ? habitId : undefined)
    }
    throw new TypeError('Invalid input')
  })
  ipcMain.handle('habits:create', async (_event, input: unknown) => {
    return capabilities.kernelWriter.createHabit(input as import('../../shared/types').HabitInput)
  })
  ipcMain.handle('habits:update', async (_event, id: unknown, input: unknown, version: unknown) => {
    if (typeof id === 'string' && typeof version === 'number' && Number.isSafeInteger(version) && version > 0)
      return capabilities.kernelWriter.updateHabit(id, input as import('../../shared/types').HabitInput, version)
    throw new TypeError('Invalid input')
  })
  ipcMain.handle('habits:archive', async (_event, id: unknown) => {
    if (typeof id === 'string') return capabilities.kernelWriter.setHabitLifecycle(id, true)
    throw new TypeError('Invalid input')
  })
  ipcMain.handle('habits:delete', async (_event, id: unknown) => {
    if (typeof id === 'string') return capabilities.kernelWriter.setHabitLifecycle(id, false)
    throw new TypeError('Invalid input')
  })
  ipcMain.handle('habits:set-checkin', async (_event, habitId: unknown, date: unknown, value: unknown, note: unknown, expected: unknown) => {
    if (typeof habitId !== 'string' || typeof date !== 'string' || typeof value !== 'number' || !Number.isFinite(value) || typeof note !== 'string') {
      throw new TypeError('Invalid input')
    }
    if (expected === undefined) return capabilities.kernelWriter.setHabitCheckin(habitId, date, value, note)
    if (!expected || typeof expected !== 'object' || !('value' in expected) || !('note' in expected) || !('target' in expected) ||
      typeof expected.value !== 'number' || !Number.isFinite(expected.value) || typeof expected.note !== 'string' ||
      typeof expected.target !== 'number' || !Number.isFinite(expected.target) || expected.target <= 0) throw new TypeError('Invalid input')
    return capabilities.kernelWriter.setHabitCheckin(habitId, date, value, note,
      { value: expected.value, note: expected.note, target: expected.target })
  })
  ipcMain.handle('global-cards:load-overdue', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery = projectPrivacy.scopeProjectQuery(query)
    return await capabilities.kernelWriter.loadOverdueCards(scopedQuery as import('../../shared/types').OverdueCardQuery, cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit))
  })
  ipcMain.handle('global-cards:load-important', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    return await capabilities.kernelWriter.loadImportantCards(scopedQuery as import('../../shared/types').ImportantCardQuery,cursor as import('../../shared/types').GlobalCardPageCursor|null,Number(limit))
  })
  ipcMain.handle('global-cards:load-now', (_event, query: unknown, limit: unknown) => {
    const scopedQuery = projectPrivacy.scopeProjectQuery(query)
    return capabilities.kernelWriter.loadNowCards(scopedQuery as import('../../shared/types').NowCardQuery, Number(limit))
  })
  ipcMain.handle('global-cards:load-schedule', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    return await capabilities.kernelWriter.loadScheduleCards(scopedQuery as import('../../shared/types').ScheduleCardQuery, cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit))
  })
  ipcMain.handle('global-cards:load-tag', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    return await capabilities.kernelWriter.loadTagCards(scopedQuery as import('../../shared/types').TagCardQuery,cursor as import('../../shared/types').GlobalCardPageCursor|null,Number(limit))
  })
  ipcMain.handle('global-cards:count-tag', async (_event, query: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    return await capabilities.kernelWriter.countTagCards(scopedQuery as import('../../shared/types').TagCardQuery)
  })
  ipcMain.handle('global-cards:load-project-status', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    return await capabilities.kernelWriter.loadProjectStatusCards(query as import('../../shared/types').ProjectStatusCardQuery, cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit))
  })
  ipcMain.handle('global-cards:load-calendar', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const requested = query as import('../../shared/types').CalendarCardQuery & { projectId?: string }
    const scopedQuery = projectPrivacy.scopeProjectQuery(requested)
    // Privacy expands an unrestricted query into visible projects. The system
    // inbox has no project and must survive that expansion, even if all are hidden.
    if (!requested?.projectId && !requested?.projectIds?.length && scopedQuery?.projectIds?.length) {
      scopedQuery.projectIds.unshift(INBOX_BOARD_ID)
    }
    return await capabilities.kernelWriter.loadCalendarCards(scopedQuery as import('../../shared/types').CalendarCardQuery,
      cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit))
  })
  function requireWorkspaceSlot(): void {
    if (!getPurchaseStatus().isPro && storage.getDatabaseInfo().workspaces.length >= FREE_WORKSPACE_LIMIT) {
      throw new Error(mainLocalize('免费版最多支持 2 个工作空间。升级专业版可添加更多工作空间。', 'Upgrade to Pro to add more than two workspaces.'))
    }
  }
  async function manageLifecycle(type: unknown, id: unknown, restore: boolean): Promise<boolean> {
    if (typeof id !== 'string' || !id) throw new TypeError('Invalid entity id')
    const writer = capabilities.kernelWriter
    let result: boolean
    switch (type) {
      case 'project':
        result = restore ? await writer.saveProjectLifecycle(id, null, null, !getPurchaseStatus().isPro) : await writer.permanentlyDeleteProject(id)
        break
      case 'board':
        result = restore ? await writer.restoreKanban(id) : await writer.permanentlyDeleteKanban(id)
        break
      case 'card':
        result = restore ? await writer.restoreTaskCard(id) : await writer.permanentlyDeleteTaskCard(id)
        break
      case 'habit':
      case 'tag':
        return writer.manageDeleted(type, id, restore)
      default: throw new TypeError('Invalid entity type')
    }
    if (result) capabilities.refreshReminders()
    return result
  }
  ipcMain.handle('data-management:restore', (_event, type, id) => manageLifecycle(type, id, true))
  ipcMain.handle('workspace:permanently-delete', (_event, type, id) => manageLifecycle(type, id, false))

  ipcMain.handle('boards:create', async (_event, board: unknown) => {
    const result = Boolean((await capabilities.kernelWriter.createKanban(board as import('../../shared/types').BoardMetadata)).success)

    return result
  })
  ipcMain.handle('boards:patch', async (_event, boardId: unknown, patch: unknown) => {
    const result = (await capabilities.kernelWriter.patchKanban(boardId as string, patch as import('../../shared/types').BoardMutationPatch)).success
    if (result) capabilities.refreshReminders()
    return result
  })
  const patchSharedAppState = async (key: string, patch: unknown): Promise<boolean> => {
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      return capabilities.kernelWriter.patchAppState(key, patch as Record<string, unknown>)
    }
    throw new TypeError('Invalid settings')
  }
  ipcMain.handle('settings:patch-display', async (_event, patch: unknown) => {
    const result = await patchSharedAppState('display_settings', patch)
    if (patch && typeof patch === 'object' && 'notificationPreferences' in patch) capabilities.refreshReminders()
    return result
  })
  ipcMain.handle('settings:patch-inbox', (_event, patch: unknown) => patchSharedAppState('inbox_settings',patch))
  ipcMain.handle('settings:patch-important', (_event, patch: unknown) => patchSharedAppState('important_settings',patch))
  ipcMain.handle('settings:patch-app-setting', (_event, key: unknown, patch: unknown) => typeof key==='string' ? patchSharedAppState(key,patch) : false)
  ipcMain.handle('projects:create', async (_event, project: unknown) => {
    const result = Boolean((await capabilities.kernelWriter.createProject(project as import('../../shared/types').Project, !getPurchaseStatus().isPro)).success)

    return result
  })
  ipcMain.handle('projects:patch', async (_event, projectId: unknown, patch: unknown) => {
    const result = Boolean((await capabilities.kernelWriter.patchProject(projectId as string, patch as import('../../shared/types').ProjectMutationPatch, !getPurchaseStatus().isPro)).success)

    if (result) capabilities.refreshReminders()
    return result
  })
  ipcMain.handle('tags:create', async (_event, tag: unknown) => {
    const result = Boolean((await capabilities.kernelWriter.createTag(tag as import('../../shared/types').CardTag)).success)

    return result
  })
  ipcMain.handle('tags:move', async (_event, id: string, target: string, placement: import('../../shared/types/tag').TagPlacement) => {
    const result = await capabilities.kernelWriter.patchTag(id, {moveTargetId: target, movePlacement: placement})
    return result.tag
  })
  ipcMain.handle('tags:patch', async (_event, tagId: unknown, patch: unknown) => {
    const result = Boolean((await capabilities.kernelWriter.patchTag(tagId as string, patch as import('../../shared/types').TagMutationPatch)).success)

    return result
  })
  ipcMain.handle('history:load-local', () => loadLocalUndo())
  ipcMain.handle('history:save-local', (_event, key, data) => saveLocalUndo(key, data))
  ipcMain.handle('boards:save-navigation', (_event, lastProjectId: unknown, lastView: unknown, closedProjectIds?: unknown, pinnedProjectIds?: unknown) =>
    storage.queueLocalPreference(() => storage.saveNavigationState(lastProjectId, lastView, closedProjectIds, pinnedProjectIds)))

  ipcMain.handle('boards:patch-view-settings', async (_event, settings: unknown) => {
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) return capabilities.kernelWriter.patchAppState('tag_view_settings', settings as Record<string, unknown>)
    throw new TypeError('Invalid input')
  })

  ipcMain.handle('boards:patch-page-focus-target', (_event, pageKey: unknown, target: unknown) =>
    storage.queueLocalPreference(() => storage.patchPageFocusTarget(pageKey, target)))

  ipcMain.handle('boards:save-page-navigation', (_event, navigation: unknown) => storage.savePageNavigation(navigation))

  ipcMain.handle('boards:patch-page-filter-settings', async (_event, patch: unknown) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Invalid filter settings')
    // Only device-local edits may use the legacy writer. Shared Today fields
    // must commit with the active protocol's outbox, even in a mixed patch.
    const localOnly = Object.keys(patch).every(key => key === 'nowBoardHeights'
      || key === 'projectFocusEnabled' || key === 'projectFocusIds' || key === 'focusedProjectFilters'
      || key === 'habitProjectIds' || key === 'sidebarOrder' || key === 'sidebarPinned')
    if (localOnly) return storage.patchPageFilterSettings(patch)
    return capabilities.kernelWriter.patchAppState('page_filter_settings', patch as Record<string, unknown>)
  })

  const saveCardContent = async (cardId: unknown, content: unknown) => {
    if (typeof cardId !== 'string' || typeof content !== 'string') throw new TypeError('Invalid card content')
    return (await capabilities.kernelWriter.patchTaskCard(cardId, { content })).card
  }
  ipcMain.handle('boards:save-card-content', (_event, cardId: unknown, content: unknown) => saveCardContent(cardId, content))
  // A renderer is not allowed to finish unloading until its final note draft
  // reaches SQLite. This synchronous path is used only from beforeunload; all
  // ordinary typing continues through the asynchronous narrow write above.
  ipcMain.on('boards:flush-card-content', async (event, cardId: unknown, content: unknown) => {
    try {
      await saveCardContent(cardId, content)
      event.returnValue = true
    } catch (error) {
      console.error('Failed to flush note content before unload', error)
      event.returnValue = false
    }
  })
  ipcMain.handle('projects:save-lifecycle', async (_event, projectId: unknown, archivedAt: unknown, deletedAt: unknown) => {
    if (typeof projectId !== 'string' || (archivedAt !== null && typeof archivedAt !== 'string')
      || (deletedAt !== null && typeof deletedAt !== 'string')) throw new TypeError('Invalid project lifecycle')
    return capabilities.kernelWriter.saveProjectLifecycle(projectId, archivedAt, deletedAt, !getPurchaseStatus().isPro)
  })

  ipcMain.handle('notes:save-image', async (_event, value: unknown, mimeType: unknown) => {
    if (!(value instanceof Uint8Array) || typeof mimeType !== 'string') {
      throw new TypeError(mainLocalize('图片数据无效', 'Invalid image data'))
    }
    return storage.saveNoteImage(value, mimeType)
  })
  ipcMain.handle('notes:load-outline-folds', (_event, projectId: unknown) => storage.loadNotesOutlineFolds(projectId))
  ipcMain.handle('notes:save-outline-folds', (_event, projectId: unknown, folds: unknown) => storage.saveNotesOutlineFolds(projectId, folds))
  ipcMain.handle('notes:load-block-folds', (_event, noteId: unknown) => storage.loadNoteBlockFolds(noteId))
  ipcMain.handle('notes:save-block-folds', (_event, noteId: unknown, blockIds: unknown) => storage.saveNoteBlockFolds(noteId, blockIds))
  ipcMain.handle('notes:load-recent-references', () => storage.loadRecentNoteReferences())
  ipcMain.handle('notes:save-recent-references', (_event, targets: unknown) => storage.saveRecentNoteReferences(targets))
  // Crash drafts are local to the exact workspace, outside its backup and sync trees.
  function journal(note: string) {
    if (!note || projectPrivacy.getProjectPrivacyState().configured || !safeStorage.isEncryptionAvailable()) return
    const { workspaceId, path } = storage.getDatabaseInfo()
    const scope = createHash('sha256').update(JSON.stringify([workspaceId, path, note])).digest('hex')
    const dir = join(app.getPath('userData'), 'note-drafts')
    return { scope, dir, file: join(dir, scope) }
  }
  ipcMain.handle('notes:read-journal', (_event, id: string) => {
    const loc = journal(id)
    if (!loc) return null
    try {
      return { scope: loc.scope, data: safeStorage.decryptString(readFileSync(loc.file)) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { scope: loc.scope, data: null }
      throw error
    }
  })
  ipcMain.handle('notes:write-journal', (_event, id: string, scope: string, data: string | null) => {
    const loc = journal(id)
    if (!loc || loc.scope !== scope) return
    if (data === null) {
      rmSync(loc.file, { force: true })
      return
    }
    if (typeof data !== 'string') throw new TypeError('Invalid note')
    mkdirSync(loc.dir, { recursive: true, mode: 0o700 })
    writeFileSync(loc.file + '.tmp', safeStorage.encryptString(data), { mode: 0o600 })
    renameSync(loc.file + '.tmp', loc.file)
  })
  ipcMain.handle('notes:load-block-document', async (_event, noteId: unknown) => {
    if (typeof noteId !== 'string') throw new TypeError('Invalid note')
    return capabilities.kernelWriter.loadNoteBlockDocument(noteId)
  })
  const withLocalAssets = (version: import('../../shared/types').NoteVersion) => ({
    ...version, missingAssetNames: missingVersionAssetNames(version.assetNames)
  })
  ipcMain.handle('notes:load-versions', async (_event, noteId: unknown, cursor: unknown, limit: unknown) => {
    if (typeof noteId !== 'string') throw new TypeError('Invalid note')
    const page = await capabilities.kernelWriter.noteHistory({ action: 'list', noteId, limit: Math.trunc(Number(limit)) || 30,
      cursor: cursor as import('../../shared/types').NoteVersionPage['nextCursor'] })
    return { items: page.items.map(withLocalAssets), nextCursor: page.nextCursor }
  })
  ipcMain.handle('notes:create-version', async (_event, noteId: unknown, name: unknown) => {
    if (typeof noteId !== 'string') throw new TypeError('Invalid note')
    const page = await capabilities.kernelWriter.noteHistory({ action: 'capture', noteId, id: randomUUID(), name: typeof name === 'string' ? name : '' })
    return withLocalAssets(page.items[0])
  })
  ipcMain.handle('notes:restore-version', async (_event, noteId: unknown, versionId: unknown) => {
    if (typeof noteId !== 'string' || typeof versionId !== 'string' || !versionId) throw new TypeError('Invalid note version')
    const kernel = capabilities.kernelWriter
    const current = await kernel.loadNoteBlockDocument(noteId)
    if (!current) throw new TypeError('Invalid note')
    const restored = await kernel.saveNoteBlockDocument(noteId, { ...current, expectedRevision: current.revision }, versionId)

    if (typeof noteId === 'string') notifyEntityChanges([
      { entityType: 'note_document', entityId: noteId, operation: 'patch', fields: ['document'] },
      { entityType: 'card', entityId: noteId, operation: 'patch', fields: ['content'] }
    ])
    return restored
  })
  ipcMain.handle('notes:set-version-pinned', async (_event, noteId: unknown, versionId: unknown, pinned: unknown) => {
    if (typeof noteId !== 'string' || typeof versionId !== 'string' || typeof pinned !== 'boolean') return false
    return (await capabilities.kernelWriter.noteHistory({ action: 'pin', noteId, id: versionId, pinned })).changed
  })
  ipcMain.handle('notes:delete-version', async (_event, noteId: unknown, versionId: unknown) => {
    if (typeof noteId !== 'string' || typeof versionId !== 'string') return false
    return (await capabilities.kernelWriter.noteHistory({ action: 'delete', noteId, id: versionId })).changed
  })
  ipcMain.handle('notes:search-reference-targets', (_event, query: unknown, limit: unknown) => capabilities.kernelWriter.searchReferenceTargets(typeof query === 'string' ? query : '', Math.min(30, Math.max(1, Math.floor(Number(limit) || 12)))))
  ipcMain.handle('notes:load-backlinks', async (_event, targetType: unknown, targetId: unknown) => {
    return await capabilities.kernelWriter.loadBacklinks(targetType as 'note'|'note_block'|'card',String(targetId??''))
  })
  ipcMain.handle('cards:load-references', async (_event, cardId: unknown) => {
    return await capabilities.kernelWriter.loadCardReferences(String(cardId??''))
  })
  ipcMain.handle('references:resolve-target', async (_event, targetType: unknown, targetId: unknown) => {
    return await capabilities.kernelWriter.resolveReference(targetType as 'note'|'note_block'|'card',String(targetId??''))
  })
  ipcMain.handle('cards:add-reference', async (_event, cardId: unknown, targetType: unknown, targetId: unknown, kind: unknown) => {
    if (kind != null && typeof kind !== 'string') throw new TypeError('Invalid reference kind')
    const result = await capabilities.kernelWriter.setCardReference(String(cardId ?? ''), targetType as 'note'|'note_block'|'card',
      String(targetId ?? ''), true, kind ?? undefined)
    if (result && typeof cardId === 'string') notifyEntityChanges([{ entityType: 'card', entityId: cardId, operation: 'patch', fields: ['referenceCount'] }])
    return result
  })
  ipcMain.handle('cards:remove-reference', async (_event, cardId: unknown, targetType: unknown, targetId: unknown, kind: unknown) => {
    if (kind != null && typeof kind !== 'string') throw new TypeError('Invalid reference kind')
    const result = await capabilities.kernelWriter.setCardReference(String(cardId ?? ''), targetType as 'note'|'note_block'|'card',
      String(targetId ?? ''), false, kind ?? undefined)
    if (result && typeof cardId === 'string') notifyEntityChanges([{ entityType: 'card', entityId: cardId, operation: 'patch', fields: ['referenceCount'] }])
    return result
  })
  ipcMain.handle('notes:save-block-document', async (_event, noteId: unknown, input: unknown) => {
    if (typeof noteId !== 'string' || !input || typeof input !== 'object') throw new TypeError('Invalid note')
    if ('removedBoundTasks' in input && !('expectedRevision' in input)) throw new TypeError('Missing note revision')
    const before = new Set(storage.loadBoundTaskIdsForNote(noteId))
    // Select the writer before dispatch. A lost response may follow a successful commit.
    const committed = await capabilities.kernelWriter.saveNoteBlockDocument(noteId, input as import('../../shared/types').SaveNoteBlockDocumentInput, undefined, true)
    if (committed.updatedBoundTasks?.length) {
      capabilities.refreshReminders()
      notifyEntityChanges(committed.updatedBoundTasks.map(task => ({
        entityType: 'card', entityId: task.id, boardId: task.boardId, operation: 'patch',
        fields: ['title', 'content', 'status', 'executionStatus', 'statusChangedAt']
      })))
    }
    if (committed.deletedBoundTasks?.length) {
      capabilities.refreshReminders()
      notifyEntityChanges(committed.deletedBoundTasks.map(task => ({
        entityType: 'card', entityId: task.id, boardId: task.boardId, operation: 'patch',
        fields: ['status', 'lifecycleStatus', 'statusBeforeDelete', 'statusChangedAt']
      })))
    }
    const after = new Set(storage.loadBoundTaskIdsForNote(noteId))
    const affected = [...new Set([...before, ...after])].filter((taskId) => before.has(taskId) !== after.has(taskId))
    notifyEntityChanges([
      { entityType: 'card', entityId: noteId, operation: 'patch', fields: ['content'] },
      ...affected.map((entityId) => ({ entityType: 'card' as const, entityId, operation: 'patch' as const,
        fields: ['sourceNoteId', 'sourceNoteBlockId', 'sourceNoteMissing'] }))
    ])
    return { ...committed, ...(affected.length ? { affectedSourceTaskIds: affected } : {}) }
  })
  ipcMain.on('notes:flush-block-document', async (event, noteId: unknown, input: unknown) => {
    try {
      if (typeof noteId !== 'string' || !input || typeof input !== 'object') throw new TypeError('Invalid note')
      await capabilities.kernelWriter.saveNoteBlockDocument(noteId, input as import('../../shared/types').SaveNoteBlockDocumentInput)
      event.returnValue = true
    } catch (error) {
      console.error('Failed to flush block note before unload', error)
      event.returnValue = false
    }
  })

  ipcMain.handle('cards:create', async (_event, cards: unknown) => {
    const typedCards = Array.isArray(cards) ? cards as import('../../shared/types').BoardCard[] : []
    const result = await capabilities.kernelWriter.createTaskCards(typedCards)
    if (typedCards.some(card => card.availableAt || card.dueAt)) capabilities.refreshReminders()
    return result.success
  })

  const recurrenceEditors = new Map<string, () => void>()
  ipcMain.handle('cards:recurrence-editor', ({ sender }, token: string, id: string | null) => {
    if (sender !== mainWindow?.webContents || typeof token !== 'string' || !token) return
    if (id === null) return recurrenceEditors.get(token)?.()
    if (typeof id !== 'string' || !id || recurrenceEditors.has(token)) return
    const release = capabilities.kernelWriter.holdRecurrenceRule(id)
    const finish = (): void => {
      if (!recurrenceEditors.delete(token)) return
      sender.off('destroyed', finish)
      sender.off('render-process-gone', finish)
      sender.off('did-start-loading', finish)
      release()
      capabilities.scheduleRecurrenceCheck()
    }
    recurrenceEditors.set(token, finish)
    sender.once('destroyed', finish)
    sender.once('render-process-gone', finish)
    sender.once('did-start-loading', finish)
  })
  ipcMain.handle('cards:apply-mutation-batch', async (_event, batch: unknown) => {
    if (!batch || typeof batch !== 'object' || Array.isArray(batch)) throw new TypeError('Invalid mutation batch')
    const typedBatch = batch && typeof batch === 'object' && !Array.isArray(batch)
      ? batch as import('../../shared/types').CardMutationBatch
      : { patches: [], creates: [] }
    const result = await capabilities.kernelWriter.mutateWorkspace({ cards: typedBatch }, true)
    const createdIds = new Set(typedBatch.creates.map((card) => card.id))
    if (typedBatch.creates.some(card => card.repeatEnabled) || typedBatch.completeOccurrence) capabilities.scheduleRecurrenceCheck()
    if (typedBatch.completeOccurrence) for (const card of result.cards) createdIds.add(card.id)
    const positionedIds = new Set((typedBatch.positions || []).map((position) => position.id))
    notifyEntityChanges([
      ...result.cards.map((card) => ({
        entityType: 'card' as const,
        entityId: card.id,
        operation: createdIds.has(card.id) ? 'upsert' as const : 'patch' as const,
        boardId: card.boardId,
        fields: createdIds.has(card.id)
          ? ['*']
          : [...new Set([
              ...Object.keys(typedBatch.patches.find((item) => item.cardId === card.id)?.patch || {}),
              ...(positionedIds.has(card.id) ? ['boardId', 'parentId', 'sort'] : [])
            ])]
      })),
      ...result.deletedIds.map((entityId) => ({ entityType: 'card' as const, entityId, operation: 'delete' as const })),
      ...result.affectedSourceTaskIds.map((entityId) => ({
        entityType: 'card' as const, entityId, operation: 'patch' as const, fields: ['sourceNoteMissing']
      })),
      ...result.affectedRecurrenceTaskIds.map((entityId) => ({
        entityType: 'card' as const, entityId, operation: 'patch' as const,
        fields: ['repeatInstance', 'generatedByRuleId', 'triggerAt', 'repeatCycleInterval', 'repeatCycleUnit']
      }))
    ])
    capabilities.refreshReminders()
    return result
  })

  ipcMain.handle('workspace:apply-mutation-batch', async (_event, batch: unknown) => {
    if (!batch || typeof batch !== 'object' || Array.isArray(batch)) throw new TypeError('Invalid mutation batch')
    const typedBatch = batch && typeof batch === 'object' && !Array.isArray(batch)
      ? batch as import('../../shared/types').WorkspaceMutationBatch
      : { cards: { patches: [], creates: [] } }
    const result = await capabilities.kernelWriter.mutateWorkspace({
      ...typedBatch, freeEdition: !getPurchaseStatus().isPro
    }, true)
    const createdIds = new Set(typedBatch.cards.creates.map((card) => card.id))
    if (typedBatch.cards.creates.some(card => card.repeatEnabled)) capabilities.scheduleRecurrenceCheck()
    const positionedIds = new Set((typedBatch.cards.positions || []).map((position) => position.id))
    notifyEntityChanges([
      ...(typedBatch.projectLifecycles || []).map((item) => ({
        entityType: 'project' as const, entityId: item.projectId, operation: 'patch' as const,
        fields: ['archivedAt', 'deletedAt']
      })),
      ...(typedBatch.projects || []).map((item) => ({
        entityType: 'project' as const, entityId: item.projectId, operation: 'patch' as const,
        fields: Object.keys(item.patch)
      })),
      ...(typedBatch.projectCreates || []).map((project) => ({
        entityType: 'project' as const, entityId: project.id, operation: 'upsert' as const, fields: ['*']
      })),
      ...(typedBatch.boards || []).map((item) => ({
        entityType: 'board' as const, entityId: item.boardId, operation: 'patch' as const,
        fields: Object.keys(item.patch)
      })),
      ...(typedBatch.boardCreates || []).map((board) => ({
        entityType: 'board' as const, entityId: board.id, operation: 'upsert' as const,
        projectId: board.projectId, fields: ['*']
      })),
      ...(typedBatch.tags || []).map((item) => ({
        entityType: 'tag' as const, entityId: item.tagId, operation: 'patch' as const,
        fields: Object.keys(item.patch)
      })),
      ...(typedBatch.tagCreates || []).map((tag) => ({
        entityType: 'tag' as const, entityId: tag.id, operation: 'upsert' as const, fields: ['*']
      })),
      ...(typedBatch.appStates || []).map((item) => ({
        entityType: 'app_state' as const, entityId: item.key, operation: 'patch' as const,
        fields: Object.keys(item.patch)
      })),
      ...result.permanentlyDeleted.map((item) => ({
        entityType: item.type, entityId: item.id, operation: 'delete' as const, fields: ['*']
      })),
      ...result.cards.map((card) => ({
        entityType: 'card' as const, entityId: card.id,
        operation: createdIds.has(card.id) ? 'upsert' as const : 'patch' as const,
        boardId: card.boardId,
        fields: createdIds.has(card.id) ? ['*'] : [...new Set([
          ...Object.keys(typedBatch.cards.patches.find((item) => item.cardId === card.id)?.patch || {}),
          ...(positionedIds.has(card.id) ? ['boardId', 'parentId', 'sort'] : [])
        ])]
      })),
      ...result.deletedIds.map((entityId) => ({ entityType: 'card' as const, entityId, operation: 'delete' as const })),
      ...result.affectedSourceTaskIds.map((entityId) => ({
        entityType: 'card' as const, entityId, operation: 'patch' as const, fields: ['sourceNoteMissing']
      })),
      ...result.affectedRecurrenceTaskIds.map((entityId) => ({
        entityType: 'card' as const, entityId, operation: 'patch' as const,
        fields: ['repeatInstance', 'generatedByRuleId', 'triggerAt', 'repeatCycleInterval', 'repeatCycleUnit']
      }))
    ])
    capabilities.refreshReminders()
    return result
  })

  ipcMain.handle('notes:metadata-batch', (_event, ids: unknown) => capabilities.kernelWriter.noteSnapshots(ids))
  ipcMain.handle('notes:metadata', async (_event, id: unknown) => (await capabilities.kernelWriter.noteSnapshots([id]))[0])
  ipcMain.handle('notes:load-path', (_event, id: unknown) => storage.loadNotePath(id))
  ipcMain.handle('notes:library', (_event, query: import('../../shared/noteLibrary').LibraryQuery) =>
    projectPrivacy.scopeProjectIds([query.projectId]).includes(query.projectId) ? noteLibrary(query) : [])
  ipcMain.handle('notes:export', (_event, query: import('../../shared/noteLibrary').NoteExport) => exportNotes(query, id => capabilities.kernelWriter.loadNoteBlockDocument(id)))
  ipcMain.handle('notes:home-ids', (_event, projectId: unknown) => storage.loadNoteHomeIds(projectId))
  ipcMain.handle('notes:outline-page', (_event, input: unknown) => storage.loadNoteOutlinePage(input))
  ipcMain.handle('notes:create', async (_event, input: unknown) => {
    const outline = input as import('../../shared/types').CreateNotesCommand
    if (!Array.isArray(outline?.entries) || 'id' in outline) throw new TypeError('Invalid note creation')
    const { notes } = await capabilities.kernelWriter.mutateWorkspace({ cards: { patches: [], creates: [] }, outline })
    notifyEntityChanges(notes.map(note => ({
      entityType: 'card', entityId: note.id, operation: 'upsert', boardId: note.boardId, fields: ['*']
    })))
    return notes
  })
  ipcMain.handle('notes:move', async (_event, input: unknown) => {
    const outline = input as import('../../shared/types').MoveNoteCommand
    if (!outline?.id || 'entries' in outline) throw new TypeError('Invalid note move')
    const { status, sort, changed } = await capabilities.kernelWriter.mutateWorkspace({ cards: { patches: [], creates: [] }, outline })
    const result = { status, sort, changed }
    if (result.status === 'applied') {
      const command = input as import('../../shared/types').MoveNoteCommand
      notifyEntityChanges(result.changed.map(({ id }) => ({
        entityType: 'card', entityId: id, operation: 'patch', boardId: command.boardId,
        fields: id === command.id ? ['boardId', 'parentId', 'sort'] : ['boardId']
      })))
    }
    return result
  })

  ipcMain.handle('notes:update-metadata', async (_event, id: unknown, command: unknown, expected: unknown) => {
    if (typeof id !== 'string' || typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1
      || !command || typeof command !== 'object') throw new TypeError('Invalid note metadata')
    const saved = await capabilities.kernelWriter.mutateWorkspace({
      cards: { creates: [], patches: [] },
      note: { ...command as import('../../shared/types').NoteMetadataCommand, id, expectedVersion: expected }
    })
    const result = { status: saved.status, note: saved.notes[0], fields: saved.fields,
      affectedSourceTaskIds: saved.affectedSourceTaskIds }
    if (result.status === 'applied' && result.fields.length) {
      notifyEntityChanges([
        { entityType: 'card', entityId: result.note.id, boardId: result.note.boardId, operation: 'patch', fields: result.fields },
        ...result.affectedSourceTaskIds.map(entityId => ({
          entityType: 'card' as const, entityId, operation: 'patch' as const, fields: ['sourceNoteMissing']
        }))
      ])
    }
    return result
  })

  ipcMain.handle('cards:patch', async (_event, cardId: unknown, patch: unknown, expectedVersion: unknown) => {
    const typedId = typeof cardId === 'string' ? cardId : ''
    const typedPatch = patch && typeof patch === 'object' && !Array.isArray(patch)
      ? patch as import('../../shared/types').CardMutationPatch : {}
    const useSinglePatch = typedPatch.lifecycleStatus !== 'deleted' && typedPatch.status !== 'deleted'
      && capabilities.kernelWriter.canPatchTaskCard(typedId, typedPatch)
    let result: import('../../shared/types').CardMutationResult
    if (useSinglePatch) {
      result = await capabilities.kernelWriter.patchTaskCard(typedId, typedPatch,
        expectedVersion == null ? undefined : Number(expectedVersion))
      if (result.status === 'conflict') return result
    } else {
      const saved = await capabilities.kernelWriter.mutateWorkspace({
        single: true, cards: { creates: [], patches: [{ cardId: typedId, patch: typedPatch,
          expectedVersion: expectedVersion == null ? undefined : Number(expectedVersion) }] }
      })
      if (saved.status === 'conflict') return { status: 'conflict', card: saved.cards[0] }
      result = { status: 'applied', card: saved.cards[0], sourceNoteRevision: saved.sourceNoteRevisions[0]?.revision,
        affectedSourceTaskIds: saved.affectedSourceTaskIds, affectedRecurrenceTaskIds: saved.affectedRecurrenceTaskIds }
    }
    if (['availableAt', 'dueAt', 'status', 'executionStatus', 'lifecycleStatus'].some((key) => key in typedPatch)) capabilities.refreshReminders()
    const fields = patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.keys(patch) : ['*']
    const committedChanges: import('../../shared/types').RemoteEntityChange[] = []
    if (!useSinglePatch) committedChanges.push({ entityType: 'card', entityId: result.card.id, operation: 'patch', boardId: result.card.boardId, fields })
    committedChanges.push(...(result.affectedSourceTaskIds || []).map((entityId) => ({
      entityType: 'card' as const, entityId, operation: 'patch' as const, fields: ['sourceNoteMissing']
    })), ...(result.affectedRecurrenceTaskIds || []).map((entityId) => ({
      entityType: 'card' as const, entityId, operation: 'patch' as const, boardId: result.card.boardId,
      fields: ['repeatInstance', 'generatedByRuleId', 'triggerAt', 'repeatCycleInterval', 'repeatCycleUnit']
    })))
    notifyEntityChanges(committedChanges)
    return result
  })
  ipcMain.handle('boards:delete-cards', async (_event, cardIds: unknown) => {
    if (!Array.isArray(cardIds)) throw new TypeError('Invalid deletion')
    const result = await capabilities.kernelWriter.mutateWorkspace({ cards: { creates: [], patches: [], deletes: cardIds } })
    capabilities.refreshReminders()
    notifyEntityChanges(result.deletedIds.map(entityId => ({ entityType: 'card' as const, entityId, operation: 'delete' as const })))
    return true
  })
  ipcMain.handle('focus:finish-completed-card', async (_event, id: unknown, sessionId: unknown, endsAt: unknown) => {
    if (typeof id !== 'string' || !id || typeof endsAt !== 'number' || !Number.isFinite(endsAt)) throw new TypeError('Invalid focus target')
    const head = storage.loadStartupState().focus
    const item = findFocus(head, id)
    if (!item || item.sessionId !== sessionId || item.endsAt !== endsAt) return 'stale'
    const now = Date.now()
    const applied = await capabilities.kernelWriter.completeFocusSession({
      recordId: item.sessionId ?? randomUUID(), cardId: id, targetType: 'card',
      paused: item !== head, endsAt, durationMs: item.durationMs, completedAt: new Date(now).toISOString()
    })
    if (!applied) return 'stale'
    return item.untimed || qualifiesForFocusCredit(focusElapsedMs(item, now)) ? 'recorded' : 'short'
  })
  ipcMain.handle('focus:record-credit', async (_event, record: unknown) => {
    if (!capabilities.kernelWriter.canRecordFocusCredit(record)) throw new TypeError('Invalid focus record')
    return capabilities.kernelWriter.recordFocusCredit(record)
  })
  ipcMain.handle('focus:search-allocation-targets', (_event, query: unknown, projectIds: unknown, limit: unknown, boardId: unknown, offset: unknown) =>
    storage.searchFocusAllocationTargets(query, projectPrivacy.scopeProjectIds(projectIds), limit, boardId, offset))
  ipcMain.handle('focus:assign-global-record', async (_event, recordId: unknown, targetType: unknown, targetId: unknown) => {
    if (typeof recordId !== 'string' || typeof targetId !== 'string'
      || (targetType !== 'project' && targetType !== 'board' && targetType !== 'card')) throw new TypeError('Invalid focus assignment')
    const result = await capabilities.kernelWriter.assignFocus({ commandId: newCommandId(), recordId, targetType, targetId })

    notifyEntityChanges([
      { entityType: 'focus_record', entityId: result.id, operation: 'upsert' },
      { entityType: result.targetType as 'project' | 'board' | 'card', entityId: result.targetId, operation: 'patch', fields: ['focusMinutes', 'pomodoroCount'] }
    ])
    return result
  })
  ipcMain.handle('boards:save-card-positions', async (_event, positions: unknown) => {
    const result = await capabilities.kernelWriter.reorderTaskCards(positions as import('../../application/kernel/contracts').KernelCardPosition[])
    if (result) capabilities.refreshReminders()
    return result
  })
  ipcMain.handle('database:get-info', (_event, versions) => storage.getDatabaseInfo(versions === true))

  ipcMain.handle('purchase:get-status', () => getPurchaseStatus())
  ipcMain.handle('purchase:list-tips', () => loadTips())
  ipcMain.handle('purchase:tip', (_event, offer: unknown) => purchaseTip(offer))
  ipcMain.handle('purchase:buy-pro', () => purchasePro())
  ipcMain.handle('purchase:restore', () => restorePurchases())

  ipcMain.handle('workspace:choose-location', async () => {
    const result = await dialog.showOpenDialog({
      title: mainLocalize('选择新工作空间的保存位置', 'Choose where to save the new workspace'),
      buttonLabel: mainLocalize('选择此位置', 'Choose this location'),
      properties: ['openDirectory', 'createDirectory'],
      securityScopedBookmarks: true
    })
    if (result.canceled || result.filePaths.length === 0) return null
    pendingCreateLocation = { path: result.filePaths[0], ...(result.bookmarks?.[0] ? { bookmark: result.bookmarks[0] } : {}) }
    return pendingCreateLocation.path
  })
  ipcMain.handle('workspace:create', exclusiveWorkspaceOperation(async (_event, name: string, parentDirectory?: string) => {
    requireWorkspaceSlot()
    const info = storage.getDatabaseInfo()
    const useDefault = !parentDirectory || parentDirectory === info.defaultWorkspaceDirectory
    if (!useDefault && pendingCreateLocation?.path !== parentDirectory) throw new Error(mainLocalize('请重新选择工作空间保存位置', 'Please choose the workspace location again'))
    const state = useDefault
      ? await storage.createWorkspace(name)
      : await storage.createWorkspaceAt(name, parentDirectory, pendingCreateLocation?.bookmark)
    pendingCreateLocation = null
    return { info: storage.getDatabaseInfo(), state }
  }))
  ipcMain.handle('workspace:switch', exclusiveWorkspaceOperation(async (_event, id: string) => {
    const state = await storage.switchWorkspace(id).catch(error => {
      if (error instanceof storage.WorkspaceUpgradeCancelled) throw new Error(mainLocalize('已取消升级，仍使用原工作空间。', 'Upgrade cancelled. The current workspace remains open.'))
      if (error instanceof Error && error.name === 'WorkspaceSchemaTooNewError') throw error
      console.error('Could not switch workspace', error)
      throw new Error(error instanceof IncompatibleKernelError
        ? mainLocalize('本地服务版本不兼容，请完整退出并重新打开应用。', 'Local service version mismatch. Quit and reopen the app.')
        : mainLocalize('工作空间未打开，请检查文件位置和访问权限，或重新启动应用。', 'Check file location and permissions or restart the app.'))
    })
    try { capabilities.refreshReminders() }
    catch (error) { console.error('Could not refresh reminders after switching', error) }
    return { info: storage.getDatabaseInfo(), state }
  }))
  ipcMain.handle('workspace:rename', exclusiveWorkspaceOperation(async (_event, id: string, name: string) => {
    await storage.renameWorkspace(id, name)
    return storage.getDatabaseInfo()
  }))
  ipcMain.handle('workspace:delete', exclusiveWorkspaceOperation(async (_event, id: string) => {
    const state = await storage.deleteWorkspace(id)
    return { info: storage.getDatabaseInfo(), state }
  }))
  ipcMain.handle('workspace:import', reserveWorkspaceOperation(async () => {
    const { workspaceDirectory } = storage.getDatabaseInfo()
    const result = await dialog.showOpenDialog({
      title: mainLocalize('从本地导入工作空间', 'Import workspace from local storage'),
      buttonLabel: mainLocalize('加载此工作空间', 'Load this workspace'),
      defaultPath: workspaceDirectory,
      filters: [{ name: mainLocalize('工作空间或 ZIP 备份', 'Workspace or ZIP backup'), extensions: ['zip'] }],
      properties: ['openFile', 'openDirectory'],
      securityScopedBookmarks: true
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const selectedPath = result.filePaths[0]
    const info = storage.getDatabaseInfo()
    const replace = !getPurchaseStatus().isPro && info.workspaces.length >= FREE_WORKSPACE_LIMIT && !info.workspaces.some(space => space.path === selectedPath)
    const admitCopy = async (): Promise<boolean> => {
      if (!replace) return true
      if (info.workspaces.length > FREE_WORKSPACE_LIMIT) requireWorkspaceSlot()
      const answer = await dialog.showMessageBox({
        type: 'question',
        message: mainLocalize('免费版最多支持 2 个工作空间。要切换到导入的工作空间吗？', 'The free edition supports two workspaces. Switch to the imported workspace?'),
        detail: mainLocalize('导入成功后将移除当前空间的列表项。原文件保留在原位置，可重新导入。', 'After import, the current workspace will leave the list. Its files will remain in place and can be reopened.'),
        buttons: [mainLocalize('取消', 'Cancel'), mainLocalize('导入并切换', 'Import and switch')],
        defaultId: 0, cancelId: 0
      })
      return answer.response === 1 && storage.getDatabaseInfo().workspaceId === info.workspaceId
    }
    const zip = selectedPath.toLocaleLowerCase().endsWith('.zip')
    if (!zip && !await admitCopy()) return null
    const state = zip
      ? await storage.importWorkspaceBackup(selectedPath, replace ? info.workspaceId : undefined, {
          admitCopy,
          async choose(name, date, safetyPath) {
            const answer = await dialog.showMessageBox({
              type: 'question', message: mainLocalize(`本机已存在“${name}”`, `“${name}” already exists`),
              detail: mainLocalize('副本独立保存，不连接原云端。恢复会替换本地空间并暂停同步。', 'Copies are independent. Restoring replaces the local workspace and pauses sync.') +
                (date ? '\n' + mainLocalize('备份时间 ', 'Backup date ') + new Date(date).toLocaleString() : ''),
              buttons: [mainLocalize('导入为副本', 'Import a copy'), mainLocalize('恢复原空间', 'Restore workspace'), mainLocalize('取消', 'Cancel')],
              defaultId: 0, cancelId: 2
            })
            if (answer.response !== 1) return answer.response === 0 ? 'copy' : 'cancel'
            const confirm = await dialog.showMessageBox({
              type: 'warning', message: mainLocalize(`确认恢复“${name}”？`, `Restore “${name}”?`),
              detail: mainLocalize('将切换到备份中的数据，保留原文件并暂停同步。恢复前的 ZIP 保存到', 'Switch to backup data and pause sync. Original files are kept. Safety ZIP location') + '\n' + safetyPath,
              buttons: [mainLocalize('取消', 'Cancel'), mainLocalize('确认恢复', 'Restore')], defaultId: 0, cancelId: 0
            })
            return confirm.response === 1 ? 'restore' : 'cancel'
          },
          async pause(id) {
            if ((await capabilities.loadWorkspaceSyncSettings()).some(w => w.workspaceId === id && w.enabled)) {
              await capabilities.setWorkspaceSyncEnabled(id, false)
            }
          },
          commit: run => withWorkspaceSyncBarrier(capabilities, run)
        })
      : await withWorkspaceSyncBarrier(capabilities, () => storage.importWorkspace(selectedPath, result.bookmarks?.[0], replace ? info.workspaceId : undefined))
    return state ? { info: storage.getDatabaseInfo(), state } : null
  }))
  ipcMain.handle('workspace:export-backup', reserveWorkspaceOperation(async () => {
    const { workspaceId } = storage.getDatabaseInfo()
    const result = await dialog.showSaveDialog({
      title: mainLocalize('导出工作空间备份', 'Export workspace backup'),
      buttonLabel: mainLocalize('导出备份', 'Export backup'),
      defaultPath: join(app.getPath('downloads'), storage.suggestedBackupName()),
      filters: [{ name: mainLocalize('ZIP 压缩包', 'ZIP archive'), extensions: ['zip'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
      securityScopedBookmarks: true
    })
    if (result.canceled || !result.filePath) return false
    if (workspaceId !== storage.getDatabaseInfo().workspaceId) return false
    return withWorkspaceSyncBarrier(capabilities, async () => {
      const release = process.mas && result.bookmark ? app.startAccessingSecurityScopedResource(result.bookmark) : undefined
      try {
        await storage.exportCurrentWorkspace(result.filePath)
      } finally {
        release?.()
      }
      return true
    })
  }))

  ipcMain.handle('database:reveal', () => {
    shell.showItemInFolder(storage.getDatabaseInfo().workspaceDirectory)
    return true
  })
}
