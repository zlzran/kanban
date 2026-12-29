import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { patchPageFilterSettings } from '../../src/main/storage/writer'
import { loadBoardCardPage, loadInitialBoardState } from '../../src/main/storage/reader'
import { DEFAULT_PAGE_FILTER_SETTINGS } from '../../src/shared/constants'

test('the page filter writer accepts every autosaved default and round-trips scoped filters', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  setDatabase(db)
  try {
    const { pageFocusTargets: _focus, selectedTagId: _selected, ...autosaved } = DEFAULT_PAGE_FILTER_SETTINGS
    assert.equal(patchPageFilterSettings(autosaved), true)
    const patch = { settingsLocation: { tab: 'reminders' as const }, focusedProjectFilters: { habits: ['one'], tags: ['two'] }, habitProjectIds: ['three'], habitStatisticsRange: '30d' }
    assert.equal(patchPageFilterSettings(patch),true)
    const loaded = loadInitialBoardState({ projects: [], tags: [] }).pageFilterSettings
    for (const [key,value] of Object.entries(patch)) assert.deepEqual(loaded[key as keyof typeof loaded],value)
    for (const dataTab of ['workspace', 'cloud', 'archived', 'deleted'] as const) {
      const settingsLocation = { tab: 'data' as const, dataTab }
      assert.equal(patchPageFilterSettings({ settingsLocation }), true)
      assert.deepEqual(loadInitialBoardState({ projects: [], tags: [] }).pageFilterSettings.settingsLocation, settingsLocation)
    }
    assert.throws(() => patchPageFilterSettings({focusedProjectFilters:{ habits: 1 }}))
    assert.throws(() => patchPageFilterSettings({habitProjectIds:[false]}))
    assert.throws(() => patchPageFilterSettings({habitStatisticsRange:'unknown'}))
  } finally {
    setDatabase(null)
    db.close()
  }
})

test('startup counts visible children and only slots belonging to the paged rule', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  setDatabase(db)
  try {
    db.exec(`
      INSERT INTO boards(id,title,color,sort,created_at,updated_at) VALUES('b','B','',0,'a','a');
      INSERT INTO cards(id,board_id,parent_id,sort,title,card_type,created_at,updated_at) VALUES
        ('rule','b',NULL,1,'Rule','recurrence_rule','a','a'),
        ('other','b',NULL,2,'Other','recurrence_rule','a','a'),
        ('child','b','rule',1,'Edited','task','a','a'),
        ('hidden','b','rule',2,'Deleted','task','a','a');
      UPDATE cards SET deleted_at='b',lifecycle_status='deleted' WHERE id='hidden';
      CREATE TABLE ys_runs(seq INTEGER PRIMARY KEY,rule TEXT,lo TEXT,hi TEXT);
      CREATE TABLE ys_slots(id TEXT PRIMARY KEY,batch INTEGER) WITHOUT ROWID;
      INSERT INTO ys_runs VALUES (1,'rule','a','z'),(2,'other','b','b');
      INSERT INTO ys_slots VALUES ('a',1),('b',2),('z',1);
    `)
    const first = loadBoardCardPage('b', null, 1)
    assert.equal(first.cards[0].directChildCount, 3)
    assert.ok(first.nextCursor)
    const second = loadBoardCardPage('b', first.nextCursor, 1)
    assert.equal(second.cards[0].directChildCount, 1)
    assert.equal(second.nextCursor, null)
  } finally {
    setDatabase(null)
    db.close()
  }
})
