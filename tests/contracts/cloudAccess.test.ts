import test from 'node:test'
import assert from 'node:assert/strict'
import { permitsCloudSync, sameBinding, type CloudBinding, type CloudSubscription } from '../../src/application/sync/cloudAccess'
import { createSyncProviderAdapter, openCloudStore, type SyncProviderAdapter } from '../../src/main/sync/providerAdapter'

const s3 = { provider: 's3', endpoint: 'https://example.invalid', bucket: 'demo', prefix: '/keep/' } as const
const binding: CloudBinding = { destination: s3, epoch: 1, registrationId: 'mac', workspaceId: 'w', generation: 'g' }
const account = { provider: 'official', accountId: 'A' } as const

test('S3 config and display stay compatible and never expose session secrets', () => {
  const adapter = createSyncProviderAdapter({ ...s3, deviceId: 'dev', pathStyle: true, region: 'r',
    accessKeyId: 'private-1234', secretAccessKey: 'private-secret', sessionToken: 'private-token' })
  assert.deepEqual(adapter.destination, s3)
  const display = adapter.describe()
  assert.equal(display.location, 's3://demo/keep')
  assert.equal(display.details?.accessKeyIdHint, '••••1234')
  assert.doesNotMatch(JSON.stringify(display), /private/)
  assert.equal(permitsCloudSync(s3, 'expired'), true)
  assert.equal(permitsCloudSync(account, 'none'), false)
  assert.equal(permitsCloudSync({ ...account, accountId: ' ' }, 'active'), false)
})

test('switching storage, accounts, registrations, generations or returning to A invalidates a binding', () => {
  for (const change of [{ destination: account }, { destination: { ...s3, prefix: 'new' } },
    { registrationId: 'other' }, { workspaceId: 'other' }, { generation: 'g2' }, { epoch: 3 }]) {
    assert.equal(sameBinding(binding, { ...binding, ...change }), false)
  }
  assert.equal(sameBinding({ ...binding, destination: account },
    { ...binding, destination: { ...account, accountId: 'B' } }), false)
})

test('simulated cloud rejects expired access, stale reads, late writes and closed sessions', async () => {
  let state: CloudSubscription = 'trial', current = true, disposed = 0
  const objects = new Map<string, Uint8Array>()
  const provider: SyncProviderAdapter = {
    destination: account, type: 'official', deviceId: 'fixture', subscription: () => state,
    describe: () => { throw Error('not exposed') },
    createObjectStore: () => ({
      async list() { return { keys: [...objects.keys()], nextCursor: null } },
      async get(k) { return objects.get(k) ?? null },
      async put(k, data) { objects.set(k, data) },
      async delete(k) { objects.delete(k) },
      destroy() { disposed++ }
    })
  }
  const store = openCloudStore(provider, () => current)
  await store.put('key', Uint8Array.of(42))
  state = 'expired'
  await assert.rejects(store.delete('key'), /ACCESS_REQUIRED/)
  state = 'grace'
  assert.deepEqual(await store.get('key'), Uint8Array.of(42))
  state = 'active'
  const pending = store.get('key')
  current = false
  await assert.rejects(pending, /WORKSPACE_CHANGED/)
  await assert.rejects(store.put('key', Uint8Array.of(0)), /WORKSPACE_CHANGED/)
  assert.equal(objects.get('key')?.[0], 42)
  store.destroy()
  store.destroy()
  assert.equal(disposed, 1)
})

test('simulated quota and network rejection preserve bytes and do not silently retry writes', async () => {
  let error = 'quota', attempts = 0
  let stored = Uint8Array.of(1)
  const adapter: SyncProviderAdapter = {
    type: 'official', destination: account, deviceId: 'fixture', subscription: () => 'active',
    describe: () => { throw Error('not exposed') },
    createObjectStore: () => ({
      async get() { return stored },
      async list() { return { keys: [], nextCursor: null } },
      async put(_, data) {
        attempts++
        if (error) throw Error(error)
        stored = Uint8Array.from(data)
      },
      async delete() {}, destroy() {}
    })
  }
  const store = openCloudStore(adapter, () => true)
  for (error of ['quota', 'offline', 'credentials expired']) {
    await assert.rejects(store.put('k', Uint8Array.of(2)), new RegExp(error))
    assert.deepEqual(await store.get('k'), Uint8Array.of(1))
  }
  error = ''
  await store.put('k', Uint8Array.of(2))
  assert.equal(attempts, 4)
  assert.deepEqual(await store.get('k'), Uint8Array.of(2))
  store.destroy()
})
