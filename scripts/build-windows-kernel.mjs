import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const arch = process.argv[2] ?? 'x64'
if (!['x64', 'arm64'].includes(arch)) throw new Error('Expected x64 or arm64')
const dir = resolve('build/native', arch === 'x64' ? '.' : 'arm64')
mkdirSync(dir, { recursive: true })
execFileSync('go', ['build', '-trimpath', '-o', join(dir, 'yishankanban-kernel.exe'), './cmd/yishankanban-kernel'], {
  cwd: 'kernel', stdio: 'inherit',
  env: { ...process.env, GOOS: 'windows', GOARCH: arch === 'x64' ? 'amd64' : arch,
    CGO_ENABLED: '0', GOCACHE: process.env.GOCACHE || join(tmpdir(), 'yishankanban-go-build-cache') }
})
