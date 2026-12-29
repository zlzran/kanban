import test from 'node:test'
import assert from 'node:assert/strict'
import { boardRefreshScope, createBoardRefreshStore } from '../../src/renderer/src/domain/boardRefresh'
import { CreationEchoes } from '../../src/application/kernel/creationEchoes'
import { KernelCommandQueue } from '../../src/application/kernel/commandQueue'
import type { KernelChangeEvent, KernelWorkspaceBatch } from '../../src/application/kernel/contracts'
import { scheduleIdleWork } from '../../src/renderer/src/platform/idleWork'

test('local create targets one mounted kanban, moves invalidate both owners, unmount frees the revision', () => {
  const store = createBoardRefreshStore()
  const calls: string[] = []
  const off = store.subscribe('a', () => calls.push('a'))
  store.subscribe('b', () => calls.push('b'))
  const created = { entityType: 'card', entityId: 'one', operation: 'upsert', boardId: 'a' } as const
  store.publish(boardRefreshScope([created, created], true))
  assert.deepEqual(calls, ['a'])
  assert.equal(store.snapshot('b'), 0)
  assert.equal(boardRefreshScope([created], false), null)
  store.publish(boardRefreshScope([{ ...created, operation: 'patch', fields: ['boardId'] }], true))
  assert.deepEqual(calls, ['a', 'a', 'b'])
  off()
  assert.equal(store.snapshot('a'), 0)
  assert.equal(boardRefreshScope([{ ...created, boardId: null }], true), null)
})

test('local create echoes deduplicate in either order and a lost response releases held events', () => {
  const echoes = new CreationEchoes()
  const batch = { cards: { creates: [{ id: 'c' } as KernelWorkspaceBatch['cards']['creates'][number]], patches: [] } } as KernelWorkspaceBatch
  const event = { commandId: 'x', entityType: 'card', entityId: 'c', operation: 'created' } as KernelChangeEvent
  echoes.begin('x', batch)
  assert.equal(echoes.consume({ ...event, commandId: 'different' }), false)
  assert.equal(echoes.consume({ ...event, operation: 'updated' }), false)
  assert.equal(echoes.consume(event), true)
  assert.deepEqual(echoes.finish('x', true), [])
  echoes.begin('x', batch)
  echoes.finish('x', true)
  assert.equal(echoes.consume(event), true)
  echoes.begin('x', batch)
  assert.equal(echoes.consume(event), true)
  assert.deepEqual(echoes.finish('x', false), [event])
  echoes.begin('x', batch)
  echoes.clear()
  assert.equal(echoes.consume(event), false)
})

test('idle reads progress between maintenance batches but never jump queued foreground work', async () => {
  const queue = new KernelCommandQueue()
  const order: string[] = []
  const submit = (lane: 'maintenance' | 'foreground' | 'idle') => queue.submit(async () => { order.push(lane) }, lane)
  await Promise.all([submit('idle'), ...Array.from({ length: 10 }, () => submit('maintenance')), submit('foreground')])
  assert.equal(order.indexOf('foreground'), 0)
  assert.equal(order.indexOf('idle'), 5)
})

test('one idle dispatcher coalesces requests, pauses on interaction and gives both readers progress', async () => {
  const doc = Object.assign(new EventTarget(), { hidden: false })
  let time = 0
  let timer: (() => void) | undefined
  let idle: ((deadline: { timeRemaining(): number }) => void) | undefined
  const win = {
    setTimeout(fn: () => void) { assert.equal(timer, undefined); timer = fn; return 1 },
    clearTimeout() { timer = undefined },
    requestIdleCallback(fn: typeof idle) { idle = fn; return 2 },
    cancelIdleCallback() { idle = undefined }
  }
  const originals = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries({ document: doc, window: win, performance: { now: () => time }, navigator: {} })) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const order: string[] = []
  const stats = scheduleIdleWork(async () => { order.push('stats'); return true })
  const nav = scheduleIdleWork(async () => { order.push('nav'); return true }, 'navigation')
  const tick = async () => {
    const next = timer
    timer = undefined
    next?.()
    const run = idle
    idle = undefined
    run?.({ timeRemaining: () => 25 })
    await Promise.resolve()
  }
  try {
    stats.request()
    nav.request()
    nav.request()
    time = 290
    doc.dispatchEvent(new Event('input'))
    time = 300
    await tick()
    assert.deepEqual(order, [])
    time = 600
    await tick()
    await tick()
    await tick()
    assert.deepEqual(order, ['nav', 'nav', 'stats'])
    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    assert.equal(timer, undefined)
    nav.stop()
    doc.hidden = false
    doc.dispatchEvent(new Event('visibilitychange'))
    time = 901
    await tick()
    assert.equal(order.join(','), 'nav,nav,stats,stats')
  } finally {
    stats.stop()
    nav.stop()
    for (const key of ['document', 'window', 'performance', 'navigator']) {
      if (originals[key]) Object.defineProperty(globalThis, key, originals[key])
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

import { visibleBoard, taskBoard } from '../../src/renderer/src/domain/visibleBoard'
import type { Board, BoardCard } from '../../src/shared/types'

test('unchanged kanbans reuse visible task rows while unloaded ancestors and rules remain live', () => {
  const parent = { id: 'p', cardType: 'task', status: 'done', executionStatus: 'done' } as BoardCard
  const child = { id: 'c', parentId: 'p', cardType: 'task', status: 'in_progress' } as BoardCard
  const note = { id: 'n', cardType: 'note' } as BoardCard
  const board = { id: 'b', cards: [parent, child, note] } as Board
  const cards = new Map(board.cards.map(card => [card.id, card]))
  const first = taskBoard(visibleBoard(board, cards))
  assert.deepEqual(first.cards, [parent])
  assert.equal(taskBoard(visibleBoard(board, new Map(cards))), first)
  const partial = { ...board, cards: [child] }
  assert.deepEqual(visibleBoard(partial, cards).cards, [])
  assert.deepEqual(visibleBoard(partial, new Map()).cards, [child])
  const generated = { ...child, generatedByRuleId: 'r', parentId: null }
  const other = { ...board, cards: [generated] }
  assert.equal(visibleBoard(other, new Map()).cards.length, 1)
  cards.set('r', { ...parent, id: 'r', cardType: 'recurrence_rule' })
  assert.equal(visibleBoard(other, cards).cards.length, 0)
})
