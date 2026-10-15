import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') process.exit(0)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'native', 'reminder-notifications')
const outputRoot = join(root, 'build', 'native')
const temporaryRoot = join(outputRoot, '.reminder-notifications-build')
const nodeInclude = [join(dirname(dirname(process.execPath)), 'include', 'node'), '/opt/homebrew/include/node', '/usr/local/include/node']
  .find((candidate) => existsSync(join(candidate, 'node_api.h')))
if (!nodeInclude) throw new Error('Could not find node_api.h; install Node.js development headers')
await rm(temporaryRoot, { recursive: true, force: true })
await mkdir(temporaryRoot, { recursive: true })
await mkdir(outputRoot, { recursive: true })
const outputs = []
for (const arch of ['arm64', 'x86_64']) {
  const archRoot = join(temporaryRoot, arch)
  await mkdir(archRoot, { recursive: true })
  const swiftObject = join(archRoot, 'ReminderBridge.o')
  const addonObject = join(archRoot, 'addon.o')
  const output = join(archRoot, 'reminder-notifications.node')
  const env = { ...process.env, CLANG_MODULE_CACHE_PATH: join(temporaryRoot, 'module-cache'), SWIFT_MODULECACHE_PATH: join(temporaryRoot, 'module-cache') }
  execFileSync('xcrun', ['swiftc', '-target', `${arch}-apple-macos13.0`, '-O', '-parse-as-library', '-emit-object', join(source, 'ReminderBridge.swift'), '-o', swiftObject], { stdio: 'inherit', env })
  execFileSync('xcrun', ['clang++', '-target', `${arch}-apple-macos13.0`, '-std=c++20', '-fPIC', '-DNAPI_VERSION=8', `-I${nodeInclude}`, '-c', join(source, 'addon.cc'), '-o', addonObject], { stdio: 'inherit', env })
  execFileSync('xcrun', ['swiftc', '-target', `${arch}-apple-macos13.0`, '-emit-library', swiftObject, addonObject, '-framework', 'Foundation', '-framework', 'UserNotifications', '-Xlinker', '-undefined', '-Xlinker', 'dynamic_lookup', '-o', output], { stdio: 'inherit', env })
  outputs.push(output)
}
const universal = join(outputRoot, 'reminder-notifications.node')
execFileSync('xcrun', ['lipo', '-create', ...outputs, '-output', universal], { stdio: 'inherit' })
await rm(temporaryRoot, { recursive: true, force: true })
console.log(`Built universal reminder notification module: ${universal}`)
