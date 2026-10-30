import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const read = (path) => readFile(resolve(root, path), 'utf8')
const readBinary = (path) => readFile(resolve(root, path))
const failures = []
const requireText = (source, value, label) => {
  if (!source.includes(value)) failures.push(`${label}: missing ${value}`)
}

const [project, plist, privacy, entitlements, app, purchase, appIconCatalog, appIcon] = await Promise.all([
  read('native/ios/YishanKanbanIOS/YishanKanbanIOS.xcodeproj/project.pbxproj'),
  read('native/ios/YishanKanbanIOS/Info.plist'),
  read('native/ios/YishanKanbanIOS/PrivacyInfo.xcprivacy'),
  read('native/ios/YishanKanbanIOS/YishanKanbanIOS.entitlements'),
  read('native/ios/YishanKanbanIOS/YishanKanbanIOSApp.swift'),
  read('src/shared/constants/purchase.ts'),
  read('native/ios/YishanKanbanIOS/Assets.xcassets/AppIcon.appiconset/Contents.json'),
  readBinary('native/ios/YishanKanbanIOS/Assets.xcassets/AppIcon.appiconset/AppIcon.png')
])

requireText(project, 'PRODUCT_BUNDLE_IDENTIFIER = com.seanran.yishankanban.ios', 'bundle identifier')
requireText(project, 'CURRENT_PROJECT_VERSION = ', 'build number')
requireText(project, 'MARKETING_VERSION = ', 'marketing version')
requireText(project, 'PrivacyInfo.xcprivacy in Resources', 'privacy manifest resource')
requireText(project, 'Assets.xcassets in Resources', 'asset catalog resource')
requireText(project, 'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon', 'app icon build setting')
requireText(appIconCatalog, '"filename" : "AppIcon.png"', 'AppIcon catalog image')
requireText(project, 'CODE_SIGN_ENTITLEMENTS = YishanKanbanIOS.entitlements', 'iOS entitlements')
requireText(plist, '<key>CFBundleVersion</key>', 'Info.plist build version')
requireText(plist, '<key>CFBundleShortVersionString</key>', 'Info.plist marketing version')
requireText(privacy, 'NSPrivacyTracking', 'privacy tracking declaration')
requireText(privacy, 'NSPrivacyAccessedAPICategoryUserDefaults', 'required-reason API declaration')
const pngSignature = '89504e470d0a1a0a'
if (appIcon.subarray(0, 8).toString('hex') !== pngSignature) {
  failures.push('AppIcon.png is not a PNG image')
} else {
  const width = appIcon.readUInt32BE(16)
  const height = appIcon.readUInt32BE(20)
  const colorType = appIcon[25]
  if (width !== 1024 || height !== 1024) {
    failures.push(`AppIcon.png must be 1024x1024, found ${width}x${height}`)
  }
  if (colorType === 4 || colorType === 6) {
    failures.push('AppIcon.png must not contain an alpha channel')
  }
}
for (const dormantCapability of [
  '<string>remote-notification</string>',
  '<key>aps-environment</key>',
  'iCloud.com.seanran.yishankanban.sync',
  '<string>CloudKit</string>'
]) {
  if (plist.includes(dormantCapability) || entitlements.includes(dormantCapability)) {
    failures.push(`Disabled iCloud sync capability is still declared: ${dormantCapability}`)
  }
}
if (project.includes('APS_ENVIRONMENT')) {
  failures.push('Xcode project still declares the disabled APNs environment setting')
}
for (const source of ['YishanKanbanCloudKitStore.swift in Sources', 'YishanKanbanICloudSync.swift in Sources']) {
  if (project.includes(source)) failures.push(`Disabled iCloud source is still compiled: ${source}`)
}

const product = purchase.match(/PRO_PRODUCT_ID\s*=\s*'([^']+)'/)?.[1]
if (!product) failures.push('shared Pro product identifier is missing')
else requireText(app, `"${product}"`, 'iOS Pro product identifier')

if (failures.length) {
  console.error(`iOS release readiness failed:\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('iOS release metadata, AppIcon, privacy manifest, S3-only capabilities, bundle id, versions, and StoreKit product id are consistent.')
