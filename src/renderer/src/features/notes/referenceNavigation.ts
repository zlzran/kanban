export type ReferenceNavigationTarget = {
  targetType: 'note' | 'note_block' | 'card'
  targetId: string
  taskSource?: { noteId?: string | null; missing?: boolean; beforeOpen?: () => void }
}

type BlockReveal = { noteId: string; blockId: string }

let pendingBlockReveal: BlockReveal | null = null

export function navigateToReference(target: ReferenceNavigationTarget): void {
  window.dispatchEvent(new CustomEvent<ReferenceNavigationTarget>('yishankanban:navigate-reference', { detail: target }))
}

export function notifyReferenceRelationsChanged(): void {
  window.dispatchEvent(new Event('yishankanban:reference-relations-changed'))
}

export function requestBlockReveal(noteId: string, blockId: string): void {
  pendingBlockReveal = { noteId, blockId }
  window.dispatchEvent(new CustomEvent<BlockReveal>('yishankanban:reveal-note-block', { detail: pendingBlockReveal }))
}

export function pendingRevealForNote(noteId: string): BlockReveal | null {
  return pendingBlockReveal?.noteId === noteId ? pendingBlockReveal : null
}

export function finishBlockReveal(noteId: string, blockId: string): void {
  if (pendingBlockReveal?.noteId === noteId && pendingBlockReveal.blockId === blockId) pendingBlockReveal = null
}
