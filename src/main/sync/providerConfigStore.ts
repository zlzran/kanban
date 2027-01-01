import { stableSyncIdentity } from './installationIdentity'
import { randomUUID } from 'node:crypto'
import { renameSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { safeStorage } from 'electron'
import type { S3SyncSettings } from '../../shared/types'

interface LegacyLocalFolderSyncConfig {
  provider: 'local_folder'
  path: string
  deviceId: string
  securityScopedBookmark?: string
}

interface StoredS3SyncConfig {
  provider: 's3'
  endpoint: string
  region: string
  bucket: string
  prefix: string
  pathStyle: boolean
  deviceId: string
  encryptedCredentials: string
}

export interface S3SyncConfig extends Omit<StoredS3SyncConfig, 'encryptedCredentials'> {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

export type SyncProviderConfig = S3SyncConfig
type StoredConfig = LegacyLocalFolderSyncConfig | StoredS3SyncConfig
type StoredConfigs = Record<string, StoredConfig>
let configPath = ''
const GLOBAL_PROVIDER_KEY = '__global_sync__'
const LEGACY_GLOBAL_PROVIDER_KEY = '__global_s3__'

export function initializeSyncProviderStore(userDataPath: string): void {
  configPath = join(userDataPath, 'sync-providers.json')
}

async function readConfigs(path = configPath): Promise<StoredConfigs> {
  if (!path) return {}
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, StoredConfig] => isStoredConfig(entry[1])))
  } catch { return {} }
}

export async function installationId(profile: string, current?: StoredConfigs): Promise<string> {
  const configs = current ?? await readConfigs(join(profile, 'sync-providers.json'))
  const global = configs[GLOBAL_PROVIDER_KEY] ?? configs[LEGACY_GLOBAL_PROVIDER_KEY] ?? Object.values(configs).find(item => item.provider === 's3')
  return stableSyncIdentity(profile, undefined, global?.provider === 's3' ? global.deviceId : undefined)
}

async function rememberStreams(current: StoredConfigs): Promise<void> {
  const profile = dirname(configPath)
  await installationId(profile, current)
  for (const [id, config] of Object.entries(current)) {
    if (id !== GLOBAL_PROVIDER_KEY && id !== LEGACY_GLOBAL_PROVIDER_KEY && config.provider === 's3') {
      await stableSyncIdentity(profile, id, config.deviceId)
    }
  }
}

async function writeConfigs(value: StoredConfigs, assertCurrent?: () => void): Promise<void> {
  const target = configPath
  if (!target) throw new Error('Sync provider storage is unavailable')
  await mkdir(dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    // Keep the final epoch check and publication in one event-loop turn.
    assertCurrent?.()
    if (target !== configPath) throw new Error('SYNC_WORKSPACE_CHANGED')
    renameSync(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

export async function loadSyncProvider(workspaceId: string): Promise<SyncProviderConfig | null> {
  const stored = (await readConfigs())[workspaceId]
  if (!stored) return null
  if (stored.provider === 'local_folder') return null
  try {
    if (!safeStorage.isEncryptionAvailable()) return null
    const credentials = JSON.parse(safeStorage.decryptString(Buffer.from(stored.encryptedCredentials, 'base64'))) as unknown
    if (!isCredentials(credentials)) return null
    return { provider: 's3', endpoint: stored.endpoint, region: stored.region, bucket: stored.bucket,
      prefix: stored.prefix, pathStyle: stored.pathStyle, deviceId: stored.deviceId,
      accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey,
      ...(credentials.sessionToken ? { sessionToken: credentials.sessionToken } : {}) }
  } catch { return null }
}

/** The S3 account is device-wide. Legacy files stored one encrypted copy per
 * workspace, so use any surviving S3 entry as the global connection while the
 * compatibility migration remains readable. */
export async function loadGlobalSyncProvider(): Promise<SyncProviderConfig | null> {
  const configs = await readConfigs()
  const workspaceId = configs[GLOBAL_PROVIDER_KEY]?.provider === 's3'
    ? GLOBAL_PROVIDER_KEY
    : configs[LEGACY_GLOBAL_PROVIDER_KEY]?.provider === 's3' ? LEGACY_GLOBAL_PROVIDER_KEY
    : Object.keys(configs).find((id) => id !== GLOBAL_PROVIDER_KEY && id !== LEGACY_GLOBAL_PROVIDER_KEY
      && configs[id]?.provider === 's3')
  return workspaceId ? loadSyncProvider(workspaceId) : null
}

export async function listSyncEnabledWorkspaceIds(): Promise<string[]> {
  const configs = await readConfigs()
  return Object.entries(configs).flatMap(([id, config]) => id !== GLOBAL_PROVIDER_KEY && id !== LEGACY_GLOBAL_PROVIDER_KEY
    && config.provider === 's3' ? [id] : [])
}

export async function prepareS3Provider(workspaceId: string, settings: S3SyncSettings) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable')
  const current = await readConfigs()
  const original = JSON.stringify(current)
  await rememberStreams(current)
  const deviceId = await stableSyncIdentity(dirname(configPath))
  const credentials = { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey,
    ...(settings.sessionToken ? { sessionToken: settings.sessionToken } : {}) }
  const stored: StoredS3SyncConfig = { provider: 's3', endpoint: settings.endpoint, region: settings.region,
    bucket: settings.bucket, prefix: settings.prefix, pathStyle: settings.pathStyle, deviceId,
    encryptedCredentials: safeStorage.encryptString(JSON.stringify(credentials)).toString('base64') }
  // Updating the device-wide connection updates every enabled workspace while
  // preserving each legacy replica id until the config file moves to v2.
  for (const [id, value] of Object.entries(current)) {
    if (id === GLOBAL_PROVIDER_KEY || id === LEGACY_GLOBAL_PROVIDER_KEY) continue
    if (value.provider !== 's3') continue
    current[id] = { ...stored, deviceId: value.deviceId }
  }
  current[GLOBAL_PROVIDER_KEY] = stored
  delete current[LEGACY_GLOBAL_PROVIDER_KEY]
  // Connecting object storage configures the device only. Do not implicitly
  // opt the current local workspace into upload; an existing enabled entry is
  // preserved by the loop above, while a new local workspace stays local.
  const config: S3SyncConfig = { provider: 's3', endpoint: stored.endpoint, region: stored.region, bucket: stored.bucket,
    prefix: stored.prefix, pathStyle: stored.pathStyle,
    deviceId: current[workspaceId]?.provider === 's3' ? current[workspaceId].deviceId : deviceId, ...credentials }
  return { config, async commit() {
    if (JSON.stringify(await readConfigs()) !== original) throw new Error('SYNC_WORKSPACE_CHANGED')
    await writeConfigs(current)
  } }
}

export async function setWorkspaceSyncEnabled(workspaceId: string, enabled: boolean, assertCurrent?: () => void): Promise<void> {
  const current = await readConfigs()
  await rememberStreams(current)
  if (!enabled) {
    if (!current[GLOBAL_PROVIDER_KEY] && current[workspaceId]?.provider === 's3') {
      current[GLOBAL_PROVIDER_KEY] = { ...current[workspaceId] }
    }
    delete current[workspaceId]
    await writeConfigs(current, assertCurrent)
    return
  }
  if (current[workspaceId]?.provider === 's3') return
  const source = current[GLOBAL_PROVIDER_KEY]?.provider === 's3' ? current[GLOBAL_PROVIDER_KEY]
    : current[LEGACY_GLOBAL_PROVIDER_KEY]?.provider === 's3' ? current[LEGACY_GLOBAL_PROVIDER_KEY]
    : Object.entries(current).find(([id, value]) => id !== GLOBAL_PROVIDER_KEY && id !== LEGACY_GLOBAL_PROVIDER_KEY
      && value.provider === 's3')?.[1]
  if (!source || source.provider !== 's3') throw new Error('Sync provider is not configured')
  current[workspaceId] = { ...source, deviceId: await stableSyncIdentity(dirname(configPath), workspaceId) }
  await writeConfigs(current, assertCurrent)
}

export async function removeSyncProvider(workspaceId: string): Promise<void> {
  const current = await readConfigs()
  await rememberStreams(current)
  delete current[workspaceId]
  await writeConfigs(current)
}

export async function removeGlobalSyncProvider(): Promise<void> {
  const current = await readConfigs()
  await rememberStreams(current)
  for (const [id, config] of Object.entries(current)) {
    if (config.provider === 's3') delete current[id]
  }
  await writeConfigs(current)
}

export async function copySyncProvider(sourceWorkspaceId: string, targetWorkspaceId: string): Promise<void> {
  const current = await readConfigs()
  const source = current[sourceWorkspaceId]
  if (!source || source.provider !== 's3') throw new Error('Sync provider is not configured')
  await rememberStreams(current)
  current[targetWorkspaceId] = { ...source, deviceId: await stableSyncIdentity(dirname(configPath), targetWorkspaceId) }
  await writeConfigs(current)
}


function isStoredConfig(value: unknown): value is StoredConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (row.provider === 'local_folder') return typeof row.path === 'string' && typeof row.deviceId === 'string'
    && (row.securityScopedBookmark === undefined || typeof row.securityScopedBookmark === 'string')
  return row.provider === 's3' && typeof row.endpoint === 'string' && typeof row.region === 'string'
    && typeof row.bucket === 'string' && typeof row.prefix === 'string' && typeof row.pathStyle === 'boolean'
    && typeof row.deviceId === 'string' && typeof row.encryptedCredentials === 'string'
}
function isCredentials(value: unknown): value is { accessKeyId: string; secretAccessKey: string; sessionToken?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.accessKeyId === 'string' && typeof row.secretAccessKey === 'string'
    && (row.sessionToken === undefined || typeof row.sessionToken === 'string')
}
