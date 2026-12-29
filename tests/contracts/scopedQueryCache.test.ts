import assert from 'node:assert/strict'
import test from 'node:test'
import { createScopedQueryCache } from '../../src/renderer/src/domain/scopedQueryCache'
import { KernelCommandQueue } from '../../src/application/kernel/commandQueue'
import { submitCreateBatch } from '../reference/createBatch'
import type { BoardCard } from '../../src/shared/types'

test('scope changes reuse clean rows and only warm invalidated hidden entities', async () => {
  const calls: string[] = []
  const cache = createScopedQueryCache(3, async (ids, idle) => {
    calls.push(String(idle) + ids.join(''))
    return Object.fromEntries(ids.map(id => [id, calls.length]))
  })
  cache.select(['a', 'b'])
  await cache.read(['a', 'b'])
  cache.select(['b', 'c'])
  await cache.read(['b', 'c'])
  cache.invalidate(['a', 'unseen'])
  assert.deepEqual(cache.warmCandidates(16), ['a'])
  await cache.read(['a'], true)
  cache.select(['a', 'b'])
  await cache.read(['a', 'b'])
  assert.deepEqual(cache.snapshot(['a', 'b']), { a: 3, b: 1 })
  assert.deepEqual(calls, ['falseab', 'falsec', 'truea'])
  cache.select(['d', 'e', 'f'])
  assert.equal(cache.ids().size, 3)
  assert.equal(cache.snapshot(['a']), null)
})

test('overlapping reads coalesce, invalidation and session reset fence late completions', async () => {
  const releases: Array<(value: Record<string, number>) => void> = []
  const cache = createScopedQueryCache<number>(4, () => new Promise(resolve => releases.push(resolve)))
  cache.select(['x'])
  const old = cache.read(['x'])
  const duplicate = cache.read(['x'])
  await Promise.resolve()
  assert.equal(releases.length, 1)
  cache.invalidate(['x'])
  const fresh = cache.read(['x'])
  await Promise.resolve()
  releases[1]({ x: 2 })
  await fresh
  releases[0]({ x: 1 })
  await Promise.all([old, duplicate])
  assert.deepEqual(cache.snapshot(['x']), { x: 2 })
  cache.invalidate(['x'])
  const pending = cache.read(['x'])
  await Promise.resolve()
  cache.clear()
  cache.select(['x'])
  releases[2]({ x: 3 })
  await pending
  assert.equal(cache.snapshot(['x']), null)
})

test('a foreground selection promotes a pending idle read and failed reads are retryable', async () => {
  const lanes: boolean[] = []
  const cache = createScopedQueryCache<number>(4, async (_, idle) => {
    lanes.push(idle)
    if (lanes.length === 1) throw new Error('offline')
    return { x: 2 }
  })
  cache.select(['x'])
  cache.select(['y'])
  const request = cache.read(['x'], true)
  cache.select(['x'])
  await assert.rejects(request)
  await cache.read(['x'])
  assert.deepEqual(lanes, [false, false])
  assert.deepEqual(cache.snapshot(['x']), { x: 2 })
})

test('idle work waits behind maintenance and interactive commands', async () => {
  const queue = new KernelCommandQueue()
  const order: string[] = []
  await Promise.all((['idle','maintenance','foreground'] as const).map(lane =>
    queue.submit(async () => order.push(lane), lane)))
  assert.deepEqual(order, ['foreground','maintenance','idle'])
})

test('mixed task routing requires versions, unbound tasks and no additional transaction members', async () => {
  const targets = () => new Map([['a', { version: 1, ordinary: true }]])
  let submitted = 0
  const writer = {
    canCreateTaskCards: () => true, canBatchPatch: () => true,
    createTaskCards: async () => { throw new Error('unexpected split') },
    mutateTaskCards: async () => { submitted++; return { cards: [] } }
  }
  const patch = { cardId: 'a', expectedVersion: 1, patch: { flagged: true } }
  const cards = { patches: [patch], creates: [{ id: 'b' } as BoardCard] }
  assert.equal(submitCreateBatch(writer, { cards }, () => new Map()), null)
  assert.equal(submitCreateBatch(writer, { cards: { ...cards, deletes: ['c'] } }, targets), null)
  assert.equal(submitCreateBatch(writer, { cards: { ...cards, patches: [{...patch, expectedVersion: undefined}] } }, targets), null)
  assert.equal(submitted, 0)
  await submitCreateBatch(writer, { cards }, targets)
  assert.equal(submitted, 1)
})
