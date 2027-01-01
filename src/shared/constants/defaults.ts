import type { PageFilterSettings, ShortcutSettings, ThemePalette } from '../types'

export const DEFAULT_PAGE_FILTER_SETTINGS: PageFilterSettings = {
  sidebarOrder: ['boards', 'inbox', 'now', 'overdue', 'habits', 'tags', 'statistics'],
  sidebarPinned: ['boards', 'inbox', 'now', 'overdue', 'habits', 'tags', 'statistics'],
  projectFocusEnabled: false,
  projectFocusIds: [],
  focusedProjectFilters: {},
  pageFocusTargets: {},
  collapsedCardIds: [],
  nowSkippedUntil: {},
  nowTodayDate: null,
  nowTodayCardIds: [],
  nowBoardOrder: [],
  nowBoardHeights: {},
  nowPrimaryCardId: null,
  nowPrimaryExpiresAt: null,
  habitView: 'week',
  habitStatisticsRange: 'all',
  settingsLocation: { tab: 'data', dataTab: 'workspace' },
  scheduleTab: 'overdue',
  calendarView: 'month',
  calendarProjectIds: [],
  scheduleProjectIds: [],
  overdueProjectIds: [],
  statisticsProjectIds: [],
  habitProjectIds: [],
  calendarFilter: { waiting: true, staged: true, in_progress: true, done: true, abandoned: true, deleted: false },
  scheduleFilter: { waiting: true, staged: true, in_progress: true, done: true, abandoned: false, deleted: false },
  overdueFilter: { waiting: true, staged: false, in_progress: true, done: false, abandoned: false, deleted: false },
  calendarFlaggedOnly: false,
  scheduleFlaggedOnly: false,
  overdueRange: { from: '', through: '' },
  overdueFlaggedOnly: false,
  importantProjectIds: [],
  selectedTagId: null,
  tagProjectIds: [],
  tagFilter: { waiting: true, staged: true, in_progress: true, done: true, abandoned: true, deleted: false },
  childDisplaySettings: {},
  mergeRepeats: {
    important: false,
    overdue: false,
    tags: false,
    calendar: false,
    schedule: false
  },
  search: {
    resultTypes: [],
    lifecycles: [],
    cardStatuses: [],
    flaggedOnly: false,
    mergeRepeats: true,
    projectId: null
  }
}

export const DEFAULT_SCHEDULE_SETTINGS = {
  allowFutureHabitCheckins: false,
  defaultStartReminderMinutes: -1,
  defaultDueReminderMinutes: -1,
  defaultStartTime: '08:00',
  defaultDueTime: '17:00',
  repeatDefaultStartTime: '08:00',
  repeatHourlyStartMinute: 0,
  repeatHourlyDurationMinutes: 50,
  repeatLongDurationHours: 10,
  repeatEarlyCompletionLimit: 7
} as const

export const COLORS = [
  '#5b8def',
  '#9b7de5',
  '#ec6f8c',
  '#e7a33e',
  '#42a57c',
  '#4aa8b8'
] as const

export const DEFAULT_THEME_PALETTE: ThemePalette = {
  color: '#b3b3b3',
  projectBrightness: 94,
  boardBrightness: 79,
  cardBrightness: 94,
  cornerRadius: 0
}

export const DEFAULT_SHORTCUTS: ShortcutSettings = {
  inbox: 'CommandOrControl+Alt+I',
  inboxView: 'Command+Shift+M',
  projectTabs: 'Command+1',
  projectViews: 'Control+Alt+1',
  planTabs: 'Command+1',
  boards: 'Command+Shift+P',
  important: 'Command+Shift+I',
  habits: 'Control+Shift+H',
  tags: 'Command+Shift+T',
  settings: 'Command+Shift+S',
  plan: 'Command+Shift+C',
  search: 'Command+Shift+F',
  visitHistory: 'Control+Shift+V',
  projectFocus: 'Control+Shift+F',
  syncWorkspace: 'Control+Shift+S',
  globalFocus: 'Control+Shift+T',
  newSiblingCard: 'Command+N',
  newChildCard: 'Command+Shift+N',
  editCardContent: 'Command+E',
  undo: 'Command+Z',
  redo: 'Command+Shift+Z'
}
