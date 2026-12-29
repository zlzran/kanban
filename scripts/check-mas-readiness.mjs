import { requiredFuses } from './mac-integrity.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { DebugLogger } = require('builder-util')
const { validateConfiguration } = require('app-builder-lib/out/util/config/config')

const root = resolve(import.meta.dirname, '..')
const mode = process.argv.includes('--distribution') ? 'distribution' : 'development'
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const build = packageJson.build ?? {}
const config = mode === 'distribution' ? build.mas : build.masDev
const problems = []
// Electron resolves the helper by bundle name. Localize CFBundleDisplayName only.
const bundleName = build.mac?.extendInfo?.CFBundleName
if (bundleName && bundleName !== build.productName) {
  problems.push('CFBundleName 必须与 productName 一致，否则 Electron 无法找到辅助进程')
}
const warnings = []
if (build.asar !== true) problems.push('必须启用 ASAR 打包')
for (const [key, required] of Object.entries(requiredFuses)) {
  if (build.electronFuses?.[key] !== required) problems.push(`请检查 Electron 安全开关 ${key}`)
}
const pricing = packageJson.macAppStorePricing
const plan = JSON.parse(readFileSync(resolve(root, 'build/storefronts.json'), 'utf8'))
const domestic = plan.prices[pricing.storefront]
if (pricing.nonConsumable.productId !== plan.platforms.mac.unlock ||
    pricing.currency !== domestic.currency || pricing.nonConsumable.price !== domestic.mac[0] ||
    pricing.nonConsumable.launchPrice !== domestic.mac[1] || plan.platforms.mac.unlock === plan.platforms.iphone.unlock) {
  problems.push('请核对双端独立授权和中国区价格')
}
for (const [region, local] of Object.entries(plan.prices)) {
  for (const platform of ['mac', 'iphone']) {
    const [regular, launch] = local[platform]
    if (!(regular > launch && launch > 0) ||
        local[platform + 'Tips']?.some(tip => !(tip > 0 && tip < launch))) {
      problems.push(`${region} ${platform} 定价异常，打赏应低于首发价`)
    }
  }
}
if (mode === 'distribution') {
  const pro = pricing.nonConsumable
  console.log(`Mac 本地定价计划（未查询 App Store Connect）：${pricing.storefront} 免费下载，${pro.productId} 一次买断 ${pricing.currency} ${pro.price}，首发 ${plan.launchDaysPerPlatform} 天 ${pro.launchPrice}`)
}

try {
  await validateConfiguration(build, new DebugLogger())
} catch (error) {
  problems.push(`electron-builder 配置无效：${error instanceof Error ? error.message : String(error)}`)
}

function run(command, args) {
  return spawnSync(command, args, { cwd: root, encoding: 'utf8' })
}

function decodeProvisioningProfile(path) {
  const security = run(systemTool('security'), ['cms', '-D', '-i', path])
  if (security.status === 0 && security.stdout.includes('<plist')) return security.stdout
  const openssl = run('openssl', ['cms', '-verify', '-noverify', '-inform', 'DER', '-in', path])
  return openssl.status === 0 ? openssl.stdout : ''
}

const systemTool = (name) => process.platform === 'darwin' ? `/usr/bin/${name}` : name

function requireFile(label, relativePath) {
  const path = resolve(root, relativePath)
  if (!existsSync(path)) problems.push(`${label}不存在：${relativePath}`)
  return path
}

if (process.platform !== 'darwin') problems.push('MAS 只能在 macOS 上打包')
if (!config) problems.push(`package.json 缺少 ${mode === 'distribution' ? 'mas' : 'masDev'} 配置`)

const appId = build.appId
if (!appId || appId === 'com.example.app') problems.push('请设置正式的 build.appId')
if (!/^\d+$/.test(String(build.buildVersion ?? ''))) {
  problems.push('build.buildVersion 必须是递增的正整数构建号')
}

const privacyManifest = requireFile('macOS 隐私清单', 'build/PrivacyInfo.xcprivacy')
if (existsSync(privacyManifest)) {
  const lint = run(systemTool('plutil'), ['-lint', privacyManifest])
  if (lint.status !== 0) problems.push('macOS 隐私清单格式错误：build/PrivacyInfo.xcprivacy')
}

if (config) {
  const entitlementPaths = [config.entitlements, config.entitlementsInherit].filter(Boolean)
  for (const relativePath of entitlementPaths) {
    const path = requireFile('权限文件', relativePath)
    if (existsSync(path)) {
      const lint = run(systemTool('plutil'), ['-lint', path])
      if (lint.status !== 0) problems.push(`权限文件格式错误：${relativePath}`)
      if (relativePath === config.entitlements) {
        const source = readFileSync(path, 'utf8')
        for (const required of ['com.apple.security.network.client', 'com.apple.security.network.server']) {
          if (!source.includes(required)) problems.push(`主程序权限文件缺少网络配置：${required}`)
        }
      }
    }
  }
  const profilePath = requireFile('描述文件', config.provisioningProfile)
  if (existsSync(profilePath)) {
    const profile = decodeProvisioningProfile(profilePath)
    if (!profile) problems.push(`无法解码描述文件：${config.provisioningProfile}`)
    else {
      if (!profile.includes(`${appId}</string>`)) {
        problems.push(`描述文件的 App ID 与 ${appId} 不匹配，请重新生成`)
      }
    }
  }
}

const xcode = run(systemTool('xcodebuild'), ['-version'])
const xcodeOutput = `${xcode.stdout || ''}\n${xcode.stderr || ''}`.trim()
if (xcode.status !== 0 || !/^Xcode\s+\d+/m.test(xcodeOutput) || /license agreements?/i.test(xcodeOutput)) {
  const detail = xcodeOutput.split('\n')[0]
  problems.push(`Xcode 尚未就绪${detail ? `：${detail}` : ''}`)
}

function findIdentities(args) {
  const attempts = [run(systemTool('security'), args)]
  const loginKeychain = resolve(homedir(), 'Library/Keychains/login.keychain-db')
  if (existsSync(loginKeychain)) attempts.push(run(systemTool('security'), [...args, loginKeychain]))
  return attempts
    .map((result) => `${result.stdout || ''}\n${result.stderr || ''}`)
    .join('\n')
}

function usableIdentityLines(output) {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /"[^"]+"/.test(line) && !/CSSMERR_|REVOKED/i.test(line))
}

const identityOutput = findIdentities(['find-identity', '-v', '-p', 'codesigning'])
const usableAppIdentities = usableIdentityLines(identityOutput)
const requiredAppIdentity = mode === 'distribution'
  ? /Apple Distribution|3rd Party Mac Developer Application/
  : /Apple Development|Mac Developer/
if (!usableAppIdentities.some((line) => requiredAppIdentity.test(line))) {
  const detected = usableAppIdentities.length > 0 ? usableAppIdentities.join('；') : '无'
  if (mode === 'development' && config?.identity) {
    warnings.push(`Node 子进程无法枚举钥匙串身份（检测到：${detected}）；已显式配置 ${config.identity}，交由 electron-builder 执行最终签名验证`)
  } else {
    problems.push(mode === 'distribution'
      ? `钥匙串中没有可用的 Apple Distribution / 3rd Party Mac Developer Application 签名身份（检测到：${detected}）`
      : `钥匙串中没有可用的 Apple Development / Mac Developer 签名身份（检测到：${detected}）`)
  }
}

if (mode === 'distribution') {
  const allIdentityOutput = findIdentities(['find-identity', '-v'])
  const usableInstallerIdentities = usableIdentityLines(allIdentityOutput)
  if (!usableInstallerIdentities.some((line) => /3rd Party Mac Developer Installer/.test(line))) {
    problems.push('钥匙串中没有 electron-builder v26 所需的 3rd Party Mac Developer Installer 签名证书')
  }
}

if (problems.length > 0) {
  console.error(`MAS ${mode === 'distribution' ? '正式包' : '开发包'}尚未就绪：`)
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

for (const warning of warnings) console.warn(`MAS 检查提示：${warning}`)
console.log(`MAS ${mode === 'distribution' ? '正式包' : '开发包'}检查通过（App ID: ${appId}）`)
