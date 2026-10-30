export {}

type SearchLifecycle = 'active' | 'archived' | 'deleted'
type SearchResultType = 'project' | 'board' | 'card'

interface SearchProjectFact {
  id: string
  title: string
  lifecycle: SearchLifecycle
  updatedAt: string | null
}

interface SearchCardFact {
  id: string
  boardId: string
  projectId: string | null
  parentId: string | null
  title: string
  content: string
  ownLifecycle: SearchLifecycle
  status: string
  kind: 'task' | 'note'
  flagged: boolean
  updatedAt: string | null
  repeatInstance: boolean
  repeatRootId: string | null
  availableAt: string | null
  childMode: 'parallel' | 'serial'
  sort: number
}

interface SearchBoardFact {
  id: string
  projectId: string | null
  title: string
  lifecycle: SearchLifecycle
  updatedAt: string | null
  executionMode: 'parallel' | 'serial'
  cards: SearchCardFact[]
}

interface QueryFilters {
  resultTypes: SearchResultType[]
  lifecycles: SearchLifecycle[]
  cardStatuses: string[]
  flaggedOnly: boolean
  mergeRepeats: boolean
  projectId: string | null
}

interface SearchResultFact {
  id: string
  type: SearchResultType
  title: string
  content: string
  lifecycle: SearchLifecycle
  projectId: string | null
  boardId: string | null
  cardStatus: string | null
  cardKind: 'task' | 'note' | null
  updatedAt: string | null
  navigable: boolean
}

interface IndexedEntry extends SearchResultFact {
  normalizedText: string
  updatedTime: number
  repeatInstance: boolean
  repeatRootId: string | null
}

type WorkerMessage =
  | { type: 'reset'; generation: number; projects: SearchProjectFact[] }
  | { type: 'begin-update'; generation: number }
  | { type: 'upsert-board'; generation: number; board: SearchBoardFact }
  | { type: 'remove-board'; generation: number; boardId: string }
  | { type: 'finalize'; generation: number }
  | { type: 'query'; requestId: number; generation: number; query: string; filters: QueryFilters; limit: number }

let generation = 0
let projects = new Map<string, SearchProjectFact>()
let boards = new Map<string, SearchBoardFact>()
let cards = new Map<string, SearchCardFact>()
let sortedEntries: IndexedEntry[] = []

function timestamp(value: string | null): number {
  const parsed = value ? new Date(value).getTime() : 0
  return Number.isFinite(parsed) ? parsed : 0
}

function combineLifecycle(...values: SearchLifecycle[]): SearchLifecycle {
  return values.includes('deleted') ? 'deleted' : values.includes('archived') ? 'archived' : 'active'
}

function effectiveCardLifecycle(card: SearchCardFact): SearchLifecycle {
  let lifecycle = card.ownLifecycle
  let parentId = card.parentId
  const visited = new Set<string>()
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId)
    const parent = cards.get(parentId)
    if (!parent) break
    lifecycle = combineLifecycle(lifecycle, parent.ownLifecycle)
    parentId = parent.parentId
  }
  const board = boards.get(card.boardId)
  if (board) lifecycle = combineLifecycle(lifecycle, board.lifecycle)
  return lifecycle
}

function derivedCardStatus(card: SearchCardFact, now: number, serialBlockedIds: ReadonlySet<string>): string {
  if (card.status !== 'in_progress') return card.status
  const availableAt = timestamp(card.availableAt)
  if (availableAt > now) return 'waiting'
  let current: SearchCardFact | undefined = card
  const visited = new Set<string>()
  while (current?.parentId && !visited.has(current.parentId)) {
    visited.add(current.parentId)
    const parent = cards.get(current.parentId)
    if (!parent || parent.status === 'done' || parent.status === 'staged' || parent.status === 'abandoned' || parent.status === 'deleted') return 'waiting'
    if (parent.status === 'in_progress' && parent.availableAt && timestamp(parent.availableAt) > now) return 'waiting'
    if (serialBlockedIds.has(current.id)) return 'waiting'
    current = parent
  }
  if (serialBlockedIds.has(card.id)) return 'waiting'
  return card.status
}

function rebuildEntries(): void {
  const next: IndexedEntry[] = []
  const serialBlockedIds = new Set<string>()
  const indexSerialGroup = (items: SearchCardFact[]): void => {
    const ordered = [...items].sort((left, right) => left.sort - right.sort)
    let foundUnfinished = false
    for (const card of ordered) {
      if (foundUnfinished) serialBlockedIds.add(card.id)
      else if (!['done', 'staged', 'abandoned'].includes(card.status)) foundUnfinished = true
    }
  }
  for (const board of boards.values()) {
    if (board.executionMode === 'serial') indexSerialGroup(board.cards.filter((card) => !card.parentId && card.status !== 'deleted'))
    const childrenByParentId = new Map<string, SearchCardFact[]>()
    for (const card of board.cards) {
      if (!card.parentId || card.status === 'deleted') continue
      const siblings = childrenByParentId.get(card.parentId)
      if (siblings) siblings.push(card)
      else childrenByParentId.set(card.parentId, [card])
    }
    for (const [parentId, children] of childrenByParentId) if (cards.get(parentId)?.childMode === 'serial') indexSerialGroup(children)
  }
  for (const project of projects.values()) {
    next.push({ id: project.id, type: 'project', title: project.title, content: '', lifecycle: project.lifecycle,
      projectId: project.id, boardId: null, cardStatus: null, cardKind: null, updatedAt: project.updatedAt,
      navigable: project.lifecycle === 'active', normalizedText: project.title.toLocaleLowerCase(),
      updatedTime: timestamp(project.updatedAt), repeatInstance: false, repeatRootId: null })
  }
  const now = Date.now()
  for (const board of boards.values()) {
    if (board.id !== '__yishankanban_inbox__') next.push({ id: board.id, type: 'board', title: board.title, content: '', lifecycle: board.lifecycle,
      projectId: board.projectId, boardId: board.id, cardStatus: null, cardKind: null, updatedAt: board.updatedAt,
      navigable: board.lifecycle === 'active', normalizedText: board.title.toLocaleLowerCase(),
      updatedTime: timestamp(board.updatedAt), repeatInstance: false, repeatRootId: null })
    for (const card of board.cards) {
      const lifecycle = effectiveCardLifecycle(card)
      next.push({ id: card.id, type: 'card', title: card.title, content: card.content, lifecycle,
        projectId: card.projectId, boardId: card.boardId, cardStatus: card.kind === 'task' ? derivedCardStatus(card, now, serialBlockedIds) : null,
        cardKind: card.kind, updatedAt: card.updatedAt, navigable: lifecycle === 'active',
        normalizedText: `${card.title}\n${card.content}`.toLocaleLowerCase(), updatedTime: timestamp(card.updatedAt),
        repeatInstance: card.repeatInstance, repeatRootId: card.repeatRootId })
    }
  }
  sortedEntries = next.sort((left, right) => right.updatedTime - left.updatedTime)
}

function runQuery(message: Extract<WorkerMessage, { type: 'query' }>): void {
  if (message.generation !== generation) return
  const needle = message.query.trim().toLocaleLowerCase()
  const resultTypes = new Set(message.filters.resultTypes)
  const lifecycles = new Set(message.filters.lifecycles)
  const statuses = new Set(message.filters.cardStatuses)
  const seenRepeatRoots = new Set<string>()
  const results: SearchResultFact[] = []
  let total = 0
  for (const entry of sortedEntries) {
    if (resultTypes.size && !resultTypes.has(entry.type)) continue
    if (lifecycles.size && !lifecycles.has(entry.lifecycle)) continue
    if (message.filters.projectId && entry.projectId !== message.filters.projectId) continue
    if (message.filters.flaggedOnly && (entry.type !== 'card' || !cards.get(entry.id)?.flagged)) continue
    if (entry.type === 'card') {
      if (entry.cardKind === 'note') {
        if (statuses.size) continue
      } else if (statuses.size ? !entry.cardStatus || !statuses.has(entry.cardStatus) : entry.cardStatus === 'abandoned') continue
      if (message.filters.mergeRepeats && entry.repeatInstance && entry.repeatRootId) {
        if (seenRepeatRoots.has(entry.repeatRootId)) continue
        seenRepeatRoots.add(entry.repeatRootId)
      }
    }
    if (needle && !entry.normalizedText.includes(needle)) continue
    total += 1
    if (results.length < message.limit) {
      const { normalizedText: _normalizedText, updatedTime: _updatedTime, repeatInstance: _repeatInstance, repeatRootId: _repeatRootId, ...result } = entry
      results.push(result)
    }
  }
  self.postMessage({ type: 'query-result', requestId: message.requestId, generation, results, total })
}

self.addEventListener('message', (event: MessageEvent<WorkerMessage>) => {
  const message = event.data
  if (message.type === 'reset') {
    generation = message.generation
    projects = new Map(message.projects.map((project) => [project.id, project]))
    boards.clear()
    cards.clear()
    sortedEntries = []
    return
  }
  if (message.type === 'begin-update') {
    if (message.generation < generation) return
    generation = message.generation
    return
  }
  if (message.generation !== generation) return
  if (message.type === 'upsert-board') {
    const previous = boards.get(message.board.id)
    if (previous) for (const card of previous.cards) cards.delete(card.id)
    boards.set(message.board.id, message.board)
    for (const card of message.board.cards) cards.set(card.id, card)
    return
  }
  if (message.type === 'remove-board') {
    const previous = boards.get(message.boardId)
    if (previous) for (const card of previous.cards) cards.delete(card.id)
    boards.delete(message.boardId)
    return
  }
  if (message.type === 'finalize') {
    rebuildEntries()
    self.postMessage({ type: 'index-ready', generation, count: sortedEntries.length })
    return
  }
  if (message.type === 'query') runQuery(message)
})
