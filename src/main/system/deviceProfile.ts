import { hostname } from 'node:os'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sourceDevice } from '../../shared/workspaceOrigin'
import { installationId } from '../sync/providerConfigStore'

const readComputerName = promisify(execFile)

function displayName(input: string): string {
  const name = sourceDevice(input)?.slice(0, 48).replace(/[\ud800-\udbff]$/, '').trim()
  return name || (process.platform === 'win32' ? 'Windows' : 'Mac')
}

export async function deviceProfile(profile: string) {
  const id = await installationId(profile)
  const deviceCode = createHash('sha256').update(id).digest('hex').slice(0, 8).toUpperCase()
  const name = process.platform === 'darwin'
    ? await readComputerName('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 1500 })
      .then(result => result.stdout, () => '')
    : process.platform === 'win32' ? hostname() : ''
  return { deviceCode, deviceName: displayName(name) }
}

// Freeze the public label at creation. Never publish the underlying installation ID.
export async function creationOrigin(profile: string): Promise<string> {
  const { deviceName, deviceCode } = await deviceProfile(profile)
  return deviceName + ' · ' + deviceCode
}
