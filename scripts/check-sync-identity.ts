import { app } from 'electron'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  initializeSyncProviderStore, saveS3Provider, loadSyncProvider, loadGlobalSyncProvider,
  setWorkspaceSyncEnabled, removeGlobalSyncProvider, copySyncProvider
} from '../src/main/sync/providerConfigStore'

const profile = mkdtempSync(join(tmpdir(), 'ys-stream-check-'))
app.setPath('userData', profile)
app.setName('Yishan Kanban')
const account = {
  endpoint: 'https://example.invalid', region: 'fixture', bucket: 'unused', prefix: 'fixture',
  pathStyle: true, accessKeyId: 'fixture', secretAccessKey: 'fixture', sessionToken: ''
}
async function run() {
  initializeSyncProviderStore(profile)
  const installation = (await saveS3Provider('original', account)).deviceId
  assert.equal(await loadSyncProvider('original'), null)
  await setWorkspaceSyncEnabled('original', true)
  const stream = (await loadSyncProvider('original'))!.deviceId
  assert.notEqual(stream, installation)
  for (let i = 0; i < 10; i++) {
    await setWorkspaceSyncEnabled('original', false)
    await setWorkspaceSyncEnabled('original', true)
    assert.equal((await saveS3Provider('original', account)).deviceId, stream)
    await removeGlobalSyncProvider()
    assert.equal(await loadGlobalSyncProvider(), null)
    initializeSyncProviderStore(profile)
    assert.equal((await saveS3Provider('original', account)).deviceId, installation)
    await setWorkspaceSyncEnabled('original', true)
    assert.equal((await loadSyncProvider('original'))!.deviceId, stream)
  }
  await copySyncProvider('original', 'imported')
  assert.notEqual((await loadSyncProvider('imported'))!.deviceId, stream)
}
app.whenReady().then(run).then(() => {
  console.log('PASS: installation, legacy stream, reconnect and import')
  return 0
}, error => { console.error(error.name); return 1 }).then(code => {
  rmSync(profile, { force: true, recursive: true })
  app.exit(code)
})
