import test from 'node:test'
import assert from 'node:assert/strict'
import { createInlineEditStore } from '../../src/renderer/src/domain/inlineEdit'

test('editing a card notifies only the old and new rows, plus an optional notes subscriber', () => {
  const store = createInlineEditStore()
  const events: string[] = []
  const unsubscribe = store.subscribe('a', () => events.push('a'))
  store.subscribe('b', () => events.push('b'))
  store.subscribe('c', () => events.push('unrelated'))
  store.subscribe(null, () => events.push('outline'))
  store.request('a', 'title')
  store.request('b', 'content')
  assert.deepEqual(events, ['a', 'outline', 'a', 'b', 'outline'])
  assert.equal(store.snapshot('a'), null)
  assert.equal(store.snapshot(null), store.snapshot('b'))
  unsubscribe()
  events.length = 0
  store.request('a', 'content')
  assert.deepEqual(events, ['b', 'outline'])
})

test('requests survive a late mount and an obsolete blur cannot cancel a newer edit', () => {
  const page = createInlineEditStore()
  page.request('new', 'title')
  const old = page.snapshot('new')
  assert.equal(old?.field, 'title')
  page.request('new', 'content')
  const next = page.snapshot('new')
  page.finish(old)
  assert.equal(page.snapshot('new'), next)
  page.request('new', 'content')
  page.finish(next)
  assert.equal(page.snapshot('new')?.field, 'content')
  page.finish(page.snapshot('new'))
  assert.equal(page.snapshot(null), null)
  page.request('new', 'title')
  page.clear()
  assert.equal(page.snapshot(null), null)
})
