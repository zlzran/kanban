import { currentDatabase, database } from './connection'

// Preserve IPC order across lock retries, but never replay a preference into a
// different workspace. Only synchronous writes can run inside the pragma scope.
const tails = new WeakMap<ReturnType<typeof currentDatabase>, Promise<boolean>>()

export function queueLocalPreference(write: () => boolean): Promise<boolean> {
  const target = currentDatabase()
  const run = async (): Promise<boolean> => {
    for (let attempt = 0; ; attempt++) {
      if (database !== target) return false
      const timeout = Number(target.prepare('PRAGMA busy_timeout').get()?.timeout ?? 0)
      try {
        target.exec('PRAGMA busy_timeout=0')
        return write()
      } catch (error) {
        const code = Number((error as { errcode?: number }).errcode) & 255
        if ((code !== 5 && code !== 6) || attempt >= 32) throw error
      } finally {
        target.exec(`PRAGMA busy_timeout=${timeout}`)
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(250, 10 * 2 ** attempt)))
    }
  }
  const previous = tails.get(target)
  const result = previous ? previous.then(run, run) : run()
  tails.set(target, result)
  return result
}
