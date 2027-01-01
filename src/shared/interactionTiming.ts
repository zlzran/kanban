// Labels are static call-site names. Never pass a URL, entity ID, input or error.
export interface TimingSample {
  stage: 'frame' | 'ipc' | 'queue' | 'kernel' | 'longtask' | 'feedback'
  operation: string
  at: number
  ms: number
}
export class TimingBuffer {
  private readonly rows: TimingSample[] = []
  private count = 0
  constructor(private readonly sampleAll = false) {}
  record(stage: TimingSample['stage'], operation: string, start: number, end = performance.now()): void {
    const ms = end - start
    if (!Number.isFinite(ms) || ms < 0) return
    if (!this.sampleAll && ms < 16 && ++this.count % 32 !== 0 && stage !== 'feedback') return
    if (this.rows.length === 128) this.rows.shift()
    this.rows.push({ stage, operation, at: performance.timeOrigin + start, ms })
  }
  snapshot(): TimingSample[] { return this.rows.map(row => ({ ...row })) }
}
export const interactionTiming = new TimingBuffer()
