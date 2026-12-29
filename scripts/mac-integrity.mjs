import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getRawHeader } from '@electron/asar'
import { FuseV1Options, getCurrentFuseWire } from '@electron/fuses'

export const requiredFuses = {
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  enableEmbeddedAsarIntegrityValidation: true,
  onlyLoadAppFromAsar: true
}

export async function verifyMacIntegrity(app) {
  const contents = join(app, 'Contents')
  const output = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim()
  const integrity = JSON.parse(output('plutil', ['-extract', 'ElectronAsarIntegrity', 'json', '-o', '-', join(contents, 'Info.plist')]))
  const entry = integrity['Resources/app.asar']
  const { headerString } = getRawHeader(join(contents, 'Resources/app.asar'))
  if (entry?.algorithm !== 'SHA256' || entry.hash !== createHash('sha256').update(headerString).digest('hex')) {
    throw new Error('app.asar 完整性记录不匹配')
  }
  const framework = join(contents, 'Frameworks/Electron Framework.framework/Electron Framework')
  const arches = output('lipo', ['-archs', framework]).split(/\s+/)
  const temp = mkdtempSync(join(tmpdir(), 'yishan-fuses-'))
  try {
    for (const arch of arches) {
      const binary = arches.length === 1 ? app : join(temp, arch)
      if (arches.length > 1) output('lipo', [framework, '-thin', arch, '-output', binary])
      const wire = await getCurrentFuseWire(binary)
      for (const [key, enabled] of Object.entries(requiredFuses)) {
        const option = FuseV1Options[key[0].toUpperCase() + key.slice(1)]
        if (wire[option] !== (enabled ? 0x31 : 0x30)) throw new Error(`${arch} Electron 安全开关不符合要求：${key}`)
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
