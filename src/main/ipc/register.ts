// Central IPC registration — every ipcMain.handle that this app exposes
// registers here. Dependencies come in as explicit capability parameters so
// this file stays unit-testable and import-safe from the lifecycle orchestrator.
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { mainWindow, setAppLanguage, setFocusDisplaySettings, statusBarTray } from '../system/appState'
import { mainLocalize } from '../system/localize'
import type { DockFocusState, StatusBarFocus } from '../system/appState'
import * as storage from '../storage'
import { getPurchaseStatus, purchasePro, restorePurchases } from '../system/purchaseManager'
import { finishMainWindowClose } from '../windows/mainWindow'
import type { KernelWriteRuntime } from '../kernel/kernelWriteRuntime'
import * as projectPrivacy from '../privacy/projectPrivacy'
import { loadReminderSystemStatus, requestReminderPermission } from '../system/macReminderNotifications'
import { createFocusStateSync } from '../system/focusStateSync'

export interface IpcCapabilities {
  setDockMenu: (state: DockFocusState) => void
  syncFocus: (value: unknown) => StatusBarFocus | null
  registerShortcut: (accelerator: string) => { success: boolean; error?: string }
  unregisterShortcutForCapture: () => void
  restoreShortcutAfterCapture: () => boolean
  appIconPath: string
  refreshReminders: () => void
  refreshSyncTransport: () => Promise<void>
  suspendSyncTransport: () => void
  loadSyncConnection: () => Promise<import('../../shared/types').SyncConnectionInfo>
  configureS3Sync: (settings: unknown) => Promise<import('../../shared/types').SyncConnectionInfo>
  configureICloudSync: () => Promise<import('../../shared/types').SyncConnectionInfo>
  listRemoteSyncWorkspaces: () => Promise<import('../../shared/types').RemoteSyncWorkspace[]>
  importRemoteSyncWorkspace: (workspaceId: unknown) => Promise<string>
  deleteRemoteSyncWorkspace: (workspaceId: unknown) => Promise<boolean>
  loadWorkspaceSyncSettings: () => Promise<import('../../shared/types').WorkspaceSyncSetting[]>
  setWorkspaceSyncEnabled: (workspaceId: unknown, enabled: unknown) => Promise<boolean>
  requestSyncNow: () => Promise<boolean>
  loadSyncRuntimeState: () => import('../../shared/types').SyncRuntimeState
  disconnectSyncConnection: () => Promise<import('../../shared/types').SyncConnectionInfo>
  kernelWriter?: Pick<KernelWriteRuntime, 'loadProjectBoardShells' | 'loadBoardCardPage' | 'createProject' | 'patchProject' | 'saveProjectLifecycle' | 'permanentlyDeleteProject' | 'createKanban' | 'patchKanban' | 'restoreKanban' | 'permanentlyDeleteKanban' | 'createTag' | 'patchTag' | 'canCreateTaskCards' | 'createTaskCards' | 'canPatchTaskCard' | 'patchTaskCard' | 'listDueRecurrenceRules' | 'expandRecurrenceRule' | 'loadTaskStatistics' | 'loadFocusStatistics' | 'loadCalendarCards' | 'loadScheduleCards' | 'loadOverdueCards' | 'loadImportantCards' | 'loadTagCards' | 'countTagCards' | 'loadProjectStatusCards' | 'searchWorkspace' | 'loadChildCards' | 'loadHierarchySummary' | 'loadHierarchyStatistics' | 'loadKanbanStatistics' | 'hasActiveProjectNotes' | 'loadWorkspaceSummary' | 'loadDeletionImpact' | 'loadDataManagementPage' | 'loadCardEntities' | 'loadCardContext' | 'loadCardExecutionContext' | 'loadCardExecutionContexts' | 'loadSyncConflicts' | 'loadSyncStatus' | 'resolveSyncConflict' | 'searchReferenceTargets' | 'loadBacklinks' | 'loadCardReferences' | 'resolveReference' | 'setCardReference' | 'patchAppState' | 'canRecordFocusCredit' | 'recordFocusCredit' | 'canSaveFocusState' | 'saveFocusState' | 'canReorderTaskCards' | 'reorderTaskCards' | 'canRestoreTaskCard' | 'restoreTaskCard' | 'canPermanentlyDeleteTaskCard' | 'permanentlyDeleteTaskCard' | 'loadHabitPage' | 'createHabit' | 'updateHabit' | 'setHabitLifecycle' | 'setHabitCheckin' | 'loadNoteBlockDocument' | 'saveNoteBlockDocument'>
}

// eslint-disable-next-line max-lines-per-function
export function registerIpcHandlers(capabilities: IpcCapabilities): void {
  const { setDockMenu, syncFocus, registerShortcut, unregisterShortcutForCapture, restoreShortcutAfterCapture, appIconPath } = capabilities
  let pendingCreateLocation: { path: string; bookmark?: string } | null = null
  const syncAndPersistFocus = createFocusStateSync(syncFocus, async (focus) => {
    if (capabilities.kernelWriter?.canSaveFocusState(focus)) {
      try { await capabilities.kernelWriter.saveFocusState(focus) } catch { storage.saveFocusState(focus) }
    } else storage.saveFocusState(focus)
  })
  const notifyEntityChanges = (changes: import('../../shared/types').RemoteEntityChange[]): void => {
    if (!changes.length || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
    // The second argument distinguishes the originating renderer's own commit
    // from background sync/kernel invalidations. Query surfaces still receive
    // the event, while resident state relies on the authoritative invoke result
    // and therefore records exactly one local history transition.
    mainWindow.webContents.send('workspace:entities-changed', changes, true)
  }
  const rebindSyncInBackground = (): void => {
    void capabilities.refreshSyncTransport().catch((error) => console.error('Could not rebind workspace sync', error))
  }
  ipcMain.handle('app:close-flush-complete', (event, requestId: unknown, saved: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window && typeof requestId === 'number' && typeof saved === 'boolean') finishMainWindowClose(window, requestId, saved)
    return true
  })

  ipcMain.handle('app:get-system-info', () => ({
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch
  }))
  ipcMain.handle('privacy:get-state', () => projectPrivacy.getProjectPrivacyState())
  ipcMain.handle('privacy:setup', async (_event, password: unknown, answers: unknown) => { const result = await projectPrivacy.setupProjectPrivacy(password, answers); capabilities.refreshReminders(); return result })
  ipcMain.handle('privacy:unlock', async (_event, password: unknown) => { const result = await projectPrivacy.unlockProjectPrivacy(password); capabilities.refreshReminders(); return result })
  ipcMain.handle('privacy:lock', () => { const result = projectPrivacy.lockProjectPrivacy(); capabilities.refreshReminders(); return result })
  ipcMain.handle('privacy:recover', async (_event, answers: unknown, password: unknown) => { const result = await projectPrivacy.recoverProjectPrivacy(answers, password); capabilities.refreshReminders(); return result })
  ipcMain.handle('privacy:set-security-questions', (_event, password: unknown, answers: unknown) => projectPrivacy.setProjectPrivacySecurityQuestions(password, answers))
  ipcMain.handle('privacy:change-password', (_event, currentPassword: unknown, newPassword: unknown) => projectPrivacy.changeProjectPrivacyPassword(currentPassword, newPassword))
  ipcMain.handle('privacy:set-project', (_event, projectId: unknown, isPrivate: unknown) => {
    const result = projectPrivacy.setProjectPrivate(projectId, isPrivate)
    capabilities.refreshReminders()
    return result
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
    const display = settings as { dockTimerEnabled?: unknown; statusBarTimerEnabled?: unknown } | null
    setFocusDisplaySettings({
      dockTimerEnabled: display?.dockTimerEnabled !== false,
      statusBarTimerEnabled: display?.statusBarTimerEnabled !== false
    })
    await syncAndPersistFocus(focus)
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
    notifyEntityChanges([{ entityType: 'card', entityId: card.id, operation: 'upsert', boardId: card.boardId, fields: ['*'] }])
    BrowserWindow.fromWebContents(event.sender)?.close()
    return card
  })

  ipcMain.handle('inbox:quick-close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
    return true
  })

  ipcMain.handle('boards:load', () => {
    const startedAt = performance.now()
    const state = storage.loadInitialBoardState()
    if (is.dev) console.info(`[startup] initial workspace batch loaded in ${(performance.now() - startedAt).toFixed(1)}ms (${state.boards.length} kanbans; ${state.boards.reduce((count, board) => count + board.cards.length, 0)} cards; deferred=${state.deferredBoardIds?.length || 0}; cursors=${Object.values(state.boardPageCursors || {}).filter(Boolean).length})`)
    return state
  })
  ipcMain.handle('boards:save-visit-history', (_event, history: unknown) => storage.saveVisitHistory(history))

  ipcMain.handle('boards:load-project-board-shells', async (_event, projectId: unknown) => {if(capabilities.kernelWriter&&typeof projectId==='string')try{return await capabilities.kernelWriter.loadProjectBoardShells(projectId)}catch(error){console.error('[kernel] kanban shells fallback',error)}return storage.loadProjectBoardShells(projectId)})

  ipcMain.handle('boards:load-card-page', async (_event, boardId: unknown, cursor: unknown, limit: unknown, query: unknown) => {if(capabilities.kernelWriter&&typeof boardId==='string')try{return await capabilities.kernelWriter.loadBoardCardPage(boardId,cursor as import('../../shared/types').BoardCardPageCursor|null,Number(limit)||30,query as import('../../shared/types').BoardCardPageQuery)}catch(error){console.error('[kernel] card page fallback',error)}return storage.loadBoardCardPage(boardId,cursor,limit,query)})
  ipcMain.handle('cards:load-children', async (_event, parentId: unknown, cursor: unknown, limit: unknown, query: unknown) => {
    if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadChildCards(String(parentId??''),cursor as import('../../shared/types').BoardCardPageCursor|null,Number(limit),query as import('../../shared/types').BoardCardPageQuery|null)}catch(error){console.error('[kernel] child cards fallback',error)}
    return storage.loadCardChildren(parentId,cursor,limit,query)
  })
  ipcMain.handle('notes:load-task-groups', (_event, boardId: unknown, now: unknown) => storage.loadNoteTaskGroups(boardId, now))
  ipcMain.handle('notes:load-task-group-cards', (_event, noteId: unknown, boardId: unknown, cursor: unknown, limit: unknown, query: unknown) =>
    storage.loadNoteTaskGroupCards(noteId, boardId, cursor, limit, query))

  ipcMain.handle('workspace:search', async (_event, query: unknown, filters: unknown, cursor: unknown, limit: unknown) => {
    const scopedFilters = projectPrivacy.scopeProjectQuery(filters)
    if (capabilities.kernelWriter) try { return await capabilities.kernelWriter.searchWorkspace(String(query ?? ''), scopedFilters as import('../../shared/types').SearchFilterSettings, cursor as import('../../shared/types').SearchPageCursor | null, Number(limit)) } catch (error) { console.error('[kernel] search fallback', error) }
    return storage.searchWorkspace(query, scopedFilters, cursor, limit)
  })
  ipcMain.handle('cards:load-context', async (_event, cardId: unknown) => {if(capabilities.kernelWriter&&typeof cardId==='string')try{return await capabilities.kernelWriter.loadCardContext(cardId)}catch(error){console.error('[kernel] card context fallback',error)}return storage.loadCardContext(cardId)})
  ipcMain.handle('cards:load-execution-context', async (_event, cardId: unknown) => {if(capabilities.kernelWriter&&typeof cardId==='string')try{return await capabilities.kernelWriter.loadCardExecutionContext(cardId)}catch(error){console.error('[kernel] execution context fallback',error)}return storage.loadCardExecutionContext(cardId)})
  ipcMain.handle('cards:load-execution-contexts', async (_event, cardIds: unknown) => {if(capabilities.kernelWriter&&Array.isArray(cardIds))try{return await capabilities.kernelWriter.loadCardExecutionContexts(cardIds.filter((id):id is string=>typeof id==='string'))}catch(error){console.error('[kernel] execution contexts fallback',error)}return storage.loadCardExecutionContexts(cardIds)})
  ipcMain.handle('cards:load-entities', async (_event, cardIds: unknown) => {if(capabilities.kernelWriter&&Array.isArray(cardIds))try{return await capabilities.kernelWriter.loadCardEntities(cardIds.filter((id):id is string=>typeof id==='string'))}catch(error){console.error('[kernel] card entities fallback',error)}return storage.loadCardEntities(cardIds)})
  ipcMain.handle('cards:load-hierarchy-summary', async (_event, cardId: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadHierarchySummary(String(cardId??''))}catch(error){console.error('[kernel] hierarchy summary fallback',error)}return storage.loadCardHierarchySummary(cardId)})
  ipcMain.handle('cards:load-hierarchy-statistics', async (_event, cardIds: unknown, now: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadHierarchyStatistics(cardIds as string[],String(now??''))}catch(error){console.error('[kernel] hierarchy statistics fallback',error)}return storage.loadCardHierarchyStatistics(cardIds,now)})
  ipcMain.handle('boards:load-statistics', async (_event, boardIds: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadKanbanStatistics(boardIds as string[])}catch(error){console.error('[kernel] kanban statistics fallback',error)}return storage.loadBoardStatistics(boardIds)})
  ipcMain.handle('projects:has-active-notes', async (_event, projectId: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.hasActiveProjectNotes(String(projectId??''))}catch(error){console.error('[kernel] project notes fallback',error)}return storage.hasActiveProjectNotes(projectId)})
  ipcMain.handle('workspace:load-summary', async () => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadWorkspaceSummary()}catch(error){console.error('[kernel] workspace summary fallback',error)}return storage.loadWorkspaceSummary()})
  ipcMain.handle('sync:load-status', async () => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadSyncStatus()}catch(error){console.error('[kernel] sync status fallback',error)}return storage.loadSyncStatus()})
  ipcMain.handle('sync:get-connection', () => capabilities.loadSyncConnection())
  ipcMain.handle('sync:configure-s3', (_event, settings: unknown) => capabilities.configureS3Sync(settings))
  ipcMain.handle('sync:configure-icloud', () => capabilities.configureICloudSync())
  ipcMain.handle('sync:list-remote-workspaces', () => capabilities.listRemoteSyncWorkspaces())
  ipcMain.handle('sync:import-remote-workspace', (_event, workspaceId: unknown) => capabilities.importRemoteSyncWorkspace(workspaceId))
  ipcMain.handle('sync:delete-remote-workspace', (_event, workspaceId: unknown) => capabilities.deleteRemoteSyncWorkspace(workspaceId))
  ipcMain.handle('sync:load-workspace-settings', () => capabilities.loadWorkspaceSyncSettings())
  ipcMain.handle('sync:set-workspace-enabled', (_event, workspaceId: unknown, enabled: unknown) => capabilities.setWorkspaceSyncEnabled(workspaceId, enabled))
  ipcMain.handle('sync:run-now', () => capabilities.requestSyncNow())
  ipcMain.handle('sync:get-runtime-state', () => capabilities.loadSyncRuntimeState())
  ipcMain.handle('sync:disconnect', () => capabilities.disconnectSyncConnection())
  ipcMain.handle('sync:load-conflicts', async (_event, limit: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadSyncConflicts(Number(limit)||50)}catch(error){console.error('[kernel] sync conflicts fallback',error)}return storage.loadSyncConflicts(limit)})
  ipcMain.handle('sync:resolve-conflict', async (_event, id: unknown, resolution: unknown) => {
    let change: import('../../application/sync/types').SyncEntityChange|null
    if(capabilities.kernelWriter&&typeof id==='string'&&(resolution==='keep_local'||resolution==='use_remote'))try{change=await capabilities.kernelWriter.resolveSyncConflict(id,resolution)}catch(error){console.error('[kernel] resolve conflict fallback',error);change=storage.resolveSyncConflict(id,resolution)}else change=storage.resolveSyncConflict(id,resolution)
    if (change && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('workspace:entities-changed', [change])
    return Boolean(change) || resolution === 'keep_local'
  })
  ipcMain.handle('data-management:load-page', async (_event, lifecycle: unknown, limit: unknown, locate: unknown) => {
    if (capabilities.kernelWriter && (lifecycle === 'archived' || lifecycle === 'deleted')) try { return await capabilities.kernelWriter.loadDataManagementPage(lifecycle, Number(limit), locate as {type:'project'|'board'|'card'|'habit'|'tag';id:string}|null) } catch(error) { console.error('[kernel] data management fallback',error) }
    return storage.loadDataManagementPage(lifecycle, limit, locate)
  })
  ipcMain.handle('data-management:deletion-impact', async (_event, type: unknown, id: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadDeletionImpact(type as 'project'|'board'|'card'|'habit'|'tag',String(id??''))}catch(error){console.error('[kernel] deletion impact fallback',error)}return storage.loadPermanentDeletionImpact(type,id)})
  ipcMain.handle('statistics:load-focus', async (_event, projectIds: unknown, todayStart: unknown, weekStart: unknown, monthStart: unknown, yearStart: unknown) => {
    projectIds = projectPrivacy.scopeProjectIds(projectIds)
    if (capabilities.kernelWriter && Array.isArray(projectIds) && projectIds.every((id) => typeof id === 'string')
      && [todayStart, weekStart, monthStart, yearStart].every((value) => typeof value === 'string')) {
      try {
        return await capabilities.kernelWriter.loadFocusStatistics(
          projectIds, todayStart as string, weekStart as string, monthStart as string, yearStart as string
        )
      } catch (error) {
        console.error('[kernel] focus statistics fallback', error)
      }
    }
    return storage.loadFocusStatistics(projectIds, todayStart, weekStart, monthStart, yearStart)
  })
  ipcMain.handle('statistics:load-global-focus', () => storage.loadGlobalFocusStatistics())
  ipcMain.handle('statistics:load-tasks', async (_event, projectIds: unknown, now: unknown, todayStart: unknown, weekStart: unknown, monthStart: unknown, yearStart: unknown) => {
    projectIds = projectPrivacy.scopeProjectIds(projectIds)
    if (capabilities.kernelWriter && Array.isArray(projectIds) && projectIds.every((id) => typeof id === 'string')
      && [now, todayStart, weekStart, monthStart, yearStart].every((value) => typeof value === 'string')) {
      try {
        return await capabilities.kernelWriter.loadTaskStatistics(
          projectIds, now as string, todayStart as string, weekStart as string, monthStart as string, yearStart as string
        )
      } catch (error) {
        console.error('[kernel] task statistics fallback', error)
      }
    }
    return storage.loadTaskStatistics(projectIds, now, todayStart, weekStart, monthStart, yearStart)
  })
  ipcMain.handle('statistics:load-habits', (_event, projectIds: unknown, todayStart: unknown, weekStart: unknown, monthStart: unknown, yearStart: unknown) =>
    storage.loadHabitStatistics(projectPrivacy.scopeProjectIds(projectIds), todayStart, weekStart, monthStart, yearStart))
  ipcMain.handle('reminders:load-card', (_event, cardId: unknown) => storage.loadCardReminderSettings(cardId))
  ipcMain.handle('reminders:load-activity', (_event, limit: unknown) => storage.loadReminderActivity(limit))
  ipcMain.handle('reminders:mark-activity-read', () => storage.markReminderActivityRead())
  ipcMain.handle('reminders:clear-activity', () => storage.clearReminderActivity())
  ipcMain.handle('reminders:system-status', () => loadReminderSystemStatus())
  ipcMain.handle('reminders:request-permission', async () => {
    const result = await requestReminderPermission()
    capabilities.refreshReminders()
    return result
  })
  ipcMain.handle('reminders:open-system-settings', async () => {
    if (process.platform !== 'darwin') return false
    await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension')
    return true
  })
  ipcMain.handle('reminders:save-card', (_event, cardId: unknown, specs: unknown) => {
    const result = storage.saveCardReminderSettings(cardId, specs)
    capabilities.refreshReminders()
    if (result && typeof cardId === 'string') notifyEntityChanges([{
      entityType: 'reminder_settings', entityId: cardId, operation: 'patch', fields: ['*']
    }])
    return result
  })
  ipcMain.handle('habits:load-page', async (_event, start: unknown, end: unknown, projectIds: unknown, statisticsRange: unknown, statisticsEnd: unknown) => {
    const includeUnassigned = Array.isArray(projectIds) && projectIds.length === 0
    const scopedIds = projectPrivacy.scopeProjectIds(projectIds)
    if (!scopedIds.length && capabilities.kernelWriter && typeof start === 'string' && typeof end === 'string') {
      try { return await capabilities.kernelWriter.loadHabitPage(start, end, statisticsRange, statisticsEnd) } catch (error) { console.error('[kernel] habit page fallback', error) }
    }
    return storage.loadHabitPage(start, end, scopedIds, statisticsRange, statisticsEnd, includeUnassigned)
  })
  ipcMain.handle('habits:create', async (_event, input: unknown) => {
    if (capabilities.kernelWriter) try { return await capabilities.kernelWriter.createHabit(input as import('../../shared/types').HabitInput) } catch (error) { console.error('[kernel] create habit fallback', error) }
    const habit = storage.createHabit(input)
    notifyEntityChanges([{ entityType: 'habit', entityId: habit.id, operation: 'upsert', projectId: habit.projectId, fields: ['*'] }])
    return habit
  })
  ipcMain.handle('habits:update', async (_event, id: unknown, input: unknown) => {
    if (capabilities.kernelWriter && typeof id === 'string') try { return await capabilities.kernelWriter.updateHabit(id, input as import('../../shared/types').HabitInput) } catch (error) { console.error('[kernel] update habit fallback', error) }
    const habit = storage.updateHabit(id, input)
    notifyEntityChanges([{ entityType: 'habit', entityId: habit.id, operation: 'patch', projectId: habit.projectId, fields: ['*'] }])
    return habit
  })
  ipcMain.handle('habits:archive', async (_event, id: unknown) => {
    if (capabilities.kernelWriter && typeof id === 'string') try { return await capabilities.kernelWriter.setHabitLifecycle(id, true) } catch (error) { console.error('[kernel] archive habit fallback', error) }
    const result = storage.archiveHabit(id)
    if (result && typeof id === 'string') notifyEntityChanges([{ entityType: 'habit', entityId: id, operation: 'patch', fields: ['archivedAt'] }])
    return result
  })
  ipcMain.handle('habits:delete', async (_event, id: unknown) => {
    if (capabilities.kernelWriter && typeof id === 'string') try { return await capabilities.kernelWriter.setHabitLifecycle(id, false) } catch (error) { console.error('[kernel] delete habit fallback', error) }
    const result = storage.deleteHabit(id)
    if (result && typeof id === 'string') notifyEntityChanges([{ entityType: 'habit', entityId: id, operation: 'delete', fields: ['deletedAt'] }])
    return result
  })
  ipcMain.handle('habits:set-checkin', async (_event, habitId: unknown, date: unknown, value: unknown, note: unknown) => {
    if (capabilities.kernelWriter && typeof habitId === 'string' && typeof date === 'string' && typeof value === 'number' && typeof note === 'string') {
      try { return await capabilities.kernelWriter.setHabitCheckin(habitId, date, value, note) } catch (error) { console.error('[kernel] habit check-in fallback', error) }
    }
    const checkin = storage.setHabitCheckin(habitId, date, value, note)
    notifyEntityChanges([{ entityType: 'habit_checkin', entityId: `${checkin.habitId}:${checkin.date}`, operation: 'upsert', fields: ['value', 'completed', 'note', 'completedAt'] }])
    return checkin
  })
  ipcMain.handle('global-cards:load-overdue', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery = projectPrivacy.scopeProjectQuery(query)
    if (capabilities.kernelWriter) try { return await capabilities.kernelWriter.loadOverdueCards(scopedQuery as import('../../shared/types').OverdueCardQuery, cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit)) } catch (error) { console.error('[kernel] overdue query fallback', error) }
    return storage.loadOverdueCards(scopedQuery, cursor, limit)
  })
  ipcMain.handle('global-cards:load-important', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadImportantCards(scopedQuery as import('../../shared/types').ImportantCardQuery,cursor as import('../../shared/types').GlobalCardPageCursor|null,Number(limit))}catch(error){console.error('[kernel] important query fallback',error)}
    return storage.loadImportantCards(scopedQuery,cursor,limit)
  })
  ipcMain.handle('global-cards:load-now', (_event, query: unknown, limit: unknown) => {
    const scopedQuery = projectPrivacy.scopeProjectQuery(query)
    return storage.loadNowCards(scopedQuery, limit)
  })
  ipcMain.handle('global-cards:load-schedule', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    if (capabilities.kernelWriter) try { return await capabilities.kernelWriter.loadScheduleCards(scopedQuery as import('../../shared/types').ScheduleCardQuery, cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit)) } catch (error) { console.error('[kernel] schedule query fallback', error) }
    return storage.loadScheduleCards(scopedQuery, cursor, limit)
  })
  ipcMain.handle('global-cards:load-tag', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadTagCards(scopedQuery as import('../../shared/types').TagCardQuery,cursor as import('../../shared/types').GlobalCardPageCursor|null,Number(limit))}catch(error){console.error('[kernel] tag query fallback',error)}
    return storage.loadTagCards(scopedQuery,cursor,limit)
  })
  ipcMain.handle('global-cards:count-tag', async (_event, query: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.countTagCards(scopedQuery as import('../../shared/types').TagCardQuery)}catch(error){console.error('[kernel] tag count fallback',error)}
    return storage.loadTagCardCount(scopedQuery)
  })
  ipcMain.handle('global-cards:load-project-status', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    if (capabilities.kernelWriter) try { return await capabilities.kernelWriter.loadProjectStatusCards(query as import('../../shared/types').ProjectStatusCardQuery, cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit)) } catch (error) { console.error('[kernel] project status query fallback', error) }
    return storage.loadProjectStatusCards(query, cursor, limit)
  })
  ipcMain.handle('global-cards:load-calendar', async (_event, query: unknown, cursor: unknown, limit: unknown) => {
    const scopedQuery=projectPrivacy.scopeProjectQuery(query)
    if (capabilities.kernelWriter) {
      try {
        return await capabilities.kernelWriter.loadCalendarCards(scopedQuery as import('../../shared/types').CalendarCardQuery,
          cursor as import('../../shared/types').GlobalCardPageCursor | null, Number(limit))
      } catch (error) { console.error('[kernel] calendar query fallback', error) }
    }
    return storage.loadCalendarCards(scopedQuery, cursor, limit)
  })
  ipcMain.handle('data-management:restore', async (_event, type: unknown, id: unknown) => {
    const useCardKernel = type === 'card' && typeof id === 'string' && Boolean(capabilities.kernelWriter?.canRestoreTaskCard(id))
    const useProjectKernel = type === 'project' && typeof id === 'string' && Boolean(capabilities.kernelWriter)
    const useKanbanKernel = type === 'board' && typeof id === 'string' && Boolean(capabilities.kernelWriter)
    const useKernel = useCardKernel || useProjectKernel || useKanbanKernel
    const result = useCardKernel ? await capabilities.kernelWriter!.restoreTaskCard(id as string)
      : useProjectKernel ? await capabilities.kernelWriter!.saveProjectLifecycle(id as string, null, null)
        : useKanbanKernel ? await capabilities.kernelWriter!.restoreKanban(id as string)
          : storage.restoreEntity(type, id)
    if (!useKernel && result && (type === 'project' || type === 'board' || type === 'card' || type === 'tag') && typeof id === 'string') {
      notifyEntityChanges([{ entityType: type, entityId: id, operation: 'patch' }])
    }
    if (result && (type === 'project' || type === 'board' || type === 'card')) capabilities.refreshReminders()
    return result
  })

  ipcMain.handle('boards:create', async (_event, board: unknown) => {
    const result = capabilities.kernelWriter
      ? Boolean((await capabilities.kernelWriter.createKanban(board as import('../../shared/types').BoardMetadata)).success)
      : storage.createBoard(board)
    const value = board as { id?: unknown; projectId?: unknown } | null
    if (result && !capabilities.kernelWriter && typeof value?.id === 'string') notifyEntityChanges([{
      entityType: 'board', entityId: value.id, operation: 'patch', projectId: typeof value.projectId === 'string' ? value.projectId : null
    }])
    return result
  })
  ipcMain.handle('boards:patch', async (_event, boardId: unknown, patch: unknown) => {
    const specialInbox = typeof boardId === 'string'
      && (boardId === '__yishankanban_inbox__' || boardId.startsWith('__yishankanban_project_inbox__:'))
    const result = capabilities.kernelWriter && !specialInbox
      ? Boolean((await capabilities.kernelWriter.patchKanban(boardId as string, patch as import('../../shared/types').BoardMutationPatch)).success)
      : storage.patchBoard(boardId, patch)
    if (result && (!capabilities.kernelWriter || specialInbox) && typeof boardId === 'string') notifyEntityChanges([{
      entityType: 'board', entityId: boardId, operation: 'patch', fields: patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.keys(patch) : ['*']
    }])
    if (result) capabilities.refreshReminders()
    return result
  })
  const patchSharedAppState = async (key: string, patch: unknown, fallback: () => boolean): Promise<boolean> => {
    if(capabilities.kernelWriter&&patch&&typeof patch==='object'&&!Array.isArray(patch))try{return await capabilities.kernelWriter.patchAppState(key,patch as Record<string,unknown>)}catch(error){console.error('[kernel] app state fallback',error)}
    const result = fallback()
    if (result) notifyEntityChanges([{
      entityType: 'app_state', entityId: key, operation: 'patch',
      fields: patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.keys(patch) : ['*']
    }])
    return result
  }
  ipcMain.handle('settings:patch-display', (_event, patch: unknown) => patchSharedAppState('display_settings',patch,()=>storage.patchDisplaySettings(patch)))
  ipcMain.handle('settings:patch-inbox', (_event, patch: unknown) => patchSharedAppState('inbox_settings',patch,()=>storage.patchInboxSettings(patch)))
  ipcMain.handle('settings:patch-important', (_event, patch: unknown) => patchSharedAppState('important_settings',patch,()=>storage.patchImportantSettings(patch)))
  ipcMain.handle('settings:patch-app-setting', (_event, key: unknown, patch: unknown) => typeof key==='string' ? patchSharedAppState(key,patch,()=>storage.patchAppSetting(key,patch)) : storage.patchAppSetting(key,patch))
  ipcMain.handle('projects:create', async (_event, project: unknown) => {
    const result = capabilities.kernelWriter
      ? Boolean((await capabilities.kernelWriter.createProject(project as import('../../shared/types').Project)).success)
      : storage.createProject(project)
    if (result && !capabilities.kernelWriter && project && typeof project === 'object' && 'id' in project && typeof project.id === 'string') {
      notifyEntityChanges([{ entityType: 'project', entityId: project.id, operation: 'upsert' }])
    }
    return result
  })
  ipcMain.handle('projects:patch', async (_event, projectId: unknown, patch: unknown) => {
    const result = capabilities.kernelWriter
      ? Boolean((await capabilities.kernelWriter.patchProject(projectId as string, patch as import('../../shared/types').ProjectMutationPatch)).success)
      : storage.patchProject(projectId, patch)
    if (result && !capabilities.kernelWriter && typeof projectId === 'string') notifyEntityChanges([{
      entityType: 'project', entityId: projectId, operation: 'patch', fields: patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.keys(patch) : ['*']
    }])
    if (result) capabilities.refreshReminders()
    return result
  })
  ipcMain.handle('tags:create', async (_event, tag: unknown) => {
    const result = capabilities.kernelWriter
      ? Boolean((await capabilities.kernelWriter.createTag(tag as import('../../shared/types').CardTag)).success)
      : storage.createTag(tag)
    if (result && !capabilities.kernelWriter && tag && typeof tag === 'object' && 'id' in tag && typeof tag.id === 'string') {
      notifyEntityChanges([{ entityType: 'tag', entityId: tag.id, operation: 'upsert' }])
    }
    return result
  })
  ipcMain.handle('tags:patch', async (_event, tagId: unknown, patch: unknown) => {
    const result = capabilities.kernelWriter
      ? Boolean((await capabilities.kernelWriter.patchTag(tagId as string, patch as import('../../shared/types').TagMutationPatch)).success)
      : storage.patchTag(tagId, patch)
    if (result && !capabilities.kernelWriter && typeof tagId === 'string') notifyEntityChanges([{
      entityType: 'tag', entityId: tagId, operation: 'patch', fields: patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.keys(patch) : ['*']
    }])
    return result
  })
  ipcMain.handle('workspace:permanently-delete', async (_event, type: unknown, id: unknown) => {
    const useCardKernel = type === 'card' && typeof id === 'string' && Boolean(capabilities.kernelWriter?.canPermanentlyDeleteTaskCard(id))
    const useProjectKernel = type === 'project' && typeof id === 'string' && Boolean(capabilities.kernelWriter)
    const useKanbanKernel = type === 'board' && typeof id === 'string' && Boolean(capabilities.kernelWriter)
    const useKernel = useCardKernel || useProjectKernel || useKanbanKernel
    const result = useCardKernel ? await capabilities.kernelWriter!.permanentlyDeleteTaskCard(id as string)
      : useProjectKernel ? await capabilities.kernelWriter!.permanentlyDeleteProject(id as string)
        : useKanbanKernel ? await capabilities.kernelWriter!.permanentlyDeleteKanban(id as string)
          : storage.permanentlyDelete(type, id)
    if (result && (type === 'project' || type === 'board' || type === 'card')) capabilities.refreshReminders()
    if (result && (type === 'project' || type === 'board' || type === 'card' || type === 'tag') && typeof id === 'string') {
      if (!useKernel) notifyEntityChanges([{ entityType: type, entityId: id, operation: 'delete' }])
    }
    return result
  })

  ipcMain.handle('boards:save-navigation', (_event, lastProjectId: unknown, lastView: unknown) =>
    storage.saveNavigationState(lastProjectId, lastView))

  ipcMain.handle('boards:patch-view-settings', async (_event, settings: unknown) => {
    if (capabilities.kernelWriter && settings && typeof settings === 'object' && !Array.isArray(settings)) try { return await capabilities.kernelWriter.patchAppState('tag_view_settings', settings as Record<string, unknown>) } catch(error) { console.error('[kernel] tag view settings fallback',error) }
    return storage.patchTagViewSettings(settings)
  })

  ipcMain.handle('boards:patch-page-focus-target', (_event, pageKey: unknown, target: unknown) => storage.patchPageFocusTarget(pageKey, target))

  ipcMain.handle('boards:save-page-navigation', (_event, navigation: unknown) => storage.savePageNavigation(navigation))

  ipcMain.handle('boards:patch-page-filter-settings', async (_event, patch: unknown) => {
    const localSettingsPatch = patch && typeof patch === 'object' && !Array.isArray(patch)
      && Object.keys(patch as Record<string, unknown>).some((key) => key === 'nowSkippedUntil' || key === 'nowTodayDate' || key === 'nowTodayCardIds' || key === 'nowBoardHeights' || key === 'nowPrimaryCardId' || key === 'nowPrimaryExpiresAt'
        || key === 'projectFocusEnabled' || key === 'projectFocusIds' || key === 'focusedProjectFilters'
        || key === 'habitProjectIds' || key === 'sidebarOrder' || key === 'sidebarPinned')
    // These local navigation settings predate the kernel app-state field
    // whitelist. Keep their narrow writes on SQLite so an older bundled kernel
    // cannot reject them and make the renderer roll back the interaction.
    if (localSettingsPatch) return storage.patchPageFilterSettings(patch)
    if (capabilities.kernelWriter && patch && typeof patch === 'object' && !Array.isArray(patch)) try { return await capabilities.kernelWriter.patchAppState('page_filter_settings', patch as Record<string, unknown>) } catch(error) { console.error('[kernel] page filter settings fallback',error) }
    return storage.patchPageFilterSettings(patch)
  })

  ipcMain.handle('boards:save-card-content', async (_event, cardId: unknown, content: unknown) => {
    const typedId = typeof cardId === 'string' ? cardId : ''
    const patch = { content } as import('../../shared/types').CardMutationPatch
    const useKernel = typeof content === 'string' && Boolean(capabilities.kernelWriter?.canPatchTaskCard(typedId, patch))
    const card = useKernel
      ? (await capabilities.kernelWriter!.patchTaskCard(typedId, patch)).card
      : storage.saveCardContent(cardId, content)
    if (!useKernel) notifyEntityChanges([{ entityType: 'card', entityId: card.id, operation: 'patch', boardId: card.boardId, fields: ['content'] }])
    return card
  })
  // A renderer is not allowed to finish unloading until its final note draft
  // reaches SQLite. This synchronous path is used only from beforeunload; all
  // ordinary typing continues through the asynchronous narrow write above.
  ipcMain.on('boards:flush-card-content', (event, cardId: unknown, content: unknown) => {
    try {
      const card = storage.saveCardContent(cardId, content)
      notifyEntityChanges([{ entityType: 'card', entityId: card.id, operation: 'patch', boardId: card.boardId, fields: ['content'] }])
      event.returnValue = true
    } catch (error) {
      console.error('Failed to flush note content before unload', error)
      event.returnValue = false
    }
  })
  ipcMain.handle('projects:save-lifecycle', async (_event, projectId: unknown, archivedAt: unknown, deletedAt: unknown) => {
    const useKernel = Boolean(capabilities.kernelWriter) && typeof projectId === 'string'
      && (archivedAt === null || typeof archivedAt === 'string') && (deletedAt === null || typeof deletedAt === 'string')
    const result = useKernel
      ? await capabilities.kernelWriter!.saveProjectLifecycle(projectId as string, archivedAt as string | null, deletedAt as string | null)
      : storage.saveProjectLifecycle(projectId, archivedAt, deletedAt)
    if (result && !useKernel && typeof projectId === 'string') notifyEntityChanges([{ entityType: 'project', entityId: projectId, operation: 'patch' }])
    return result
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
  ipcMain.handle('notes:load-block-document', async (_event, noteId: unknown) => {
    if (capabilities.kernelWriter && typeof noteId === 'string') {
      try {
        return await capabilities.kernelWriter.loadNoteBlockDocument(noteId)
      } catch (error) {
        console.error('[kernel] note document load fallback', error)
      }
    }
    return storage.loadNoteDocument(noteId)
  })
  ipcMain.handle('notes:load-versions', (_event, noteId: unknown, cursor: unknown, limit: unknown) => storage.loadNoteVersions(noteId, cursor, limit))
  ipcMain.handle('notes:create-version', (_event, noteId: unknown, name: unknown) => storage.captureCurrentNoteVersion(noteId, 'manual', name))
  ipcMain.handle('notes:restore-version', (_event, noteId: unknown, versionId: unknown) => {
    const restored = storage.restoreNoteVersion(noteId, versionId)
    if (typeof noteId === 'string') notifyEntityChanges([
      { entityType: 'note_document', entityId: noteId, operation: 'patch', fields: ['document'] },
      { entityType: 'card', entityId: noteId, operation: 'patch', fields: ['content'] }
    ])
    return restored
  })
  ipcMain.handle('notes:set-version-pinned', (_event, noteId: unknown, versionId: unknown, pinned: unknown) => storage.setNoteVersionPinned(noteId, versionId, pinned))
  ipcMain.handle('notes:delete-version', (_event, noteId: unknown, versionId: unknown) => storage.deleteNoteVersion(noteId, versionId))
  ipcMain.handle('notes:search-reference-targets', (_event, query: unknown, limit: unknown) => storage.searchNoteReferenceTargets(query, limit))
  ipcMain.handle('notes:load-backlinks', async (_event, targetType: unknown, targetId: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadBacklinks(targetType as 'note'|'note_block'|'card',String(targetId??''))}catch(error){console.error('[kernel] backlinks fallback',error)}return storage.loadEntityBacklinks(targetType,targetId)})
  ipcMain.handle('cards:load-references', async (_event, cardId: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.loadCardReferences(String(cardId??''))}catch(error){console.error('[kernel] card references fallback',error)}return storage.loadCardReferences(cardId)})
  ipcMain.handle('references:resolve-target', async (_event, targetType: unknown, targetId: unknown) => {if(capabilities.kernelWriter)try{return await capabilities.kernelWriter.resolveReference(targetType as 'note'|'note_block'|'card',String(targetId??''))}catch(error){console.error('[kernel] reference resolve fallback',error)}return storage.resolveReferenceTarget(targetType,targetId)})
  ipcMain.handle('cards:add-reference', async (_event, cardId: unknown, targetType: unknown, targetId: unknown, kind: unknown) => {
    const useKernel = kind === undefined || kind === null || kind === 'inline'
    const result = capabilities.kernelWriter && useKernel
      ? await capabilities.kernelWriter.setCardReference(String(cardId??''),targetType as 'note'|'note_block'|'card',String(targetId??''),true).catch(()=>storage.addCardReference(cardId,targetType,targetId,kind))
      : storage.addCardReference(cardId, targetType, targetId, kind)
    if (result && typeof cardId === 'string') notifyEntityChanges([{ entityType: 'card', entityId: cardId, operation: 'patch', fields: ['referenceCount'] }])
    return result
  })
  ipcMain.handle('cards:remove-reference', async (_event, cardId: unknown, targetType: unknown, targetId: unknown, kind: unknown) => {
    const useKernel = kind === undefined || kind === null || kind === 'inline'
    const result = capabilities.kernelWriter && useKernel
      ? await capabilities.kernelWriter.setCardReference(String(cardId??''),targetType as 'note'|'note_block'|'card',String(targetId??''),false).catch(()=>storage.removeCardReference(cardId,targetType,targetId,kind))
      : storage.removeCardReference(cardId, targetType, targetId, kind)
    if (result && typeof cardId === 'string') notifyEntityChanges([{ entityType: 'card', entityId: cardId, operation: 'patch', fields: ['referenceCount'] }])
    return result
  })
  ipcMain.handle('notes:save-block-document', async (_event, noteId: unknown, input: unknown) => {
    if (capabilities.kernelWriter && typeof noteId === 'string' && input && typeof input === 'object') {
      try {
        const before = new Set(storage.loadBoundTaskIdsForNote(noteId))
        const result = await capabilities.kernelWriter.saveNoteBlockDocument(noteId, input as import('../../shared/types').SaveNoteBlockDocumentInput)
        const after = new Set(storage.loadBoundTaskIdsForNote(noteId))
        const affected = [...new Set([...before, ...after])].filter((taskId) => before.has(taskId) !== after.has(taskId))
        notifyEntityChanges([
          { entityType: 'card', entityId: noteId, operation: 'patch', fields: ['content'] },
          ...affected.map((entityId) => ({ entityType: 'card' as const, entityId, operation: 'patch' as const,
            fields: ['sourceNoteId', 'sourceNoteBlockId', 'sourceNoteMissing'] }))
        ])
        const card = storage.loadCardContext(noteId)?.board.cards.find((candidate) => candidate.id === noteId)
        return { ...result, ...(card ? { card } : {}), ...(affected.length ? { affectedSourceTaskIds: affected } : {}) }
      } catch (error) {
        console.error('[kernel] note document save fallback', error)
      }
    }
    const result = storage.saveNoteBlockDocument(noteId, input)
    notifyEntityChanges([{ entityType: 'card', entityId: result.noteId, operation: 'patch', fields: ['content'] }])
    if (result.affectedSourceTaskIds?.length) notifyEntityChanges(result.affectedSourceTaskIds.map((entityId) => ({
      entityType: 'card' as const, entityId, operation: 'patch' as const,
      fields: ['sourceNoteId', 'sourceNoteBlockId', 'sourceNoteMissing']
    })))
    return result
  })
  ipcMain.on('notes:flush-block-document', (event, noteId: unknown, input: unknown) => {
    try {
      storage.saveNoteBlockDocument(noteId, input)
      event.returnValue = true
    } catch (error) {
      console.error('Failed to flush block note before unload', error)
      event.returnValue = false
    }
  })

  ipcMain.handle('cards:create', async (_event, cards: unknown) => {
    const typedCards = Array.isArray(cards) ? cards as import('../../shared/types').BoardCard[] : []
    const useKernel = Boolean(capabilities.kernelWriter?.canCreateTaskCards(typedCards))
    const result = useKernel
      ? Boolean((await capabilities.kernelWriter!.createTaskCards(typedCards)).success)
      : storage.createCards(cards)
    const values = Array.isArray(cards) ? cards as Array<{ id?: unknown; boardId?: unknown }> : []
    if (!useKernel) notifyEntityChanges(values.flatMap((card) => typeof card?.id === 'string'
      ? [{ entityType: 'card' as const, entityId: card.id, operation: 'upsert' as const, boardId: typeof card.boardId === 'string' ? card.boardId : null, fields: ['*'] }]
      : []))
    return result
  })

  ipcMain.handle('cards:apply-mutation-batch', (_event, batch: unknown) => {
    const typedBatch = batch && typeof batch === 'object' && !Array.isArray(batch)
      ? batch as import('../../shared/types').CardMutationBatch
      : { patches: [], creates: [] }
    const result = storage.applyCardMutationBatch(batch)
    const createdIds = new Set(typedBatch.creates.map((card) => card.id))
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

  ipcMain.handle('workspace:apply-mutation-batch', (_event, batch: unknown) => {
    const typedBatch = batch && typeof batch === 'object' && !Array.isArray(batch)
      ? batch as import('../../shared/types').WorkspaceMutationBatch
      : { cards: { patches: [], creates: [] } }
    const result = storage.applyWorkspaceMutationBatch(batch)
    const createdIds = new Set(typedBatch.cards.creates.map((card) => card.id))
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

  ipcMain.handle('cards:patch', async (_event, cardId: unknown, patch: unknown, expectedVersion: unknown) => {
    const typedId = typeof cardId === 'string' ? cardId : ''
    const typedPatch = patch && typeof patch === 'object' && !Array.isArray(patch)
      ? patch as import('../../shared/types').CardMutationPatch : {}
    // Bound task writes must update the task and its source note in one SQLite
    // transaction. Route those through the TypeScript repository even when
    // the optional kernel writer is active.
    const shouldUseKernel = !storage.cardHasActiveSourceNote(typedId)
      && Boolean(capabilities.kernelWriter?.canPatchTaskCard(typedId, typedPatch))
    let usedKernel = false
    let result: import('../../shared/types').CardMutationResult
    if (shouldUseKernel) {
      try {
        result = await capabilities.kernelWriter!.patchTaskCard(typedId, typedPatch)
        usedKernel = true
      } catch (error) {
        // Card patches are narrow and idempotent. If the optional development
        // kernel is temporarily unavailable or loses a SQLite writer race,
        // apply the same field delta through the main-process repository so a
        // routine title edit is never lost merely because of transport state.
        console.error('[kernel] card patch fallback', error)
        result = storage.patchCard(cardId, patch, expectedVersion)
      }
    } else result = storage.patchCard(cardId, patch, expectedVersion)
    if (usedKernel) {
      const sourceNoteRevision = storage.syncTaskSourceNote(typedId, typedPatch)
      if (sourceNoteRevision !== undefined) result = { ...result, sourceNoteRevision }
    }
    if (usedKernel && ['availableAt', 'dueAt', 'status', 'executionStatus', 'lifecycleStatus'].some((key) => key in typedPatch)) {
      storage.reconcileCurrentCardReminders(typedId)
    }
    if (['availableAt', 'dueAt', 'status', 'executionStatus', 'lifecycleStatus'].some((key) => key in typedPatch)) capabilities.refreshReminders()
    const fields = patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.keys(patch) : ['*']
    const committedChanges: import('../../shared/types').RemoteEntityChange[] = []
    if (!usedKernel) committedChanges.push({ entityType: 'card', entityId: result.card.id, operation: 'patch', boardId: result.card.boardId, fields })
    committedChanges.push(...(result.affectedSourceTaskIds || []).map((entityId) => ({
      entityType: 'card' as const, entityId, operation: 'patch' as const, fields: ['sourceNoteMissing']
    })), ...(result.affectedRecurrenceTaskIds || []).map((entityId) => ({
      entityType: 'card' as const, entityId, operation: 'patch' as const, boardId: result.card.boardId,
      fields: ['repeatInstance', 'generatedByRuleId', 'triggerAt', 'repeatCycleInterval', 'repeatCycleUnit']
    })))
    notifyEntityChanges(committedChanges)
    return result
  })
  ipcMain.handle('recurrence:load-due-contexts', (_event, at: unknown) => storage.loadDueRecurrenceContexts(at))
  ipcMain.handle('recurrence:scheduler-mode', () => capabilities.kernelWriter ? 'main' : 'renderer')
  ipcMain.handle('recurrence:list-due-rules', (_event, at: unknown) => capabilities.kernelWriter && typeof at === 'string'
    ? capabilities.kernelWriter.listDueRecurrenceRules(at) : null)
  ipcMain.handle('recurrence:expand-rule', async (_event, cardId: unknown, at: unknown) => {
    if (!capabilities.kernelWriter || typeof cardId !== 'string' || typeof at !== 'string') return null
    const result = await capabilities.kernelWriter.expandRecurrenceRule(cardId, at)
    capabilities.refreshReminders()
    return result
  })
  ipcMain.handle('boards:delete-cards', (_event, cardIds: unknown) => {
    const existingIds = Array.isArray(cardIds)
      ? storage.loadCardEntities(cardIds).map((card) => card.id)
      : []
    const result = storage.deleteCards(cardIds)
    capabilities.refreshReminders()
    notifyEntityChanges(existingIds.map((entityId) => ({ entityType: 'card' as const, entityId, operation: 'delete' as const })))
    return result
  })
  ipcMain.handle('focus:record-credit', async (_event, record: unknown) => {
    const useKernel = Boolean(capabilities.kernelWriter?.canRecordFocusCredit(record))
    const result = useKernel
      ? await capabilities.kernelWriter!.recordFocusCredit(record as import('../../shared/types').FocusRecord)
      : storage.recordFocusCredit(record)
    if (!useKernel && result && record && typeof record === 'object' && !Array.isArray(record)) {
      const value = record as { id?: unknown; targetType?: unknown; targetId?: unknown }
      const targetType = value.targetType === 'project' || value.targetType === 'board' || value.targetType === 'global'
        ? value.targetType
        : 'card'
      const changes: import('../../shared/types').RemoteEntityChange[] = []
      if (typeof value.id === 'string') changes.push({ entityType: 'focus_record', entityId: value.id, operation: 'upsert' })
      if (targetType !== 'global' && typeof value.targetId === 'string') changes.push({ entityType: targetType, entityId: value.targetId, operation: 'patch', fields: ['focusMinutes', 'pomodoroCount'] })
      notifyEntityChanges(changes)
    }
    return result
  })
  ipcMain.handle('focus:search-allocation-targets', (_event, query: unknown, projectIds: unknown, limit: unknown, boardId: unknown, offset: unknown) =>
    storage.searchFocusAllocationTargets(query, projectPrivacy.scopeProjectIds(projectIds), limit, boardId, offset))
  ipcMain.handle('focus:assign-global-record', (_event, recordId: unknown, targetType: unknown, targetId: unknown) => {
    const result = storage.assignGlobalFocusRecord(recordId, targetType, targetId)
    notifyEntityChanges([
      { entityType: 'focus_record', entityId: result.id, operation: 'upsert' },
      { entityType: result.targetType as 'project' | 'board' | 'card', entityId: result.targetId, operation: 'patch', fields: ['focusMinutes', 'pomodoroCount'] }
    ])
    return result
  })
  ipcMain.handle('boards:save-card-positions', async (_event, positions: unknown) => {
    const values = Array.isArray(positions) ? positions as Array<{ id?: unknown; boardId?: unknown }> : []
    const typedPositions = Array.isArray(positions) ? positions as import('../../application/kernel/contracts').KernelCardPosition[] : []
    const useKernel = Boolean(capabilities.kernelWriter?.canReorderTaskCards(typedPositions))
    const result = useKernel ? await capabilities.kernelWriter!.reorderTaskCards(typedPositions) : storage.saveCardPositions(positions)
    if (result) capabilities.refreshReminders()
    if (!useKernel) notifyEntityChanges(values.flatMap((position) => typeof position?.id === 'string'
      ? [{ entityType: 'card' as const, entityId: position.id, operation: 'patch' as const, boardId: typeof position.boardId === 'string' ? position.boardId : null, fields: ['boardId', 'parentId', 'sort'] }]
      : []))
    return result
  })
  ipcMain.handle('database:get-info', () => storage.getDatabaseInfo())

  ipcMain.handle('purchase:get-status', () => getPurchaseStatus())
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
  ipcMain.handle('workspace:create', async (_event, name: string, parentDirectory?: string) => {
    const info = storage.getDatabaseInfo()
    const useDefault = !parentDirectory || parentDirectory === info.defaultWorkspaceDirectory
    if (!useDefault && pendingCreateLocation?.path !== parentDirectory) throw new Error(mainLocalize('请重新选择工作空间保存位置', 'Please choose the workspace location again'))
    capabilities.suspendSyncTransport()
    try {
      const state = useDefault
        ? await storage.createWorkspace(name)
        : await storage.createWorkspaceAt(name, parentDirectory, pendingCreateLocation?.bookmark)
      pendingCreateLocation = null
      return { info: storage.getDatabaseInfo(), state }
    } finally { rebindSyncInBackground() }
  })
  ipcMain.handle('workspace:switch', async (_event, id: string) => {
    capabilities.suspendSyncTransport()
    const state = await storage.switchWorkspace(id)
    capabilities.refreshReminders()
    // Finish binding the selected workspace before the renderer requests its
    // immediate switch-time sync. Other workspace operations can continue to
    // use the non-blocking rebind path.
    try { await capabilities.refreshSyncTransport() }
    catch (error) { console.error('Could not rebind workspace sync after switching', error) }
    return { info: storage.getDatabaseInfo(), state }
  })
  ipcMain.handle('workspace:rename', async (_event, id: string, name: string) => {
    await storage.renameWorkspace(id, name)
    rebindSyncInBackground()
    return storage.getDatabaseInfo()
  })
  ipcMain.handle('workspace:delete', async (_event, id: string) => {
    capabilities.suspendSyncTransport()
    try { const state = await storage.deleteWorkspace(id); return { info: storage.getDatabaseInfo(), state } }
    finally { rebindSyncInBackground() }
  })
  ipcMain.handle('workspace:import', async () => {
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
    capabilities.suspendSyncTransport()
    try {
      const selectedPath = result.filePaths[0]
      const state = selectedPath.toLocaleLowerCase().endsWith('.zip')
        ? await storage.importWorkspaceBackup(selectedPath)
        : await storage.importWorkspace(selectedPath, result.bookmarks?.[0])
      return { info: storage.getDatabaseInfo(), state }
    } finally { rebindSyncInBackground() }
  })
  ipcMain.handle('workspace:export-backup', async () => {
    const result = await dialog.showSaveDialog({
      title: mainLocalize('导出工作空间备份', 'Export workspace backup'),
      buttonLabel: mainLocalize('导出备份', 'Export backup'),
      defaultPath: join(app.getPath('downloads'), storage.suggestedBackupName()),
      filters: [{ name: mainLocalize('ZIP 压缩包', 'ZIP archive'), extensions: ['zip'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
      securityScopedBookmarks: true
    })
    if (result.canceled || !result.filePath) return false
    await storage.exportCurrentWorkspace(result.filePath)
    return true
  })
  ipcMain.handle('workspace:list-snapshots', () => storage.listWorkspaceSnapshots())
  ipcMain.handle('workspace:create-snapshot', (_event, name: unknown) => {
    if (name !== undefined && typeof name !== 'string') throw new TypeError('Invalid workspace snapshot name')
    return storage.createWorkspaceSnapshot(name)
  })
  ipcMain.handle('workspace:restore-snapshot', async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new TypeError('Invalid workspace snapshot id')
    capabilities.suspendSyncTransport()
    try {
      const state = await storage.restoreWorkspaceSnapshot(id)
      return { info: storage.getDatabaseInfo(), state }
    } finally { rebindSyncInBackground() }
  })

  ipcMain.handle('database:reveal', () => {
    shell.showItemInFolder(storage.getDatabaseInfo().workspaceDirectory)
    return true
  })
}
