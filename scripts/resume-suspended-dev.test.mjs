import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suspendedDevGroups } from './resume-suspended-dev.mjs'

test('only the same suspended kanban development job on the current terminal is resumed', () => {
  const rows = `80 70 501 ttys003 S node scripts/prepare-electron-dev-name.mjs
    25 25 501 ttys003 T npm run dev
    31 25 501 ttys003 T node /project/node_modules/.bin/electron-vite dev`
  const find = text => suspendedDevGroups(text, '/project', 80, 501)
  assert.deepEqual(find(rows), [25])
  for (const other of [rows.replace('/project', '/other'), rows.replace('31 25 501', '31 25 502'),
    rows.replace('ttys003', 'ttys004'), rows.replace('T node', 'S node'), rows.replace('npm run dev', 'zsh')]) {
    assert.deepEqual(find(other), [])
  }
})
