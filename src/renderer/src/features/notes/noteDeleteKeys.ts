import type { EditorView } from '@tiptap/pm/view'

// A held key belongs to its original text block. A dialog can take focus
// between keydown and keyup, so start a new sequence only on a fresh press.
type Press = { key: string; todo: number | null; stopped: boolean }
const presses = new WeakMap<EditorView, Press>()

function todoPosition(view: EditorView): number | null {
  const { $from } = view.state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === 'taskItem') return $from.before(depth)
  }
  return null
}

export const noteDeleteKeys = {
  keydown(view: EditorView, event: KeyboardEvent): boolean {
    const key = event.key
    if (key !== 'Backspace' && key !== 'Delete') return false
    event.stopPropagation()
    if (event.isComposing || view.composing || event.keyCode === 229) return false
    const todo = todoPosition(view)
    const { empty, $from } = view.state.selection
    const boundary = todo !== null && (key === 'Backspace'
      ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size)
    if (!event.repeat) {
      presses.set(view, { key, todo, stopped: boundary || !empty })
      return false
    }
    const press = presses.get(view)
    if (press && press.key === key && !press.stopped && empty && todo === press.todo && !boundary) return false
    presses.set(view, { key, todo, stopped: true })
    event.preventDefault()
    return true
  },
  keyup(view: EditorView, event: KeyboardEvent): boolean {
    if (presses.get(view)?.key === event.key) presses.delete(view)
    return false
  }
}
