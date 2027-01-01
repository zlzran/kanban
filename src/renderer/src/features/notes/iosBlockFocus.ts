import { editorText } from './iosEditorText'
import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

type Scope = { id: string; pos: number; end: number; decorations: DecorationSet }
const key = new PluginKey<Scope | null>('iosBlockFocus')

function scope(doc: PMNode, pos: number): Scope | null {
  const node = doc.nodeAt(pos)
  if (!node?.isBlock || !node.attrs.id) return null
  const path = doc.resolve(pos)
  const hidden: Decoration[] = []
  for (let depth = 0; depth <= path.depth; depth++) {
    if (depth && ['listItem', 'taskItem'].includes(path.node(depth).type.name)) {
      hidden.push(Decoration.node(path.before(depth), path.after(depth), { class: 'focus-ancestor' }))
    }
    const start = path.start(depth)
    path.node(depth).forEach((child, offset, index) => {
      if (index !== path.index(depth)) {
        hidden.push(Decoration.node(start + offset, start + offset + child.nodeSize, { class: 'outside-focus' }))
      }
    })
  }
  return { id: node.attrs.id, pos, end: pos + node.nodeSize, decorations: DecorationSet.create(doc, hidden) }
}

// Keep the whole document mounted. A join at the first/last visible character
// must not consume a hidden sibling, even with the iOS software keyboard.
export function blockFocus(editor: Editor) {
  const bar = document.createElement('nav')
  bar.id = 'block-path'
  bar.hidden = true
  bar.setAttribute('aria-label', editorText('块路径', 'Block path'))
  const trail = document.createElement('div')
  const current = () => key.getState(editor.state)
  function show(pos: number | null) {
    const tr = closeHistory(editor.state.tr).setMeta(key, pos).setMeta('addToHistory', false)
    editor.view.dispatch(tr.scrollIntoView())
    return true
  }
  function exit() {
    if (current()) show(null)
  }
  function button(label: string, action: () => void) {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = label
    el.onmousedown = e => e.preventDefault()
    el.onclick = action
    return el
  }
  bar.append(button(editorText('完整笔记', 'Full note'), exit), trail)
  function render() {
    const focus = current()
    bar.hidden = !focus
    editor.view.dom.classList.toggle('focused-block', !!focus)
    if (!focus) { trail.replaceChildren(); return }
    const path = editor.state.doc.resolve(focus.pos)
    const positions = Array.from({ length: path.depth }, (_, i) => path.before(i + 1))
    positions.push(focus.pos)
    const labels: Record<string, string> = {
      bulletList: editorText('无序列表', 'Bulleted list'), orderedList: editorText('有序列表', 'Numbered list'), taskList: editorText('待办列表', 'To-do list'), listItem: editorText('列表项', 'List item'), taskItem: editorText('待办项', 'To-do item')
    }
    trail.replaceChildren()
    for (const pos of positions) {
      const node = editor.state.doc.nodeAt(pos)
      if (!node?.attrs.id) continue
      const list = ['bulletList', 'orderedList', 'taskList'].includes(node.type.name)
      const title = list ? labels[node.type.name] : (node.firstChild?.isTextblock ? node.firstChild : node).textContent.trim()
      const name = node.attrs.blockName || title || labels[node.type.name] || editorText('内容块', 'Block')
      const el = button(Array.from(String(name)).slice(0, 36).join(''), () => show(pos))
      if (pos === focus.pos) el.setAttribute('aria-current', 'location')
      trail.append(el)
    }
    trail.scrollLeft = trail.scrollWidth
  }
  // Handle scoped select-all before the global editor shortcuts.
  editor.registerPlugin(new Plugin<Scope | null>({
    key,
    state: {
      init: () => null,
      apply(tr, previous) {
        const pos = tr.getMeta(key)
        if (pos !== undefined) return pos === null ? null : scope(tr.doc, pos)
        if (!previous || isHistoryTransaction(tr)) return null
        if (!tr.docChanged) return previous
        const start = tr.mapping.map(previous.pos, -1)
        if (start >= tr.doc.content.size || tr.doc.nodeAt(start)?.attrs.id !== previous.id) return null
        const next = scope(tr.doc, start)
        return next && tr.selection.from >= start && tr.selection.to <= next.end ? next : null
      }
    },
    filterTransaction(tr, state) {
      const focus = key.getState(state)
      if (!focus || isHistoryTransaction(tr) || tr.getMeta('bindingRefresh') || tr.getMeta(key) !== undefined) return true
      if (!tr.docChanged) return !tr.selectionSet || (tr.selection.from >= focus.pos && tr.selection.to <= focus.end)
      let { pos, end } = focus
      for (const map of tr.mapping.maps) {
        let crosses = false
        map.forEach((from, to) => { if (from < pos || to > end) crosses = true })
        if (crosses) return false
        pos = map.map(pos, -1)
        end = map.map(end, 1)
      }
      return true
    },
    props: {
      decorations: state => key.getState(state)?.decorations,
      handleKeyDown(view, event) {
        const focus = current()
        if (!focus || event.isComposing) return false
        if (event.key === 'Escape') { exit(); return true }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
          const doc = view.state.doc
          const first = Selection.near(doc.resolve(focus.pos + 1))
          const last = Selection.near(doc.resolve(focus.end - 1), -1)
          if (first instanceof TextSelection && last instanceof TextSelection) {
            view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, first.from, last.to)))
          }
          return true
        }
        return false
      }
    },
    view: () => ({ update(view, prev) {
      if (key.getState(view.state) !== key.getState(prev)) render()
    } })
  }), (plugin, plugins) => [plugin, ...plugins])
  return {
    bar, exit, current,
    enter(start?: number) {
      const selection = editor.state.selection
      const pos = selection instanceof NodeSelection && selection.node.isBlock ? selection.from : start
      if (pos === undefined || !editor.state.doc.nodeAt(pos)?.attrs.id) return false
      if (selection.to > pos + editor.state.doc.nodeAt(pos)!.nodeSize) return false
      return show(pos)
    }
  }
}
