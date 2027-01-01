import type { LocalSyncStore, SyncTransport } from '../ports/SyncTransport'
import type { SyncCycleResult } from './types'

/** One bounded, UI-independent sync turn. Scheduling and network policy stay outside this use case. */
export async function runSyncCycle(store: LocalSyncStore, transport: SyncTransport,
  batchSize = 100, onActivity?: () => void): Promise<SyncCycleResult> {
  const limit = Math.min(500, Math.max(1, Math.floor(batchSize)))
  const identity = await store.identity()
  // Apply durable inbox rows before network work so a previous download is
  // never stranded merely because the device is currently offline.
  const beforePull = await store.applyStaged(limit)
  if (beforePull.applied || beforePull.conflicts) onActivity?.()
  const pending = await store.pending(limit)
  let pushed = 0
  let deferred = 0
  if (pending.length) {
    onActivity?.()
    const result = await transport.push(identity, pending)
    for (const accepted of result.accepted) {
      await store.acknowledge(accepted.operationId, accepted.serverRevision)
      pushed += 1
    }
    for (const rejected of result.rejected) {
      await store.defer(rejected.operationId, rejected.message)
      deferred += 1
    }
  }
  const pulled = await transport.pull(identity, await store.cursor(), limit)
  if (pulled.changes.length || pulled.nextCursor !== null) {
    if (pulled.changes.length) onActivity?.()
    await store.stageRemoteBatch(pulled)
    // Acknowledge only after the cursor and downloaded changes are durable in
    // SQLite. Applying the inbox can safely finish on a later/offline cycle.
    if (pulled.nextCursor !== null) await transport.acknowledgePull?.(identity, pulled.nextCursor)
  }
  const afterPull = pulled.changes.length
    ? await store.applyStaged(limit)
    : { applied: 0, conflicts: 0, changes: [], remaining: false }
  let hasMore = pulled.hasMore || pending.length === limit || (pushed > 0 && pushed + deferred < pending.length) || beforePull.remaining || afterPull.remaining
  const maintenancePending = !hasMore && (await transport.maintenance?.(identity) || false)
  if (maintenancePending) hasMore = true
  return {
    pushed,
    pulled: pulled.changes.length,
    applied: beforePull.applied + afterPull.applied,
    conflicts: beforePull.conflicts + afterPull.conflicts,
    deferred,
    changes: [...beforePull.changes, ...afterPull.changes],
    hasMore,
    maintenancePending
  }
}
