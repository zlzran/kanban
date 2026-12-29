import type { SaveNoteBlockDocumentInput, StoredNoteDocument } from '../../../../shared/types'
import { captureWorkspaceGuard } from '../../platform/electronWorkspaceRepository'

export interface DetachedDraft {
  fromJournal?: boolean
  session: object
  input: SaveNoteBlockDocumentInput
  base: StoredNoteDocument['document']
}

const leaving = new Map<string, Set<Promise<void>>>()
const failed = new Map<string, Map<object, DetachedDraft>>()

// Memory only. Never put a draft, attachment URL or task in shared preferences.
export function retainIfSaveFails(noteId: string, draft: DetachedDraft, save: Promise<void>): void {
  const active = captureWorkspaceGuard()
  const pending = leaving.get(noteId) ?? new Set()
  leaving.set(noteId, pending)
  const settled = save.catch(() => {
    if (!active()) return
    const drafts = failed.get(noteId) ?? new Map()
    drafts.set(draft.session, draft)
    failed.set(noteId, drafts)
  }).finally(() => {
    pending.delete(settled)
    if (!pending.size && leaving.get(noteId) === pending) leaving.delete(noteId)
  })
  pending.add(settled)
}

export async function waitForDetachedDraft(noteId: string): Promise<void> {
  await Promise.all(leaving.get(noteId) ?? [])
}

export function takeDetachedDraft(noteId: string): DetachedDraft | undefined {
  const drafts = failed.get(noteId)
  const draft = drafts?.values().next().value
  if (draft && drafts) {
    drafts.delete(draft.session)
    if (!drafts.size) failed.delete(noteId)
  }
  return draft
}

window.addEventListener('yishankanban:workspace-switched', () => {
  leaving.clear()
  failed.clear()
})
