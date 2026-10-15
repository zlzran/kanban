import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const packagePath = resolve(import.meta.dirname, '..', 'package.json')
const packageJson = JSON.parse(await readFile(packagePath, 'utf8'))
const current = Number.parseInt(String(packageJson.build?.buildVersion ?? ''), 10)
if (!Number.isSafeInteger(current) || current < 1) {
  throw new Error('package.json build.buildVersion must be a positive integer')
}

const requested = process.argv[2]
const next = requested === undefined ? current + 1 : Number.parseInt(requested, 10)
if (!Number.isSafeInteger(next) || next <= current || String(next) !== String(requested ?? next)) {
  throw new Error(`Next build number must be an integer greater than ${current}`)
}

packageJson.build.buildVersion = String(next)
await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8')
console.log(`Mac build number: ${current} -> ${next}`)
