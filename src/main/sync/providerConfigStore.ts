import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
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

interface StoredICloudSyncConfig {
  provider: 'icloud'
  deviceId: string
}

export interface S3SyncConfig extends Omit<StoredS3SyncConfig, 'encryptedCredentials'> {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

export type SyncProviderConfig = S3SyncConfig | StoredICloudSyncConfig
type StoredConfig = LegacyLocalFolderSyncConfig | StoredS3SyncConfig | StoredICloudSyncConfig
type StoredConfigs = Record<string, StoredConfig>
let configPath = ''
const GLOBAL_PROVIDER_KEY = '__global_sync__'
const LEGACY_GLOBAL_PROVIDER_KEY = '__global_s3__'

export function initializeSyncProviderStore(userDataPath: string): void {
  configPath = join(userDataPath, 'sync-providers.json')
}

async function readConfigs(): Promise<StoredConfigs> {
  if (!configPath) return {}
  try {
    const parsed = JSON.parse(await readFile(configPath, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, StoredConfig] => isStoredConfig(entry[1])))
  } catch { return {} }
}

async function writeConfigs(value: StoredConfigs): Promise<void> {
  if (!configPath) throw new Error('Sync provider storage is unavailable')
  await mkdir(dirname(configPath), { recursive: true })
  const temporary = `${configPath}.tmp`
  await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, configPath)
}

export async function loadSyncProvider(workspaceId: string): Promise<SyncProviderConfig | null> {
  const stored = (await readConfigs())[workspaceId]
  if (!stored) return null
  if (stored.provider === 'local_folder') return null
  // iCloud is intentionally dormant in the current product. Preserve its
  // stored record so it can be restored by a future migration, but never
  // install it as an active transport.
  if (stored.provider === 'icloud') return null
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

export async function saveS3Provider(workspaceId: string, settings: S3SyncSettings): Promise<S3SyncConfig> {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable')
  const current = await readConfigs()
  const deviceId = current[workspaceId]?.deviceId || current[GLOBAL_PROVIDER_KEY]?.deviceId
    || current[LEGACY_GLOBAL_PROVIDER_KEY]?.deviceId || createDeviceId()
  const credentials = { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey,
    ...(settings.sessionToken ? { sessionToken: settings.sessionToken } : {}) }
  const stored: StoredS3SyncConfig = { provider: 's3', endpoint: settings.endpoint, region: settings.region,
    bucket: settings.bucket, prefix: settings.prefix, pathStyle: settings.pathStyle, deviceId,
    encryptedCredentials: safeStorage.encryptString(JSON.stringify(credentials)).toString('base64') }
  // Updating the device-wide connection updates every enabled workspace while
  // preserving each legacy replica id until the config file moves to v2.
  for (const [id, value] of Object.entries(current)) {
    if (id === GLOBAL_PROVIDER_KEY || id === LEGACY_GLOBAL_PROVIDER_KEY) continue
    if (value.provider !== 's3' && value.provider !== 'icloud') continue
    current[id] = { ...stored, deviceId: value.deviceId }
  }
  current[GLOBAL_PROVIDER_KEY] = stored
  delete current[LEGACY_GLOBAL_PROVIDER_KEY]
  // Connecting object storage configures the device only. Do not implicitly
  // opt the current local workspace into upload; an existing enabled entry is
  // preserved by the loop above, while a new local workspace stays local.
  await writeConfigs(current)
  return { provider: 's3', endpoint: stored.endpoint, region: stored.region, bucket: stored.bucket,
    prefix: stored.prefix, pathStyle: stored.pathStyle, deviceId, ...credentials }
}

export async function saveICloudProvider(): Promise<StoredICloudSyncConfig> {
  const current = await readConfigs()
  const deviceId = current[GLOBAL_PROVIDER_KEY]?.deviceId || current[LEGACY_GLOBAL_PROVIDER_KEY]?.deviceId
    || Object.values(current).find((value) => value.provider !== 'local_folder')?.deviceId || createDeviceId()
  const stored: StoredICloudSyncConfig = { provider: 'icloud', deviceId }
  for (const [id, value] of Object.entries(current)) {
    if (id === GLOBAL_PROVIDER_KEY || id === LEGACY_GLOBAL_PROVIDER_KEY) continue
    if (value.provider !== 's3' && value.provider !== 'icloud') continue
    current[id] = { ...stored, deviceId: value.deviceId }
  }
  current[GLOBAL_PROVIDER_KEY] = stored
  delete current[LEGACY_GLOBAL_PROVIDER_KEY]
  await writeConfigs(current)
  return stored
}

export async function setWorkspaceSyncEnabled(workspaceId: string, enabled: boolean): Promise<void> {
  const current = await readConfigs()
  if (!enabled) {
    if (!current[GLOBAL_PROVIDER_KEY] && current[workspaceId]?.provider === 's3') {
      current[GLOBAL_PROVIDER_KEY] = { ...current[workspaceId] }
    }
    delete current[workspaceId]
    await writeConfigs(current)
    return
  }
  if (current[workspaceId]?.provider === 's3') return
  const source = current[GLOBAL_PROVIDER_KEY]?.provider === 's3' ? current[GLOBAL_PROVIDER_KEY]
    : current[LEGACY_GLOBAL_PROVIDER_KEY]?.provider === 's3' ? current[LEGACY_GLOBAL_PROVIDER_KEY]
    : Object.entries(current).find(([id, value]) => id !== GLOBAL_PROVIDER_KEY && id !== LEGACY_GLOBAL_PROVIDER_KEY
      && value.provider === 's3')?.[1]
  if (!source || source.provider !== 's3') throw new Error('Sync provider is not configured')
  current[workspaceId] = { ...source, deviceId: createDeviceId() }
  await writeConfigs(current)
}

export async function removeSyncProvider(workspaceId: string): Promise<void> {
  const current = await readConfigs()
  delete current[workspaceId]
  await writeConfigs(current)
}

export async function removeGlobalSyncProvider(): Promise<void> {
  const current = await readConfigs()
  for (const [id, config] of Object.entries(current)) {
    if (config.provider === 's3' || config.provider === 'icloud') delete current[id]
  }
  await writeConfigs(current)
}

export async function copySyncProvider(sourceWorkspaceId: string, targetWorkspaceId: string): Promise<void> {
  const current = await readConfigs()
  const source = current[sourceWorkspaceId]
  if (!source || source.provider !== 's3') throw new Error('Sync provider is not configured')
  current[targetWorkspaceId] = { ...source }
  await writeConfigs(current)
}

function createDeviceId(): string { return crypto.randomUUID().replaceAll('-', '') }
function isStoredConfig(value: unknown): value is StoredConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (row.provider === 'local_folder') return typeof row.path === 'string' && typeof row.deviceId === 'string'
    && (row.securityScopedBookmark === undefined || typeof row.securityScopedBookmark === 'string')
  if (row.provider === 'icloud') return typeof row.deviceId === 'string'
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
