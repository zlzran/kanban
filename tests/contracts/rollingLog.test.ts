import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { exchangeV2Objects, type SyncObjectStore, type V2ObjectResult } from '../../src/main/sync/objectStore'

test('cloud retention requires a verified replacement under the same workspace and replica', async () => {
  const root = 'yishankanban-sync/v2/space/gen/streams/'
  const name = (n: number) => String(n).padStart(20, '0')
  const body = Buffer.from('{"operations":[]}')
  const digest = createHash('sha256').update(body).digest('hex')
  const old = root + 'writer/' + name(1) + '-' + digest + '.json'
  const next = root + 'writer/' + name(1) + '~' + name(2) + '-' + digest + '.json'
  const removed: string[] = []
  const store: SyncObjectStore = {
    async list() { return { keys: [old], nextCursor: null } },
    async get() { return body },
    async put() {},
    async delete(key) { removed.push(key) }
  }
  const run = (key: string, target = old) => {
    const actions: V2ObjectResult[] = [
      { kind: 'list', key: root }, { kind: 'get', key: old },
      { kind: 'put', key, body: body.toString('base64') }, { kind: 'get', key },
      { kind: 'delete', key: target }
    ]
    return exchangeV2Objects(store, {
      async exchangeSyncV2(_generation, _request, results) {
        const action = actions[results.length]
        return { ok: true, data: action ? { action } : { completion: 'done' } }
      }
    }, 'gen', '', 'space')
  }
  await assert.rejects(run(next.replace('writer/', 'other/')), /SYNC_V2_INVALID/)
  await assert.rejects(run(next.replace(digest, '0'.repeat(64))), /SYNC_V2_OBJECT/)
  await assert.rejects(run(next, old.replace('space/', 'other/')), /SYNC_V2_INVALID/)
  assert.deepEqual(removed, [])
  assert.equal(await run(next), 'done')
  assert.deepEqual(removed, [old])
})
