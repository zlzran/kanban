import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'

const dir = mkdtempSync(join(tmpdir(), 'ys-crash-'))
const file = join(dir, 'test.sqlite')
const bin = 'build/native/yishankanban-kernel'
const args = ['--workspace', file, '--allow-writes']
const token = randomBytes(32).toString('hex')
async function session(commands) {
  const child = spawn(bin, args, {
    env: { ...process.env, YISHANKANBAN_KERNEL_TOKEN: token }, stdio: ['ignore', 'pipe', 'inherit']
  })
  const exit = once(child, 'exit')
  try {
    const lines = createInterface({ input: child.stdout })
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) })
    const { address } = JSON.parse(line)
    assert.match(address, /^127\.0\.0\.1:\d+$/)
    for (const command of commands) {
      const response = await fetch('http://' + address + '/v1/projects', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(command), signal: AbortSignal.timeout(10000)
      })
      const result = await response.json()
      assert.equal(result.ok, true, JSON.stringify(result.error))
    }
  } finally {
    child.kill('SIGKILL')
    assert.equal((await exit)[1], 'SIGKILL')
  }
}

try {
  execFileSync(bin, [...args, '--create-local', 'Crash fixture', '--sync-id', randomUUID()])
  const commands = Array.from({ length: 10 }, () => ({
    commandId: randomUUID(), payload: { id: randomUUID(), title: 'Crash fixture' }
  }))
  // Each fresh process replays the last acknowledged command before creating the next.
  for (let i = 0; i < commands.length; i++) await session(commands.slice(Math.max(0, i - 1), i + 1))
  await session(commands)
  const db = new DatabaseSync(file)
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    for (const { payload } of commands) {
      assert.equal(db.prepare('SELECT record_version FROM projects WHERE id=?').get(payload.id)?.record_version, 1)
      assert.equal(db.prepare("SELECT count(*) n FROM sync_outbox WHERE entity_type='project' AND entity_id=?").get(payload.id).n, 1)
    }
  } finally { db.close() }
  console.log('Kernel restart, command replay and durable outbox passed')
} finally { rmSync(dir, { recursive: true, force: true }) }
