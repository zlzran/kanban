import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { loadNowCards } from '../../src/main/storage/reader'
import { deferPick, rankChoices, scoreChoice, type Choice } from '../../src/main/storage/nowRecommendations'

const now = '2026-03-12T10:00'
const time = Date.parse(now)
const date = now.slice(0,10)
const choice = (id: string): Choice => ({
  id, project_id: id[0], queue: 'smart', parent_id: null, generated_by_rule_id: null,
  current_focus: 0, recently_focused_at: null, flagged: 0, idle_days: 0, dependents: 0, due_at: null
})

test('deadline and continuity use exclusive tiers and downstream impact is capped', () => {
  for (const [hours, points] of [[-200,15],[-96,25],[-72,35],[0,40],[24,40],[72,20],[74,0]]) {
    assert.equal(scoreChoice({...choice('a'),due_at:new Date(time+hours*3600000).toISOString()},time),points)
  }
  assert.equal(scoreChoice({...choice('a'),current_focus:1,recently_focused_at:now,dependents:10},time),55)
  const pool = ['a1','a2','a3','b1','b2','c1','c2','d1'].map(choice)
  pool[0].generated_by_rule_id = pool[1].generated_by_rule_id = 'rule'
  Object.assign(pool[7],{flagged:1,idle_days:8})
  const ids = rankChoices(pool,time,date,[],false).smart.map(r => r.id)
  assert.deepEqual(ids,['a1','a3','b1','b2','c1','d1'])
})

test('each position from 6 to 30 inserts the skipped pick exactly once, counting refills but not refreshes', () => {
  const pool = Array.from({length:40}, (_,i) => choice('c' + i))
  for (let position = 6; position <= 30; position++) {
    const ids = pool.slice(0,6).map(row => row.id)
    const batch: Parameters<typeof deferPick>[0] = {date, ids, seen:ids, accepted:[], urgent:[]}
    deferPick(batch, ids[4], () => (position - 6 + 0.5) / 25)
    const refill = rankChoices(pool,time,date,[batch],false)
    const stream = [refill.smart[4].id]
    batch.ids = refill.smart.map(row => row.id)
    batch.deferred = refill.remaining
    const refresh = rankChoices(pool,time,date,[batch],false)
    assert.deepEqual(refresh.remaining,batch.deferred)
    while (stream.length < position) {
      const page = rankChoices(pool,time,date,[batch],true)
      batch.ids = page.smart.map(row => row.id)
      batch.deferred = page.remaining
      stream.push(...batch.ids)
    }
    assert.equal(stream.indexOf(ids[4]) + 1, position)
    assert.deepEqual(batch.deferred, [])
  }
})

test('daily suggestions rotate, refill, learn locally and reset across dates in a large workspace', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  setDatabase(db)
  db.prepare("INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','Project','',0,?,?)").run(now,now)
  db.prepare("INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','p','Kanban','',0,?,?)").run(now,now)
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO cards(id,board_id,title,status,created_at,updated_at) SELECT 'a'||i,'b','Task','staged',?,? FROM n`).run(now,now)
  const load = (changes = {}) => loadNowCards({projectIds:['p'],now,smartVisible:true,...changes},48).smartIds || []
  const start = performance.now()
  const first = load()
  console.log('Now 10k first query ms', Math.round(performance.now()-start))
  assert.equal(first.length,6)
  assert.deepEqual(load(),first)
  const skipped = load({batchAction:{kind:'skip',cardId:first[2]}})
  assert.ok(!skipped.includes(first[2]))
  assert.equal(skipped.length,6)
  assert.deepEqual(load(),skipped)
  const followingDay = loadNowCards({projectIds:['p'], now:'2026-03-13T10:00'},48)
  const nextPosition = followingDay.smartIds?.indexOf(first[2])
  assert.ok(nextPosition === -1 || nextPosition === 4 || nextPosition === 5)
  assert.deepEqual(load({batchAction:{kind:'undo',cardId:first[2]}}), first)
  const second = load({rotate:true})
  assert.equal(second.filter(id => first.includes(id)).length,0)
  assert.deepEqual(load(),second)
  const options = {todayCardIds:[second[1]],skippedCardIds:[second[4]]}
  const next = load(options)
  assert.equal(next.length,6)
  assert.ok(!next.includes(second[1]) && !next.includes(second[4]))
  for (const i of [0,2,3,5]) assert.equal(next[i],second[i])
  db.prepare("UPDATE cards SET flagged=1,due_at='2026-03-12T12:30' WHERE id='a9999'").run()
  assert.ok(load(options).includes('a9999'))
  const tomorrow = load({now:'2026-03-13T10:00'})
  assert.ok(tomorrow.includes(second[1]))
  assert.ok(!tomorrow.includes(first[0]))
  assert.deepEqual(load({projectIds:['__no_visible_projects__']}), [])
  db.exec(`UPDATE cards SET status='done' WHERE id NOT IN ('a1','a2','a3','a4','a5');
    UPDATE cards SET flagged=1, due_at='2026-03-12T12:00' WHERE id IN ('a1','a2');
    UPDATE cards SET available_at='2026-04-01T00:00' WHERE id='a4';
    INSERT INTO card_dependencies VALUES('a3','a1','2026-03-10');
    INSERT INTO focus_records(id,target_type,target_id,completed_at) VALUES
      ('f1','card','a1','2026-03-12T00:00:00Z'),('f2','card','a2','2026-02-01T00:00:00Z'),
      ('f3','card','a5','2026-03-11T00:00:00Z')`)
  const page = loadNowCards({projectIds:['p'],now},48)
  assert.deepEqual(page.candidates.map(c => c.cardId).sort(), ['a1','a2','a5'])
  assert.equal(page.candidates.find(c => c.cardId === 'a1')?.unblocksTaskCount, 1)
  assert.equal(page.candidates.find(c => c.cardId === 'a1')?.queue,'quadrant_1')
  assert.equal(page.candidates.find(c => c.cardId === 'a2')?.recentlyFocusedAt,null)
  assert.equal(page.candidates.find(c => c.cardId === 'a5')?.queue,'focused_unfinished')
  const few = load()
  assert.ok(!load({batchAction:{kind:'skip',cardId:few[0]}}).includes(few[0]))
  const stream: string[] = []
  for (let i = 0; i < 16 && !stream.includes(few[0]); i++) {
    const rotated = load({rotate:true})
    assert.deepEqual(load(),rotated)
    stream.push(...rotated)
  }
  const position = stream.indexOf(few[0]) + 1
  assert.ok(position >= 6 && position <= 30)
  db.close()
})
