import { useState } from 'react'
import { captureWorkspaceGuard } from '../platform/electronWorkspaceRepository'

type Edit = { title: string; failed: boolean; active: () => boolean }

// Keep drafts out of the persisted model, version checks and undo history.
export function useTitleEdits() {
  const [edits, setEdits] = useState<Map<string, Edit> | null>(null)
  function display(id: string, saved: string): string {
    const edit = edits?.get(id)
    return edit?.active() && !edit.failed ? edit.title : saved
  }
  function draft(id: string, saved: string): string {
    const edit = edits?.get(id)
    return edit?.active() ? edit.title : saved
  }
  async function save(id: string, title: string, write: () => unknown): Promise<void> {
    const active = captureWorkspaceGuard()
    const edit = { title, failed: false, active }
    setEdits(current => new Map(current).set(id, edit))
    let saved = false
    try {
      saved = await write() !== false
    } catch {
      // The operation reports the failure. Offer the typed value on the next edit.
    }
    setEdits(current => {
      if (current?.get(id) !== edit) return current
      const next = new Map(current)
      if (saved || !active()) next.delete(id)
      else next.set(id, { ...edit, failed: true })
      return next.size ? next : null
    })
  }
  return { display, draft, save }
}
