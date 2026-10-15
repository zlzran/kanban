import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app, Notification } from 'electron'
import type { ReminderSystemStatus } from '../../shared/types'
import { mainLocalize } from './localize'

interface NativeBridge { request: (request: string) => Promise<string> }
interface NativeResponse<T> { ok: boolean; result?: T }
export interface MacScheduledReminder {
  id: string
  cardId: string
  title: string
  body: string
  triggerAt: string
}
export interface MacReminderAction {
  action: 'open' | 'snooze_10'
  reminderId: string
  cardId: string
}
let bridge: NativeBridge | null | undefined

function loadBridge(): NativeBridge | null {
  if (bridge !== undefined) return bridge
  if (process.platform !== 'darwin') return (bridge = null)
  try {
    const path = app.isPackaged
      ? join(process.resourcesPath, 'native', 'reminder-notifications.node')
      : join(app.getAppPath(), 'build', 'native', 'reminder-notifications.node')
    bridge = createRequire(__filename)(path) as NativeBridge
  } catch { bridge = null }
  return bridge
}

/**
 * Register the native notification-center delegate during application launch.
 * macOS can deliver a click/action while it is reopening a terminated app, so
 * waiting for the first scheduler pass risks missing that launch response.
 */
export function initializeMacReminderNotifications(): boolean {
  return Boolean(loadBridge())
}

async function nativeRequest<T>(method: string, params: Record<string, unknown> = {}): Promise<T | null> {
  const native = loadBridge()
  if (!native) return null
  try {
    const response = JSON.parse(await native.request(JSON.stringify({ method, ...params }))) as NativeResponse<T>
    if (response.ok && response.result) return response.result
  } catch { /* return a safe diagnostic below */ }
  return null
}

async function requestStatus(method: 'status' | 'request-permission'): Promise<ReminderSystemStatus> {
  const result = await nativeRequest<ReminderSystemStatus>(method)
  if (result) return result
  return { supported: Notification.isSupported(), authorization: 'unknown',
    canDeliver: process.platform !== 'darwin' && Notification.isSupported() }
}

export function loadReminderSystemStatus(): Promise<ReminderSystemStatus> { return requestStatus('status') }
export function requestReminderPermission(): Promise<ReminderSystemStatus> { return requestStatus('request-permission') }

export async function replaceMacReminderSchedule(reminders: MacScheduledReminder[]): Promise<Set<string>> {
  const result = await nativeRequest<{ scheduledIds: string[] }>('replace-schedule', {
    reminders,
    snoozeTitle: mainLocalize('稍后 10 分钟', 'Snooze 10 minutes'),
    openTitle: mainLocalize('打开', 'Open')
  })
  return new Set(result?.scheduledIds || [])
}

export async function loadRegisteredMacReminderIds(): Promise<Set<string>> {
  const result = await nativeRequest<{ reminderIds: string[] }>('registered-ids')
  return new Set(result?.reminderIds || [])
}

export async function drainMacReminderActions(): Promise<MacReminderAction[]> {
  const result = await nativeRequest<{ actions: MacReminderAction[] }>('drain-responses')
  return result?.actions || []
}
