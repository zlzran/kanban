import test from 'node:test'
import assert from 'node:assert/strict'
import { submitCreateBatch } from '../reference/createBatch'
import type { BoardCard } from '../../src/shared/types'
import { KernelCommandQueue } from '../../src/application/kernel/commandQueue'
import { createEntitySubscriptions, onlyGeneratedOccurrences } from '../../src/renderer/src/domain/entitySubscriptions'

test('entity subscriptions route a rule and its instance once without waking unrelated cards', () => {
  const bus = createEntitySubscriptions()
  let calls = 0
  const stop = bus.subscribe(['reminder_settings'], () => calls++, ['instance', 'rule'])
  bus.publish([{ entityType: 'card', entityId: 'instance', operation: 'patch' },
    { entityType: 'reminder_settings', entityId: 'other', operation: 'patch' }], true)
  assert.equal(calls, 0)
  const change = { entityType: 'reminder_settings', entityId: 'rule', operation: 'patch' } as const
  bus.publish([change, { ...change, entityId: 'instance' }], false)
  stop()
  bus.publish([change], true)
  assert.equal(calls, 1)
})

test('batch routing selects one owner and never splits a compound operation', async () => {
  const creates = [{ id: 'a' } as BoardCard]
  const cards = { creates, patches: [] }
  let submissions = 0
  const writer = {
    canCreateTaskCards: () => true,
    createTaskCards: async () => { submissions++; return { cards: creates } }
  }
  assert.equal(submitCreateBatch(writer, { cards: { ...cards, deletes: ['b'] } }), null)
  assert.equal(submitCreateBatch(writer, { cards, boards: [{ boardId: 'b', patch: { title: 'B' } }] }), null)
  assert.equal(submissions, 0)
  assert.deepEqual((await submitCreateBatch(writer, { cards }))?.cards, creates)
  assert.equal(submissions, 1)
  const unknown = submitCreateBatch({ ...writer, createTaskCards: async () => {
    submissions++
    throw new Error('response lost')
  } }, { cards })
  assert.ok(unknown)
  await assert.rejects(unknown, /response lost/)
  assert.equal(submissions, 2)
})

test('foreground FIFO overtakes queued maintenance only between transactions', async () => {
  const queue = new KernelCommandQueue()
  const order: string[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const first = queue.submit(async () => {
    order.push('begin')
    await gate
    order.push('commit')
  }, 'maintenance')
  await Promise.resolve()
  const next = queue.submit(async () => order.push('background'), 'maintenance')
  const write = queue.submit(async () => order.push('write'))
  const read = queue.submit(async () => order.push('read'))
  const drain = queue.close()
  await assert.rejects(queue.submit(async () => order.push('late')))
  assert.deepEqual(order, ['begin'])
  release()
  await drain
  assert.deepEqual(order, ['begin', 'commit', 'write', 'read', 'background'])
  await Promise.all([first, next, write, read])
})

test('a failing command releases the lane and sustained traffic cannot starve maintenance', async () => {
  const queue = new KernelCommandQueue()
  const failed = queue.submit(async () => { throw new Error('failed') })
  const order: number[] = []
  const work = queue.submit(async () => order.push(-1), 'maintenance')
  const jobs = Array.from({ length: 20 }, (_, i) => queue.submit(async () => order.push(i)))
  await assert.rejects(failed, /failed/)
  await Promise.all([work, ...jobs])
  assert.equal(order.indexOf(-1), 7)
  assert.deepEqual(order.filter(i => i >= 0), Array.from({ length: 20 }, (_, i) => i))
})

test('scoped subscriptions preserve batch ordering and origin and detach independently', () => {
  const bus = createEntitySubscriptions()
  const calls: string[] = []
  const stop = bus.subscribe(['card', 'board'], (batch, local) => {
    calls.push(String(local) + batch.map(item => item.entityId).join(''))
  })
  bus.subscribe(['focus_record'], () => calls.push('focus'))
  bus.publish([{ entityType: 'board', entityId: 'b', operation: 'patch' },
    { entityType: 'card', entityId: 'c', operation: 'upsert' }], true)
  stop()
  stop()
  bus.publish([{ entityType: 'board', entityId: 'b', operation: 'delete' }], false)
  bus.publish([{ entityType: 'focus_record', entityId: 'f', operation: 'upsert' }], false)
  assert.deepEqual(calls, ['truebc', 'focus'])
})

test('hidden-repeat calendar skips only pure generated creation batches', () => {
  const generated = { entityType: 'card', entityId: 'slot', operation: 'upsert', generatedOccurrence: true } as const
  assert.equal(onlyGeneratedOccurrences([generated, { ...generated, entityId: 'slot-2' }]), true)
  assert.equal(onlyGeneratedOccurrences([{ ...generated, generatedOccurrence: undefined }]), false)
  assert.equal(onlyGeneratedOccurrences([generated, { ...generated, operation: 'patch' }]), false)
  assert.equal(onlyGeneratedOccurrences([generated, { ...generated, entityType: 'board' }]), false)
  assert.equal(onlyGeneratedOccurrences([]), false)
})
