import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app, Notification } from 'electron'
import type { ReminderSystemStatus } from '../../shared/types'
import type { ReminderRegistration } from './reminderPolicy'
import { mainLocalize } from './localize'

interface NativeBridge { onResponse?: (callback: () => void) => void; request: (request: string) => Promise<string> }
interface NativeResponse<T> { ok: boolean; result?: T }
export interface MacScheduledReminder {
  members: Array<{ id: string; triggerAt: string }>
  id: string
  cardId: string
  title: string
  body: string
  triggerAt: string
}
export interface MacReminderAction {
  triggerAt?: string
  action: 'complete' | 'center' | 'open' | 'snooze_10'
  reminderId: string
  cardId: string
}
let bridge: NativeBridge | null | undefined
// A temporary SQLite profile alone does not isolate UNUserNotificationCenter.
// Never open the real notification queue, receipt store or action queue from E2E.
const isolatedTest = process.env.YISHANKANBAN_E2E === '1'

function loadBridge(): NativeBridge | null {
  if (bridge !== undefined) return bridge
  if (isolatedTest || process.platform !== 'darwin') return (bridge = null)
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
export function initializeMacReminderNotifications(onResponse: () => void): boolean {
  const native = loadBridge()
  native?.onResponse?.(onResponse)
  return Boolean(native)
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
  if (isolatedTest) return { supported: false, authorization: 'unknown', canDeliver: false }
  const result = await nativeRequest<ReminderSystemStatus>(method)
  if (result) return result
  return { supported: Notification.isSupported(), authorization: 'unknown',
    canDeliver: process.platform !== 'darwin' && Notification.isSupported() }
}

export function loadReminderSystemStatus(): Promise<ReminderSystemStatus> { return requestStatus('status') }
export function requestReminderPermission(): Promise<ReminderSystemStatus> { return requestStatus('request-permission') }

async function registrations(method: string, params?: Record<string, unknown>): Promise<Map<string, ReminderRegistration>> {
  const result = await nativeRequest<{ registrations: ReminderRegistration[] }>(method, params)
  if (!Array.isArray(result?.registrations)) throw new Error('Notification registration unavailable')
  return new Map(result.registrations.map((row) => [row.id, row]))
}

export async function replaceMacReminderSchedule(reminders: MacScheduledReminder[]): Promise<Map<string, ReminderRegistration>> {
  return registrations('replace-schedule', {
    reminders,
    snoozeTitle: mainLocalize('稍后 10 分钟', 'Snooze 10 minutes'),
    completeTitle: mainLocalize('完成任务', 'Complete task'),
    openTitle: mainLocalize('打开', 'Open')
  })
}

export async function loadMacDeliveryReceipts(): Promise<Array<{ id: string; triggerAt: string }>> {
  return await nativeRequest<Array<{ id: string; triggerAt: string }>>('delivered-reminders') ?? []
}

export function loadMacRegistrations(): Promise<Map<string, ReminderRegistration>> {
  return registrations('registered-ids')
}

export async function drainMacReminderActions(): Promise<MacReminderAction[]> {
  const result = await nativeRequest<{ actions: MacReminderAction[] }>('drain-responses')
  return result?.actions || []
}
