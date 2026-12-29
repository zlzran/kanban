// Always create a fresh simulator via test-ios-loopback.cjs. Never target a
// booted simulator, a paired phone, or a user-configured workspace.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { arch } from 'node:process'

const sim = kind => JSON.parse(execFileSync('xcrun', ['simctl', 'list', kind, '-j'], { encoding: 'utf8' }))[kind]
const runtimes = sim('runtimes').filter(r => r.isAvailable && r.name.startsWith('iOS ') && parseInt(r.version) >= 16)
  .sort((a,b) => a.version.localeCompare(b.version, 'en', { numeric: true }))
const devices = sim('devicetypes').filter(d => /^iPhone \d+$/.test(d.name))
const runtime = runtimes.find(r => devices.some(d => r.supportedDeviceTypes.some(t => t.identifier === d.identifier)))
if (!runtime) throw Error('Install a compatible iOS simulator runtime in Xcode')
const device = devices.find(d => runtime.supportedDeviceTypes.some(t => t.identifier === d.identifier))
const perf = process.argv.includes('--performance')
// Concurrent worktrees must never contend for Xcode's build.db or launch each other's binaries.
const derived = join(process.cwd(), 'test-results', perf ? 'interaction-derived' : 'sync-smoke-derived')
const project = 'native/ios/YishanKanbanIOS/YishanKanbanIOS.xcodeproj'
execFileSync('xcodebuild', ['-project', project, '-scheme', 'YishanKanbanIOS', '-configuration', 'Debug',
  '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derived,
  'CODE_SIGNING_ALLOWED=NO', 'ARCHS=' + (arch === 'arm64' ? 'arm64' : 'x86_64'), 'SWIFT_OPTIMIZATION_LEVEL=-Onone',
  'SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) ' + (perf ? 'YISHAN_PERF' : 'YISHAN_SMOKE'), 'build'], { stdio: 'inherit' })
execFileSync(process.execPath, ['scripts/test-ios-loopback.cjs',
  join(derived, 'Build/Products/Debug-iphonesimulator/YishanKanbanIOS.app'),
  device.identifier, runtime.identifier, '', perf ? '--performance' : '--sync-recovery'], { stdio: 'inherit' })
