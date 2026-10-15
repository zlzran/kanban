export type CardReminderAnchor = 'start' | 'due'

/**
 * Keep reminder presets identical on every client. A platform may choose a
 * different visual presentation, but persisted reminder specs use this list.
 */
export const CARD_REMINDER_OFFSET_MINUTES = [0, 5, 10, 30, 60, 1440] as const
export const MAX_CARD_REMINDER_SPECS = CARD_REMINDER_OFFSET_MINUTES.length * 2

export interface CardReminderSpec {
  anchor: CardReminderAnchor
  offsetMinutes: number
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
  return (CARD_REMINDER_OFFSET_MINUTES as readonly number[]).includes(value)
}

export function normalizeCardReminderSpecs(value: unknown): CardReminderSpec[] {
  if (!Array.isArray(value) || value.length > MAX_CARD_REMINDER_SPECS) throw new TypeError('Invalid reminder settings')
  const result = new Map<string, CardReminderSpec>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('Invalid reminder setting')
    const anchor = (item as CardReminderSpec).anchor
    const offsetMinutes = Number((item as CardReminderSpec).offsetMinutes)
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
  if (anchor === 'due') return values.dueAt || null
  return values.availableAt || (values.generatedByRuleId ? values.triggerAt || null : null)
}

export function calculateReminderTriggerAt(anchorValue: string | null | undefined, offsetMinutes: number): string | null {
  if (!anchorValue) return null
  const timestamp = new Date(anchorValue).getTime() - offsetMinutes * 60_000
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
}
