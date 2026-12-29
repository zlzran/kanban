import type { FocusSession } from '../types/card'

// elapsedMs is present only on a stopwatch. It accumulates completed running
// intervals. startedAt anchors the current interval, endsAt is never a deadline.
export function focusClockMs(focus: FocusSession, now: number): number {
  if (focus.elapsedMs != null) {
    return focus.elapsedMs + (focus.running ? Math.max(0, now - focus.startedAt) : 0)
  }
  return Math.max(0, focus.running ? focus.endsAt - now : focus.remainingMs)
}

export function focusDisplayMs(focus: FocusSession, now: number): number {
  const ms = focusClockMs(focus, now)
  return focus.elapsedMs == null ? ms : Math.floor(ms / 1000) * 1000
}

export function toggleFocusClock(focus: FocusSession, now: number): FocusSession {
  if (focus.untimed) return focus
  const value = focusClockMs(focus, now)
  if (focus.elapsedMs != null) {
    return { ...focus, elapsedMs: value, startedAt: now, running: !focus.running }
  }
  return focus.running
    ? { ...focus, remainingMs: value, running: false }
    : { ...focus, startedAt: now, endsAt: now + value, running: true }
}

export function startFocusClock(cardId: string, targetType: NonNullable<FocusSession['targetType']>, durationMs: number, now: number, countUp: boolean): FocusSession {
  return { sessionId: crypto.randomUUID(), cardId, targetType, durationMs, startedAt: now, running: true,
    ...(countUp ? { elapsedMs: 0, remainingMs: 0, endsAt: now } : { remainingMs: durationMs, endsAt: now + durationMs }) }
}

export function focusElapsedMs(focus: FocusSession, now: number): number {
  if (focus.untimed) return 0
  const value = focusClockMs(focus, now)
  return focus.elapsedMs != null ? value : Math.max(0, focus.durationMs - value)
}

export const minimumFocusMs = 60_000

export function qualifiesForFocusCredit(elapsed: number): boolean {
  return elapsed >= minimumFocusMs
}
