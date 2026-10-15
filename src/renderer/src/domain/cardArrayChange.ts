import type { BoardCard } from '../../../shared/types'

export type CardArrayChange =
  | { kind: 'unchanged' }
  | { kind: 'single-card'; cardId: string }
  | { kind: 'append'; added: BoardCard[] }
  | { kind: 'structural' }

/** Classify immutable card-array replacements without out-of-band markers. */
export function classifyCardArrayChange(previous: readonly BoardCard[], next: readonly BoardCard[]): CardArrayChange {
  if (next.length > previous.length) {
    for (let index = 0; index < previous.length; index += 1) {
      if (previous[index] !== next[index]) return { kind: 'structural' }
    }
    return { kind: 'append', added: next.slice(previous.length) }
  }
  if (next.length !== previous.length) return { kind: 'structural' }

  let changedCardId: string | null = null
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] === next[index]) continue
    if (previous[index].id !== next[index].id || changedCardId) return { kind: 'structural' }
    changedCardId = next[index].id
  }
  return changedCardId ? { kind: 'single-card', cardId: changedCardId } : { kind: 'unchanged' }
}

