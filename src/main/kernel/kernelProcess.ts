import { randomBytes } from 'node:crypto'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import { createInterface } from 'node:readline'
import { KernelHttpClient } from './kernelHttpClient'

export interface RunningKernel {
  client: KernelHttpClient
  stop(): Promise<void>
}

interface ReadyMessage {
  type: 'ready'
  address: string
  protocolVersion: number
}

type KernelChild = ChildProcessByStdio<null, Readable, Readable>

export async function startKernel(executable: string, workspacePath: string, allowWrites = false, freeEdition?: () => boolean): Promise<RunningKernel> {
  const token = randomBytes(32).toString('base64url')
  const child = spawn(executable, ['--parent-pid', String(process.pid), '--workspace', workspacePath, ...(allowWrites ? ['--allow-writes'] : [])], {
    env: { ...process.env, YISHANKANBAN_KERNEL_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const ready = await waitForReady(child)
  child.stderr.on('data', (chunk) => console.error(`[kernel] ${chunk.toString().trimEnd()}`))
  if (ready.protocolVersion !== 1 || !/^127\.0\.0\.1:\d+$/.test(ready.address)) {
    child.kill('SIGTERM')
    throw new Error('Kernel returned an unsupported startup response')
  }
  const client = new KernelHttpClient(`http://${ready.address}`, token, undefined, freeEdition)
  const health = await client.health().catch(error => {
    child.kill('SIGTERM')
    throw error
  })
  if (!health.ok || health.data.protocolVersion !== 1 || !health.data.workspaceOpen) {
    child.kill('SIGTERM')
    throw new Error('Kernel health negotiation failed')
  }
  return { client, stop: () => stopKernel(child) }
}

async function waitForReady(child: KernelChild): Promise<ReadyMessage> {
  return await new Promise<ReadyMessage>((resolve, reject) => {
    const output = createInterface({ input: child.stdout })
    const timer = setTimeout(() => finish(new Error('Kernel startup timed out')), 10_000)
    const finish = (error?: Error, ready?: ReadyMessage): void => {
      clearTimeout(timer)
      output.close()
      child.off('error', onError)
      child.off('exit', onExit)
      if (error) { child.kill('SIGTERM'); reject(error) } else if (ready) resolve(ready)
    }
    const onError = (): void => finish(new Error('Kernel could not be started'))
    const onExit = (): void => finish(new Error('Kernel exited during startup'))
    child.once('error', onError)
    child.once('exit', onExit)
    output.once('line', (line) => {
      try {
        const value = JSON.parse(line) as Partial<ReadyMessage>
        if (value.type !== 'ready' || typeof value.address !== 'string' || value.protocolVersion !== 1) throw new Error()
        finish(undefined, value as ReadyMessage)
      } catch { finish(new Error('Kernel returned an invalid startup response')) }
    })
  })
}

async function stopKernel(child: KernelChild): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 3_000)
    child.once('exit', () => { clearTimeout(timer); resolve() })
  })
}
