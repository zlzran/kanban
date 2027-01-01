export {}

interface ScheduleFact {
  id: string
  kind: 'task' | 'note'
  isDirectory: boolean
  status: string
  repeatEnabled: boolean
  repeatInstance: boolean
  availableAt: string | null
  dueAt: string | null
  triggerAt: string | null
}

interface IndexScheduleMessage {
  type: 'index-schedule'
  generation: number
  cards: ScheduleFact[]
}

let generation = 0
let scheduleFacts: ScheduleFact[] = []
let candidateIds: string[] = []

function validTime(value: string | null): number | null {
  if (!value) return null
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : null
}

function publish(timestamp = Date.now()): void {
  const overdueIds: string[] = []
  for (const card of scheduleFacts) {
    const dueAt = validTime(card.dueAt)
    if (dueAt !== null && dueAt < timestamp && card.status !== 'deleted') overdueIds.push(card.id)
  }
  self.postMessage({ type: 'schedule-index', generation, candidateIds, overdueIds, timestamp })
}

self.addEventListener('message', (event: MessageEvent<IndexScheduleMessage>) => {
  if (event.data?.type !== 'index-schedule' || event.data.generation < generation) return
  generation = event.data.generation
  scheduleFacts = event.data.cards.filter((card) => card.kind === 'task' && !card.isDirectory && card.status !== 'deleted'
    && Boolean(card.repeatEnabled || card.availableAt || card.dueAt || (card.repeatInstance && card.triggerAt)))
  candidateIds = scheduleFacts.map((card) => card.id)
  publish()
})

// Time-derived indexes are refreshed here instead of waking React to scan the
// workspace. The renderer receives only the compact changed result.
self.setInterval(() => {
  if (generation > 0) publish()
}, 60_000)
