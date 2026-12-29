import assert from 'node:assert/strict'
import test from 'node:test'
import { withWorkspaceSyncBarrier } from '../../src/main/sync/workspaceBarrier'

for (const outcome of ['export', 'cancel', 'switch', 'failure']) {
  test('workspace sync rebinds after ' + outcome + ' even if the path is unchanged', async () => {
    let path = 'a', epoch = 1, active = false
    let session = 'a:1'
    const binding = {
      suspendSyncTransport() { session = '' },
      kernelWriter: {
        async withWorkspaceBarrier<T>(operation: () => Promise<T>) {
          assert.equal(session, '')
          epoch++
          active = true
          try { return await operation() } finally { active = false }
        }
      },
      async refreshSyncTransport() {
        assert.equal(active, false)
        session = path + ':' + epoch
      }
    }
    const result = withWorkspaceSyncBarrier(binding, async () => {
      if (outcome === 'switch') path = 'b'
      if (outcome === 'failure') throw Error('import failed')
      return outcome !== 'cancel'
    })
    if (outcome === 'failure') await assert.rejects(result, /import failed/)
    else assert.equal(await result, outcome !== 'cancel')
    assert.equal(session, outcome === 'switch' ? 'b:2' : 'a:2')
  })
}
