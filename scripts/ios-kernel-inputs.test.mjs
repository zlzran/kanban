import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { kernelInputs } from './ios-kernel-inputs.mjs'

test('iOS build identity follows sources, embedded SQL and contracts across checkouts', t => {
  const root = mkdtempSync(join(tmpdir(), 'kernel-inputs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const inputs = ['kernel/internal/workspace/core.go', 'kernel/internal/workspace/schema.sql',
    'kernel/go.mod', 'kernel/go.sum', 'contracts/kernel/v1/schema.json']
  for (const name of ['mac', 'ios']) {
    mkdirSync(join(root, name, 'kernel/internal/workspace'), { recursive: true })
    mkdirSync(join(root, name, 'contracts/kernel/v1'), { recursive: true })
    for (const file of inputs) writeFileSync(join(root, name, file), 'original')
  }
  const ios = join(root, 'ios')
  const mac = kernelInputs(join(root, 'mac'))
  writeFileSync(join(ios, 'kernel/fixture_test.go'), 'test only')
  assert.equal(kernelInputs(ios), mac)
  for (const file of inputs) {
    const path = join(ios, file)
    writeFileSync(path, 'modified')
    utimesSync(path, 1, 1)
    assert.notEqual(kernelInputs(ios), mac, file)
    writeFileSync(path, 'original')
  }
})
