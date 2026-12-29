import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, statSync, existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resumeSuspendedDev } from './resume-suspended-dev.mjs'

const DISPLAY_NAME = '移山看板（测试版）'
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronPackage = join(projectRoot, 'node_modules/electron')
const electronBundle = join(electronPackage, 'dist/Electron.app')
const infoPlist = join(electronBundle, 'Contents/Info.plist')

if (process.platform !== 'darwin') process.exit(0)
const executablePath = 'Electron.app/Contents/MacOS/Electron'
const executable = join(electronPackage, 'dist', executablePath)
// path.txt and dist/version can survive removal of the app bundle.
// Restore the installed package's own runtime before branding and signing.
if (!existsSync(executable)) {
  console.info('Electron.app 缺失，正在恢复项目所需的 Electron 运行环境…')
  execFileSync(process.execPath, [join(electronPackage, 'install.js')], {
    cwd: electronPackage, stdio: 'inherit'
  })
}
if (!existsSync(infoPlist) || !existsSync(executable)) {
  throw new Error('Electron 运行环境不完整，请重新安装项目依赖后再启动。')
}
if (process.env.npm_lifecycle_event === 'prepare:dev-name') resumeSuspendedDev(projectRoot)

const { build } = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'))
// macOS routes notification clicks by bundle ID, even across old checkouts.
const bundleId = build.appId + '.dev.' + createHash('sha256').update(projectRoot).digest('hex').slice(0, 16)
const entryDir = join(electronBundle, 'Contents/Resources/app')
mkdirSync(entryDir, { recursive: true })
let entryChanged = false
for (const [name, content] of [
  ['package.json', JSON.stringify({ name: 'electron', main: 'entry.mjs', type: 'module' })],
  ['entry.mjs', readFileSync(join(projectRoot, 'scripts/electron-dev-entry.mjs'), 'utf8')]
]) {
  const file = join(entryDir, name)
  if (existsSync(file) && readFileSync(file, 'utf8') === content) continue
  writeFileSync(file, content)
  entryChanged = true
}
const baseIcon = join(projectRoot, 'build/icon.png')
const renderer = join(projectRoot, 'scripts/dev-app-icon.swift')
const cache = join(projectRoot, 'build/native')
const iconset = join(cache, 'dev.iconset')
const icon = join(cache, 'dev.icns')
const bundleIcon = join(electronBundle, 'Contents/Resources/dev.icns')
const dockIcon = join(cache, 'dev.png')
const modified = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
if (!existsSync(dockIcon) || modified(icon) < Math.max(modified(baseIcon), modified(renderer))) {
  mkdirSync(iconset, { recursive: true })
  execFileSync('xcrun', ['swift', '-module-cache-path', join(cache, 'swift-cache'), renderer, baseIcon, iconset])
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', '-o', icon, iconset])
  copyFileSync(join(iconset, 'icon_512x512@2x.png'), dockIcon)
}
const iconChanged = !existsSync(bundleIcon) || !readFileSync(bundleIcon).equals(readFileSync(icon))
if (iconChanged) copyFileSync(icon, bundleIcon)

const source = readFileSync(infoPlist, 'utf8')
const replaceString = (plist, key, value) => {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`)
  if (!pattern.test(plist)) throw new Error(`Electron Info.plist is missing ${key}`)
  return plist.replace(pattern, `$1${value}$2`)
}

const updated = replaceString(replaceString(replaceString(replaceString(source,
  'CFBundleDisplayName', DISPLAY_NAME), 'CFBundleName', DISPLAY_NAME), 'CFBundleIdentifier', bundleId), 'CFBundleIconFile', 'dev.icns')
const pathFile = join(electronPackage, 'path.txt')
const pathChanged = !existsSync(pathFile) || readFileSync(pathFile, 'utf8') !== executablePath

if (updated !== source) writeFileSync(infoPlist, updated)
if (pathChanged) writeFileSync(pathFile, executablePath)
if (updated !== source || pathChanged || iconChanged || entryChanged ||
    spawnSync('/usr/bin/codesign', ['--verify', electronBundle]).status !== 0) {
  const signed = spawnSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', electronBundle], { encoding: 'utf8' })
  if (signed.status !== 0) throw new Error(`Could not re-sign the renamed Electron development bundle: ${signed.stderr || signed.stdout}`)
  const now = new Date()
  utimesSync(electronBundle, now, now)
  console.info(`Prepared Electron development bundle name: ${DISPLAY_NAME}`)
}
