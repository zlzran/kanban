import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { extname, resolve } from 'node:path'

const input = process.argv[2]
if (!input) {
  console.error('请提供打包后的 Vistask.app 或 .pkg 完整路径')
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
  process.exit(result.status ?? 1)
}

if (extname(artifact) !== '.app') {
  console.error('只支持检查 .app 或 .pkg')
  process.exit(1)
}

const problems = []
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
if (bundleId.status !== 0 || bundleId.stdout.trim() !== 'com.seanran.vistask') {
  problems.push(`App ID 不匹配：${bundleId.stdout.trim() || '无法读取'}`)
}

if (!existsSync(`${artifact}/Contents/embedded.provisionprofile`)) {
  problems.push('应用中没有嵌入 provisioning profile')
}

const signedEntitlements = run('codesign', ['-d', '--entitlements', ':-', artifact])
const entitlementOutput = `${signedEntitlements.stdout || ''}\n${signedEntitlements.stderr || ''}`
for (const entitlement of [
  'com.apple.security.app-sandbox',
  'com.apple.security.cs.allow-jit',
  'com.apple.security.files.user-selected.read-write'
]) {
  if (!entitlementOutput.includes(entitlement)) problems.push(`签名结果缺少权限：${entitlement}`)
}

if (problems.length > 0) {
  console.error('MAS 应用校验未通过：')
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

console.log(`MAS 应用签名和权限校验通过：${artifact}`)
