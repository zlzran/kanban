export type CardReminderAnchor = 'start' | 'due'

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
