import type { BoardCard } from '../types/card'

// The Kernel uses the same workspace-wide block identity on first binding.
export function generatedTodoTaskId(blockId: string): string {
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(blockId)))
  return 'todo-v1-' + encoded.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function taskFieldsFromTodoText(value: string, untitled = ''): { title: string; content: string } {
  const text = value.trim()
  const separator = text.search(/[|｜]/)
  if (separator >= 0) {
    const left = text.slice(0, separator).trim()
    const right = text.slice(separator + 1).trim()
    return { title: left || Array.from(right).slice(0, 10).join('') || untitled, content: right }
  }
  const title = Array.from(text).slice(0, 10).join('')
  return { title: title || untitled, content: title === text ? '' : text }
}

/**
 * A note edit may delete only the ordinary task that was generated for the
 * exact task-list block being removed.  A descriptive/manual binding, stale
 * block metadata, or a corrupt self-reference must never become authority to
 * delete another card (especially the owning note itself).
 */
export function isNoteGeneratedTaskOwnedByBlock(
  card: Pick<BoardCard, 'id' | 'kind' | 'cardType' | 'sourceNoteId' | 'sourceNoteBlockId' | 'sourceNoteMissing'>,
  noteId: string,
  blockId: string,
  taskId: string
): boolean {
  return card.id === taskId
    && card.id !== noteId
    && card.kind === 'task'
    && card.cardType !== 'note'
    && card.sourceNoteId === noteId
    && card.sourceNoteBlockId === blockId
    && card.sourceNoteMissing !== true
}

// Keep inline atoms and marks in their original slots. Match the Kernel's
// rune-based split, including surrogate pairs in titles.
export function distributeTodoText(runs: string[], next: string): string[] {
  const characters = Array.from(next)
  let offset = 0
  return runs.map((run, index) => {
    const end = index === runs.length - 1 ? characters.length : offset + Array.from(run).length
    const value = characters.slice(offset, end).join('')
    offset = end
    return value
  })
}
