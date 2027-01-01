import { normalizeOverdueRange } from '../../shared/utils/overdueRange'
import { notificationPreferences } from '../../shared/types'
// Storage-layer validators + normalizers (pure, except shared helpers they call).
// Shape contract: accept unknown, return StoredXxx — never throw.

import type {
  StoredBoard,
  StoredCard,
  StoredProject,
  StoredShortcutSettings,
  StoredState,
  StoredThemeSettings
} from './types'
import {
  normalizeShortcuts as sharedNormalizeShortcuts,
  normalizeThemeSettings as sharedNormalizeThemeSettings
} from '../../shared/normalizers/theme'
import { DEFAULT_PAGE_FILTER_SETTINGS, DEFAULT_SCHEDULE_SETTINGS, isPersistedAppView } from '../../shared/constants'
import { normalizeReminderDefault, DEFAULT_CUSTOM_BOARD_LAYOUT } from '../../shared/types'

const SIDEBAR_ITEMS = ['boards', 'inbox', 'now', 'overdue', 'habits', 'tags', 'statistics'] as const
function normalizeSidebarOrder(value: unknown): Array<typeof SIDEBAR_ITEMS[number]> {
  const valid = new Set<string>(SIDEBAR_ITEMS)
  const selected = Array.isArray(value)
    ? value.filter((id): id is typeof SIDEBAR_ITEMS[number] => typeof id === 'string' && valid.has(id)) : []
  return [...new Set([...selected, ...SIDEBAR_ITEMS])]
}
function normalizeSidebarPinned(value: unknown): Array<typeof SIDEBAR_ITEMS[number]> {
  if (!Array.isArray(value)) return [...DEFAULT_PAGE_FILTER_SETTINGS.sidebarPinned]
  const valid = new Set<string>(SIDEBAR_ITEMS)
  return [...new Set(value.filter((id): id is typeof SIDEBAR_ITEMS[number] => typeof id === 'string' && valid.has(id)))]
}

function normalizeCardHierarchy(cards: StoredCard[]): StoredCard[] {
  const cardsById = new Map(cards.map((card) => [card.id, card]))
  return cards.map((card) => {
    if (!card.parentId) return card
    if (card.parentId === card.id || !cardsById.has(card.parentId)) return { ...card, parentId: null, repeatInstance: false }
    const visited = new Set<string>([card.id])
    let parentId: string | null = card.parentId
    while (parentId) {
      if (visited.has(parentId)) return { ...card, parentId: null, repeatInstance: false }
      visited.add(parentId)
      parentId = cardsById.get(parentId)?.parentId || null
    }
    return card
  })
}

export function normalizeShortcuts(value: unknown): StoredShortcutSettings {
  return sharedNormalizeShortcuts(value) as unknown as StoredShortcutSettings
}

export function normalizeStoredThemeSettings(value: unknown): StoredThemeSettings {
  return sharedNormalizeThemeSettings(value)
}

export function isStoredState(value: unknown): value is StoredState {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<StoredState>
  return candidate.version === 1 && Array.isArray(candidate.boards)
}

export function normalizeState(value: StoredState): StoredState {
  const boardColumns = value.displaySettings?.boardColumns === 'auto'
    ? 'auto' as const : Math.min(8, Math.max(3, Number(value.displaySettings?.boardColumns) || 4))
  const requestedBoardWidth = ['auto', 'narrow', 'medium', 'wide', 'extra-wide'].includes(value.displaySettings?.boardWidth) ? value.displaySettings.boardWidth : 'medium'
  const boardWidth = boardColumns === 'auto' && requestedBoardWidth === 'auto' ? 'medium' : requestedBoardWidth
  const storedBoardHeight = value.displaySettings?.boardHeight as string | undefined
  const boardHeight: StoredState['displaySettings']['boardHeight'] = storedBoardHeight === 'unlimited'
    ? 'extra-large'
    : storedBoardHeight === 'small' || storedBoardHeight === 'large' || storedBoardHeight === 'extra-large'
      ? storedBoardHeight
      : 'medium'
  const fontSize = ['small', 'medium', 'large', 'extra-large'].includes(value.displaySettings?.fontSize) ? value.displaySettings.fontSize : 'medium'
  const dockTimerEnabled = value.displaySettings?.dockTimerEnabled !== false
  const statusBarTimerEnabled = value.displaySettings?.statusBarTimerEnabled !== false
  const inAppFocusBannerEnabled = value.displaySettings?.inAppFocusBannerEnabled !== false
  const language: StoredState['displaySettings']['language'] = value.displaySettings?.language === 'en' ? 'en' : 'zh-CN'
  const durationMinutes = Math.min(120, Math.max(10, Number(value.focusSettings?.durationMinutes) || 60))
  const normalizeTime = (candidate: unknown, fallback: string): string =>
    typeof candidate === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(candidate)
      ? candidate
      : fallback
  const requestedRepeatEarlyCompletionLimit = Number(value.scheduleSettings?.repeatEarlyCompletionLimit)
  const repeatEarlyCompletionLimit = Number.isFinite(requestedRepeatEarlyCompletionLimit)
    ? Math.min(100, Math.max(0, Math.floor(requestedRepeatEarlyCompletionLimit)))
    : DEFAULT_SCHEDULE_SETTINGS.repeatEarlyCompletionLimit
  const shortcuts = normalizeShortcuts(value.shortcuts)
  const pageFilterSettings = value.pageFilterSettings
  const normalizeIds = (candidate: unknown): string[] => Array.isArray(candidate)
    ? [...new Set(candidate.filter((id): id is string => typeof id === 'string' && Boolean(id)))]
    : []
  const pageFocusTargets: StoredState['pageFilterSettings']['pageFocusTargets'] = pageFilterSettings?.pageFocusTargets && typeof pageFilterSettings.pageFocusTargets === 'object'
    ? Object.fromEntries(Object.entries(pageFilterSettings.pageFocusTargets).flatMap(([pageKey, target]) => {
        if (!pageKey || !target || typeof target !== 'object') return []
        const candidate = target as { type?: unknown; id?: unknown }
        return (candidate.type === 'board' || candidate.type === 'card') && typeof candidate.id === 'string' && candidate.id
          ? [[pageKey, { type: candidate.type as 'board' | 'card', id: candidate.id }]]
          : []
      }))
    : {}
  const scheduleTab = pageFilterSettings?.scheduleTab === 'calendar' || pageFilterSettings?.scheduleTab === 'schedule' || pageFilterSettings?.scheduleTab === 'overdue'
    ? pageFilterSettings.scheduleTab
    : DEFAULT_PAGE_FILTER_SETTINGS.scheduleTab
  const calendarView = pageFilterSettings?.calendarView === 'today' || pageFilterSettings?.calendarView === 'week' || pageFilterSettings?.calendarView === 'month'
    ? pageFilterSettings.calendarView
    : DEFAULT_PAGE_FILTER_SETTINGS.calendarView
  const rawSettingsLocation = pageFilterSettings?.settingsLocation
  const settingsTab = rawSettingsLocation?.tab === 'data' || rawSettingsLocation?.tab === 'sync'
    || rawSettingsLocation?.tab === 'display' || rawSettingsLocation?.tab === 'shortcuts'
    || rawSettingsLocation?.tab === 'card' || rawSettingsLocation?.tab === 'reminders' || rawSettingsLocation?.tab === 'system'
    ? rawSettingsLocation.tab : 'data'
  const settingsLocation: StoredState['pageFilterSettings']['settingsLocation'] = {
    tab: settingsTab,
    ...(settingsTab === 'data' ? { dataTab: rawSettingsLocation?.dataTab === 'deleted' || rawSettingsLocation?.dataTab === 'archived' || rawSettingsLocation?.dataTab === 'cloud' ? rawSettingsLocation.dataTab : 'workspace' } : {})
  }
  const legacyTagStatus = (pageFilterSettings as { tagCardStatus?: unknown } | undefined)?.tagCardStatus
  const rawTagFilter = pageFilterSettings?.tagFilter
  const legacyTagFilter = legacyTagStatus === 'all'
    ? { waiting: true, staged: true, in_progress: true, done: true, abandoned: true }
    : { waiting: legacyTagStatus === 'waiting', staged: legacyTagStatus === 'staged', in_progress: legacyTagStatus === 'active' || legacyTagStatus === 'in_progress', done: legacyTagStatus === 'done', abandoned: legacyTagStatus === 'abandoned' }
  const tagFilter = rawTagFilter && typeof rawTagFilter === 'object' ? {
    waiting: rawTagFilter.waiting === true, staged: rawTagFilter.staged === true,
    in_progress: rawTagFilter.in_progress === true, done: rawTagFilter.done === true,
    abandoned: rawTagFilter.abandoned === true, deleted: false
  } : legacyTagStatus ? { ...legacyTagFilter, deleted: false } : { ...DEFAULT_PAGE_FILTER_SETTINGS.tagFilter }
  const boards: StoredBoard[] = value.boards.map((board) => {
    const status = board.status === 'archived' || board.status === 'deleted' ? board.status : 'active'
    const legacyRepeatRootIds = new Set(board.cards.filter((card) => card.repeatEnabled || card.repeatStart).map((card) => card.id))
    return {
      ...board,
      titleAutoGenerated: board.titleAutoGenerated === true,
      focusMinutes: Number(board.focusMinutes) || 0,
      pomodoroCount: Number(board.pomodoroCount) || 0,
      status,
      executionMode: board.executionMode === 'serial' ? 'serial' : 'parallel',
      filter: { waiting: board.filter?.waiting !== false, staged: board.filter?.staged === true, in_progress: board.filter?.in_progress !== false, done: board.filter?.done === true, abandoned: board.filter?.abandoned === true, deleted: false },
      statusChangedAt: status === 'active' ? null : board.statusChangedAt || new Date().toISOString(),
      cards: normalizeCardHierarchy(board.cards.map((card) => ({
        ...card,
        kind: card.kind === 'note' ? 'note' : 'task',
        noteArchivedAt: card.kind === 'note' ? card.noteArchivedAt || null : null,
        titleAutoGenerated: card.titleAutoGenerated === true,
        repeatPaused: card.repeatEnabled === true && card.repeatPaused === true,
        repeatPausedAt: card.repeatEnabled === true && card.repeatPaused === true ? card.repeatPausedAt || null : null,
        repeatWeekdays: Array.isArray(card.repeatWeekdays) ? card.repeatWeekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6) : [],
        repeatMonthDays: Array.isArray(card.repeatMonthDays) ? card.repeatMonthDays.filter((day) => Number.isInteger(day) && day >= 1 && day <= 31) : [],
        repeatAutoAbandonEnabled: card.repeatAutoAbandonEnabled === true,
        repeatAutoAbandonAfter: Math.max(1, Math.floor(Number(card.repeatAutoAbandonAfter) || 1)),
        repeatDueEnabled: card.repeatDueEnabled === true,
        repeatDueInterval: Math.max(1, Math.floor(Number(card.repeatDueInterval) || 1)),
        repeatDueUnit: ['second', 'minute', 'hour', 'day', 'week', 'month'].includes(String(card.repeatDueUnit)) ? card.repeatDueUnit : 'hour',
        repeatCycleInterval: card.repeatInstance ? Math.max(1, Math.floor(Number(card.repeatCycleInterval) || 1)) : null,
        repeatCycleUnit: card.repeatInstance && ['minute', 'hour', 'day', 'week', 'month'].includes(String(card.repeatCycleUnit))
          ? card.repeatCycleUnit
          : null,
        tagIds: Array.isArray(card.tagIds) ? card.tagIds.filter((id) => typeof id === 'string') : [],
        dueAt: card.repeatEnabled === true ? null : card.dueAt,
        triggerAt: card.triggerAt || (card.repeatInstance === true || Boolean(card.parentId && card.dueAt && legacyRepeatRootIds.has(card.parentId))
          ? card.dueAt || null
          : null),
        availableAt: card.repeatEnabled === true ? null : card.availableAt || null,
        repeatInstance: card.repeatInstance === true || Boolean(card.parentId && (card.triggerAt || card.dueAt) && legacyRepeatRootIds.has(card.parentId)),
        isDirectory: card.isDirectory === true || card.repeatEnabled === true,
        status: card.status === 'pending' ? 'in_progress' : card.status,
        startedAt: card.startedAt || (card.cardType !== 'directory' && card.cardType !== 'note' && card.kind !== 'note' && card.status === 'in_progress' ? card.createdAt || null : null),
        statusBeforeDelete: card.status === 'deleted'
          ? card.statusBeforeDelete === 'staged' || card.statusBeforeDelete === 'done' || card.statusBeforeDelete === 'abandoned' ? card.statusBeforeDelete : 'in_progress'
          : null,
        statusChangedAt: card.status === 'deleted' ? card.statusChangedAt || card.updatedAt || null : null
      })))
    }
  })
  const focusRecords: StoredState['focusRecords'] = Array.isArray(value.focusRecords) ? value.focusRecords.flatMap((record) => {
    if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id
      || (record.targetType !== 'card' && record.targetType !== 'board' && record.targetType !== 'project' && record.targetType !== 'global')
      || typeof record.targetId !== 'string' || !record.targetId || typeof record.completedAt !== 'string') return []
    return [{
      id: record.id,
      targetType: record.targetType,
      targetId: record.targetId,
      projectId: typeof record.projectId === 'string' && record.projectId ? record.projectId : null,
      completedAt: record.completedAt,
      minutes: Math.max(0, Number(record.minutes) || 0),
      pomodoros: Math.max(0, Number(record.pomodoros) || 0)
    }]
  }) : []
  const normalized: StoredState = {
    ...value,
    deferredProjectIds: normalizeIds(value.deferredProjectIds),
    backgroundProjectIds: normalizeIds(value.backgroundProjectIds),
    deferredBoardIds: normalizeIds(value.deferredBoardIds),
    pagedBoardIds: normalizeIds(value.pagedBoardIds),
    boardPageCursors: Object.entries(value.boardPageCursors || {}).reduce<NonNullable<StoredState['boardPageCursors']>>((result, [boardId, cursor]) => {
      if (!boardId) return result
      if (cursor === null) {
        result[boardId] = null
      } else if (cursor && Number.isFinite(cursor.sort) && typeof cursor.id === 'string' && cursor.id) {
        result[boardId] = { sort: Number(cursor.sort), id: cursor.id }
      }
      return result
    }, {}),
    boardCardCounts: Object.fromEntries(Object.entries(value.boardCardCounts || {}).flatMap(([boardId, count]) =>
      boardId && Number.isFinite(count) ? [[boardId, Math.max(0, Math.floor(Number(count)))]] : [])),
    deferredHydrationVersion: Math.max(0, Math.floor(Number(value.deferredHydrationVersion) || 0)),
    focusRecords,
    boards,
    boardDisplaySettings: value.boardDisplaySettings && typeof value.boardDisplaySettings === 'object' ? value.boardDisplaySettings : {},
    tagPreferences: value.tagPreferences ?? {},
    tagViewSettings: value.tagViewSettings && typeof value.tagViewSettings === 'object' ? value.tagViewSettings : {},
    themeSettings: normalizeStoredThemeSettings(value.themeSettings),
    projects: Array.isArray(value.projects) ? value.projects.map((project) => ({ ...project, titleAutoGenerated: project.titleAutoGenerated === true, focusMinutes: Number(project.focusMinutes) || 0, pomodoroCount: Number(project.pomodoroCount) || 0, archivedAt: project.archivedAt || null })) : [],
    tags: Array.isArray(value.tags) ? value.tags.map((tag) => ({ ...tag, titleAutoGenerated: tag.titleAutoGenerated === true, deletedAt: tag.deletedAt || null })) : [],
    closedProjectIds: Array.isArray(value.closedProjectIds) ? value.closedProjectIds.filter(id => typeof id === 'string') : [],
    pinnedProjectIds: Array.isArray(value.pinnedProjectIds) ? value.pinnedProjectIds.filter(id => typeof id === 'string') : [],
    lastProjectId: typeof value.lastProjectId === 'string' && value.lastProjectId ? value.lastProjectId : null,
    lastView: isPersistedAppView(value.lastView) ? value.lastView : 'boards',
    displaySettings: {
      language, boardColumns, boardWidth,
      customBoardLayoutEnabled: value.displaySettings?.customBoardLayoutEnabled === true,
      customBoardLayout: value.displaySettings?.customBoardLayout || { ...DEFAULT_CUSTOM_BOARD_LAYOUT },
      boardHeight, fontSize, dockTimerEnabled, statusBarTimerEnabled, inAppFocusBannerEnabled, notificationPreferences: notificationPreferences(value.displaySettings?.notificationPreferences)
    },
    inboxSettings: {
      waiting: value.inboxSettings?.waiting !== false,
      staged: value.inboxSettings?.staged === true,
      in_progress: value.inboxSettings?.in_progress !== false,
      done: value.inboxSettings?.done === true,
      abandoned: value.inboxSettings?.abandoned === true,
      deleted: false
    },
    importantSettings: {
      waiting: value.importantSettings?.waiting !== false,
      staged: value.importantSettings?.staged === true,
      in_progress: value.importantSettings?.in_progress !== false,
      done: value.importantSettings?.done === true,
      abandoned: value.importantSettings?.abandoned === true,
      deleted: false
    },
    pageFilterSettings: {
      sidebarOrder: normalizeSidebarOrder(pageFilterSettings?.sidebarOrder),
      sidebarPinned: normalizeSidebarPinned(pageFilterSettings?.sidebarPinned),
      projectFocusEnabled: pageFilterSettings?.projectFocusEnabled === true,
      projectFocusIds: normalizeIds(pageFilterSettings?.projectFocusIds),
      focusedProjectFilters: pageFilterSettings?.focusedProjectFilters && typeof pageFilterSettings.focusedProjectFilters === 'object'
        ? Object.fromEntries(Object.entries(pageFilterSettings.focusedProjectFilters).map(([key, ids]) => [key, normalizeIds(ids)])) : {},
      pageFocusTargets,
      collapsedCardIds: normalizeIds(pageFilterSettings?.collapsedCardIds).slice(0, 10000),
      nowSkippedUntil: pageFilterSettings?.nowSkippedUntil && typeof pageFilterSettings.nowSkippedUntil === 'object'
        ? Object.fromEntries(Object.entries(pageFilterSettings.nowSkippedUntil).flatMap(([cardId, until]) =>
          cardId && typeof until === 'string' && Number.isFinite(new Date(until).getTime()) ? [[cardId, until]] : []).slice(0, 1000))
        : {},
      nowTodayDate: typeof pageFilterSettings?.nowTodayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(pageFilterSettings.nowTodayDate)
        ? pageFilterSettings.nowTodayDate : null,
      nowTodayCardIds: normalizeIds(pageFilterSettings?.nowTodayCardIds).slice(0, 100),
      nowBoardOrder: normalizeIds(pageFilterSettings?.nowBoardOrder).slice(0, 20),
      nowBoardHeights: pageFilterSettings?.nowBoardHeights && typeof pageFilterSettings.nowBoardHeights === 'object' && !Array.isArray(pageFilterSettings.nowBoardHeights)
        ? Object.fromEntries(Object.entries(pageFilterSettings.nowBoardHeights).flatMap(([boardId, height]) =>
          boardId && boardId.length <= 64 && Number.isFinite(height) && Number(height) >= 160 && Number(height) <= 10000
            ? [[boardId, Math.round(Number(height))]] : []).slice(0, 20))
        : {},
      nowPrimaryCardId: typeof pageFilterSettings?.nowPrimaryCardId === 'string' && pageFilterSettings.nowPrimaryCardId ? pageFilterSettings.nowPrimaryCardId : null,
      nowPrimaryExpiresAt: typeof pageFilterSettings?.nowPrimaryExpiresAt === 'string' && Number.isFinite(new Date(pageFilterSettings.nowPrimaryExpiresAt).getTime())
        ? pageFilterSettings.nowPrimaryExpiresAt
        : null,
      habitView: pageFilterSettings?.habitView === 'month' ? 'month' : 'week',
      habitStatisticsRange: ['7d', '30d', '90d', '1y'].includes(String(pageFilterSettings?.habitStatisticsRange))
        ? pageFilterSettings?.habitStatisticsRange as import('../../shared/types').HabitStatisticsRange : 'all',
      settingsLocation,
      scheduleTab,
      calendarView,
      calendarProjectIds: normalizeIds(pageFilterSettings?.calendarProjectIds),
      scheduleProjectIds: normalizeIds(pageFilterSettings?.scheduleProjectIds),
      overdueProjectIds: normalizeIds(pageFilterSettings?.overdueProjectIds),
      statisticsProjectIds: normalizeIds(pageFilterSettings?.statisticsProjectIds),
      habitProjectIds: normalizeIds(pageFilterSettings?.habitProjectIds),
      calendarFilter: {
        waiting: pageFilterSettings?.calendarFilter?.waiting !== false,
        staged: pageFilterSettings?.calendarFilter?.staged !== false,
        in_progress: pageFilterSettings?.calendarFilter?.in_progress !== false,
        done: pageFilterSettings?.calendarFilter?.done !== false,
        abandoned: pageFilterSettings?.calendarFilter?.abandoned !== false,
        deleted: false
      },
      scheduleFilter: {
        waiting: pageFilterSettings?.scheduleFilter?.waiting !== false,
        staged: pageFilterSettings?.scheduleFilter?.staged !== false,
        in_progress: pageFilterSettings?.scheduleFilter?.in_progress !== false,
        done: pageFilterSettings?.scheduleFilter?.done !== false,
        abandoned: pageFilterSettings?.scheduleFilter?.abandoned === true,
        deleted: false
      },
      overdueFilter: {
        waiting: pageFilterSettings?.overdueFilter?.waiting !== false,
        staged: pageFilterSettings?.overdueFilter?.staged === true,
        in_progress: pageFilterSettings?.overdueFilter?.in_progress !== false,
        done: pageFilterSettings?.overdueFilter?.done === true,
        abandoned: pageFilterSettings?.overdueFilter?.abandoned === true,
        deleted: false
      },
      calendarFlaggedOnly: pageFilterSettings?.calendarFlaggedOnly === true,
      scheduleFlaggedOnly: pageFilterSettings?.scheduleFlaggedOnly === true,
      overdueRange: normalizeOverdueRange(pageFilterSettings?.overdueRange),
      overdueFlaggedOnly: pageFilterSettings?.overdueFlaggedOnly === true,
      importantProjectIds: normalizeIds(pageFilterSettings?.importantProjectIds),
      selectedTagId: typeof pageFilterSettings?.selectedTagId === 'string' && pageFilterSettings.selectedTagId
        ? pageFilterSettings.selectedTagId
        : null,
      tagProjectIds: normalizeIds(pageFilterSettings?.tagProjectIds),
      tagFilter,
      childDisplaySettings: Object.fromEntries(Object.entries(pageFilterSettings?.childDisplaySettings || {}).flatMap(([cardId, raw]) => {
        if (!raw || typeof raw !== 'object') return []
        return [[cardId, {
          waiting: raw.waiting !== false,
          staged: raw.staged === true,
          in_progress: raw.in_progress !== false,
          done: raw.done === true,
          abandoned: raw.abandoned === true,
          deleted: false
        }]]
      })),
      mergeRepeats: {
        important: pageFilterSettings?.mergeRepeats?.important === true,
        overdue: pageFilterSettings?.mergeRepeats?.overdue === true,
        tags: pageFilterSettings?.mergeRepeats?.tags === true,
        calendar: pageFilterSettings?.mergeRepeats?.calendar === true,
        schedule: pageFilterSettings?.mergeRepeats?.schedule === true
      },
      search: {
        resultTypes: Array.isArray(pageFilterSettings?.search?.resultTypes)
          ? [...new Set(pageFilterSettings.search.resultTypes.filter((value) => value === 'project' || value === 'board' || value === 'card'))]
          : [],
        lifecycles: Array.isArray(pageFilterSettings?.search?.lifecycles)
          ? [...new Set(pageFilterSettings.search.lifecycles.filter((value) => value === 'active' || value === 'archived' || value === 'deleted'))]
          : [],
        cardStatuses: Array.isArray(pageFilterSettings?.search?.cardStatuses)
          ? [...new Set(pageFilterSettings.search.cardStatuses.filter((value) => value === 'waiting' || value === 'in_progress' || value === 'staged' || value === 'done' || value === 'abandoned'))]
          : [],
        flaggedOnly: pageFilterSettings?.search?.flaggedOnly === true,
        mergeRepeats: pageFilterSettings?.search?.mergeRepeats !== false,
        projectId: typeof pageFilterSettings?.search?.projectId === 'string' && pageFilterSettings.search.projectId
          ? pageFilterSettings.search.projectId
          : null
      }
    },
    focusSettings: { durationMinutes },
    scheduleSettings: {
      allowFutureHabitCheckins: value.scheduleSettings?.allowFutureHabitCheckins === true,
      defaultStartReminderMinutes: normalizeReminderDefault(value.scheduleSettings?.defaultStartReminderMinutes),
      defaultDueReminderMinutes: normalizeReminderDefault(value.scheduleSettings?.defaultDueReminderMinutes),
      defaultStartTime: normalizeTime(value.scheduleSettings?.defaultStartTime, DEFAULT_SCHEDULE_SETTINGS.defaultStartTime),
      defaultDueTime: normalizeTime(value.scheduleSettings?.defaultDueTime, DEFAULT_SCHEDULE_SETTINGS.defaultDueTime),
      repeatDefaultStartTime: normalizeTime(value.scheduleSettings?.repeatDefaultStartTime, DEFAULT_SCHEDULE_SETTINGS.repeatDefaultStartTime),
      repeatHourlyStartMinute: Math.min(59, Math.max(0, Math.floor(Number(value.scheduleSettings?.repeatHourlyStartMinute) || 0))),
      repeatHourlyDurationMinutes: Math.max(1, Math.floor(Number(value.scheduleSettings?.repeatHourlyDurationMinutes) || DEFAULT_SCHEDULE_SETTINGS.repeatHourlyDurationMinutes)),
      repeatLongDurationHours: Math.max(1, Math.floor(Number(value.scheduleSettings?.repeatLongDurationHours) || DEFAULT_SCHEDULE_SETTINGS.repeatLongDurationHours)),
      repeatEarlyCompletionLimit
    },
    shortcuts
  }
  if (Array.isArray(value.projects)) return normalized
  if (!value.boards.length) return { ...normalized, projects: [] }
  const now = new Date().toISOString()
  const project: StoredProject = {
    id: 'default-project', title: '默认项目', titleAutoGenerated: true, color: '#657df0', sort: 0, focusMinutes: 0, pomodoroCount: 0, createdAt: now, updatedAt: now, deletedAt: null, archivedAt: null
  }
  return { ...normalized, projects: [project], boards: normalized.boards.map((board) => ({ ...board, projectId: project.id })) }
}
