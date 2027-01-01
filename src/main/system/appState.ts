// Mutable singleton app-wide state, shared across windows/system/ipc modules.
// ES module `let` exports create live bindings, so reassignment inside one
// module is visible in every other importer.
import type { BrowserWindow, Tray } from 'electron'

export let mainWindow: BrowserWindow | null = null
export function setMainWindow(value: BrowserWindow | null): void { mainWindow = value }

export let quickInboxWindow: BrowserWindow | null = null
export function setQuickInboxWindow(value: BrowserWindow | null): void { quickInboxWindow = value }

export let quickInboxOrigin: { mainVisible: boolean; mainFocused: boolean; mainMinimized: boolean } | null = null
export function setQuickInboxOrigin(value: typeof quickInboxOrigin): void { quickInboxOrigin = value }

export let appQuitting = false
export function setAppQuitting(value: boolean): void { appQuitting = value }

export let currentInboxShortcut = 'CommandOrControl+Shift+I'
export function setCurrentInboxShortcut(value: string): void { currentInboxShortcut = value }

export let appLanguage: 'zh-CN' | 'en' = 'zh-CN'
const languageListeners = new Set<() => void>()
export function onAppLanguageChange(listener: () => void): () => void {
  languageListeners.add(listener)
  return () => languageListeners.delete(listener)
}
export function setAppLanguage(value: 'zh-CN' | 'en'): void {
  if (value === appLanguage) return
  appLanguage = value
  for (const listener of languageListeners) listener()
}

export interface StatusBarFocus {
  /** Shared parked timers and untimed cards. Missing means empty. */
  sessionId?: string
  untimed?: boolean
  pausedSessions?: StatusBarFocus[]
  elapsedMs?: number
  cardId: string
  targetType?: 'card' | 'board' | 'project' | 'global'
  startedAt: number
  endsAt: number
  remainingMs: number
  durationMs: number
  running: boolean
}
export interface FocusDisplaySettings { activeCardId?: string; activeTitle?: string; pausedTitles?: string[]; dockTimerEnabled: boolean; statusBarTimerEnabled: boolean }
export type DockFocusState = 'none' | 'running' | 'paused'

export let focusDisplaySettings: FocusDisplaySettings = { dockTimerEnabled: true, statusBarTimerEnabled: true }
export function setFocusDisplaySettings(value: FocusDisplaySettings): void { focusDisplaySettings = value }

export let statusBarTray: Tray | null = null
export function setStatusBarTray(value: Tray | null): void { statusBarTray = value }

export let statusBarFocus: StatusBarFocus | null = null
export function setStatusBarFocus(value: StatusBarFocus | null): void { statusBarFocus = value }

export let statusBarTimer: NodeJS.Timeout | null = null
export function setStatusBarTimer(value: NodeJS.Timeout | null): void { statusBarTimer = value }
