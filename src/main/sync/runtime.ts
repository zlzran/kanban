import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { SyncEntityChange } from '../../application/sync/types'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { currentDatabase } from '../storage/connection'
import { createSqliteSyncStore } from '../storage/sqliteSyncStore'
import { BackgroundSync } from './backgroundSync'
import { ObjectStoreSyncTransport, type RemoteWorkspaceDescriptor } from './objectStoreSyncTransport'
import { initializeSyncProviderStore, listSyncEnabledWorkspaceIds, loadGlobalSyncProvider, loadSyncProvider,
  removeGlobalSyncProvider, saveS3Provider, setWorkspaceSyncEnabled as saveWorkspaceSyncEnabled,
  type SyncProviderConfig } from './providerConfigStore'
import type { S3SyncSettings, SyncConnectionInfo } from '../../shared/types'
import { createSyncProviderAdapter, type ManagedSyncObjectStore } from './providerAdapter'
import { resetSyncBaseline } from '../storage/syncBaseline'
import { getDatabaseInfo, getWorkspaceSyncIdentities } from '../storage/databaseManager'
import { createRemoteWorkspaceShell, installRemoteWorkspaceBootstrap } from '../storage/databaseManager'
import { AttachmentSyncTransport, downloadReferencedWorkspaceImages } from './attachmentSyncTransport'
import { probeObjectStore } from './objectStoreProbe'
import { downloadLatestWorkspaceBootstrap, LogicalCheckpointTransport } from './logicalCheckpointTransport'
import { inspectExistingYishanKanbanDatabase } from '../storage/connection'
import type { KernelWriteRuntime } from '../kernel/kernelWriteRuntime'
import { CloudKitHelperClient } from './cloudKitHelperClient'
import { CloudKitSyncTransport } from './cloudKitSyncTransport'
import { CloudKitWorkspaceTransport, downloadCloudKitReferencedImages,
  downloadLatestCloudKitBootstrap } from './cloudKitWorkspaceTransport'

let runtime: BackgroundSync | null = null
let configurationGeneration = 0
let disposeProvider: (() => void) | null = null
type WorkspaceSyncProtocol = SyncTransport & {
  prepare(workspaceId: string, workspaceName?: string): Promise<void>
  discoverWorkspaces(): Promise<RemoteWorkspaceDescriptor[]>
  hasRemoteData(workspaceId: string): Promise<boolean>
  deleteRemoteWorkspace(workspaceId: string, name?: string): Promise<void>
}
let activeProtocol: WorkspaceSyncProtocol | null = null

export function initializeSyncRuntime(notify: (changes: SyncEntityChange[]) => void,
  notifyState: (state: import('../../shared/types').SyncRuntimeState) => void, userDataPath: string,
  kernelWriter?: Pick<KernelWriteRuntime, 'createSyncStore'>): void {
  runtime?.uninstall()
  initializeSyncProviderStore(userDataPath)
  runtime = new BackgroundSync({
    onEntitiesChanged: notify,
    onStateChanged: notifyState,
    onError: (error) => {
      console.error('Background sync turn failed', error)
      if (error instanceof Error && error.message === 'REMOTE_WORKSPACE_DELETED') {
        const localWorkspaceId = getDatabaseInfo().workspaceId
        suspendSyncTransport()
        if (localWorkspaceId) void saveWorkspaceSyncEnabled(localWorkspaceId, false).catch((settingsError) => {
          console.error('Could not disable a remotely deleted workspace', settingsError)
        })
        try { setProvider(null) } catch { /* workspace may be switching */ }
      }
    },
    ...(kernelWriter ? { createStore: () => kernelWriter.createSyncStore(createSqliteSyncStore()) } : {})
  })
}

/** A future cloud-account/provider module installs its transport here. */
export function installSyncTransport(transport: SyncTransport): void {
  if (!runtime) throw new Error('Sync runtime has not been initialized')
  runtime.install(transport)
}

export function suspendSyncTransport(): void {
  configurationGeneration += 1
  runtime?.uninstall()
  disposeProvider?.()
  disposeProvider = null
  activeProtocol = null
}

function setProvider(value: string | null): void {
  const target = currentDatabase()
  if (value) target.prepare(`INSERT INTO metadata(key, value) VALUES ('sync_provider', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(value)
  else target.prepare("DELETE FROM metadata WHERE key='sync_provider'").run()
}

/** Stable cross-device identity stored inside the workspace database. */
async function currentSyncWorkspaceId(): Promise<string> {
  const identity = await createSqliteSyncStore().identity()
  if (!identity.workspaceId) throw new Error('Workspace sync identity is unavailable')
  return identity.workspaceId
}

/** Device-local workspace registration id used only for provider settings. */
function currentLocalWorkspaceId(): string {
  const id = getDatabaseInfo().workspaceId
  if (!id) throw new Error('Local workspace identity is unavailable')
  return id
}

/** Rebind the background scheduler after a workspace switch without starting
 * any network request on the critical navigation path. */
export async function refreshConfiguredSyncTransport(): Promise<void> {
  const generation = ++configurationGeneration
  runtime?.uninstall()
  disposeProvider?.()
  disposeProvider = null
  activeProtocol = null
  const localWorkspaceId = currentLocalWorkspaceId()
  const syncWorkspaceId = await currentSyncWorkspaceId()
  const config = await loadSyncProvider(localWorkspaceId)
  if (generation !== configurationGeneration) return
  if (!config) { setProvider(null); return }
  try {
    await installProvider(config, syncWorkspaceId, false)
  } catch (error) {
    if (error instanceof Error && error.message === 'REMOTE_WORKSPACE_DELETED') {
      await saveWorkspaceSyncEnabled(localWorkspaceId, false)
      setProvider(null)
      return
    }
    throw error
  }
}

export async function loadSyncConnectionInfo(): Promise<SyncConnectionInfo> {
  const config = await loadGlobalSyncProvider()
  if (!config) return { configured: false, provider: null, location: '' }
  if (config.provider === 'icloud') return { configured: true, provider: 'icloud', location: 'iCloud' }
  const adapter = createSyncProviderAdapter(config)
  return { configured: true, provider: adapter.type, location: adapter.formatLocation(), details: safeS3Details(config) }
}

export async function configureS3Sync(value: unknown): Promise<SyncConnectionInfo> {
  const settings = parseS3Settings(value)
  const localWorkspaceId = currentLocalWorkspaceId()
  const syncWorkspaceId = await currentSyncWorkspaceId()
  const workspaceWasEnabled = Boolean(await loadSyncProvider(localWorkspaceId))
  const config = await saveS3Provider(localWorkspaceId, settings)
  suspendSyncTransport()
  try {
    if (workspaceWasEnabled) {
      resetSyncBaseline(currentDatabase())
      await installProvider(config, syncWorkspaceId, true)
    } else {
      const adapter = createSyncProviderAdapter(config)
      const store = adapter.createObjectStore()
      try { await probeObjectStore(store, adapter.deviceId) } finally { store.destroy() }
      setProvider(null)
    }
  } catch (error) {
    await removeGlobalSyncProvider()
    setProvider(null)
    throw error
  }
  const adapter = createSyncProviderAdapter(config)
  return { configured: true, provider: adapter.type, location: adapter.formatLocation(), details: safeS3Details(config) }
}

function safeS3Details(config: SyncProviderConfig): NonNullable<SyncConnectionInfo['details']> {
  if (config.provider !== 's3') throw new TypeError('S3 configuration expected')
  const suffix = config.accessKeyId.slice(-4)
  return { endpoint: config.endpoint, region: config.region, bucket: config.bucket, prefix: config.prefix,
    pathStyle: config.pathStyle, accessKeyIdHint: suffix ? `••••${suffix}` : '••••',
    hasSessionToken: Boolean(config.sessionToken) }
}

export async function configureICloudSync(): Promise<SyncConnectionInfo> {
  throw new Error('当前版本暂未开放 iCloud 同步，请使用 S3 对象存储。')
}

export async function disconnectSyncConnection(): Promise<SyncConnectionInfo> {
  suspendSyncTransport()
  await removeGlobalSyncProvider()
  setProvider(null)
  return { configured: false, provider: null, location: '' }
}

async function installProvider(config: SyncProviderConfig, workspaceId: string, verifyAccess: boolean): Promise<void> {
  if (config.provider === 'icloud') {
    const helper = new CloudKitHelperClient()
    const entities = new CloudKitSyncTransport(helper, config.deviceId)
    const protocol = new CloudKitWorkspaceTransport(entities, helper, currentDatabase(), config.deviceId,
      workspaceImageDirectory())
    disposeProvider = () => protocol.destroy()
    try {
      if (verifyAccess && await helper.accountStatus() !== 'available') {
        throw new Error('请先在系统设置中登录 iCloud。')
      }
      await protocol.prepare(workspaceId, getDatabaseInfo().workspaceName)
    } catch (error) {
      disposeProvider()
      disposeProvider = null
      throw error
    }
    if (await protocol.hasRemoteData(workspaceId)) markBaselineComplete()
    activeProtocol = protocol
    setProvider('icloud')
    installSyncTransport(protocol)
    return
  }
  const adapter = createSyncProviderAdapter(config)
  const store = adapter.createObjectStore()
  const protocol = new ObjectStoreSyncTransport(store, adapter.deviceId)
  disposeProvider = () => store.destroy()
  try {
    if (verifyAccess) await probeObjectStore(store, adapter.deviceId)
    await protocol.prepare(workspaceId, getDatabaseInfo().workspaceName)
  } catch (error) {
    disposeProvider()
    disposeProvider = null
    throw error
  }
  if (await protocol.hasRemoteData(workspaceId)) markBaselineComplete()
  activeProtocol = protocol
  setProvider(adapter.type)
  installSyncTransport(new AttachmentSyncTransport(
    new LogicalCheckpointTransport(protocol, store, currentDatabase(), adapter.deviceId),
    store, workspaceImageDirectory()))
}

function parseS3Settings(value: unknown): S3SyncSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid S3 sync configuration')
  const row = value as Record<string, unknown>
  for (const key of ['endpoint', 'region', 'bucket', 'prefix', 'accessKeyId', 'secretAccessKey', 'sessionToken']) {
    if (typeof row[key] !== 'string' || String(row[key]).length > 4_000) throw new TypeError('Invalid S3 sync configuration')
  }
  if (typeof row.pathStyle !== 'boolean' || !String(row.region).trim() || !String(row.bucket).trim()
    || !String(row.accessKeyId).trim() || !String(row.secretAccessKey)) throw new TypeError('Invalid S3 sync configuration')
  return { endpoint: String(row.endpoint).trim(), region: String(row.region).trim(), bucket: String(row.bucket).trim(),
    prefix: String(row.prefix).trim(), pathStyle: row.pathStyle, accessKeyId: String(row.accessKeyId).trim(),
    secretAccessKey: String(row.secretAccessKey), sessionToken: String(row.sessionToken) }
}

function markBaselineComplete(): void {
  currentDatabase().prepare(`INSERT INTO metadata(key,value) VALUES ('sync_baseline_complete', ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(new Date().toISOString())
  currentDatabase().prepare("DELETE FROM metadata WHERE key='sync_baseline_cursor'").run()
}

function workspaceImageDirectory(): string { return join(getDatabaseInfo().workspaceDirectory, 'assets', 'images') }

export async function listRemoteSyncWorkspaces(): Promise<RemoteWorkspaceDescriptor[]> {
  let protocol = activeProtocol
  let temporaryStore: ManagedSyncObjectStore | null = null
  let temporaryCloud: CloudKitSyncTransport | null = null
  if (!protocol) {
    const config = await loadGlobalSyncProvider()
    if (!config) return []
    if (config.provider === 'icloud') {
      temporaryCloud = new CloudKitSyncTransport(new CloudKitHelperClient(), config.deviceId)
      protocol = temporaryCloud
    } else {
      const adapter = createSyncProviderAdapter(config)
      temporaryStore = adapter.createObjectStore()
      protocol = new ObjectStoreSyncTransport(temporaryStore, adapter.deviceId)
    }
  }
  try { return await protocol.discoverWorkspaces() }
  finally { temporaryStore?.destroy(); temporaryCloud?.destroy() }
}

export async function importRemoteSyncWorkspace(value: unknown): Promise<string> {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new TypeError('Invalid remote workspace id')
  const remote = (await listRemoteSyncWorkspaces()).find((workspace) => workspace.workspaceId === value)
  if (!remote) throw new Error('Remote workspace is no longer available')
  const existing = getWorkspaceSyncIdentities().find((workspace) => workspace.remoteWorkspaceId === remote.workspaceId)
  if (existing) return existing.workspaceId
  const config = await loadGlobalSyncProvider()
  if (!config) throw new Error('Cloud sync is not configured')
  if (config.provider === 'icloud') {
    const helper = new CloudKitHelperClient()
    let bootstrap: Awaited<ReturnType<typeof downloadLatestCloudKitBootstrap>> = null
    try {
      bootstrap = await downloadLatestCloudKitBootstrap(helper, remote.workspaceId)
      if (bootstrap) {
        const db = inspectExistingYishanKanbanDatabase(bootstrap.databasePath)
        let contents: unknown[] = []
        try {
          contents = (db.prepare("SELECT content FROM cards WHERE content LIKE '%yishankanban-attachment://image/%'")
            .all() as Array<{ content: string }>).map((row) => row.content)
          const hasBlocks = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_block_sync'").get())
          if (hasBlocks) contents.push(...(db.prepare("SELECT block_json FROM note_block_sync WHERE block_json LIKE '%yishankanban-attachment://image/%'")
            .all() as Array<{ block_json: string }>).map((row) => row.block_json))
        } finally { db.close() }
        await downloadCloudKitReferencedImages(helper, remote.workspaceId,
          join(bootstrap.directoryPath, 'assets', 'images'), contents)
      }
      const localWorkspaceId = bootstrap
        ? await installRemoteWorkspaceBootstrap(remote.name, remote.workspaceId,
          bootstrap.directoryPath, bootstrap.through, 'cloudkit')
        : await createRemoteWorkspaceShell(remote.name, remote.workspaceId)
      await saveWorkspaceSyncEnabled(localWorkspaceId, true)
      return localWorkspaceId
    } finally {
      if (bootstrap) await rm(bootstrap.directoryPath, { recursive: true, force: true }).catch(() => undefined)
      helper.destroy()
    }
  }
  const adapter = createSyncProviderAdapter(config)
  const store = adapter.createObjectStore()
  let bootstrap: Awaited<ReturnType<typeof downloadLatestWorkspaceBootstrap>> = null
  let localWorkspaceId: string
  try {
    bootstrap = await downloadLatestWorkspaceBootstrap(store, remote.workspaceId)
    if (bootstrap) {
      const db = inspectExistingYishanKanbanDatabase(bootstrap.databasePath)
      let contents: unknown[] = []
      try {
        contents = (db.prepare("SELECT content FROM cards WHERE content LIKE '%yishankanban-attachment://image/%'")
          .all() as Array<{ content: string }>).map((row) => row.content)
        const hasBlocks = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_block_sync'").get())
        if (hasBlocks) contents.push(...(db.prepare("SELECT block_json FROM note_block_sync WHERE block_json LIKE '%yishankanban-attachment://image/%'")
          .all() as Array<{ block_json: string }>).map((row) => row.block_json))
      } finally { db.close() }
      await downloadReferencedWorkspaceImages(store, remote.workspaceId,
        join(bootstrap.directoryPath, 'assets', 'images'), contents)
      localWorkspaceId = await installRemoteWorkspaceBootstrap(remote.name, remote.workspaceId,
        bootstrap.directoryPath, bootstrap.through)
    } else {
      // A newly created remote workspace may not have published its first
      // checkpoint yet. Its immutable entity packs remain a valid fallback.
      localWorkspaceId = await createRemoteWorkspaceShell(remote.name, remote.workspaceId)
    }
  } finally {
    if (bootstrap) await rm(bootstrap.directoryPath, { recursive: true, force: true }).catch(() => undefined)
    store.destroy()
  }
  await saveWorkspaceSyncEnabled(localWorkspaceId, true)
  return localWorkspaceId
}

export async function deleteRemoteSyncWorkspace(value: unknown): Promise<boolean> {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new TypeError('Invalid remote workspace id')
  const remote = (await listRemoteSyncWorkspaces()).find((workspace) => workspace.workspaceId === value)
  if (!remote) throw new Error('Remote workspace is no longer available')
  const config = await loadGlobalSyncProvider()
  if (!config) throw new Error('Cloud sync is not configured')
  const mappings = getWorkspaceSyncIdentities().filter((workspace) => workspace.remoteWorkspaceId === value)
  const currentIsMapped = mappings.some((workspace) => workspace.workspaceId === getDatabaseInfo().workspaceId)
  if (currentIsMapped) suspendSyncTransport()
  if (config.provider === 'icloud') {
    const protocol = new CloudKitSyncTransport(new CloudKitHelperClient(), config.deviceId)
    try { await protocol.deleteRemoteWorkspace(value, remote.name) }
    catch (error) {
      if (currentIsMapped) await refreshConfiguredSyncTransport().catch(() => undefined)
      throw error
    } finally { protocol.destroy() }
  } else {
    const adapter = createSyncProviderAdapter(config)
    const store = adapter.createObjectStore()
    try { await new ObjectStoreSyncTransport(store, adapter.deviceId).deleteRemoteWorkspace(value, remote.name) }
    catch (error) {
      if (currentIsMapped) await refreshConfiguredSyncTransport().catch(() => undefined)
      throw error
    } finally { store.destroy() }
  }
  for (const mapping of mappings) await saveWorkspaceSyncEnabled(mapping.workspaceId, false)
  if (currentIsMapped) setProvider(null)
  return true
}

export async function loadWorkspaceSyncSettings(): Promise<import('../../shared/types').WorkspaceSyncSetting[]> {
  const enabled = new Set(await listSyncEnabledWorkspaceIds())
  return getWorkspaceSyncIdentities().map((workspace) => ({ ...workspace, enabled: enabled.has(workspace.workspaceId) }))
}

export async function setWorkspaceSyncEnabled(value: unknown, enabledValue: unknown): Promise<boolean> {
  if (typeof value !== 'string' || typeof enabledValue !== 'boolean') throw new TypeError('Invalid workspace sync setting')
  const { workspaces, workspaceId } = getDatabaseInfo()
  if (!workspaces.some((workspace) => workspace.id === value)) throw new Error('Workspace is unavailable')
  if (enabledValue && !await loadGlobalSyncProvider()) throw new Error('Cloud sync is not configured')
  await saveWorkspaceSyncEnabled(value, enabledValue)
  if (value === workspaceId) await refreshConfiguredSyncTransport()
  return true
}

export async function requestSyncNow(): Promise<boolean> {
  if (!runtime) return false
  await runtime.requestNow()
  return true
}

export function loadSyncRuntimeState(): import('../../shared/types').SyncRuntimeState {
  return runtime?.currentState() || 'idle'
}

export function noteSyncForegroundTransition(): void {
  runtime?.noteForegroundTransition()
}

export function noteSyncBackgroundTransition(): void {
  runtime?.noteBackgroundTransition()
}

export function disposeSyncRuntime(): void {
  suspendSyncTransport()
  runtime = null
}
