import { mainLocalize } from '../system/localize'
import { sameBinding, type CloudBinding } from '../../application/sync/cloudAccess'
import { withSyncRecovery } from './sessionRecovery'
import { SyncSignal } from './syncSignal'
import { onlyCloudDefault } from '../../shared/workspaceOrigin'
import { exchangeV2Objects } from './objectStore'
import type { SyncTransport } from '../../application/ports/SyncTransport'
import type { SyncEntityChange } from '../../application/sync/types'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { currentDatabase } from '../storage/connection'
import { BackgroundSync } from './backgroundSync'
import { ObjectStoreSyncTransport, type RemoteWorkspaceDescriptor } from './objectStoreSyncTransport'
import { initializeSyncProviderStore, listSyncEnabledWorkspaceIds, loadGlobalSyncProvider, loadSyncProvider,
  removeGlobalSyncProvider, prepareS3Provider, setWorkspaceSyncEnabled as saveWorkspaceSyncEnabled } from './providerConfigStore'
import type { S3SyncSettings, SyncConnectionInfo } from '../../shared/types'
import { createSyncProviderAdapter, openCloudStore, type SyncProviderAdapter, type ManagedSyncObjectStore } from './providerAdapter'
import { resetSyncBaseline } from '../storage/syncBaseline'
import { getDatabaseInfo, getWorkspaceSyncIdentities } from '../storage/databaseManager'
import { createRemoteWorkspaceShell, installRemoteWorkspaceBootstrap } from '../storage/databaseManager'
import { AttachmentSyncTransport, downloadReferencedWorkspaceImages } from './attachmentSyncTransport'
import { probeObjectStore } from './objectStoreProbe'
import { bootstrapRoot, publishV2Bootstrap, downloadLatestWorkspaceBootstrap, LogicalCheckpointTransport } from './logicalCheckpointTransport'
import type { KernelWriteRuntime } from '../kernel/kernelWriteRuntime'

let runtime: BackgroundSync | null = null
let configurationGeneration = 0
let canSync = () => false
function requireSyncAccess(): void {
  if (!canSync()) throw new Error(mainLocalize('云同步需要专业版。', 'Cloud sync requires Pro.'))
}
let disposeProvider: (() => void) | null = null
type WorkspaceSyncProtocol = SyncTransport & {
  prepare(workspaceId: string, workspaceName?: string): Promise<void>
  discoverWorkspaces(): Promise<RemoteWorkspaceDescriptor[]>
  hasRemoteData(workspaceId: string): Promise<boolean>
  deleteRemoteWorkspace(workspaceId: string, name?: string): Promise<void>
}
let syncKernel: Pick<KernelWriteRuntime, 'loadSyncStatus' | 'createSyncStore' | 'v2Session' | 'validateSyncImage' | 'checkpointPage' | 'exportBootstrap' | 'restoreBootstrap' | 'recoverBootstrapImages'>
let activeProtocol: WorkspaceSyncProtocol | null = null

export function initializeSyncRuntime(notify: (changes: SyncEntityChange[]) => void,
  notifyState: (state: import('../../shared/types').SyncRuntimeState) => void, userDataPath: string,
  kernelWriter: typeof syncKernel, hasPro: () => boolean): void {
  canSync = hasPro
  syncKernel = kernelWriter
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
    createStore: () => kernelWriter.createSyncStore()
  })
}

/** A future cloud-account/provider module installs its transport here. */
export function installSyncTransport(transport: SyncTransport, signal?: SyncSignal): void {
  if (!runtime) throw new Error('Sync runtime has not been initialized')
  requireSyncAccess()
  runtime.install(transport, signal)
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
  // Resolve the active registration again after the workspace barrier exits.
  const identity = currentDatabase().prepare("SELECT value AS workspaceId FROM metadata WHERE key='workspace_sync_id'").get() as { workspaceId: string } | undefined
  if (!identity?.workspaceId) throw new Error('Workspace sync identity is unavailable')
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
  if (!canSync()) { suspendSyncTransport(); return }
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
    await installProvider(createSyncProviderAdapter(config), syncWorkspaceId)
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
  const adapter = createSyncProviderAdapter(config)
  return adapter.describe()
}

export async function configureS3Sync(value: unknown): Promise<SyncConnectionInfo> {
  requireSyncAccess()
  const epoch = configurationGeneration
  const settings = parseS3Settings(value)
  const localWorkspaceId = currentLocalWorkspaceId()
  const syncWorkspaceId = await currentSyncWorkspaceId()
  const firstConnection = !await loadGlobalSyncProvider()
  const workspaceWasEnabled = Boolean(await loadSyncProvider(localWorkspaceId))
  const staged = await prepareS3Provider(localWorkspaceId, settings)
  const config = staged.config
  const candidate = createSyncProviderAdapter(config)
  const probe = candidate.createObjectStore()
  try { await probeObjectStore(probe, candidate.deviceId) } finally { probe.destroy() }
  if (epoch !== configurationGeneration || currentLocalWorkspaceId() !== localWorkspaceId) throw new Error('SYNC_WORKSPACE_CHANGED')
  suspendSyncTransport()
  try {
    if (workspaceWasEnabled) {
      await installProvider(candidate, syncWorkspaceId, staged.commit)
    } else {
      await staged.commit()
      setProvider(null)
    }
  } catch (error) {
    await refreshConfiguredSyncTransport()
    throw error
  }
  let suggestedDefault: RemoteWorkspaceDescriptor | undefined
  if (firstConnection && !workspaceWasEnabled && emptyLocalDefault(localWorkspaceId)) {
    const rows = await listRemoteSyncWorkspaces().catch(() => [])
    const candidate = onlyCloudDefault(rows, syncWorkspaceId)
    if (candidate) {
      const store = createSyncProviderAdapter(config).createObjectStore()
      try {
        const id = candidate.workspaceId
        const root = await bootstrapRoot(store, id)
        if (await store.get(root + '/bootstrap/latest.json')
          && emptyLocalDefault(localWorkspaceId)) suggestedDefault = candidate
      } catch { /* Discovery is optional. Never auto-select after a failed probe. */ }
      finally { store.destroy() }
    }
  }
  return { ...candidate.describe(), suggestedDefault }
}

function emptyLocalDefault(id: string): boolean {
  const info = getDatabaseInfo()
  const space = info.workspaces[0]
  if (info.workspaceId !== id || info.workspaces.length !== 1 || !space?.nameAutoGenerated || space.name !== '默认空间') return false
  try {
    const db = currentDatabase()
    const tables = ['projects','workspace_items','tags','habits','habit_checkins','focus_records','note_documents',
      'sync_inbox','sync_outbox','sync_conflicts','note_versions']
    return !tables.some(table => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())
      && !db.prepare("SELECT 1 FROM boards WHERE id!='__yishankanban_inbox__' LIMIT 1").get()
      && !db.prepare("SELECT 1 FROM metadata WHERE key IN ('sync_protocol','sync_pull_cursor','sync_baseline_complete')").get()
  } catch { return false }
}

export async function disconnectSyncConnection(): Promise<SyncConnectionInfo> {
  suspendSyncTransport()
  await removeGlobalSyncProvider()
  setProvider(null)
  return { configured: false, provider: null, location: '' }
}

async function installProvider(adapter: SyncProviderAdapter, workspaceId: string, commit?: () => Promise<void>): Promise<void> {
  requireSyncAccess()
  const epoch = configurationGeneration
  const store = openCloudStore(adapter, () => epoch === configurationGeneration)
  const signal = new SyncSignal(store, workspaceId, async () => {
    const status = await syncKernel.loadSyncStatus()
    return status.pendingUploadCount > 0 || status.downloadedPendingCount > 0
  })
  const protocol = new ObjectStoreSyncTransport(store, adapter.deviceId, () => signal.publish())
  let unsubscribe: (() => void) | undefined
  const owner = () => {
    try { unsubscribe?.() } catch { /* A detached listener cannot wake this session. */ }
    store.destroy()
  }
  disposeProvider = owner
  const registrationId = currentLocalWorkspaceId()
  async function activate(generation: string | null): Promise<void> {
    const binding: CloudBinding = { registrationId, workspaceId, destination: adapter.destination, generation, epoch }
    function check() {
      if (owner !== disposeProvider) throw new Error('SYNC_WORKSPACE_CHANGED')
      const row = currentDatabase().prepare(`
        SELECT w.value AS workspaceId, CASE WHEN p.value IN ('2','2.1') THEN g.value END AS generation
        FROM metadata w LEFT JOIN metadata p ON p.key='sync_protocol'
        LEFT JOIN metadata g ON g.key='sync_v2_generation' WHERE w.key='workspace_sync_id'
      `).get()
      if (!row || !sameBinding(binding, { registrationId: currentLocalWorkspaceId(), destination: adapter.destination,
        workspaceId: String(row.workspaceId), generation: row.generation ? String(row.generation) : null,
        epoch: configurationGeneration })) throw new Error('SYNC_WORKSPACE_CHANGED')
    }
    check()
    if (commit) {
      await commit()
      check()
      resetSyncBaseline(currentDatabase())
    }
    // Push only wakes the scheduler. Cursors still advance through normal sync.
    try {
      unsubscribe = adapter.subscribe?.(workspaceId, () => {
        if (owner === disposeProvider && epoch === configurationGeneration) runtime?.wake('remoteNotification')
      })
    } catch { /* Notifications are optional. Keep the polling fallback. */ }
  }
  try {
    const info = getDatabaseInfo()
    const space = info.workspaces.find(item => item.current)
    const auto = space?.nameAutoGenerated === true && space.name === '默认空间'
    const initialGeneration = currentDatabase().prepare("SELECT value FROM metadata WHERE key='sync_v2_generation' AND EXISTS(SELECT 1 FROM metadata WHERE key='sync_protocol' AND value IN ('2','2.1'))").get()?.value
    if (typeof initialGeneration === 'string' && initialGeneration) {
      let session = syncKernel.v2Session()
      const images = new AttachmentSyncTransport(protocol, store, workspaceImageDirectory(), syncKernel.validateSyncImage.bind(syncKernel))
      if (!runtime) throw new Error('SYNC_RUNTIME_UNAVAILABLE')
      let listed = false
      let nextSeedAttempt = 0
      await activate(initialGeneration)
      activeProtocol = null
      setProvider(adapter.type)
      runtime.install(async () => {
        const bytes = await store.get(`yishankanban-sync/protocols/${workspaceId}.json`)
        // The kernel may have committed a local migration after provider setup.
        // Only follow the generation in this workspace's committed metadata.
        if (owner !== disposeProvider) throw new Error('SYNC_WORKSPACE_CHANGED')
        const generation = currentDatabase().prepare(`
          SELECT g.value FROM metadata g JOIN metadata p ON p.key='sync_protocol'
          JOIN metadata w ON w.key='workspace_sync_id' AND w.value=?
          WHERE g.key='sync_v2_generation' AND p.value IN ('2','2.1')
        `).get(workspaceId)?.value
        if (typeof generation !== 'string' || !generation) throw new Error('SYNC_WORKSPACE_CHANGED')
        const marker = bytes && JSON.parse(new TextDecoder().decode(bytes))
        if (marker?.version !== (generation.startsWith('slots2-') ? 3 : 2) || marker.workspaceId !== workspaceId || marker.generation !== generation) throw new Error('SYNC_PROTOCOL_UPGRADE_REQUIRED')
        if (!listed) {
          await protocol.publishCatalog(workspaceId, info.workspaceName, space?.originDevice, auto)
          listed = true
        }
        const turn = JSON.parse(await withSyncRecovery(
          () => exchangeV2Objects(store, session, generation, '', workspaceId,
            (data, upload) => images.transferSegment(workspaceId, data, upload), () => signal.publish()),
          async () => {
            if (owner !== disposeProvider || !(await listSyncEnabledWorkspaceIds()).includes(info.workspaceId)) return false
            const current = getDatabaseInfo()
            if (owner !== disposeProvider || current.workspaceId !== info.workspaceId || current.path !== info.path) return false
            const same = currentDatabase().prepare(`
              SELECT 1 FROM metadata w JOIN metadata g ON g.key='sync_v2_generation'
              JOIN metadata p ON p.key='sync_protocol' AND p.value IN ('2','2.1')
              WHERE w.key='workspace_sync_id' AND w.value=? AND g.value=?
            `).get(workspaceId, generation)
            if (!same) return false
            session = syncKernel.v2Session()
            return true
          }
        ))
        if (turn.blocked) throw new Error('SYNC_V2_REVIEW')
        if (!turn.more && Date.now() >= nextSeedAttempt && owner === disposeProvider) {
          nextSeedAttempt = Infinity
          void publishV2Bootstrap(store, workspaceId, generation, async path => {
            await syncKernel.exportBootstrap(workspaceId, path)
            await syncKernel.recoverBootstrapImages(path, workspaceId, async sources => {
              for (const source of sources) {
                if (owner !== disposeProvider) throw new Error('SYNC_WORKSPACE_CHANGED')
                await images.upload(workspaceId, source.slice(source.lastIndexOf('/') + 1))
              }
            })
          }).catch(() => {
            nextSeedAttempt = Date.now() + 60000
            console.warn('V2 workspace initialization will retry after synchronization')
          })
        }
        return { changes: turn.changes as SyncEntityChange[], hasMore: !!turn.more }
      }, signal)
      return
    }
    await protocol.prepare(workspaceId, info.workspaceName, space?.originDevice, auto)
    const populated = await protocol.hasRemoteData(workspaceId)
    await activate(null)
    if (populated) markBaselineComplete()
  } catch (error) {
    if (disposeProvider === owner) { owner(); disposeProvider = null }
    throw error
  }
  activeProtocol = protocol
  setProvider(adapter.type)
  installSyncTransport(new AttachmentSyncTransport(
    new LogicalCheckpointTransport(protocol, store, currentDatabase(), adapter.deviceId, syncKernel),
    store, workspaceImageDirectory(), syncKernel.validateSyncImage.bind(syncKernel)), signal)
}

function parseS3Settings(value: unknown): S3SyncSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid S3 sync configuration')
  const row = value as Record<string, unknown>
  for (const key of ['endpoint', 'region', 'bucket', 'prefix', 'accessKeyId', 'secretAccessKey', 'sessionToken']) {
    if (typeof row[key] !== 'string' || String(row[key]).length > 4_000) throw new TypeError('Invalid S3 sync configuration')
  }
  if (typeof row.pathStyle !== 'boolean' || !String(row.region).trim() || !String(row.bucket).trim()
    || !String(row.accessKeyId).trim() || !String(row.secretAccessKey).trim()) throw new TypeError('Invalid S3 sync configuration')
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
  requireSyncAccess()
  let protocol = activeProtocol
  let temporaryStore: ManagedSyncObjectStore | null = null
  if (!protocol) {
    const config = await loadGlobalSyncProvider()
    if (!config) return []
    const adapter = createSyncProviderAdapter(config)
    temporaryStore = adapter.createObjectStore()
    protocol = new ObjectStoreSyncTransport(temporaryStore, adapter.deviceId)
  }
  try { return await protocol.discoverWorkspaces() }
  finally { temporaryStore?.destroy() }
}

export async function importRemoteSyncWorkspace(value: unknown): Promise<string> {
  requireSyncAccess()
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new TypeError('Invalid remote workspace id')
  const remote = (await listRemoteSyncWorkspaces()).find((workspace) => workspace.workspaceId === value)
  if (!remote) throw new Error('Remote workspace is no longer available')
  const existing = getWorkspaceSyncIdentities().find((workspace) => workspace.remoteWorkspaceId === remote.workspaceId)
  if (existing) return existing.workspaceId
  const config = await loadGlobalSyncProvider()
  if (!config) throw new Error('Cloud sync is not configured')
  const adapter = createSyncProviderAdapter(config)
  const store = adapter.createObjectStore()
  let bootstrap: Awaited<ReturnType<typeof downloadLatestWorkspaceBootstrap>> = null
  let localWorkspaceId: string
  try {
    bootstrap = await downloadLatestWorkspaceBootstrap(store, remote.workspaceId)
    if (bootstrap) {
      const imageDirectory = join(bootstrap.directoryPath, 'assets', 'images')
      await syncKernel.recoverBootstrapImages(bootstrap.databasePath, remote.workspaceId,
        (sources, verify) => downloadReferencedWorkspaceImages(store, remote.workspaceId, imageDirectory, sources, verify))
      localWorkspaceId = await installRemoteWorkspaceBootstrap(remote.name, remote.workspaceId,
        bootstrap.directoryPath, bootstrap.through, syncKernel.restoreBootstrap.bind(syncKernel), remote.originDevice, remote.defaultWorkspace)
    } else {
      // A newly created remote workspace may not have published its first
      // checkpoint yet. Its immutable entity packs remain a valid fallback.
      localWorkspaceId = await createRemoteWorkspaceShell(remote.name, remote.workspaceId, remote.originDevice, remote.defaultWorkspace)
    }
  } finally {
    if (bootstrap) await rm(bootstrap.directoryPath, { recursive: true, force: true }).catch(() => undefined)
    store.destroy()
  }
  await saveWorkspaceSyncEnabled(localWorkspaceId, true)
  return localWorkspaceId
}

export async function deleteRemoteSyncWorkspace(value: unknown): Promise<boolean> {
  requireSyncAccess()
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new TypeError('Invalid remote workspace id')
  const remote = (await listRemoteSyncWorkspaces()).find((workspace) => workspace.workspaceId === value)
  if (!remote) throw new Error('Remote workspace is no longer available')
  const config = await loadGlobalSyncProvider()
  if (!config) throw new Error('Cloud sync is not configured')
  const mappings = getWorkspaceSyncIdentities().filter((workspace) => workspace.remoteWorkspaceId === value)
  const currentIsMapped = mappings.some((workspace) => workspace.workspaceId === getDatabaseInfo().workspaceId)
  if (currentIsMapped) suspendSyncTransport()
  const adapter = createSyncProviderAdapter(config)
  const store = adapter.createObjectStore()
  try { await new ObjectStoreSyncTransport(store, adapter.deviceId).deleteRemoteWorkspace(value, remote.name) }
  catch (error) {
    if (currentIsMapped) await refreshConfiguredSyncTransport().catch(() => undefined)
    throw error
  } finally { store.destroy() }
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
  if (enabledValue) requireSyncAccess()
  if (enabledValue && !await loadGlobalSyncProvider()) throw new Error('Cloud sync is not configured')
  await saveWorkspaceSyncEnabled(value, enabledValue)
  if (value === workspaceId) await refreshConfiguredSyncTransport()
  return true
}

export async function requestSyncNow(): Promise<boolean> {
  requireSyncAccess()
  if (!runtime) return false
  await runtime.requestNow()
  return true
}

export function loadSyncRuntimeState(): import('../../shared/types').SyncRuntimeState {
  return runtime?.currentState() || 'idle'
}

export function noteSyncSystemResume(): void {
  runtime?.wake('networkRestored')
}

export function noteSyncForegroundTransition(): void {
  runtime?.wake('foreground')
}

export function noteSyncBackgroundTransition(): void {
  runtime?.noteBackgroundTransition()
}

export function disposeSyncRuntime(): void {
  suspendSyncTransport()
  runtime = null
}

export function noteSyncActivity(): void { runtime?.noteActivity() }
