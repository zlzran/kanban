import { editorText } from './iosEditorText'
import type { Editor, JSONContent } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, type Node as PMNode } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { projectNoteBlockDocument } from '../../../../shared/utils/noteBlocks'
import { editorJsonToBlockDocument } from './noteBlockDocument'
import { taskBindingAttributes } from './noteEditorCore'

export function duplicateNode(node: PMNode) {
  const json: JSONContent = node.toJSON()
  function renew(item: JSONContent) {
    if (item.attrs) {
      item.attrs = { ...item.attrs }
      if (item.attrs.id) item.attrs.id = crypto.randomUUID()
      if (item.type === 'taskItem') {
        for (const key of Object.keys(taskBindingAttributes())) delete item.attrs[key]
      }
    }
    item.content?.forEach(renew)
  }
  renew(json)
  return node.type.schema.nodeFromJSON(json)
}

type Source = { parent: PMNode; index: number; start: number }

export function blockSelection(editor: Editor, copy: (text: string) => void) {
  const bar = document.createElement('div')
  bar.id = 'block-selection'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', editorText('批量编辑', 'Edit multiple blocks'))
  bar.hidden = true
  const count = document.createElement('span')
  bar.append(count)
  const selected = new Set<string>()
  let start = 0
  let anchor = ''
  let range = false
  let deleting = false
  let moving = false
  const active = () => !bar.hidden
  const parent = () => editor.state.doc.resolve(start).parent
  const children = () => parent().children
  const has = (node: PMNode) => selected.has(node.attrs.id)
  const textBlock = (node: PMNode) => ['paragraph', 'heading'].includes(node.type.name)
  function button(label: string, click: () => void) {
    const b = document.createElement('button')
    b.textContent = label
    b.type = 'button'
    b.onmousedown = e => e.preventDefault()
    b.onclick = click
    bar.append(b)
    return b
  }
  function exit() {
    if (!active()) return
    selected.clear()
    bar.hidden = true
    document.body.classList.remove('selecting-blocks')
    editor.setEditable(true, false)
  }
  function render() {
    const nodes = children()
    count.textContent = editorText('已选 ', 'Selected ') + selected.size
    deleting = false
    remove.textContent = editorText('删除', 'Delete')
    extend.setAttribute('aria-pressed', String(range))
    up.disabled = !nodes.some((n, i) => i > 0 && has(n) && !has(nodes[i - 1]))
    down.disabled = !nodes.some((n, i) => i + 1 < nodes.length && has(n) && !has(nodes[i + 1]))
    convert.disabled = !nodes.some(n => has(n) && textBlock(n))
    copyButton.textContent = editorText('复制 Markdown', 'Copy Markdown')
    for (const b of types) b.hidden = true
    editor.view.updateState(editor.state)
  }
  function enter(source: Source | null) {
    if (!source || editor.view.composing || active()) return false
    const node = source.parent.child(source.index)
    if (!node.attrs.id || !node.isBlock || ['details', 'table', 'tableRow'].includes(source.parent.type.name)) return false
    start = editor.state.doc.resolve(source.start).start()
    anchor = node.attrs.id
    selected.add(anchor)
    range = false
    editor.view.dom.blur()
    bar.hidden = false
    document.body.classList.add('selecting-blocks')
    editor.setEditable(false, false)
    render()
    bar.scrollLeft = 0
    return true
  }
  function choose(id: string) {
    if (range) {
      const ids = children().map(n => n.attrs.id)
      const a = ids.indexOf(anchor), b = ids.indexOf(id)
      for (const key of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(key)
      range = false
    } else if (!selected.delete(id)) {
      selected.add(id)
      anchor = id
    } else if (anchor === id) anchor = [...selected][0]
    if (!selected.size) exit()
    else render()
  }
  editor.registerPlugin(new Plugin({
    props: {
      decorations(state) {
        if (!active() || start > state.doc.content.size) return null
        const items: Decoration[] = []
        state.doc.resolve(start).parent.forEach((node, offset) => {
          items.push(Decoration.node(start + offset, start + offset + node.nodeSize, {
            class: has(node) ? 'batch-target batch-selected' : 'batch-target',
            'data-batch-id': node.attrs.id
          }))
        })
        return DecorationSet.create(state.doc, items)
      }
    }
  }))
  editor.view.dom.addEventListener('click', e => {
    if (!active()) return
    e.preventDefault()
    e.stopImmediatePropagation()
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-batch-id]')?.dataset.batchId
    if (id) choose(id)
  }, true)
  editor.on('transaction', ({ transaction }) => {
    if (active() && transaction.docChanged && !moving && !transaction.getMeta('bindingRefresh')) exit()
  })
  function apply(next: PMNode[], keep = false) {
    const before = children()
    const owner = parent()
    const tr = closeHistory(editor.state.tr)
    if (!next.length && ['bulletList', 'orderedList', 'taskList'].includes(owner.type.name)) {
      tr.deleteRange(start - 1, start + owner.content.size + 1)
    } else {
      if (!next.length) next.push(editor.schema.nodes.paragraph.create())
      const fragment = Fragment.fromArray(next)
      if (!owner.type.validContent(fragment)) return
      // Touch only the changed span, preserving adjacent node views and history.
      let first = 0, last = before.length, end = next.length, from = start, to = start + owner.content.size
      while (first < last && before[first] === next[first]) from += before[first++].nodeSize
      while (last > first && end > first && before[last - 1] === next[end - 1]) {
        to -= before[--last].nodeSize
        end--
      }
      if (from === to && end === first) return
      tr.replaceWith(from, to, next.slice(first, end))
    }
    if (!tr.docChanged) return
    const old = editor.state.doc
    moving = keep
    try { editor.view.dispatch(tr) } finally { moving = false }
    if (editor.state.doc === old) { render(); return }
    editor.view.dispatch(closeHistory(editor.state.tr))
    if (keep) {
      render()
      editor.view.dom.querySelector('.batch-selected')?.scrollIntoView({ block: 'nearest' })
    }
  }
  function move(delta: number) {
    const nodes = [...children()]
    for (let i = delta < 0 ? 1 : nodes.length - 2; i >= 0 && i < nodes.length; i -= delta) {
      if (has(nodes[i]) && !has(nodes[i + delta])) {
        const neighbor = nodes[i + delta]
        nodes[i + delta] = nodes[i]
        nodes[i] = neighbor
      }
    }
    apply(nodes, true)
  }
  button(editorText('完成', 'Done'), exit)
  document.addEventListener('keydown', e => {
    if (!active() || e.key !== 'Escape') return
    e.preventDefault()
    exit()
  })
  const extend = button(editorText('选范围', 'Select range'), () => { range = !range; render() })
  button(editorText('全选', 'Select all'), () => { children().forEach(n => selected.add(n.attrs.id)); range = false; render() })
  const up = button(editorText('上移', 'Move up'), () => move(-1))
  const down = button(editorText('下移', 'Move down'), () => move(1))
  const convert = button(editorText('转换类型', 'Change type'), () => {
    if (deleting) render()
    for (const b of types) b.hidden = !b.hidden
    if (!types[0].hidden) types[0].scrollIntoView({ inline: 'center', block: 'nearest' })
  })
  const types = Array.from({ length: 7 }, (_, level) => button(level ? 'H' + level : editorText('正文', 'Paragraph'), () => {
    const type = level ? editor.schema.nodes.heading : editor.schema.nodes.paragraph
    apply(children().map(n => has(n) && textBlock(n)
      ? type.create({ ...n.attrs, level }, n.content, n.marks) : n))
  }))
  button(editorText('复制块', 'Duplicate block'), () => apply(children().flatMap(n => has(n) ? [n, duplicateNode(n)] : [n])))
  const copyButton = button(editorText('复制 Markdown', 'Copy Markdown'), () => {
    if (deleting) render()
    const content = children().filter(has).map(n => n.toJSON())
    const doc = editorJsonToBlockDocument('clipboard', { type: 'doc', content })
    const { markdownProjection } = projectNoteBlockDocument(doc)
    if (markdownProjection) { copy(markdownProjection); copyButton.textContent = editorText('已复制', 'Copied') }
  })
  const remove = button(editorText('删除', 'Delete'), () => {
    if (!deleting) { render(); deleting = true; remove.textContent = editorText('确认删除 ' + selected.size + ' 块', 'Delete selected blocks (' + selected.size + ')?'); return }
    apply(children().filter(n => !has(n)))
  })
  remove.className = 'remove'
  return { bar, enter, exit }
}
