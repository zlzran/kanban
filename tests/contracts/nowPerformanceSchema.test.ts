import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'

test('workspace schema indexes focus history by target for bounded Now recommendations', () => {
  const database = new DatabaseSync(':memory:')
  ensureSchema(database)

  const columns = database.prepare("PRAGMA index_info('idx_focus_records_target_completed')")
    .all() as unknown as Array<{ seqno: number; name: string }>

  assert.deepEqual(
    columns.sort((left, right) => left.seqno - right.seqno).map((column) => column.name),
    ['target_type', 'target_id', 'completed_at']
  )
  database.close()
})
