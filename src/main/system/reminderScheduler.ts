import { Notification } from 'electron'
import { loadDuePendingReminders, loadNextPendingReminder, markReminderDelivered } from '../storage'
import { mainLocalize } from './localize'

let timer: ReturnType<typeof setTimeout> | null = null
let openCard: ((cardId: string) => void) | null = null
const MAX_TIMER_MS = 60_000

function clearTimer(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

function showReminder(cardId: string, title: string, anchor: 'start' | 'due'): void {
  if (!Notification.isSupported()) return
  const notification = new Notification({
    title: title || mainLocalize('未命名卡片', 'Untitled card'),
    body: anchor === 'start' ? mainLocalize('卡片开始时间已到', 'This card is ready to start') : mainLocalize('卡片截止时间提醒', 'This card is due soon'),
    silent: false
  })
  notification.on('click', () => openCard?.(cardId))
  notification.show()
}

function showMissedSummary(count: number): void {
  if (!Notification.isSupported() || count <= 0) return
  new Notification({
    title: mainLocalize('错过的提醒', 'Missed reminders'),
    body: mainLocalize(`你有 ${count} 个已错过的卡片提醒`, `You have ${count} missed card reminders`),
    silent: false
  }).show()
}

function run(): void {
  clearTimer()
  try {
    const now = new Date().toISOString()
    const due = loadDuePendingReminders(now, 100)
    const recentBoundary = Date.now() - 2 * 60 * 60 * 1000
    let missed = 0
    for (const reminder of due) {
      if (new Date(reminder.triggerAt).getTime() < recentBoundary) missed += 1
      else showReminder(reminder.cardId, reminder.title, reminder.anchor)
      markReminderDelivered(reminder.id, now)
    }
    showMissedSummary(missed)
    const next = loadNextPendingReminder()
    if (!next) return
    const delay = Math.max(50, Math.min(MAX_TIMER_MS, new Date(next.triggerAt).getTime() - Date.now()))
    timer = setTimeout(run, delay)
  } catch (error) {
    console.error('Reminder scheduler refresh failed', error)
    timer = setTimeout(run, MAX_TIMER_MS)
  }
}

export function startReminderScheduler(onOpenCard: (cardId: string) => void): void {
  openCard = onOpenCard
  run()
}

export function refreshReminderScheduler(): void {
  if (!openCard) return
  run()
}

export function stopReminderScheduler(): void {
  clearTimer()
  openCard = null
}
