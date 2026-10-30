import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DISPLAY_NAME = '移山看板'
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronBundle = join(projectRoot, 'node_modules/electron/dist/Electron.app')
const infoPlist = join(electronBundle, 'Contents/Info.plist')

if (process.platform !== 'darwin' || !existsSync(infoPlist)) process.exit(0)

const source = readFileSync(infoPlist, 'utf8')
const replaceString = (plist, key, value) => {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`)
  if (!pattern.test(plist)) throw new Error(`Electron Info.plist is missing ${key}`)
  return plist.replace(pattern, `$1${value}$2`)
}

const updated = replaceString(replaceString(source,
  'CFBundleDisplayName', DISPLAY_NAME), 'CFBundleName', DISPLAY_NAME)

if (updated !== source) {
  writeFileSync(infoPlist, updated)
  const now = new Date()
  utimesSync(electronBundle, now, now)
  console.info(`Prepared Electron development bundle name: ${DISPLAY_NAME}`)
}
