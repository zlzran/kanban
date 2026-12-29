export type CardReminderAnchor = 'start' | 'due' | 'at'

/**
 * Keep reminder presets identical on every client. A platform may choose a
 * different presentation. Custom offsets are validated independently.
 */
export const CARD_REMINDER_OFFSET_MINUTES = [0, 5, 10, 30, 60, 1440] as const
export const MAX_CARD_REMINDER_SPECS = CARD_REMINDER_OFFSET_MINUTES.length * 2

export interface CardReminderSpec {
  anchor: CardReminderAnchor
  offsetMinutes: number
  /** Fixed UTC instant, only for anchor=at. Relative reminders omit it. */
  at?: string
}

export interface CardReminder extends CardReminderSpec {
  id: string
  cardId: string
  triggerAt: string
  status: 'pending' | 'delivered' | 'cancelled'
}

export interface ReminderSystemStatus {
  supported: boolean
  authorization: 'not_determined' | 'denied' | 'authorized' | 'provisional' | 'ephemeral' | 'unknown'
  canDeliver: boolean
  /** Last scheduling attempt on this device. Never synced. */
  schedulingFailed?: boolean
}

export type ReminderActivityKind = 'delivered' | 'missed' | 'snoozed'

/** Device-local delivery history. It is intentionally not synced. */
export interface ReminderActivity {
  id: string
  reminderId: string
  cardId: string
  title: string
  anchor: CardReminderAnchor
  scheduledAt: string
  occurredAt: string
  /** Legacy delivered rows indicate handoff only. A positive OS receipt confirms delivery. */
  deliveryConfirmed?: boolean
  canDelay?: boolean
  kind: ReminderActivityKind
  read: boolean
}

export interface ReminderActivityPage {
  items: ReminderActivity[]
  unreadCount: number
}

export interface ReminderAnchorValues {
  availableAt?: string | null
  dueAt?: string | null
  triggerAt?: string | null
  generatedByRuleId?: string | null
}

export function isCardReminderOffset(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 365 * 1440
}

export function normalizeCardReminderSpecs(value: unknown): CardReminderSpec[] {
  if (!Array.isArray(value) || value.length > MAX_CARD_REMINDER_SPECS) throw new TypeError('Invalid reminder settings')
  const result = new Map<string, CardReminderSpec>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('Invalid reminder setting')
    const anchor = (item as CardReminderSpec).anchor
    const { offsetMinutes, at } = item as CardReminderSpec
    if (anchor === 'at') {
      if (offsetMinutes !== 0 || typeof at !== 'string' || !/^\d{4}-.*Z$/.test(at)
        || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at || result.has('at')) {
        throw new TypeError('Invalid fixed reminder')
      }
      result.set('at', { anchor, offsetMinutes: 0, at })
      continue
    }
    if (at !== undefined) throw new TypeError('Unexpected fixed reminder time')
    if ((anchor !== 'start' && anchor !== 'due') || !isCardReminderOffset(offsetMinutes)) {
      throw new TypeError('Invalid reminder setting')
    }
    result.set(`${anchor}:${offsetMinutes}`, { anchor, offsetMinutes })
  }
  return [...result.values()].sort((left, right) => left.anchor.localeCompare(right.anchor)
    || left.offsetMinutes - right.offsetMinutes)
}

/** Generated recurrence tasks start at their trigger unless explicitly moved. */
export function reminderAnchorValue(anchor: CardReminderAnchor, values: ReminderAnchorValues): string | null {
  if (anchor === 'at') return null
  if (anchor === 'due') return values.dueAt || null
  return values.availableAt || (values.generatedByRuleId ? values.triggerAt || null : null)
}

export function calculateReminderTriggerAt(anchorValue: string | null | undefined, offsetMinutes: number): string | null {
  if (!anchorValue) return null
  const timestamp = new Date(anchorValue).getTime() - offsetMinutes * 60_000
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
}

export type ReminderHistoryScope = 'missed' | 'history'
export interface ReminderCursor { triggerAt: string; id: string }
export interface UpcomingReminder extends CardReminder {
  title: string
  project: string
  kanban: string
  snoozed: boolean
}
export interface UpcomingReminderPage {
  items: UpcomingReminder[]
  nextCursor: ReminderCursor | null
}
export interface ReminderDelay {
  id: string
  triggerAt: string
  minutes: 5 | 10 | 30 | 60
}

/** Shared in app_state.schedule_settings. Missing or unsupported values disable the default. */
export const DEFAULT_REMINDER_CHOICES = [-1, 0, 5, 10, 15, 30, 60, 120, 1440] as const
export function normalizeReminderDefault(value: unknown): number {
  return typeof value === 'number' && (DEFAULT_REMINDER_CHOICES as readonly number[]).includes(value) ? value : -1
}

// Local to display_settings in this workspace. Times use the Mac's wall clock.
export interface NotificationPreferences {
  quiet: boolean
  start: string
  end: string
  hideTitle: boolean
  group: boolean
}

export function notificationPreferences(input?: unknown): NotificationPreferences {
  const value = (input || {}) as Partial<NotificationPreferences>
  const time = (v: unknown, fallback: string): string =>
    typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fallback
  return {
    quiet: value.quiet === true, start: time(value.start, '22:00'), end: time(value.end, '08:00'),
    hideTitle: value.hideTitle === true, group: value.group === true
  }
}

export interface ReminderPlanQuery {
  now: string
  zone: string
  quiet: boolean
  start: string
  end: string
  group: boolean
  triggers: string[]
}
export interface ReminderPlan {
  until?: string
  boundary: string
  buckets: Array<{ fire: string; indices: number[] }>
}
