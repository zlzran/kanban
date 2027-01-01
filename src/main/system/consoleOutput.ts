import type { Writable } from 'node:stream'

// A development terminal can disappear while the Electron app stays open.
// Error events from the console must never be logged back to that console.
export function guardConsoleOutput(stream: Writable): void {
  let detached = false
  function onError(error: NodeJS.ErrnoException): void {
    if (error.code === 'EIO' || error.code === 'EPIPE') {
      detached = true
      return
    }
    if (detached && error.code === 'ERR_STREAM_DESTROYED') return
    // Preserve Node's normal behavior for unrelated errors and other listeners.
    if (stream.listenerCount('error') === 1) throw error
  }
  stream.on('error', onError)
}
