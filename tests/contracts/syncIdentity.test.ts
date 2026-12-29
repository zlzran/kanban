import assert from 'node:assert/strict'
import { mkdtemp, rm, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stableSyncIdentity } from '../../src/main/sync/installationIdentity'

test('profile identity survives reconnect and rename, concurrent replica initialization and distinct imports', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ys-identity-'))
  try {
    const before = join(root, 'before')
    const after = join(root, 'after')
    const device = await stableSyncIdentity(before)
    const legacy = await stableSyncIdentity(before, 'original', 'old-stream')
    const ids = await Promise.all(Array.from({ length: 12 }, () => stableSyncIdentity(before, 'copy')))
    assert.equal(new Set(ids).size, 1)
    assert.notEqual(ids[0], legacy)
    await rename(before, after)
    assert.equal(await stableSyncIdentity(after), device)
    assert.equal(await stableSyncIdentity(after, 'original'), 'old-stream')
    assert.equal(await stableSyncIdentity(after, 'copy'), ids[0])
    await assert.rejects(stableSyncIdentity(after, 'original', 'unrelated'))
    assert.notEqual(await stableSyncIdentity(join(root, 'phone')), device)
  } finally { await rm(root, { recursive: true, force: true }) }
})
