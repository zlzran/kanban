export interface CustomBoardLayout {
  boardWidth: number
  boardGap: number
  cardInset: number
  cardGap: number
  boardHeaderHeight: number
}

export const DEFAULT_CUSTOM_BOARD_LAYOUT: CustomBoardLayout = {
  boardWidth: 276,
  boardGap: 10,
  cardInset: 8,
  cardGap: 4,
  boardHeaderHeight: 40
}

export interface DisplaySettings {
  language: 'zh-CN' | 'en'
  boardColumns: number | 'auto'
  boardWidth: 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide'
  customBoardLayoutEnabled: boolean
  customBoardLayout: CustomBoardLayout
  boardHeight: 'small' | 'medium' | 'large' | 'extra-large'
  fontSize: 'small' | 'medium' | 'large' | 'extra-large'
  dockTimerEnabled: boolean
  statusBarTimerEnabled: boolean
  notificationPreferences?: import('./reminder').NotificationPreferences; inAppFocusBannerEnabled: boolean
}

export interface InboxSettings {
  waiting: boolean
  staged: boolean
  in_progress: boolean
  done: boolean
  abandoned: boolean
  deleted: boolean
}

export interface FocusSettings {
  durationMinutes: number
}

export interface ScheduleSettings {
  allowFutureHabitCheckins: boolean
  /** Minutes before newly assigned times. -1 disables, 0 fires at the endpoint. */
  defaultStartReminderMinutes: number
  defaultDueReminderMinutes: number
  defaultStartTime: string
  defaultDueTime: string
  repeatDefaultStartTime: string
  repeatHourlyStartMinute: number
  repeatHourlyDurationMinutes: number
  repeatLongDurationHours: number
  repeatEarlyCompletionLimit: number
}
