import { Notification } from 'electron'
import {
  cancelInactivePendingReminders,
  loadDuePendingReminders,
  loadNextPendingReminder,
  loadPendingReminders,
  markMissedPendingReminders,
  markReminderDelivered,
  snoozeReminder
} from '../storage'
import { mainLocalize } from './localize'
import {
  drainMacReminderActions,
  loadRegisteredMacReminderIds,
  loadReminderSystemStatus,
  replaceMacReminderSchedule
} from './macReminderNotifications'

let timer: ReturnType<typeof setTimeout> | null = null
let openCard: ((cardId: string) => void) | null = null
let notifyActivityChanged: (() => void) | null = null
let runGeneration = 0
let registeredMacReminderIds: Set<string> | null = null
const MAX_TIMER_MS = 60_000
const MISSED_BOUNDARY_MS = 2 * 60 * 60 * 1000

function clearTimer(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

function showReminder(cardId: string, title: string, anchor: 'start' | 'due'): boolean {
  if (!Notification.isSupported()) return false
  const notification = new Notification({
    title: title || mainLocalize('未命名卡片', 'Untitled card'),
    body: anchor === 'start' ? mainLocalize('卡片开始时间已到', 'This card is ready to start') : mainLocalize('卡片截止时间提醒', 'This card is due soon'),
    silent: false
  })
  notification.on('click', () => openCard?.(cardId))
  notification.show()
  return true
}

function showMissedSummary(count: number): boolean {
  if (!Notification.isSupported() || count <= 0) return false
  new Notification({
    title: mainLocalize('错过的提醒', 'Missed reminders'),
    body: mainLocalize(`你有 ${count} 个已错过的卡片提醒`, `You have ${count} missed card reminders`),
    silent: false
  }).show()
  return true
}

function schedule(delay: number, generation: number): void {
  if (generation !== runGeneration || !openCard) return
  timer = setTimeout(() => { void run() }, delay)
}

function scheduleNext(generation: number): void {
  const next = loadNextPendingReminder()
  if (!next) return
  schedule(Math.max(50, Math.min(MAX_TIMER_MS, new Date(next.triggerAt).getTime() - Date.now())), generation)
}

async function applyMacNotificationActions(): Promise<void> {
  for (const action of await drainMacReminderActions()) {
    if (action.action === 'snooze_10') {
      if (snoozeReminder(action.reminderId, new Date(Date.now() + 10 * 60_000).toISOString())) {
        notifyActivityChanged?.()
      }
    } else {
      openCard?.(action.cardId)
    }
  }
}

async function runMac(now: string, generation: number): Promise<void> {
  await applyMacNotificationActions()
  const systemStatus = await loadReminderSystemStatus()
  if (generation !== runGeneration || !openCard) return
  if (!systemStatus.canDeliver) {
    schedule(MAX_TIMER_MS, generation)
    return
  }
  if (!registeredMacReminderIds) registeredMacReminderIds = await loadRegisteredMacReminderIds()
  if (generation !== runGeneration || !openCard) return

  const recentBoundary = Date.now() - MISSED_BOUNDARY_MS
  const missed = markMissedPendingReminders(
    new Date(recentBoundary).toISOString(), now, [...registeredMacReminderIds]
  )
  if (missed > 0) notifyActivityChanged?.()
  const due = loadDuePendingReminders(now, 100)
  const immediateIds = new Set<string>()
  for (const reminder of due) {
    if (registeredMacReminderIds.has(reminder.id)) {
      // The OS owned this request while the app was unavailable; the most
      // truthful delivery timestamp we have is its scheduled trigger time.
      if (markReminderDelivered(reminder.id, reminder.triggerAt)) notifyActivityChanged?.()
    } else {
      immediateIds.add(reminder.id)
    }
  }

  const pending = loadPendingReminders(64)
  const scheduled = await replaceMacReminderSchedule(pending.map((reminder) => ({
    id: reminder.id,
    cardId: reminder.cardId,
    title: reminder.title || mainLocalize('未命名卡片', 'Untitled card'),
    body: reminder.anchor === 'start'
      ? mainLocalize('卡片开始时间已到', 'This card is ready to start')
      : mainLocalize('卡片截止时间提醒', 'This card is due soon'),
    triggerAt: reminder.triggerAt
  })))
  if (generation !== runGeneration || !openCard) return
  // A transient native scheduling failure must not turn an already-due row
  // into a 50 ms retry loop. Keep the row pending and retry at the normal
  // health-check interval instead of falsely marking it delivered.
  if (pending.length > 0 && scheduled.size === 0) {
    registeredMacReminderIds = scheduled
    schedule(MAX_TIMER_MS, generation)
    return
  }
  registeredMacReminderIds = scheduled
  for (const id of immediateIds) {
    if (scheduled.has(id) && markReminderDelivered(id, now)) notifyActivityChanged?.()
  }
  if (missed > 0) showMissedSummary(missed)
  scheduleNext(generation)
}

function runElectron(now: string, generation: number): void {
  if (!Notification.isSupported()) {
    schedule(MAX_TIMER_MS, generation)
    return
  }
  const due = loadDuePendingReminders(now, 100)
  const recentBoundary = Date.now() - MISSED_BOUNDARY_MS
  let missed = 0
  for (const reminder of due) {
    if (new Date(reminder.triggerAt).getTime() < recentBoundary) missed += 1
    else if (!showReminder(reminder.cardId, reminder.title, reminder.anchor)) continue
    if (markReminderDelivered(reminder.id, now)) notifyActivityChanged?.()
  }
  if (missed > 0) showMissedSummary(missed)
  scheduleNext(generation)
}

async function run(): Promise<void> {
  const generation = ++runGeneration
  clearTimer()
  try {
    const now = new Date().toISOString()
    cancelInactivePendingReminders(now)
    if (process.platform === 'darwin') await runMac(now, generation)
    else runElectron(now, generation)
  } catch (error) {
    console.error('Reminder scheduler refresh failed', error)
    schedule(MAX_TIMER_MS, generation)
  }
}

export function startReminderScheduler(onOpenCard: (cardId: string) => void, onActivityChanged?: () => void): void {
  openCard = onOpenCard
  notifyActivityChanged = onActivityChanged || null
  void run()
}

export function refreshReminderScheduler(): void {
  if (!openCard) return
  void run()
}

export function stopReminderScheduler(): void {
  runGeneration += 1
  clearTimer()
  openCard = null
  notifyActivityChanged = null
  registeredMacReminderIds = null
}
