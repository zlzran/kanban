export interface DisplaySettings {
  language: 'zh-CN' | 'en'
  boardColumns: number | 'auto'
  boardWidth: 'auto' | 'narrow' | 'medium' | 'wide'
  boardHeight: 'small' | 'medium' | 'large' | 'extra-large'
  fontSize: 'small' | 'medium' | 'large' | 'extra-large'
  dockTimerEnabled: boolean
  statusBarTimerEnabled: boolean
  inAppFocusBannerEnabled: boolean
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
  defaultStartTime: string
  defaultDueTime: string
  repeatDefaultStartTime: string
  repeatHourlyStartMinute: number
  repeatHourlyDurationMinutes: number
  repeatLongDurationHours: number
  repeatEarlyCompletionLimit: number
}
