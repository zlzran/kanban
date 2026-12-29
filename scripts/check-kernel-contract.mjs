import fs from 'node:fs'

const schema = JSON.parse(fs.readFileSync('contracts/kernel/v1/schema.json', 'utf8'))
const server = fs.readFileSync('kernel/internal/server/server.go', 'utf8')
const protocol = fs.readFileSync('kernel/internal/protocol/protocol.go', 'utf8')
const declared = new Set(schema['x-operations'].map(({ method, path }) => `${method} ${path}`))
const implemented = new Set([...server.matchAll(/HandleFunc\("(GET|POST|PUT|PATCH|DELETE) (\/v1\/[^"?]+)/g)]
  .map((match) => `${match[1]} ${match[2]}`))
const missing = [...implemented].filter((route) => !declared.has(route))
const stale = [...declared].filter((route) => !implemented.has(route))
const version = Number(protocol.match(/const Version = (\d+)/)?.[1])
const failures = []
const operations = new Map(schema['x-operations'].map(({ method, path, mobile }) => [method + ' ' + path, mobile]))
for (const [, route, name] of server.matchAll(/HandleFunc\("([^"]+)", command\(config, "([^"]+)"/g)) {
  if (operations.get(route) !== name) failures.push('Unexpected dispatch operation for ' + route + ': ' + name)
}
if (missing.length) failures.push(`Routes missing from schema: ${missing.join(', ')}`)
if (stale.length) failures.push(`Schema routes missing from server: ${stale.join(', ')}`)
if (version !== schema['x-protocol-version']) failures.push(`Protocol version mismatch: Go=${version}, schema=${schema['x-protocol-version']}`)
const ids = schema['x-operations'].map(({ id }) => id)
if (new Set(ids).size !== ids.length) failures.push('Duplicate operation ids in schema')
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log(`Kernel v${version} contract matches ${implemented.size} server routes.`)
