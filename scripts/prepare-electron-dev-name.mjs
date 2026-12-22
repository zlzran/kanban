import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resumeSuspendedDev } from './resume-suspended-dev.mjs'

const DISPLAY_NAME = '移山看板'
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronPackage = join(projectRoot, 'node_modules/electron')
const electronBundle = join(electronPackage, 'dist/Electron.app')
const infoPlist = join(electronBundle, 'Contents/Info.plist')

if (process.platform !== 'darwin' || !existsSync(infoPlist)) process.exit(0)
if (process.env.npm_lifecycle_event === 'prepare:dev-name') resumeSuspendedDev(projectRoot)

const source = readFileSync(infoPlist, 'utf8')
const replaceString = (plist, key, value) => {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`)
  if (!pattern.test(plist)) throw new Error(`Electron Info.plist is missing ${key}`)
  return plist.replace(pattern, `$1${value}$2`)
}

const updated = replaceString(replaceString(replaceString(source,
  'CFBundleDisplayName', DISPLAY_NAME), 'CFBundleName', DISPLAY_NAME), 'CFBundleIdentifier', 'com.github.Electron')
const pathFile = join(electronPackage, 'path.txt')
const executablePath = 'Electron.app/Contents/MacOS/Electron'
const pathChanged = !existsSync(pathFile) || readFileSync(pathFile, 'utf8') !== executablePath

if (updated !== source) writeFileSync(infoPlist, updated)
if (pathChanged) writeFileSync(pathFile, executablePath)
if (updated !== source || pathChanged) {
  const signed = spawnSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', electronBundle], { encoding: 'utf8' })
  if (signed.status !== 0) throw new Error(`Could not re-sign the renamed Electron development bundle: ${signed.stderr || signed.stdout}`)
  const now = new Date()
  utimesSync(electronBundle, now, now)
  console.info(`Prepared Electron development bundle name: ${DISPLAY_NAME}`)
}
