import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'

const outputDirectory = resolve('.kernel-compat-dist')
const readOutput = resolve(outputDirectory, 'readCompatibility.cjs')
const writeOutput = resolve(outputDirectory, 'writeCompatibility.cjs')
const mutationRuntimeOutput = resolve(outputDirectory, 'kernelWriteRuntimeCompatibility.cjs')
rmSync(outputDirectory, { recursive: true, force: true })

for (const [entry, outfile] of [
  ['tests/kernel-compat/readCompatibility.ts', readOutput],
  ['tests/kernel-compat/writeCompatibility.ts', writeOutput],
  ['tests/kernel-compat/kernelWriteRuntimeCompatibility.ts', mutationRuntimeOutput]
]) await build({ entryPoints: [resolve(entry)], outfile, bundle: true, platform: 'node', format: 'cjs',
  target: 'node22', packages: 'external', logLevel: 'warning' })

for (const output of [readOutput, writeOutput, mutationRuntimeOutput]) {
  const result = spawnSync(process.execPath, [output], { stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
