import { rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const output = join(root, '.contract-test-dist')
const executable = process.platform === 'win32' ? 'tsc.cmd' : 'tsc'

function collectTests(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = join(directory, entry.name)
    if (entry.isDirectory()) return collectTests(filename)
    return entry.name.endsWith('.test.js') ? [filename] : []
  })
}

rmSync(output, { recursive: true, force: true })

const compile = spawnSync(join(root, 'node_modules', '.bin', executable), [
  '-p',
  join(root, 'tsconfig.contract-tests.json')
], { stdio: 'inherit' })
if (compile.status !== 0) process.exit(compile.status ?? 1)

const tests = collectTests(join(output, 'tests', 'contracts'))
if (!tests.length) {
  console.error('No compiled contract tests were found.')
  process.exit(1)
}

const run = spawnSync(process.execPath, ['--test', ...tests], { stdio: 'inherit' })
process.exit(run.status ?? 1)
