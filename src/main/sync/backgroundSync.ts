import type { SyncSignal } from './syncSignal'
import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { LocalSyncStore } from '../../application/ports/SyncTransport'
import { runSyncCycle } from '../../application/sync/runSyncCycle'
import type { SyncEntityChange } from '../../application/sync/types'
import { setSyncOutboxWakeHandler } from '../storage/syncOutbox'

export interface BackgroundSyncOptions {
  onEntitiesChanged?: (changes: SyncEntityChange[]) => void
  onStateChanged?: (state: import('../../shared/types').SyncRuntimeState) => void
  onError?: (error: unknown) => void
  intervalMs?: number
  foregroundGraceMs?: number
  createStore: () => LocalSyncStore
}

/**
 * Bounded cooperative scheduler for the main process. Network waits are async;
 * each SQLite turn is capped so renderer navigation can continue between
 * batches. No timer is armed until a real transport is installed.
 */
type SyncRunner = SyncTransport | ((onProgress: () => void) => Promise<{ changes: SyncEntityChange[]; hasMore: boolean; maintenancePending?: boolean }>)
export class BackgroundSync {
  private transport: SyncRunner | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerDueAt = 0
  private signal?: SyncSignal
  private force = false
  private lastActivity = Date.now()
  private fastUntil = 0
  private periodic: ReturnType<typeof setTimeout> | null = null
  private running = false
  private rerun = false
  private foregroundGraceUntil = 0
  private retryAfter = 0
  private consecutiveFailures = 0
  private waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = []
  private readonly intervalMs: number
  private readonly foregroundGraceMs: number
  private foreground = true
  private showNextCycle = false
  private state: import('../../shared/types').SyncRuntimeState = 'idle'

  constructor(private readonly options: BackgroundSyncOptions) {
    this.intervalMs = options.intervalMs ?? 3_000
    this.foregroundGraceMs = options.foregroundGraceMs ?? 0
  }

  install(transport: SyncRunner, signal?: SyncSignal): void {
    this.signal = signal
    this.fastUntil = 0
    this.lastActivity = Date.now()
    this.transport = transport
    setSyncOutboxWakeHandler(() => {
      this.wake('localEdit')
    })
    this.armPeriodicTimer()
    this.retryAfter = 0
    this.consecutiveFailures = 0
    this.showNextCycle = true
    this.nudge(0)
  }

  uninstall(): void {
    this.transport = null
    this.signal = undefined
    setSyncOutboxWakeHandler(null)
    if (this.timer) clearTimeout(this.timer)
    if (this.periodic) clearTimeout(this.periodic)
    this.timer = null
    this.timerDueAt = 0
    this.periodic = null
    this.rerun = false
    this.publishState('idle')
    const waiters = this.waiters.splice(0)
    for (const waiter of waiters) waiter.reject(new Error('Sync transport was disconnected'))
  }

  wake(trigger: Exclude<import('../../application/sync/cloudAccess').CloudWake, 'manual'>): void {
    switch (trigger) {
      case 'foreground': return this.noteForegroundTransition()
      case 'networkRestored': return this.noteSystemResume()
      case 'poll': if (!this.timer) this.nudge(0, false); return
      case 'localEdit': return this.nudge()
      case 'remoteNotification': return this.nudge(0)
    }
  }

  noteSystemResume(): void {
    if (!this.transport) return
    // Sleep may leave the native timer waiting on its old monotonic deadline.
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.timerDueAt = 0
    this.retryAfter = 0
    this.showNextCycle = true
    this.armPeriodicTimer()
    this.nudge(this.foregroundGraceMs)
  }

  noteForegroundTransition(): void {
    this.foreground = true
    this.lastActivity = Date.now()
    this.retryAfter = 0
    this.armPeriodicTimer()
    this.foregroundGraceUntil = Date.now() + this.foregroundGraceMs
    if (this.transport) {
      this.showNextCycle = true
      this.nudge(this.foregroundGraceMs)
    }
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

  nudge(delayMs = 300, rerunIfRunning = true): void {
    if (!this.transport) return
    if (rerunIfRunning) this.force = true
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
    const periodic = !this.force && this.state === 'success'
    this.force = false
    const signal = this.signal
    this.running = true
    // A successful initial pull is meaningful even when both replicas match.
    if (this.showNextCycle || this.state === 'failed') this.publishState('syncing')
    this.showNextCycle = false
    const store = this.options.createStore()
    let failure: unknown = null
    let visibleSyncComplete = false
    try {
      if (signal && !await signal.needsSync(periodic)) return
      if (this.transport !== transport) return
      // Periodic pulls are silent while they only compare remote metadata.
      // Surface activity only when this turn actually uploads, downloads, or
      // applies data. Manual runs publish `syncing` immediately; automatic
      // outbox wakes wait until the queued cycle actually starts doing work,
      // so debounce/backoff time is not presented as active synchronization.
      const onProgress = (): void => { if (this.transport === transport) this.publishState('syncing') }
      const result = typeof transport === 'function' ? await transport(onProgress) : await runSyncCycle(store, transport, 50, onProgress)
      if (this.transport !== transport) return
      if (result.hasMore && !result.maintenancePending) this.publishState('syncing')
      if (!result.hasMore) signal?.completed()
      if (result.changes.length) {
        this.fastUntil = Date.now() + 30_000
        this.armPeriodicTimer()
      }
      this.consecutiveFailures = 0
      this.retryAfter = 0
      if (!result.hasMore || result.maintenancePending) await store.recordRuntimeError(null)
      if (this.transport !== transport) return
      if (result.changes.length) this.options.onEntitiesChanged?.(dedupeChanges(result.changes))
      // Checkpoint/bootstrap publication is intentionally continued in small
      // background pages, but ordinary user data is already synchronized. Do
      // not keep the bottom-bar icon spinning until that maintenance finishes.
      visibleSyncComplete = result.maintenancePending === true
      // Yield a full event-loop turn between bounded pages.
      if (result.hasMore) this.rerun = true
    } catch (error) {
      if (this.transport !== transport) return
      failure = error
      this.consecutiveFailures += 1
      this.retryAfter = Date.now() + Math.min(5 * 60_000, 15_000 * 2 ** Math.min(this.consecutiveFailures - 1, 5))
      try { await store.recordRuntimeError('sync_cycle_failed') } catch { /* workspace may have closed */ }
      if (this.transport === transport) this.options.onError?.(error)
    } finally {
      this.running = false
      if (this.transport !== transport) {
        // An old workspace must never settle the new workspace's requests.
        this.rerun = false
        this.nudge(0)
        return
      }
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
      if (failure && this.transport === transport) {
        this.rerun = false
        this.nudge(0)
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
    if (this.periodic) clearTimeout(this.periodic)
    this.periodic = null
    if (!this.transport) return
    const now = Date.now()
    const delay = !this.foreground ? 30_000 : now < this.fastUntil ? 2_000
      : now - this.lastActivity >= 120_000 ? 5_000 : this.intervalMs
    this.periodic = setTimeout(() => {
      this.armPeriodicTimer()
      this.wake('poll')
    }, delay)
  }

  noteActivity(): void {
    const idle = Date.now() - this.lastActivity >= 120_000
    this.lastActivity = Date.now()
    if (idle && this.foreground) {
      this.armPeriodicTimer()
      this.nudge(0, false)
    }
  }
}

function dedupeChanges(changes: SyncEntityChange[]): SyncEntityChange[] {
  const unique = new Map<string, SyncEntityChange>()
  for (const change of changes) unique.set(`${change.entityType}:${change.entityId}`, change)
  return [...unique.values()]
}
