import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeThemeSettings } from '../../src/shared/normalizers/theme'

test('removed Apple Glass selections fall back to the default theme', () => {
  const settings = normalizeThemeSettings({
    activeThemeId: 'apple-glass',
    themes: [{ id: 'apple-glass', title: 'Legacy glass', color: '#5b8f88' }]
  })
  assert.equal(settings.activeThemeId, 'default')
  assert.deepEqual(settings.themes, [])
})
