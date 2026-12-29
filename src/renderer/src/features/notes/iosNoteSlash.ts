import type { ChainedCommands, Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { editMath } from './iosNoteMath'

type Action = [string, string, (chain: ChainedCommands) => ChainedCommands, (() => void)?]

export function slashBar(editor: Editor, pick: (kind: string) => void) {
  const bar = document.createElement('div')
  bar.id = 'slash-options'
  bar.hidden = true
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '插入内容块')
  const actions: Action[] = [
    ['正文', 'paragraph', c => c.setParagraph()],
    ...([1, 2, 3, 4, 5, 6] as const).map((level): Action => [
      '一二三四五六'[level - 1] + '级标题', 'heading' + level + ' h' + level, c => c.setHeading({ level })
    ]),
    ['无序列表', 'bulletList', c => c.toggleBulletList()],
    ['有序列表', 'orderedList', c => c.toggleOrderedList()],
    ['待办列表', 'taskList', c => c.toggleTaskList()],
    ['引用块', 'blockquote', c => c.toggleBlockquote()],
    ['代码块', 'codeBlock', c => c.toggleCodeBlock()],
    ['分隔线', 'horizontalRule', c => c.setHorizontalRule()],
    ['表格', 'table', c => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true })],
    ['折叠块', 'details', c => c.setDetails()],
    ['块公式', 'blockMath', c => c, () => editMath(editor, 'block')],
    ['行内公式', 'inlineMath', c => c, () => editMath(editor, 'inline')],
    ['图片', 'image', c => c, () => pick('image')],
    ['插入内容引用', 'reference', c => c, () => pick('reference')]
  ]
  function match() {
    const selection = editor.state.selection
    const { $from } = selection
    if (!(selection instanceof TextSelection) || !selection.empty || !$from.parent.isTextblock ||
        $from.parent.type.spec.code || editor.isActive('code')) return
    const text = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
    const hit = /^\s*[/／]([^\s/／]*)$/.exec(text)
    if (!hit) return
    return { query: hit[1].toLowerCase(), from: $from.pos - hit[1].length - 1, to: $from.pos }
  }
  let selected = 0
  let previous: string | undefined
  function run(action: Action) {
    const range = match()
    if (!range || range.query !== previous || editor.view.composing) return
    const span = { from: range.from, to: range.to }
    if (!action[2](editor.can().chain().deleteRange(span)).run()) return
    const chain = editor.chain().deleteRange(span)
    const command = action[2](chain)
    if (!action[3]) command.focus()
    if (command.run()) action[3]?.()
  }
  function button(label: string, click: () => void) {
    const item = document.createElement('button')
    item.textContent = label
    item.onmousedown = event => event.preventDefault()
    item.onclick = click
    bar.append(item)
    return item
  }
  const close = button('关闭', () => { bar.hidden = true })
  const buttons = actions.map(action => button(action[0], () => run(action)))
  let visible: HTMLButtonElement[] = []
  function highlight() {
    visible.forEach((item, i) => item.setAttribute('aria-pressed', String(i === selected)))
  }
  function refresh() {
    const query = match()?.query
    if (query === previous) return
    previous = query
    bar.hidden = true
    if (query === undefined) return
    selected = 0
    visible = buttons.filter((item, i) => {
      const [label, key] = actions[i]
      item.hidden = !(label + ' ' + key).toLowerCase().includes(query)
      return !item.hidden
    })
    bar.hidden = !visible.length
    highlight()
    bar.scrollLeft = 0
  }
  editor.on('transaction', refresh)
  editor.view.dom.addEventListener('keydown', event => {
    if (bar.hidden || event.isComposing || editor.view.composing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
    if (!['Escape', 'Enter', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.key === 'Escape') close.click()
    else if (event.key === 'Enter') visible[selected].click()
    else {
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length
      highlight()
      visible[selected].scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, true)
  return bar
}
