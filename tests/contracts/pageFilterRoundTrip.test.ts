import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { patchPageFilterSettings } from '../../src/main/storage/writer'
import { loadInitialBoardState } from '../../src/main/storage/reader'
import { DEFAULT_PAGE_FILTER_SETTINGS } from '../../src/shared/constants'

test('the page filter writer accepts every autosaved default and round-trips scoped filters', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  setDatabase(db)
  try {
    const { pageFocusTargets: _focus, selectedTagId: _selected, ...autosaved } = DEFAULT_PAGE_FILTER_SETTINGS
    assert.equal(patchPageFilterSettings(autosaved), true)
    const patch = { focusedProjectFilters: { habits: ['one'], tags: ['two'] }, habitProjectIds: ['three'], habitStatisticsRange: '30d' }
    assert.equal(patchPageFilterSettings(patch),true)
    const loaded = loadInitialBoardState().pageFilterSettings
    for (const [key,value] of Object.entries(patch)) assert.deepEqual(loaded[key as keyof typeof loaded],value)
    assert.throws(() => patchPageFilterSettings({focusedProjectFilters:{ habits: 1 }}))
    assert.throws(() => patchPageFilterSettings({habitProjectIds:[false]}))
    assert.throws(() => patchPageFilterSettings({habitStatisticsRange:'unknown'}))
  } finally {
    setDatabase(null)
    db.close()
  }
})
