import { editorText } from './iosEditorText'
import type { Editor } from '@tiptap/core'
import { selectedRect } from '@tiptap/pm/tables'

// ProseMirror copies the original cell attributes to every split cell.
// Give only the new cells fresh identities before dispatching the transaction.
function splitWithFreshIds(editor: Editor) {
  const { tableStart, table, map, top, left } = selectedRect(editor.state)
  const original = tableStart + map.positionAt(top, left, table)
  const id = editor.state.doc.nodeAt(original)?.attrs.id
  if (!id) return
  editor.chain().focus().splitCell().command(({ tr }) => {
    const updated = tr.doc.nodeAt(tableStart - 1)
    if (!updated || updated.type.name !== 'table') return false
    updated.descendants((cell, offset) => {
      const pos = tableStart + offset
      if (pos !== original && cell.attrs.id === id && ['tableHeader', 'tableCell'].includes(cell.type.name)) {
        tr.setNodeMarkup(pos, undefined, {
          ...cell.attrs, id: null, blockName: null, blockAliases: [], blockMemo: null
        })
      }
    })
    return true
  }).run()
}

// A second tap defines the opposite corner without requiring a mouse drag.
export function tableTools(editor: Editor, toolbar: HTMLElement, closeHeadings: () => void) {
  const bar = document.createElement('div')
  bar.id = 'table-options'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', editorText('表格操作', 'Table actions'))
  bar.hidden = true
  function button(label: string, run: () => void) {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = label
    el.onmousedown = event => event.preventDefault()
    el.onclick = () => { closeHeadings(); run() }
    return el
  }
  const insert = button(editorText('表格', 'Table'), () => {
    if (!editor.isActive('table')) editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
  })
  toolbar.append(insert)
  let anchor: number | null = null
  function reset() {
    anchor = null
    range.setAttribute('aria-pressed', 'false')
    range.textContent = editorText('选范围', 'Select range')
  }
  const range = button(editorText('选范围', 'Select range'), () => {
    if (anchor) { reset(); return }
    const { $from } = editor.state.selection
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = editor.view.nodeDOM($from.before(depth))
      if (node instanceof HTMLTableCellElement) {
        anchor = $from.before(depth)
        editor.commands.setCellSelection({ anchorCell: anchor, headCell: anchor })
        range.setAttribute('aria-pressed', 'true')
        range.textContent = editorText('点选结束格', 'Tap last cell')
        return
      }
    }
  })
  bar.append(range)
  editor.view.dom.addEventListener('mousedown', event => {
    if (anchor && event.target instanceof Element && event.target.closest('th,td')) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, true)
  editor.view.dom.addEventListener('click', event => {
    if (!anchor) return
    const start = editor.view.nodeDOM(anchor)
    const end = event.target instanceof Element ? event.target.closest('th,td') : null
    reset()
    if (!(start instanceof Element) || !start.isConnected || !end || start.closest('table') !== end.closest('table')) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const position = (cell: Element) => editor.view.posAtDOM(cell, 0) - 1
    editor.commands.setCellSelection({ anchorCell: position(start), headCell: position(end) })
  }, true)

  const actions = [
    [editorText('合并单元格', 'Merge cells'), 'mergeCells'], [editorText('拆分单元格', 'Split cell'), 'splitCell'],
    [editorText('上方加行', 'Row above'), 'addRowBefore'], [editorText('下方加行', 'Row below'), 'addRowAfter'],
    [editorText('左侧加列', 'Column left'), 'addColumnBefore'], [editorText('右侧加列', 'Column right'), 'addColumnAfter'],
    [editorText('表头行', 'Header row'), 'toggleHeaderRow'], [editorText('表头列', 'Header column'), 'toggleHeaderColumn'], [editorText('表头格', 'Header cell'), 'toggleHeaderCell'],
    [editorText('删除行', 'Delete row'), 'deleteRow'], [editorText('删除列', 'Delete column'), 'deleteColumn'], [editorText('删除表格', 'Delete table'), 'deleteTable']
  ] as const
  let pending: HTMLButtonElement | null = null
  function cancelDelete() {
    if (pending) pending.textContent = pending.dataset.label!
    pending = null
  }
  const items = actions.map(([label, command]) => {
    const destructive = command.startsWith('delete')
    const el = button(label, () => {
      reset()
      if (destructive && pending !== el) {
        cancelDelete()
        pending = el
        el.textContent = editorText('确认', 'Confirm ') + label
        return
      }
      cancelDelete()
      if (command === 'splitCell') splitWithFreshIds(editor)
      else editor.chain().focus()[command]().run()
    })
    el.dataset.label = label
    if (destructive) el.className = 'remove'
    bar.append(el)
    return { command, el }
  })
  function refresh() {
    const active = editor.isActive('table')
    bar.hidden = !active
    insert.hidden = active
    if (!active) { reset(); return }
    const can = editor.can()
    for (const { command, el } of items) el.disabled = !can[command]()
  }
  editor.on('transaction', ({ transaction }) => {
    if (transaction.docChanged || transaction.selectionSet) {
      cancelDelete()
      if (transaction.docChanged) reset()
      refresh()
    }
  })
  editor.on('blur', () => { reset(); cancelDelete() })
  refresh()
  return bar
}
