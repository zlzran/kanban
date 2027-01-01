import { editorText } from './iosEditorText'
import type { Editor } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'

// Keep hits on the editor view. Never put highlights in the block document.
export function noteFindPanel(editor: Editor, beforeOpen: () => void) {
  const panel = document.createElement('section')
  panel.id = 'note-find'
  panel.hidden = true
  panel.setAttribute('role', 'search')
  panel.innerHTML = `<div><input type="search" placeholder="${editorText('查找正文', 'Find in note')}" aria-label="${editorText('查找正文', 'Find in note')}" enterkeyhint="search">` +
    `<output aria-live="polite"></output><button>${editorText('上一处', 'Previous')}</button><button>${editorText('下一处', 'Next')}</button></div>` +
    `<div><input placeholder="${editorText('替换为', 'Replace with')}" aria-label="${editorText('替换为', 'Replace with')}"><button>${editorText('替换', 'Replace')}</button><button>${editorText('全部替换', 'Replace all')}</button><button>${editorText('关闭', 'Close')}</button></div>`
  const [query, replacement] = Array.from(panel.querySelectorAll('input'))
  const [previous, next, replace, all, close] = Array.from(panel.querySelectorAll('button'))
  const counter = panel.querySelector('output')!
  for (const input of [query, replacement]) {
    input.autocapitalize = 'off'
    input.setAttribute('autocorrect', 'off')
    input.spellcheck = false
  }
  let index = 0
  let matches: { from: number; to: number }[] = []
  let confirmed = false
  function resetConfirmation() {
    confirmed = false
    all.textContent = editorText('全部替换', 'Replace all')
  }
  function scan() {
    matches = []
    if (!query.value || panel.hidden) return
    // Literal, case-insensitive, within individual text runs just like Mac.
    // Use the actual UTF-16 offsets so case folding cannot shift a replacement.
    const pattern = new RegExp(query.value.replace(/[.*+?^$()|[\]\\]/g, '\\$&'), 'giu')
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return
      for (const match of node.text.matchAll(pattern)) {
        const from = pos + match.index!
        matches.push({ from, to: from + match[0].length })
      }
    })
  }
  const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
    props: { decorations: state => plugin.getState(state) },
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, previous) => tr.docChanged ? DecorationSet.empty : tr.getMeta('noteFind') ?? previous
    }
  })
  editor.registerPlugin(plugin)
  function render(reveal = true) {
    resetConfirmation()
    const count = matches.length
    index = count ? Math.min(index, count - 1) : 0
    counter.textContent = query.value ? (count ? (index + 1) + '/' + count : '0/0') : ''
    previous.disabled = next.disabled = replace.disabled = all.disabled = !count
    const highlights = DecorationSet.create(editor.state.doc, matches.map(({ from, to }, i) =>
      Decoration.inline(from, to, { class: i === index ? 'find-hit find-current' : 'find-hit' })))
    editor.view.dispatch(editor.state.tr.setMeta('noteFind', highlights).setMeta('addToHistory', false))
    if (reveal && count) requestAnimationFrame(() =>
      editor.view.dom.querySelector('.find-current')?.scrollIntoView({ block: 'center' }))
  }
  function move(step: number) {
    if (!matches.length) return
    index = (index + step + matches.length) % matches.length
    render()
  }
  function change(every: boolean) {
    if (!matches.length || editor.view.composing) return
    if (every && !confirmed) {
      confirmed = true
      all.textContent = editorText('确认全部', 'Confirm all')
      return
    }
    const tr = closeHistory(editor.state.tr)
    const selected = every ? [...matches].reverse() : [matches[index]]
    for (const { from, to } of selected) tr.insertText(replacement.value, from, to)
    editor.view.dispatch(tr)
    render()
  }
  editor.on('update', () => {
    if (panel.hidden) return
    scan()
    render(false)
  })
  query.oninput = () => { index = 0; scan(); render() }
  replacement.oninput = resetConfirmation
  previous.onclick = () => move(-1)
  next.onclick = () => move(1)
  replace.onclick = () => change(false)
  all.onclick = () => change(true)
  close.onclick = () => {
    panel.hidden = true
    query.value = replacement.value = ''
    scan()
    render(false)
  }
  panel.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Escape') close.click()
    if (event.key === 'Enter') {
      event.preventDefault()
      move(event.shiftKey ? -1 : 1)
    }
  }
  Object.assign(window, { toggleNoteFind() {
    if (!panel.hidden) { close.click(); return }
    beforeOpen()
    panel.hidden = false
    render(false)
    query.focus()
  } })
  return panel
}
