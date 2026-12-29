import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setDatabase } from '../../src/main/storage/connection'
import { migrateSchema } from '../../src/main/storage/migrations/runner'
import { ensureSchema } from '../../src/main/storage/schema'
import { createCards, patchCard } from '../../src/main/storage/writer'
import { cardFixture } from './cardFixture'

test('patchCard checks the version after acquiring the write lock and preserves a competing commit', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yishan-card-race-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'workspace.db')
  const first = new DatabaseSync(file)
  const second = new DatabaseSync(file)
  try {
    first.exec('PRAGMA journal_mode=WAL')
    setDatabase(first)
    migrateSchema(first, ensureSchema)
    first.exec(`INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,'2026','2026');
      INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('kanban-1','p','K','',0,'2026','2026')`)
    createCards([cardFixture({ id: 'card-1' })])

    // Let the other connection win immediately before the first can take the lock.
    const exec = first.exec.bind(first)
    const outbox = () => first.prepare('SELECT * FROM sync_outbox ORDER BY rowid').all()
    let winningOutbox: ReturnType<typeof outbox> | undefined
    first.exec = sql => {
      if (sql === 'BEGIN IMMEDIATE') {
        first.exec = exec
        setDatabase(second)
        try {
          assert.equal(patchCard('card-1', { title: 'winner' }, 1).status, 'applied')
        } finally { setDatabase(first) }
        winningOutbox = outbox()
      }
      exec(sql)
    }
    const stale = patchCard('card-1', { title: 'stale' }, 1)
    assert.equal(stale.status, 'conflict')
    assert.equal(stale.card.title, 'winner')
    assert.equal(stale.card.recordVersion, 2)
    assert.deepEqual(outbox(), winningOutbox)
    assert.equal(first.isTransaction, false)
    assert.deepEqual({ ...second.prepare("SELECT title, record_version FROM cards WHERE id='card-1'").get() },
      { title: 'winner', record_version: 2 })
    assert.equal(patchCard('card-1', { title: 'retry' }, 2).card.recordVersion, 3)
  } finally {
    setDatabase(null)
    second.close()
    first.close()
  }
})
