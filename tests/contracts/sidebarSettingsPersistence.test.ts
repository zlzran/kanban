import { enqueueSyncChange } from '../../src/main/storage/syncOutbox'
import { serializeSyncRow } from '../../src/main/storage/syncBaseline'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { patchPageFilterSettings } from '../../src/main/storage/writer'

test('sidebar order and visibility persist through the narrow page-filter writer', () => {
  const database = new DatabaseSync(':memory:')
  ensureSchema(database)
  setDatabase(database)
  try {
    assert.equal(patchPageFilterSettings({
      sidebarOrder: ['inbox', 'boards', 'now', 'overdue', 'habits', 'tags', 'statistics'],
      sidebarPinned: ['boards', 'now', 'tags']
    }), true)
    const row = database.prepare("SELECT value_json FROM app_state WHERE key='page_filter_settings'").get() as { value_json: string }
    assert.deepEqual(JSON.parse(row.value_json), {
      sidebarOrder: ['inbox', 'boards', 'now', 'overdue', 'habits', 'tags', 'statistics'],
      sidebarPinned: ['boards', 'now', 'tags']
    })
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('sidebar settings reject unknown and duplicate item ids', () => {
  const database = new DatabaseSync(':memory:')
  ensureSchema(database)
  setDatabase(database)
  try {
    assert.throws(() => patchPageFilterSettings({ sidebarPinned: ['boards', 'unknown'] }))
    assert.throws(() => patchPageFilterSettings({ sidebarOrder: ['boards', 'boards'] }))
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('sidebar write failures are reported immediately and workspace switches explain the blocker', () => {
  const app = readFileSync(join(process.cwd(), 'src/renderer/src/App.tsx'), 'utf8')
  const operations = readFileSync(join(process.cwd(), 'src/renderer/src/operations/boardAppOperations.ts'), 'utf8')

  assert.match(app, /patchPageFilterSettings\(patch\)\.catch\([\s\S]*?侧边栏设置保存失败，已恢复原设置，请重试。/)
  assert.match(operations, /flushPendingWrites\(\)[\s\S]*?当前工作空间仍有修改未保存，无法切换。/)
  assert.doesNotMatch(operations, /showImportantNotice\([^)]*Workspace writes have not been saved/)
})

test('page layout stays local when mixed with shared Today tasks in a baseline or patch', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  setDatabase(db)
  try {
    patchPageFilterSettings({ collapsedCardIds: ['local'], sidebarPinned: ['boards'] })
    assert.equal(db.prepare("SELECT count(*) n FROM sync_outbox WHERE entity_id='page_filter_settings'").get()?.n, 0)
    const patch = { pageFocusTargets: { now: { type: 'card', id: 'local' } }, nowTodayCardIds: ['shared'] }
    enqueueSyncChange(db, 'app_state', 'page_filter_settings', 'patch', { patch })
    const pending = db.prepare("SELECT payload_json FROM sync_outbox WHERE entity_id='page_filter_settings'").get()
    assert.deepEqual(JSON.parse(String(pending?.payload_json)).patch, { nowTodayCardIds: ['shared'] })
    assert.deepEqual(serializeSyncRow(db, 'app_state', { key: 'page_filter_settings', value_json: JSON.stringify(patch) }).patch,
      { nowTodayCardIds: ['shared'] })
    assert.equal(patch.pageFocusTargets.now.id, 'local')
  } finally { setDatabase(null); db.close() }
})
