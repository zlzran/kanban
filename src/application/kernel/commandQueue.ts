import { interactionTiming } from '../../shared/interactionTiming'
type Job = () => Promise<void>

// Only independent, version-guarded maintenance may be overtaken. Foreground
// reads and writes share a FIFO so reads cannot jump over submitted mutations.
export class KernelCommandQueue {
  private readonly foreground: Job[] = []
  private readonly maintenance: Job[] = []
  private readonly idle: Job[] = []
  private busy = false
  private burst = 0
  private maintenanceBurst = 0
  private closed = false
  private readonly waiters: Array<() => void> = []

  submit<T>(operation: () => Promise<T>, lane: 'foreground' | 'maintenance' | 'idle' = 'foreground'): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Kernel queue closed'))
    return new Promise<T>((resolve, reject) => {
      const queued = performance.now()
      this[lane].push(async () => {
        interactionTiming.record('queue', lane, queued)
        try { resolve(await operation()) } catch (error) { reject(error) }
      })
      if (!this.busy) {
        this.busy = true
        void Promise.resolve().then(() => this.pump())
      }
    })
  }

  close(): Promise<void> {
    this.closed = true
    return this.busy ? new Promise(resolve => this.waiters.push(resolve)) : Promise.resolve()
  }

  private async pump(): Promise<void> {
    let started = performance.now()
    while (this.foreground.length || this.maintenance.length || this.idle.length) {
      // Bound starvation in units of completed commands, never interrupt a transaction.
      // A long chain of already-resolved promises would otherwise monopolize
      // the main process and prevent new IPC input from reaching this queue.
      if (performance.now() - started >= 8) {
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        started = performance.now()
      }
      const warm = !this.foreground.length && this.idle.length && this.maintenanceBurst >= 4
      const background = !warm && this.maintenance.length > 0 && (!this.foreground.length || this.burst >= 8)
      this.burst = background || !this.maintenance.length ? 0 : this.burst + 1
      this.maintenanceBurst = background && this.idle.length ? this.maintenanceBurst + 1 : 0
      const job = background ? this.maintenance.shift() : this.foreground.shift() ?? this.idle.shift()
      await job!()
    }
    this.busy = false
    for (const done of this.waiters.splice(0)) done()
  }
}
