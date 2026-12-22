import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

test('project focus authority stays independent from temporary project visibility', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/renderer/src/App.tsx'), 'utf8')

  assert.match(source, /storedProjectFocusIds\.filter\(\(id\) => allUnfilteredActiveProjectIds\.has\(id\)\)/)
  assert.match(source, /allActiveProjects\.filter\(\(project\) => projectFocusIds\.has\(project\.id\)\)/)
  assert.match(source, /\[\.\.\.ids\]\.filter\(\(id\) => allUnfilteredActiveProjectIds\.has\(id\)\)/)
  assert.doesNotMatch(source, /storedProjectFocusIds\.filter\(\(id\) => allActiveProjectIds\.has\(id\)\)/)
})

test('project focus selection persists through the local app-state writer', () => {
  const ipc = readFileSync(resolve(process.cwd(), 'src/main/ipc/register.ts'), 'utf8')
  const writer = readFileSync(resolve(process.cwd(), 'src/main/storage/writer.ts'), 'utf8')

  assert.match(ipc, /key === 'projectFocusEnabled' \|\| key === 'projectFocusIds'/)
  assert.match(writer, /'projectFocusEnabled', 'projectFocusIds'/)
  assert.match(writer, /typeof patch\.projectFocusEnabled !== 'boolean'/)
  assert.match(writer, /patch\.projectFocusIds\.some/)
})
