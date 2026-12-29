import { kernelInputs } from './ios-kernel-inputs.mjs'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const framework = path.join(root, 'build/ios/Mobilebridge.xcframework')
const required = [
  'Info.plist',
  'ios-arm64/Mobilebridge.framework/Mobilebridge',
  'ios-arm64/Mobilebridge.framework/Headers/Mobilebridge.objc.h',
  'ios-arm64_x86_64-simulator/Mobilebridge.framework/Mobilebridge',
  'ios-arm64_x86_64-simulator/Mobilebridge.framework/Headers/Mobilebridge.objc.h'
]
const missing = required.filter((entry) => !fs.existsSync(path.join(framework, entry)))
if (missing.length) {
  console.error(`Incomplete Mobilebridge.xcframework: ${missing.join(', ')}`)
  process.exit(1)
}

const stamp = path.join(framework, 'kernel-inputs.sha256')
if (!fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8').trim() !== kernelInputs(root)) {
  console.error('The iOS framework does not match this checkout. Run npm run build:kernel:ios.')
  process.exit(1)
}

const info = fs.readFileSync(path.join(framework, 'Info.plist'), 'utf8')
for (const expected of ['ios-arm64', 'ios-arm64_x86_64-simulator']) {
  if (!info.includes(expected)) {
    console.error(`XCFramework is missing ${expected}`)
    process.exit(1)
  }
}
const header = fs.readFileSync(path.join(framework, 'ios-arm64/Mobilebridge.framework/Headers/Mobilebridge.objc.h'), 'utf8')
for (const selector of ['MobilebridgeCreateLocalWorkspace', 'MobilebridgeCreateService', 'call:', 'open:', 'close']) {
  if (!header.includes(selector)) {
    console.error(`Mobile bridge header is missing ${selector}`)
    process.exit(1)
  }
}
console.log('iOS Kernel XCFramework is current and contains device and simulator slices with the expected service API.')
