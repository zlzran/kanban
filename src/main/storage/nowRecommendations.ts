import type { NowCandidate } from '../../shared/types'
import { currentDatabase } from './connection'

const day = 86_400_000
export interface Choice {
  id: string
  queue: NowCandidate['queue']
  project_id: string
  parent_id: string | null
  generated_by_rule_id: string | null
  due_at: string | null
  flagged: number
  current_focus: number
  recently_focused_at: string | null
  idle_days: number
  dependents: number
}
interface DeferredPick { id: string; position: number }
interface Batch {
  date: string; ids: string[]; seen: string[]; accepted: string[]; urgent: string[]
  deferred?: DeferredPick[]
  undo?: { id: string; ids: string[]; deferred: DeferredPick[] }
}

export function deferPick(batch: Batch, id: string, random = Math.random): void {
  if (!batch.ids.includes(id)) return
  const deferred = batch.deferred || []
  const occupied = new Set(deferred.map(item => item.position))
  const free = Array.from({ length: 25 }, (_, i) => i + 6).filter(position => !occupied.has(position))
  if (!free.length) return
  const position = free[Math.floor(random() * free.length)]
  batch.undo = { id, ids: batch.ids, deferred }
  batch.deferred = [...deferred, { id, position }]
}

export function scoreChoice(row: Choice, now: number): number {
  const due = (Date.parse(row.due_at || '') - now) / day
  const age = (now - Date.parse(row.recently_focused_at || '')) / day
  const deadline = due < 0 ? (due >= -3 ? 35 : due >= -7 ? 25 : 15) : due <= 1 ? 40 : due <= 3 ? 20 : 0
  const continuity = row.current_focus ? 35 : age <= 1 ? 20 : age <= 3 ? 10 : 0
  return deadline + continuity + (row.flagged ? 30 : 0) + (isStale(row) ? 15 : 0) + Math.min(20, row.dependents * 5)
}

export function isStale(row: Choice): boolean {
  return Boolean(row.flagged && row.idle_days >= 7 && !row.current_focus && !row.recently_focused_at)
}

export function recommendationHistory(date: string): Batch[] {
  const row = currentDatabase().prepare("SELECT value_json FROM app_state WHERE key='local_now_batches'").get()
  if (!row) return []
  try {
    const batches = JSON.parse(String(row.value_json))
    return Array.isArray(batches) ? batches.filter(b => b && [b.ids,b.seen,b.accepted,b.urgent].every(Array.isArray)
      && b.date <= date && Date.parse(date) - Date.parse(b.date) < 14 * day).slice(0, 14) : []
  } catch { return [] }
}

export function rankChoices(pool: Choice[], now: number, date: string, history: Batch[], rotate: boolean) {
  const today = history.find(b => b.date === date)
  const previous = history.filter(b => b.date !== date)
  const streak = new Map<string, number>()
  const seen = new Set(today?.seen)
  const current = new Set(today?.ids)
  const accepted = new Set(previous.flatMap(b => b.accepted))
  const past = new Set(previous.flatMap(b => b.seen))
  const stats = new Map<string, { total: number; value: number }>()
  if (past.size) {
    const rows = currentDatabase().prepare(`SELECT c.id,b.project_id,c.status FROM cards c JOIN boards b ON b.id=c.board_id
      WHERE c.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...past]))
    for (const row of rows) {
      const key = String(row.project_id)
      const stat = stats.get(key) || { total: 0, value: 0 }
      stat.total++
      stat.value += (accepted.has(String(row.id)) ? 2 : 0) + (row.status === 'done' ? 3 : 0)
      stats.set(key, stat)
    }
  }
  for (const [i,b] of previous.slice(0,4).entries()) {
    if (Date.parse(date) - Date.parse(b.date) !== (i+1)*day) break
    for (const id of b.seen) if (!b.accepted.includes(id) && (streak.get(id) || 0) === i) streak.set(id,i+1)
  }
  const deferred = history[0]?.deferred || []
  const waiting = new Set(deferred.map(item => item.id))
  const scored = pool.filter(row => !waiting.has(row.id)).map(row => {
    const stat = stats.get(row.project_id)
    return { row, score: scoreChoice(row,now) - (streak.get(row.id) || 0)*5 + (stat ? stat.value/stat.total : 0) }
  }).sort((a,b) => b.score-a.score)
  const ranked = scored.map(s => s.row)
  const priority = (r: Choice): number => current.has(r.id) ? 2 : seen.has(r.id) ? 1 : 0
  const order = rotate ? [...ranked].sort((a,b) => priority(a)-priority(b)) : ranked
  const byId = new Map(pool.map(r => [r.id,r]))
  const slots = Array.from({length:6}, (_,i) => {
    const id = today?.ids[i]
    return rotate || !id || waiting.has(id) ? undefined : byId.get(id)
  })
  const urgent = ranked.filter(r => r.flagged && Date.parse(r.due_at || '') <= now + day && Date.parse(r.due_at || '') >= now)
  const fits = (r: Choice): boolean => slots.filter(s => s?.project_id === r.project_id).length < 2
    && (!r.parent_id || slots.filter(s => s?.parent_id === r.parent_id).length < 2)
    && (!r.generated_by_rule_id || !slots.some(s => s?.generated_by_rule_id === r.generated_by_rule_id))
  if (!rotate) {
    const fresh = urgent.find(r => !today?.urgent.includes(r.id) && !slots.includes(r))
    if (fresh) {
      const hole = slots.indexOf(undefined)
      if (hole >= 0) slots[hole] = fresh
      else {
        const index = slots.reduce((last, s, i) => s && !urgent.includes(s) && !isStale(s) ? i : last, -1)
        if (index >= 0) slots[index] = fresh
      }
    }
    if (!slots.some(s => s && isStale(s)) && slots.includes(undefined)) {
      const stale = order.find(r => isStale(r) && fits(r))
      if (stale) slots[slots.lastIndexOf(undefined)] = stale
    }
  }
  for (const group of rotate ? [0,1,2] : [0]) {
    for (const strict of [true,false]) for (const row of order) {
      const i = slots.indexOf(undefined)
      if (i < 0) break
      if ((!rotate || priority(row) === group) && !slots.includes(row) && (!strict || fits(row))) slots[i] = row
    }
  }
  // Count only newly offered cards. A refill counts as one, a refresh as zero.
  const positions = slots.flatMap((row, i) => !row || rotate || !current.has(row.id) ? [i] : [])
  const replacements = positions.flatMap(i => slots[i] || [])
  const inserted: Choice[] = []
  for (const item of [...deferred].sort((a,b) => a.position - b.position)) {
    const row = byId.get(item.id)
    if (!row || item.position > positions.length || item.position > replacements.length + 1) continue
    replacements.splice(item.position - 1, 0, row)
    inserted.push(row)
  }
  positions.forEach((slot, i) => { slots[slot] = replacements[i] })
  const consumed = Math.min(positions.length, replacements.length)
  const remaining = deferred.flatMap(item => item.position > consumed
    ? [{ id: item.id, position: item.position - consumed }] : [])
  return { ranked: [...ranked, ...inserted], remaining, smart: slots.filter((r): r is Choice => !!r), urgent: urgent.map(r => r.id) }
}

export function rememberBatch(history: Batch[], date: string, ids: string[], urgent: string[], manual: string[], visible: boolean, remaining: DeferredPick[], rotate = false, changed = false): void {
  const prior = history.find(b => b.date === date)
  if (!visible && !prior) return
  const shown = visible ? ids : prior?.ids || []
  const seen = [...new Set([...(prior?.seen || []), ...shown])].slice(-120)
  const accepted = [...new Set([...(prior?.accepted || []), ...manual.filter(id => seen.includes(id))])].slice(-100)
  const batch = {date, ids: shown, seen, accepted, urgent: visible ? urgent : prior?.urgent || [],
    deferred: visible ? remaining : prior?.deferred, undo: rotate ? undefined : prior?.undo}
  if (!changed && JSON.stringify(prior) === JSON.stringify(batch)) return
  currentDatabase().prepare(`INSERT INTO app_state(key,value_json,updated_at) VALUES('local_now_batches',?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,record_version=record_version+1`)
    .run(JSON.stringify([batch,...history.filter(b => b.date !== date)].slice(0,14)),new Date().toISOString())
}
