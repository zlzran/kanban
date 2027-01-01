import { app } from 'electron'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'

let pinned: string | undefined

// Only delete our own binary. Never recursively remove a directory in user data.
function release(directory: string, name: string): void {
  try { unlinkSync(join(directory, name)) } catch { /* missing or still running */ }
  try { rmdirSync(directory) } catch { /* retry after the next launch */ }
}

export function kernelExecutable(): string {
  const name = process.platform === 'win32' ? 'yishankanban-kernel.exe' : 'yishankanban-kernel'
  if (app?.isPackaged) return join(process.resourcesPath, 'native', name)
  const source = join(app?.getAppPath() ?? process.cwd(), 'build', 'native', name)
  if (!app) return source
  pinned ??= pinDevelopmentKernel(source, app.getPath('userData'))
  return pinned
}

export function pinDevelopmentKernel(source: string, userData: string): string {
  const name = basename(source)

  // Each dev process keeps the exact build it negotiated, even across A → B → A.
  const root = join(userData, 'dev-kernels')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = /^(\d+)-[a-zA-Z0-9]{6}$/.exec(entry.name)
    if (!entry.isDirectory() || !match) continue
    try { process.kill(Number(match[1]), 0) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') release(join(root, entry.name), name)
    }
  }
  const directory = mkdtempSync(join(root, String(process.pid) + '-'))
  const path = join(directory, name)
  copyFileSync(source, path)
  chmodSync(path, 0o500)
  process.once('exit', () => release(directory, name))
  return path
}
