import { startFocusClock, toggleFocusClock } from './focusClock'
import type { FocusSession } from '../types'

export const MAX_FOCUS_SESSIONS = 60

export function focusItems(current: FocusSession | null | undefined): FocusSession[] {
  return current ? [current, ...current.pausedSessions || []] : []
}

export function findFocus(current: FocusSession | null | undefined, id: string, kind: FocusSession['targetType'] = 'card') {
  if (!current) return undefined
  const matches = (item: FocusSession) => item.cardId === id && (item.targetType || 'card') === kind
  return matches(current) ? current : current.pausedSessions?.find(matches)
}

// Untimed card markers share the queue and limit but never take the active clock.
export function startUntimed(current: FocusSession | null, cardId: string, now: number): FocusSession | null {
  if (findFocus(current, cardId) || focusItems(current).length >= MAX_FOCUS_SESSIONS) return current
  const marker: FocusSession = { sessionId: crypto.randomUUID(), cardId, targetType: 'card', untimed: true, running: false,
    startedAt: now, endsAt: now, durationMs: 0, remainingMs: 0 }
  return current ? { ...current, pausedSessions: [marker, ...current.pausedSessions || []] } : marker
}

// Only the foreground session owns a clock. Parked sessions are flat, most recent first.
export function switchFocus(current: FocusSession | null, targetType: NonNullable<FocusSession['targetType']>,
  cardId: string, durationMs: number, now: number, countUp = false): FocusSession {
  const matches = (item: FocusSession) => item.cardId === cardId && (item.targetType || 'card') === targetType
  if (current?.running && (matches(current) || (current.elapsedMs == null && current.endsAt <= now))) return current
  const waiting = current?.pausedSessions || []
  const prior = current && matches(current) ? current : waiting.find(matches)
  if (prior?.untimed && current) return current
  if (!prior && current && waiting.length >= MAX_FOCUS_SESSIONS - 1) return current
  const pausedSessions = waiting.filter(item => !matches(item))
  if (current && !matches(current)) {
    const { pausedSessions: _queue, ...item } = current
    pausedSessions.unshift(item.running ? toggleFocusClock(item, now) : item)
  }
  const next = prior ? toggleFocusClock(prior, now) : startFocusClock(cardId, targetType, durationMs, now, countUp)
  return { ...next, pausedSessions: pausedSessions.length ? pausedSessions : undefined }
}

export function filterFocus(current: FocusSession | null, remove: (item: FocusSession) => boolean): FocusSession | null {
  if (!current) return null
  const waiting = current.pausedSessions || []
  const kept = waiting.filter(item => !remove(item))
  const head = remove(current) ? kept.shift() : current
  if (!head) return null
  if (head === current && kept.length === waiting.length) return current
  const { pausedSessions: _queue, ...item } = head
  return kept.length ? { ...item, pausedSessions: kept } : item
}

export function finishFocus(current: FocusSession | null, ended: FocusSession): FocusSession | null {
  return filterFocus(current, item => item.cardId === ended.cardId && (item.targetType || 'card') === (ended.targetType || 'card')
    && item.endsAt === ended.endsAt)
}
