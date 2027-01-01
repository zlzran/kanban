import { persistReminderMute, remindersMuted } from './reminderMute'
import { Notification } from 'electron'
import {
  getDatabaseInfo,
  cancelInactivePendingReminders,
  loadDuePendingReminders,
  loadNextPendingReminder,
  loadPendingReminders,
  markMissedPendingReminders,
  markReminderDelivered
} from '../storage'
import { mainLocalize } from './localize'
import {
  drainMacReminderActions,
  loadMacRegistrations,
  loadReminderSystemStatus,
  replaceMacReminderSchedule
} from './macReminderNotifications'

import { loadNotificationPreferences, isCurrentReminderAction } from '../storage/reminders'
import { registeredTime, type ReminderRegistration } from './reminderPolicy'

type Planner = Pick<import('../kernel/kernelWriteRuntime').KernelWriteRuntime, 'planReminders' | 'delayReminder'>
let planner: Planner | null = null

function plan(now: string, prefs: import('../../shared/types').NotificationPreferences, triggers: string[]) {
  if (!planner) throw new Error('Reminder scheduler is stopped')
  return planner.planReminders({
    now, zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    quiet: prefs.quiet, start: prefs.start, end: prefs.end, group: prefs.group, triggers
  })
}

type OpenReminder = (cardId: string, action?: 'open' | 'complete' | 'center' | 'unavailable') => void
let timer: ReturnType<typeof setTimeout> | null = null
let openCard: OpenReminder | null = null
let notifyActivityChanged: (() => void) | null = null
let runGeneration = 0
let registered: Map<string, ReminderRegistration> | null = null
let deliveryQueue = Promise.resolve()
let schedulingFailed = false

export function reminderSchedulingFailed(): boolean { return schedulingFailed }

function updateSchedulingFailure(failed: boolean): void {
  if (failed === schedulingFailed) return
  schedulingFailed = failed
  notifyActivityChanged?.()
}

const MAX_TIMER_MS = 60_000

function clearTimer(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

function showReminder(cardId: string, title: string, anchor: 'start' | 'due' | 'at'): boolean {
  if (remindersMuted() || !Notification.isSupported()) return false
  const notification = new Notification({
    title: title || mainLocalize('未命名卡片', 'Untitled card'),
    body: anchor === 'at' ? mainLocalize('任务提醒', 'Task reminder') : anchor === 'start' ? mainLocalize('任务开始时间提醒', 'Task start reminder') : mainLocalize('任务截止时间提醒', 'Task deadline reminder'),
    silent: false
  })
  notification.on('click', () => openCard?.(cardId))
  notification.show()
  return true
}

function showMissedSummary(count: number): boolean {
  if (remindersMuted() || !Notification.isSupported() || count <= 0) return false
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
    if (action.action === 'center') { openCard?.('', 'center'); continue }
    if (!isCurrentReminderAction(action.reminderId, action.cardId, action.triggerAt)) {
      if (action.action === 'open') openCard?.('', 'unavailable')
      continue
    }
    if (action.action === 'snooze_10') {
      if (action.triggerAt && await planner?.delayReminder({ id: action.reminderId, triggerAt: action.triggerAt, minutes: 10 })) {
        notifyActivityChanged?.()
      }
    } else {
      openCard?.(action.cardId, action.action)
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
  const prior = registered ?? await loadMacRegistrations()
  if (generation !== runGeneration || !openCard) return

  const prefs = loadNotificationPreferences()
  const decision = await plan(now, prefs, [])
  if (generation !== runGeneration || !openCard) return
  const until = decision.until ? new Date(decision.until) : null
  const recentBoundary = Date.parse(decision.boundary)
  const missed = until ? 0 : markMissedPendingReminders(
    new Date(recentBoundary).toISOString(), now, [...prior.keys()]
  )
  if (missed > 0) notifyActivityChanged?.()
  const due = until ? [] : loadDuePendingReminders(now, 100)
  const immediateIds = new Map<string, string>()
  for (const reminder of due) {
    const fireAt = registeredTime(prior.get(reminder.id), reminder.triggerAt)
    if (fireAt && fireAt <= now) {
      if (markReminderDelivered(reminder.id, fireAt, reminder.triggerAt)) notifyActivityChanged?.()
    } else {
      immediateIds.set(reminder.id, reminder.triggerAt)
    }
  }

  const pending = loadPendingReminders(64)
  const items = pending.map((reminder) => ({
    id: reminder.id,
    cardId: reminder.cardId,
    title: reminder.title || mainLocalize('未命名卡片', 'Untitled card'),
    body: reminder.anchor === 'at' ? mainLocalize('任务提醒', 'Task reminder') : reminder.anchor === 'start'
      ? mainLocalize('任务开始时间提醒', 'Task start reminder')
      : mainLocalize('任务截止时间提醒', 'Task deadline reminder'),
    triggerAt: reminder.triggerAt
  }))
  const generic = mainLocalize('任务提醒', 'Task reminder')
  const summary = (count: number) => mainLocalize(`共 ${count} 条提醒，点击查看提醒中心`, `${count} reminders. Open Reminder center`)
  const schedulePlan = items.length ? await plan(now, prefs, items.map(item => item.triggerAt)) : null
  if (generation !== runGeneration || !openCard) return
  const requests = schedulePlan ? schedulePlan.buckets.map(({ fire, indices }) => {
    const first = items[indices[0]]
    const grouped = indices.length > 1
    return {
      id: grouped ? 'summary.' + first.id : first.id,
      cardId: grouped ? '' : first.cardId,
      title: grouped || prefs.hideTitle ? generic : first.title,
      body: grouped ? summary(indices.length) : first.body,
      triggerAt: fire,
      members: indices.map(i => ({ id: items[i].id, triggerAt: items[i].triggerAt }))
    }
  }) : []
  registered = null // A refresh during replacement must reload the native result.
  const scheduled = await replaceMacReminderSchedule(requests)
  if (generation !== runGeneration || !openCard) return
  // A transient native scheduling failure must not turn an already-due row
  // into a 50 ms retry loop. Keep the row pending and retry at the normal
  // health-check interval instead of falsely marking it delivered.
  updateSchedulingFailure(pending.some((item) => !scheduled.has(item.id)))
  registered = scheduled
  for (const [id, triggerAt] of immediateIds) {
    if (scheduled.has(id) && markReminderDelivered(id, now, triggerAt)) notifyActivityChanged?.()
  }
  if (missed > 0) showMissedSummary(missed)
  if (until) {
    if (pending.length) schedule(Math.max(50, Math.min(MAX_TIMER_MS, until.getTime() - Date.now())), generation)
    return
  }
  if (pending.some((item) => !scheduled.has(item.id) && item.triggerAt <= now)) {
    schedule(MAX_TIMER_MS, generation)
    return
  }
  scheduleNext(generation)
}

// A successful show() call alone does not mean Windows displayed the toast.
function presentWindowsReminder(title: string, body: string, click: () => void): Promise<boolean> {
  return new Promise(resolve => {
    const toast = new Notification({ title, body })
    const timeout = setTimeout(() => finish(false), 10_000)
    function finish(shown: boolean): void {
      clearTimeout(timeout)
      resolve(shown)
    }
    toast.once('click', click)
    toast.once('show', () => finish(true))
    toast.once('failed', () => finish(false))
    toast.show()
  })
}

async function runWindows(now: string, generation: number): Promise<void> {
  if (!Notification.isSupported()) {
    schedule(MAX_TIMER_MS, generation)
    return
  }
  const path = getDatabaseInfo().path
  const prefs = loadNotificationPreferences()
  const due = loadDuePendingReminders(now, 100)
  if (!due.length) {
    updateSchedulingFailure(false)
    scheduleNext(generation)
    return
  }
  const decision = await plan(now, prefs, due.map(item => item.triggerAt))
  if (generation !== runGeneration || !openCard || getDatabaseInfo().path !== path) return
  if (decision.until) {
    schedule(Math.max(100, Math.min(MAX_TIMER_MS, Date.parse(decision.until) - Date.now())), generation)
    return
  }
  const boundary = Date.parse(decision.boundary)
  const missed = due.filter(item => Date.parse(item.triggerAt) < boundary)
  const groups = decision.buckets.map(bucket => bucket.indices.map(i => due[i])
    .filter(item => Date.parse(item.triggerAt) >= boundary)).filter(items => items.length)
  if (missed.length) groups.unshift(missed)
  const generic = mainLocalize('任务提醒', 'Task reminder')
  let failed = false
  await Promise.all(groups.map(async items => {
    const first = items[0]
    const summary = items === missed || items.length > 1
    const title = items === missed ? mainLocalize('错过的提醒', 'Missed reminders')
      : summary || prefs.hideTitle ? generic : first.title || generic
    const body = summary ? mainLocalize(`共 ${items.length} 条提醒，点击查看提醒中心`, `${items.length} reminders. Open Reminder center`)
      : first.anchor === 'start' ? mainLocalize('任务开始时间提醒', 'Task start reminder')
      : first.anchor === 'due' ? mainLocalize('任务截止时间提醒', 'Task deadline reminder') : generic
    const shown = await presentWindowsReminder(title, body, () => {
      if (!openCard) return
      if (getDatabaseInfo().path !== path) openCard('', 'unavailable')
      else if (summary) openCard('', 'center')
      else if (isCurrentReminderAction(first.id, first.cardId, first.triggerAt)) openCard(first.cardId)
      else openCard('', 'unavailable')
    })
    if (!openCard || getDatabaseInfo().path !== path) return
    if (!shown) { failed = true; return }
    for (const item of items) {
      if (markReminderDelivered(item.id, now, item.triggerAt)) notifyActivityChanged?.()
    }
  }))
  if (generation !== runGeneration || !openCard) return
  updateSchedulingFailure(failed)
  if (failed) schedule(MAX_TIMER_MS, generation)
  else scheduleNext(generation)
}

async function runElectron(now: string, generation: number): Promise<void> {
  if (!Notification.isSupported()) {
    schedule(MAX_TIMER_MS, generation)
    return
  }
  const decision = await plan(now, loadNotificationPreferences(), [])
  if (generation !== runGeneration || !openCard) return
  const due = loadDuePendingReminders(now, 100)
  const recentBoundary = Date.parse(decision.boundary)
  let missed = 0
  for (const reminder of due) {
    if (new Date(reminder.triggerAt).getTime() < recentBoundary) missed += 1
    else if (!showReminder(reminder.cardId, reminder.title, reminder.anchor)) continue
    if (markReminderDelivered(reminder.id, now, reminder.triggerAt)) notifyActivityChanged?.()
  }
  if (missed > 0) showMissedSummary(missed)
  scheduleNext(generation)
}

function run(): Promise<void> {
  const generation = ++runGeneration
  clearTimer()
  if (process.platform !== 'darwin' && process.platform !== 'win32') return runPass(generation)
  // Avoid concurrent native replacements writing an older schedule over a newer one.
  deliveryQueue = deliveryQueue.then(() => runPass(generation))
  return deliveryQueue
}

async function runPass(generation: number): Promise<void> {
  if (generation !== runGeneration || !openCard) return
  try {
    if (remindersMuted()) {
      if (process.platform === 'darwin') registered = await replaceMacReminderSchedule([])
      updateSchedulingFailure(false)
      return
    }
    const now = new Date().toISOString()
    cancelInactivePendingReminders(now)
    if (process.platform === 'darwin') await runMac(now, generation)
    else if (process.platform === 'win32') await runWindows(now, generation)
    else await runElectron(now, generation)
  } catch (error) {
    if (generation === runGeneration) updateSchedulingFailure(true)
    schedule(MAX_TIMER_MS, generation)
    console.error('Reminder scheduler refresh failed', error)
  }
}

export function startReminderScheduler(onOpenCard: OpenReminder, onActivityChanged: () => void, kernel: Planner): void {
  planner = kernel
  if (process.env.YISHANKANBAN_E2E === '1') return
  openCard = onOpenCard
  notifyActivityChanged = onActivityChanged || null
  void run()
}

export async function setReminderMute(value: boolean): Promise<boolean> {
  if (typeof value !== 'boolean') throw new TypeError('Invalid mute state')
  if (!value && remindersMuted() && openCard) {
    // Do not replay elapsed notifications in a burst when sound returns.
    const now = new Date().toISOString()
    if (markMissedPendingReminders(now, now)) notifyActivityChanged?.()
  }
  persistReminderMute(value)
  // The preference is durable. Native replacements stay serialized by run(),
  // which reports scheduling failures separately through the activity listener.
  if (openCard) void run()
  return remindersMuted()
}

export function refreshReminderScheduler(): void {
  if (!openCard) return
  void run()
}

export function stopReminderScheduler(): void {
  runGeneration += 1
  clearTimer()
  planner = null
  openCard = null
  notifyActivityChanged = null
  schedulingFailed = false
  registered = null
}
