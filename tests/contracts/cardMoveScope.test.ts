import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'
import { setDatabase } from '../../src/main/storage/connection'
import { saveCardPositions } from '../../src/main/storage/writer'

test('moving an unloaded hierarchy uses indexed lookups and touches each descendant once', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  setDatabase(db)
  try {
    db.exec(`INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,'t','t');
      INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES
      ('a','p','A','',0,'t','t'), ('b','p','B','',1,'t','t');
      INSERT INTO cards(id,board_id,title,parent_id,created_at,updated_at,record_version) VALUES
      ('root','a','R',NULL,'t','t',1), ('child','a','C','root','t','t',1),
      ('grandchild','a','G','child','t','t',1), ('other','a','O',NULL,'t','t',1)`)
    const prepare = db.prepare.bind(db)
    const plan: string[] = []
    db.prepare = sql => {
      if (/WITH RECURSIVE descendants/i.test(sql)) {
        const args = Array.from(sql.matchAll(/\?/g), () => 'root')
        for (const row of prepare('EXPLAIN QUERY PLAN ' + sql).all(...args)) plan.push(String(row.detail))
      }
      return prepare(sql)
    }
    saveCardPositions([{ id:'root',boardId:'b',parentId:null,sort:1 }])
    const rows = prepare('SELECT id, board_id, record_version FROM cards ORDER BY id').all()
    assert.deepEqual(rows.map(row => [row.id,row.board_id,row.record_version]), [
      ['child','b',2],['grandchild','b',2],['other','a',1],['root','b',2]
    ])
    assert.ok(plan.some(line => line.includes('idx_cards_parent')))
    assert.ok(!plan.some(line => /SCAN (cards|child)\b/.test(line)), plan.join('\n'))
  } finally {
    setDatabase(null)
    db.close()
  }
})
