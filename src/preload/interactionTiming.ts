import { ipcRenderer } from 'electron'
import { TimingBuffer, type TimingSample } from '../shared/interactionTiming'

const timings = new TimingBuffer(process.env.YISHANKANBAN_E2E === '1')

export async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const start = performance.now()
  try { return await ipcRenderer.invoke(channel, ...args) }
  finally { timings.record('ipc', channel, start) }
}

export async function interactionSamples(): Promise<TimingSample[]> {
  const main: TimingSample[] = await ipcRenderer.invoke('diagnostics:interaction-samples')
  return [...main, ...timings.snapshot()].sort((a, b) => a.at - b.at)
}

// Capture the next frame separately from the eventual authoritative response.
for (const event of ['click', 'input', 'drop'] as const) {
  window.addEventListener(event, e => {
    if (document.hidden || !(e.target instanceof Element)) return
    const start = e.timeStamp
    const target = e.target.closest('.status-check,.project-tab,.card-item,.board-column,[contenteditable]')
    const action = target?.matches('.status-check') ? 'status'
      : target?.matches('.project-tab') ? 'project'
      : target?.matches('[contenteditable]') ? 'editor' : event
    requestAnimationFrame(() => timings.record('frame', action, start))
    if (event !== 'click' || action !== 'status') return
    const row = target?.closest('.card-item')
    if (!row?.parentElement) return
    // Watch just the row and its siblings. Dialog cancellation or a filter
    // retaining completed cards must not leave an observer behind.
    const observer = new MutationObserver(() => {
      if (row.isConnected) return
      timings.record('feedback', 'row-detached', start)
      observer.disconnect()
      clearTimeout(timeout)
    })
    observer.observe(row.parentElement, { childList: true })
    const timeout = setTimeout(() => observer.disconnect(), 5000)
  }, { capture: true, passive: true })
}
if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) timings.record('longtask', 'renderer', e.startTime, e.startTime + e.duration)
  }).observe({ type: 'longtask' })
}
