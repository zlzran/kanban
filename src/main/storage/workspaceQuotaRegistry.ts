import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { safeStorage } from 'electron'

interface WorkspaceQuotaRegistry {
  version: 1
  workspaceIds: string[]
}

let registryPath = ''
let registeredWorkspaceIds = new Set<string>()

function parseRegistry(value: string): WorkspaceQuotaRegistry | null {
  try {
    const parsed = JSON.parse(value) as Partial<WorkspaceQuotaRegistry>
    if (parsed.version !== 1 || !Array.isArray(parsed.workspaceIds)) return null
    return {
      version: 1,
      workspaceIds: parsed.workspaceIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    }
  } catch {
    return null
  }
}

async function loadRegistry(): Promise<WorkspaceQuotaRegistry | null> {
  try {
    const contents = await readFile(registryPath)
    if (safeStorage.isEncryptionAvailable()) {
      try {
        const encrypted = parseRegistry(safeStorage.decryptString(contents))
        if (encrypted) return encrypted
      } catch { /* allow migration from the plaintext fallback */ }
    }
    return parseRegistry(contents.toString('utf8'))
  } catch {
    return null
  }
}

async function persistRegistry(): Promise<void> {
  const registry: WorkspaceQuotaRegistry = {
    version: 1,
    workspaceIds: [...registeredWorkspaceIds].sort()
  }
  const serialized = JSON.stringify(registry)
  const contents = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(serialized)
    : Buffer.from(serialized, 'utf8')
  const temporaryPath = `${registryPath}.tmp`
  await writeFile(temporaryPath, contents)
  await rename(temporaryPath, registryPath)
}

export async function initializeWorkspaceQuotaRegistry(userData: string, discoveredWorkspaceIds: string[]): Promise<void> {
  registryPath = join(userData, 'workspace-quota.bin')
  const stored = await loadRegistry()
  registeredWorkspaceIds = new Set(stored?.workspaceIds || [])
  let changed = stored === null
  for (const id of discoveredWorkspaceIds) {
    if (!id || registeredWorkspaceIds.has(id)) continue
    registeredWorkspaceIds.add(id)
    changed = true
  }
  if (changed) await persistRegistry()
}

export function countRegisteredWorkspaces(): number {
  return registeredWorkspaceIds.size
}

export function isWorkspaceIdRegistered(id: string): boolean {
  return registeredWorkspaceIds.has(id)
}

export async function registerWorkspaceId(id: string): Promise<void> {
  if (!id || registeredWorkspaceIds.has(id)) return
  registeredWorkspaceIds.add(id)
  try {
    await persistRegistry()
  } catch (error) {
    registeredWorkspaceIds.delete(id)
    throw error
  }
}

export async function unregisterWorkspaceId(id: string): Promise<void> {
  if (!registeredWorkspaceIds.has(id)) return
  registeredWorkspaceIds.delete(id)
  try {
    await persistRegistry()
  } catch (error) {
    registeredWorkspaceIds.add(id)
    throw error
  }
}
