import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const read = (path) => readFile(resolve(root, path), 'utf8')
const failures = []
const requireText = (source, value, label) => {
  if (!source.includes(value)) failures.push(`${label}: missing ${value}`)
}

const [project, plist, privacy, entitlements, app, purchase] = await Promise.all([
  read('native/ios/CardexIOS/CardexIOS.xcodeproj/project.pbxproj'),
  read('native/ios/CardexIOS/Info.plist'),
  read('native/ios/CardexIOS/PrivacyInfo.xcprivacy'),
  read('native/ios/CardexIOS/CardexIOS.entitlements'),
  read('native/ios/CardexIOS/CardexIOSApp.swift'),
  read('src/shared/constants/purchase.ts')
])

requireText(project, 'PRODUCT_BUNDLE_IDENTIFIER = com.seanran.vistask.ios', 'bundle identifier')
requireText(project, 'CURRENT_PROJECT_VERSION = ', 'build number')
requireText(project, 'MARKETING_VERSION = ', 'marketing version')
requireText(project, 'PrivacyInfo.xcprivacy in Resources', 'privacy manifest resource')
requireText(project, 'CODE_SIGN_ENTITLEMENTS = CardexIOS.entitlements', 'iOS entitlements')
requireText(project, 'APS_ENVIRONMENT = development', 'development push environment')
requireText(project, 'APS_ENVIRONMENT = production', 'production push environment')
requireText(plist, '<key>CFBundleVersion</key>', 'Info.plist build version')
requireText(plist, '<key>CFBundleShortVersionString</key>', 'Info.plist marketing version')
requireText(privacy, 'NSPrivacyTracking', 'privacy tracking declaration')
requireText(privacy, 'NSPrivacyAccessedAPICategoryUserDefaults', 'required-reason API declaration')
requireText(plist, '<string>remote-notification</string>', 'CloudKit background notifications')
requireText(entitlements, '<key>aps-environment</key>', 'APNs entitlement')
requireText(entitlements, 'iCloud.com.seanran.vistask.sync', 'CloudKit container entitlement')
requireText(entitlements, '<string>CloudKit</string>', 'CloudKit service entitlement')

const product = purchase.match(/PRO_PRODUCT_ID\s*=\s*'([^']+)'/)?.[1]
if (!product) failures.push('shared Pro product identifier is missing')
else requireText(app, `"${product}"`, 'iOS Pro product identifier')

if (failures.length) {
  console.error(`iOS release readiness failed:\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('iOS release metadata, privacy manifest, CloudKit/APNs entitlements, bundle id, versions, and StoreKit product id are consistent.')
