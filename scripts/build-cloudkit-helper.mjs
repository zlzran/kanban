import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') process.exit(0)

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = join(projectRoot, 'native', 'cloudkit-sync')
const sharedSource = join(projectRoot, 'native', 'apple', 'YishanKanbanCloudSync', 'YishanKanbanCloudKitStore.swift')
const outputRoot = join(projectRoot, 'build', 'native')
const temporaryRoot = join(outputRoot, '.cloudkit-build')
const nodeIncludeCandidates = [
  join(dirname(dirname(process.execPath)), 'include', 'node'),
  '/opt/homebrew/include/node',
  '/usr/local/include/node'
]
const nodeInclude = nodeIncludeCandidates.find((candidate) => existsSync(join(candidate, 'node_api.h')))
if (!nodeInclude) throw new Error('Could not find node_api.h; install Node.js development headers')

await rm(temporaryRoot, { recursive: true, force: true })
await mkdir(temporaryRoot, { recursive: true })
await mkdir(outputRoot, { recursive: true })
const buildEnvironment = {
  ...process.env,
  CLANG_MODULE_CACHE_PATH: join(temporaryRoot, 'module-cache'),
  SWIFT_MODULECACHE_PATH: join(temporaryRoot, 'module-cache')
}

const outputs = []
for (const arch of ['arm64', 'x86_64']) {
  const target = `${arch}-apple-macos13.0`
  const archRoot = join(temporaryRoot, arch)
  await mkdir(archRoot, { recursive: true })
  const swiftObject = join(archRoot, 'CloudKitBridge.o')
  const addonObject = join(archRoot, 'addon.o')
  const output = join(archRoot, 'cloudkit-sync.node')
  execFileSync('xcrun', ['swiftc', '-target', target, '-O', '-whole-module-optimization', '-parse-as-library', '-emit-object',
    sharedSource, join(sourceRoot, 'CloudKitBridge.swift'), '-o', swiftObject], { stdio: 'inherit', env: buildEnvironment })
  execFileSync('xcrun', ['clang++', '-target', target, '-std=c++20', '-fPIC', '-DNAPI_VERSION=8',
    `-I${nodeInclude}`, '-c', join(sourceRoot, 'addon.cc'), '-o', addonObject], { stdio: 'inherit', env: buildEnvironment })
  execFileSync('xcrun', ['swiftc', '-target', target, '-emit-library', swiftObject, addonObject,
    '-framework', 'Foundation', '-framework', 'CloudKit', '-Xlinker', '-undefined', '-Xlinker', 'dynamic_lookup',
    '-o', output], { stdio: 'inherit', env: buildEnvironment })
  outputs.push(output)
}

const universalOutput = join(outputRoot, 'cloudkit-sync.node')
execFileSync('xcrun', ['lipo', '-create', ...outputs, '-output', universalOutput], { stdio: 'inherit' })
await rm(temporaryRoot, { recursive: true, force: true })
console.log(`Built universal CloudKit sync module: ${universalOutput}`)
