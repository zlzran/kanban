import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sourceDevice } from '../../shared/workspaceOrigin'
import { installationId } from '../sync/providerConfigStore'

const file = (profile: string) => join(profile, 'device-name.txt')

function displayName(input: string): string {
  const name = sourceDevice(input)?.slice(0, 48).replace(/[\ud800-\udbff]$/, '').trim()
  return name || 'Mac'
}

export async function deviceProfile(profile: string) {
  const id = await installationId(profile)
  const deviceCode = createHash('sha256').update(id).digest('hex').slice(0, 8).toUpperCase()
  let name = ''
  try { name = await readFile(file(profile), 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return { deviceCode, deviceName: displayName(name) }
}

export async function saveDeviceName(profile: string, input: unknown): Promise<string> {
  if (typeof input !== 'string') throw new TypeError('Invalid device name')
  const name = displayName(input)
  const temp = file(profile) + '.' + randomUUID()
  await writeFile(temp, name, { mode: 0o600, flag: 'wx' })
  try { await rename(temp, file(profile)) } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
  return name
}

// Freeze the public label at creation. Never publish the underlying installation ID.
export async function creationOrigin(profile: string): Promise<string> {
  const { deviceName, deviceCode } = await deviceProfile(profile)
  return deviceName + ' · ' + deviceCode
}
