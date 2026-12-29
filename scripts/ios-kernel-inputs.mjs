import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

// Paths are relative so a build can be verified in a second checkout.
// Include embedded SQL and the wire contract, even when only their contents changed.
export function kernelInputs(root) {
  const kernel = join(root, 'kernel')
  const files = readdirSync(kernel, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.endsWith('_test.go') &&
      /(?:\.go|\.sql|^go\.mod|^go\.sum)$/.test(entry.name))
    .map(entry => relative(root, join(entry.parentPath ?? entry.path, entry.name)))
  files.push('contracts/kernel/v1/schema.json')
  const hash = createHash('sha256')
  for (const name of files.sort()) {
    const bytes = readFileSync(join(root, name))
    hash.update(JSON.stringify([name, bytes.length])).update(bytes)
  }
  return hash.digest('hex')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(kernelInputs(fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')))
}
