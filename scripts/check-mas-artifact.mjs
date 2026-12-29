import { verifyMacIntegrity } from './mac-integrity.mjs'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { extname, resolve } from 'node:path'

const input = process.argv[2]
if (!input) {
  console.error('请提供打包后的 YishanKanban.app 或 .pkg 完整路径')
  process.exit(1)
}

const artifact = resolve(input)
if (!existsSync(artifact)) {
  console.error(`文件不存在：${artifact}`)
  process.exit(1)
}

function run(command, args) {
  return spawnSync(command, args, { encoding: 'utf8' })
}

if (extname(artifact) === '.pkg') {
  const result = run('pkgutil', ['--check-signature', artifact])
  process.stdout.write(result.stdout || '')
  process.stderr.write(result.stderr || '')
  if (result.status === 0 && !/3rd Party Mac Developer Installer:|Mac Installer Distribution:/.test(result.stdout)) {
    console.error('没有检测到 Mac App Store 安装包签名身份')
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}

if (extname(artifact) !== '.app') {
  console.error('只支持检查 .app 或 .pkg')
  process.exit(1)
}

const problems = []
for (const [locale, expected] of [['en', 'Yishan Kanban'], ['zh-Hans', '移山看板']]) {
  const strings = `${artifact}/Contents/Resources/${locale}.lproj/InfoPlist.strings`
  const name = run('plutil', ['-extract', 'CFBundleDisplayName', 'raw', strings])
  if (name.status !== 0 || name.stdout.trim() !== expected) problems.push(`${locale} 应用显示名称不匹配`)
}
const reminders = `${artifact}/Contents/Resources/native/reminder-notifications.node`
if (run('codesign', ['--verify', '--strict', reminders]).status !== 0) problems.push('提醒模块缺失或签名无效')
const reminderArchs = run('lipo', ['-archs', reminders])
if (!['arm64', 'x86_64'].every(arch => reminderArchs.stdout?.includes(arch))) {
  problems.push('提醒模块必须同时支持 Apple Silicon 和 Intel')
}
try { await verifyMacIntegrity(artifact) } catch (error) {
  problems.push(`应用资源或运行时完整性检查失败：${error.message}`)
}
const kernel = `${artifact}/Contents/Resources/native/yishankanban-kernel`
if (!existsSync(kernel)) {
  problems.push('应用中缺少 Go Kernel')
} else {
  const kernelArchs = run('lipo', ['-archs', kernel])
  if (kernelArchs.status !== 0 || !['arm64', 'x86_64'].every(arch => kernelArchs.stdout.includes(arch))) {
    problems.push('Go Kernel 必须同时支持 Apple Silicon 和 Intel')
  }
  if (run('codesign', ['--verify', '--strict', kernel]).status !== 0) problems.push('Go Kernel 签名校验失败')
}
const verify = run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', artifact])
if (verify.status !== 0) problems.push(`签名校验失败：${(verify.stderr || verify.stdout).trim()}`)

const entitlementBridge = `${artifact}/Contents/Resources/native/storekit-entitlement.node`
if (!existsSync(entitlementBridge)) {
  problems.push('应用中缺少 StoreKit 2 权益校验模块')
} else {
  const bridgeVerify = run('codesign', ['--verify', '--strict', '--verbose=2', entitlementBridge])
  if (bridgeVerify.status !== 0) {
    problems.push(`StoreKit 2 权益校验模块签名失败：${(bridgeVerify.stderr || bridgeVerify.stdout).trim()}`)
  }
  const architectures = run('lipo', ['-archs', entitlementBridge])
  const architectureOutput = architectures.stdout.trim()
  if (architectures.status !== 0 || !architectureOutput.includes('arm64') || !architectureOutput.includes('x86_64')) {
    problems.push(`StoreKit 2 权益校验模块不是通用架构：${architectureOutput || '无法读取'}`)
  }
}

const bundleId = run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', `${artifact}/Contents/Info.plist`])
if (bundleId.status !== 0 || bundleId.stdout.trim() !== 'com.seanran.yishankanban') {
  problems.push(`App ID 不匹配：${bundleId.stdout.trim() || '无法读取'}`)
}

const shortVersion = run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', `${artifact}/Contents/Info.plist`])
if (shortVersion.status !== 0 || !/^\d+(?:\.\d+){0,2}$/.test(shortVersion.stdout.trim())) {
  problems.push(`版本号无效：${shortVersion.stdout.trim() || '无法读取'}`)
}

const buildVersion = run('plutil', ['-extract', 'CFBundleVersion', 'raw', `${artifact}/Contents/Info.plist`])
if (buildVersion.status !== 0 || !/^\d+$/.test(buildVersion.stdout.trim())) {
  problems.push(`构建号必须是正整数：${buildVersion.stdout.trim() || '无法读取'}`)
}

const minimumSystemVersion = run('plutil', ['-extract', 'LSMinimumSystemVersion', 'raw', `${artifact}/Contents/Info.plist`])
if (minimumSystemVersion.status !== 0 || minimumSystemVersion.stdout.trim() !== '13.0') {
  problems.push(`最低 macOS 版本应为 13.0：${minimumSystemVersion.stdout.trim() || '无法读取'}`)
}

const privacyManifest = `${artifact}/Contents/Resources/PrivacyInfo.xcprivacy`
if (!existsSync(privacyManifest)) {
  problems.push('应用中缺少 macOS 隐私清单')
} else {
  const privacyLint = run('plutil', ['-lint', privacyManifest])
  if (privacyLint.status !== 0) problems.push('应用中的 macOS 隐私清单格式无效')
}

if (!existsSync(`${artifact}/Contents/embedded.provisionprofile`)) {
  problems.push('应用中没有嵌入 provisioning profile')
}

const signedEntitlements = run('codesign', ['-d', '--entitlements', '-', '--xml', artifact])
const entitlementOutput = (signedEntitlements.stdout || '').replace(/\s/g, '')
if (signedEntitlements.status !== 0 || !entitlementOutput.includes('<plist')) {
  problems.push('无法读取签名中的权限配置')
}
for (const entitlement of [
  'com.apple.security.app-sandbox',
  'com.apple.security.cs.allow-jit',
  'com.apple.security.files.user-selected.read-write',
  'com.apple.security.network.client',
  'com.apple.security.network.server'
]) {
  if (!entitlementOutput.includes(`<key>${entitlement}</key><true/>`)) {
    problems.push(`签名结果未启用权限：${entitlement}`)
  }
}

if (problems.length > 0) {
  console.error('MAS 应用校验未通过：')
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

console.log(`MAS 应用签名和权限校验通过：${artifact}`)
