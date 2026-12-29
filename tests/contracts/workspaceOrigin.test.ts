import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectStoreSyncTransport } from '../../src/main/sync/objectStoreSyncTransport'
import { onlyCloudDefault, workspaceLabel, workspaceCode, sourceDevice } from '../../src/shared/workspaceOrigin'

test('workspace codes extend for distinct ids only', () => {
  const ids = ['abcdef01', 'abcdef02', 'abcdef01']
  assert.deepEqual(ids.map(id => workspaceCode(id, ids)), ids)
  assert.equal(workspaceCode(ids[0], [ids[0], ids[0]]), 'abcdef')
  assert.equal(sourceDevice(' Mac\u202e '), 'Mac')
})

test('same-name workspaces retain creator across devices and ambiguous defaults require selection', async () => {
  const objects = new Map<string, Uint8Array>()
  const store = {
    async list(prefix: string) { return { keys: [...objects.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
    async get(key: string) { return objects.get(key) ?? null },
    async put(key: string, data: Uint8Array) { objects.set(key, data) },
    async delete(key: string) { objects.delete(key) }
  }
  const mac = new ObjectStoreSyncTransport(store, 'mac')
  const phone = new ObjectStoreSyncTransport(store, 'phone')
  await mac.prepare('aaaaaa1', '默认空间', 'Mac', true)
  await phone.prepare('aaaaaa1', '默认空间', 'iPhone', true)
  const rows = await phone.discoverWorkspaces()
  assert.equal(onlyCloudDefault(rows, 'new')?.originDevice, 'Mac')
  assert.equal(onlyCloudDefault(rows, 'aaaaaa1'), undefined)
  await phone.prepare('aaaaaa2', '默认空间', 'iPhone', true)
  const both = await mac.discoverWorkspaces()
  assert.deepEqual(both.map(w => w.originDevice).sort(), ['Mac', 'iPhone'])
  assert.equal(onlyCloudDefault(both, 'new'), undefined)
})

test('workspace labels distinguish only same-name spaces with different sync ids', () => {
  const row = { id: 'abcdef01', name: 'Work' }
  assert.equal(workspaceLabel(row.id, row.name, 'Mac', [row, row]), 'Work')
  const rows = [row, { id: 'abcdef02', name: ' ＷORK ' }]
  assert.equal(workspaceLabel(row.id, row.name, 'Mac', rows), 'Work — Mac · abcdef01')
  assert.equal(workspaceLabel(row.id, row.name, undefined, rows), 'Work — abcdef01')
})
