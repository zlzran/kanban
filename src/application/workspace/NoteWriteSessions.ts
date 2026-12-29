import type { WriteBarrier } from './WriteBarrier'

type SessionWrite = { key: object; pending?: Promise<unknown> }

/** A retry or explicit discard can resolve only the draft that failed. */
export class NoteWriteSessions {
  private readonly notes = new Map<string, Map<object | undefined, SessionWrite>>()

  constructor(private readonly barrier: WriteBarrier) {}

  track<T>(noteId: string, session: object | undefined, write: Promise<T>): Promise<T> {
    const sessions = this.notes.get(noteId) ?? new Map<object | undefined, SessionWrite>()
    this.notes.set(noteId, sessions)
    const entry = sessions.get(session) ?? { key: {} }
    sessions.set(session, entry)
    entry.pending = write
    void write.then(() => {
      if (entry.pending !== write) return
      sessions.delete(session)
      if (!sessions.size) this.notes.delete(noteId)
    }, () => {
      if (entry.pending === write) entry.pending = undefined
    })
    return this.barrier.track(write, entry.key)
  }

  async wait(noteId: string): Promise<void> {
    while (this.notes.has(noteId)) {
      const writes = Array.from(this.notes.get(noteId)!.values(), entry => entry.pending)
      if (writes.some(write => !write)) throw new Error('Unresolved note draft')
      await Promise.allSettled(writes)
    }
  }

  /** Called only after the user chose a replacement and it loaded successfully. */
  discard(noteId: string, session: object): void {
    const sessions = this.notes.get(noteId)
    const entry = sessions?.get(session)
    if (!sessions || !entry) return
    if (entry.pending) throw new Error('Note save still pending')
    this.barrier.discardFailure(entry.key)
    sessions.delete(session)
    if (!sessions.size) this.notes.delete(noteId)
  }
}
