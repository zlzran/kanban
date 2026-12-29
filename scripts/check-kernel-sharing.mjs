import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Count each first-party implementation file once, even if both targets use it.
// Exclude dependencies, tests, generated policy and embedded SQL fixtures.
function sources(goos, entry) {
  const files = new Set()
  const list = execFileSync('go', ['list', '-deps', '-f',
    '{{if .Module}}{{if .Module.Main}}{{.Dir}}|{{join .GoFiles " "}} {{join .CgoFiles " "}}{{end}}{{end}}', entry],
  { cwd: 'kernel', encoding: 'utf8', env: { ...process.env, GOOS: goos, GOARCH: 'arm64', CGO_ENABLED: goos === 'ios' ? '1' : '0' } })
  for (const row of list.trim().split('\n').filter(Boolean)) {
    const [dir, names] = row.split('|')
    for (const file of names.trim().split(/ +/)) {
      if (file && !file.endsWith('_generated.go')) files.add(join(dir, file))
    }
  }
  if (!files.size) throw new Error('Missing Go sources for ' + goos)
  return files
}
const mac = sources('darwin', './cmd/yishankanban-kernel')
const ios = sources('ios', './mobilebridge')
let shared = 0, macOnly = 0, iosOnly = 0
for (const file of new Set([...mac, ...ios])) {
  const lines = readFileSync(file, 'utf8').split('\n').filter(s => s.trim() && !s.trimStart().startsWith('//')).length
  if (mac.has(file) && ios.has(file)) shared += lines
  else if (mac.has(file)) macOnly += lines
  else iosOnly += lines
}
const schema = JSON.parse(readFileSync('contracts/kernel/v1/schema.json', 'utf8'))
const operations = schema['x-operations']
const embedded = schema['x-embedded-operations']
const dispatch = readFileSync('kernel/internal/dispatch/dispatch.go', 'utf8')
const bridge = readFileSync('kernel/mobilebridge/service.go', 'utf8')
// A name in IsRead alone is not an implementation. Check the real dispatch switch.
const handlers = dispatch.slice(dispatch.indexOf('func CallContext('))
const names = new Set([...handlers.matchAll(/^\tcase ("[^"]+"(?:, "[^"]+")*):/gm)]
  .flatMap(match => JSON.parse('[' + match[1] + ']')))
if (bridge.includes('operation == "health"')) names.add('health')
const declared = new Set([...operations, ...embedded].map(op => op.mobile))
const undeclared = [...names].filter(name => !declared.has(name))
const missingEmbedded = embedded.filter(op => !names.has(op.mobile)).map(op => op.id)
if (undeclared.length || missingEmbedded.length) {
  throw Error(JSON.stringify({ undeclared, missingEmbedded }))
}
const missing = operations.filter(op => !names.has(op.mobile)).map(op => op.id)
console.log(JSON.stringify({
  shared, macOnly, iosOnly, sharedSourcePercent: Number((100 * shared / (shared + macOnly + iosOnly)).toFixed(2)),
  httpOperations: operations.length, embeddedOperations: embedded.length, mappedMobile: operations.length - missing.length, missing
}, null, 2))
if (missing.length) process.exitCode = 1
