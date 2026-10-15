import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { LocalSyncStore } from '../../application/ports/SyncTransport'
import { runSyncCycle } from '../../application/sync/runSyncCycle'
import type { SyncEntityChange } from '../../application/sync/types'
import { createSqliteSyncStore } from '../storage/sqliteSyncStore'
import { setSyncOutboxWakeHandler } from '../storage/syncOutbox'

export interface BackgroundSyncOptions {
  onEntitiesChanged?: (changes: SyncEntityChange[]) => void
  onStateChanged?: (state: import('../../shared/types').SyncRuntimeState) => void
  onError?: (error: unknown) => void
  intervalMs?: number
  foregroundGraceMs?: number
  createStore?: () => LocalSyncStore
}

/**
 * Bounded cooperative scheduler for the main process. Network waits are async;
 * each SQLite turn is capped so renderer navigation can continue between
 * batches. No timer is armed until a real transport is installed.
 */
export class BackgroundSync {
  private transport: SyncTransport | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerDueAt = 0
  private periodic: ReturnType<typeof setInterval> | null = null
  private running = false
  private rerun = false
  private foregroundGraceUntil = 0
  private retryAfter = 0
  private consecutiveFailures = 0
  private waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = []
  private readonly intervalMs: number
  private readonly foregroundGraceMs: number
  private foreground = true
  private state: import('../../shared/types').SyncRuntimeState = 'idle'

  constructor(private readonly options: BackgroundSyncOptions = {}) {
    this.intervalMs = Math.max(15_000, options.intervalMs ?? 15_000)
    this.foregroundGraceMs = Math.max(300, options.foregroundGraceMs ?? 1_500)
  }

  install(transport: SyncTransport): void {
    this.transport = transport
    setSyncOutboxWakeHandler(() => {
      this.nudge()
    })
    this.armPeriodicTimer()
    this.nudge(5_000)
  }

  uninstall(): void {
    this.transport = null
    setSyncOutboxWakeHandler(null)
    if (this.timer) clearTimeout(this.timer)
    if (this.periodic) clearInterval(this.periodic)
    this.timer = null
    this.timerDueAt = 0
    this.periodic = null
    this.rerun = false
    this.publishState('idle')
    const waiters = this.waiters.splice(0)
    for (const waiter of waiters) waiter.reject(new Error('Sync transport was disconnected'))
  }

  noteForegroundTransition(): void {
    this.foreground = true
    this.armPeriodicTimer()
    this.foregroundGraceUntil = Date.now() + this.foregroundGraceMs
    if (this.transport) this.nudge(this.foregroundGraceMs)
  }

  noteBackgroundTransition(): void {
    this.foreground = false
    this.armPeriodicTimer()
  }

  requestNow(): Promise<void> {
    if (!this.transport) return Promise.reject(new Error('Sync transport is not connected'))
    this.retryAfter = 0
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject })
      this.publishState('syncing')
      this.nudge(0)
    })
  }

  currentState(): import('../../shared/types').SyncRuntimeState {
    return this.state
  }

  nudge(delayMs = 1_000, rerunIfRunning = true): void {
    if (!this.transport) return
    if (this.running) {
      if (rerunIfRunning) this.rerun = true
      return
    }
    const graceDelay = Math.max(0, this.foregroundGraceUntil - Date.now())
    const retryDelay = Math.max(0, this.retryAfter - Date.now())
    const effectiveDelay = Math.max(delayMs, graceDelay, retryDelay)
    const dueAt = Date.now() + effectiveDelay
    // A later wake must never postpone work that is already queued. Frequent
    // autosaves previously kept resetting this timer and left the UI in the
    // syncing state without allowing the sync cycle to begin.
    if (this.timer && this.timerDueAt <= dueAt) return
    if (this.timer) clearTimeout(this.timer)
    this.timerDueAt = dueAt
    this.timer = setTimeout(() => {
      this.timer = null
      this.timerDueAt = 0
      void this.run()
    }, effectiveDelay)
  }

  private async run(): Promise<void> {
    const transport = this.transport
    if (!transport || this.running) return
    if (Date.now() < this.foregroundGraceUntil) { this.nudge(); return }
    this.running = true
    const store = this.options.createStore?.() || createSqliteSyncStore()
    let failure: unknown = null
    let visibleSyncComplete = false
    try {
      // Periodic pulls are silent while they only compare remote metadata.
      // Surface activity only when this turn actually uploads, downloads, or
      // applies data. Manual runs publish `syncing` immediately; automatic
      // outbox wakes wait until the queued cycle actually starts doing work,
      // so debounce/backoff time is not presented as active synchronization.
      const result = await runSyncCycle(store, transport, 50, () => this.publishState('syncing'))
      this.consecutiveFailures = 0
      this.retryAfter = 0
      await store.recordRuntimeError(null)
      if (result.changes.length) this.options.onEntitiesChanged?.(dedupeChanges(result.changes))
      // Checkpoint/bootstrap publication is intentionally continued in small
      // background pages, but ordinary user data is already synchronized. Do
      // not keep the bottom-bar icon spinning until that maintenance finishes.
      visibleSyncComplete = result.maintenancePending === true
      // Yield a full event-loop turn between bounded pages.
      if (result.hasMore) this.rerun = true
    } catch (error) {
      failure = error
      this.consecutiveFailures += 1
      this.retryAfter = Date.now() + Math.min(5 * 60_000, 15_000 * 2 ** Math.min(this.consecutiveFailures - 1, 5))
      try { await store.recordRuntimeError('sync_cycle_failed') } catch { /* workspace may have closed */ }
      this.options.onError?.(error)
    } finally {
      this.running = false
      const continueRunning = !failure && this.rerun
      if (visibleSyncComplete) {
        const waiters = this.waiters.splice(0)
        for (const waiter of waiters) waiter.resolve()
        if (this.state === 'syncing') this.publishState('success')
      }
      if (!continueRunning) {
        const waiters = this.waiters.splice(0)
        for (const waiter of waiters) failure ? waiter.reject(failure) : waiter.resolve()
        if (failure) this.publishState('failed')
        else if (this.state === 'syncing') this.publishState('success')
      }
      if (continueRunning) {
        this.rerun = false
        this.nudge(50)
      }
    }
  }

  private publishState(state: import('../../shared/types').SyncRuntimeState): void {
    if (this.state === state) return
    this.state = state
    this.options.onStateChanged?.(state)
  }

  private armPeriodicTimer(): void {
    if (this.periodic) clearInterval(this.periodic)
    this.periodic = null
    if (!this.transport) return
    // Foreground polling stays responsive across devices. Background polling
    // backs off to one minute to reduce network and battery use.
    const delay = this.foreground ? this.intervalMs : Math.max(60_000, this.intervalMs)
    this.periodic = setInterval(() => this.nudge(0, false), delay)
  }
}

function dedupeChanges(changes: SyncEntityChange[]): SyncEntityChange[] {
  const unique = new Map<string, SyncEntityChange>()
  for (const change of changes) unique.set(`${change.entityType}:${change.entityId}`, change)
  return [...unique.values()]
}
