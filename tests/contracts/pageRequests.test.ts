import test from 'node:test'
import assert from 'node:assert/strict'
import { PageRequests } from '../../src/renderer/src/domain/pageRequests'

test('a superseded root page cannot block or release its replacement', () => {
  const pages = new PageRequests()
  const old = pages.start('k','tasks')!
  assert.equal(pages.start('k','tasks'),null)
  pages.invalidate('k')
  const notes = pages.start('k','notes')!
  const current = pages.start('k','tasks')!
  assert.equal(old.valid(),false)
  assert.equal(notes.valid(),false)
  old.finish()
  assert.equal(pages.start('k','tasks'),null)
  current.finish()
  assert.ok(pages.start('k','tasks'))
  assert.ok(current.valid(), 'supplementary classification from the previous page is still useful')
  pages.clear()
  assert.equal(current.valid(),false)
})
