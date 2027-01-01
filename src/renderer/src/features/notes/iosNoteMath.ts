import { editorText } from './iosEditorText'
import type { Editor } from '@tiptap/core'
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics'
import katex from 'katex'

// WebKit lays out MathML offline without external fonts or stylesheets.
const options = { output: 'mathml' as const, trust: false, maxSize: 20 }
type Kind = 'inline' | 'block'

export function mathExtensions(getEditor: () => Editor) {
  return [
    InlineMath.configure({
      katexOptions: options,
      onClick: (_, pos) => editMath(getEditor(), 'inline', pos)
    }),
    BlockMath.configure({
      katexOptions: { ...options, displayMode: true },
      onClick: (_, pos) => editMath(getEditor(), 'block', pos)
    })
  ]
}

export function editMath(editor: Editor, kind: Kind, pos?: number) {
  const { doc, selection } = editor.state
  const inline = kind === 'inline'
  const title = inline ? editorText('行内公式', 'Inline math') : editorText('块公式', 'Display math')
  const dialog = document.createElement('dialog')
  dialog.id = 'note-math'
  dialog.setAttribute('aria-label', title)
  dialog.innerHTML = `<form>
    <header><button type="button">${editorText('取消', 'Cancel')}</button><strong>${title}</strong><button type="submit">${editorText('应用', 'Apply')}</button></header>
    <label>${editorText('LaTeX 公式', 'LaTeX formula')}<textarea rows="3" autofocus autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="${editorText('例如 E=mc^2', 'e.g. E=mc^2')}"></textarea></label>
    <div role="alert"></div>
    <div class="math-preview"></div>
  </form>`
  const form = dialog.querySelector('form')!
  const input = form.querySelector('textarea')!
  const preview = form.querySelector<HTMLElement>('.math-preview')!
  const error = form.querySelector('[role=alert]')!
  input.value = pos === undefined ? '' : doc.nodeAt(pos)?.attrs.latex ?? ''
  function render() {
    preview.replaceChildren()
    error.textContent = ''
    if (!input.value.trim()) return false
    try {
      katex.render(input.value.trim(), preview, { ...options, displayMode: !inline })
      return true
    } catch {
      error.textContent = editorText('请检查公式中的命令和括号。', 'Check the commands and brackets in the formula.')
      return false
    }
  }
  input.oninput = render
  form.querySelector('button')!.onclick = () => dialog.close()
  dialog.onclose = () => dialog.remove()
  form.onsubmit = event => {
    event.preventDefault()
    if (!render()) {
      if (!input.value.trim()) error.textContent = editorText('请输入公式。', 'Enter a formula.')
      return
    }
    if (editor.isDestroyed || !doc.eq(editor.state.doc)) {
      error.textContent = editorText('笔记已更新，请取消后重新选择位置。', 'This note changed. Cancel and choose the position again.')
      return
    }
    if (pos === undefined && (selection.$from.parent.type.spec.code ||
        (inline && !selection.$from.parent.type.contentMatch.matchType(editor.schema.nodes.inlineMath)))) {
      error.textContent = editorText('请在正文中选择插入位置。', 'Choose where to insert it in the note.')
      return
    }
    const latex = input.value.trim()
    const commands = editor.commands
    const ok = pos !== undefined
      ? inline ? commands.updateInlineMath({ latex, pos }) : commands.updateBlockMath({ latex, pos })
      : inline ? commands.insertInlineMath({ latex, pos: selection.from }) : commands.insertBlockMath({ latex, pos: selection.from })
    if (!ok) {
      error.textContent = editorText('请在正文中选择插入位置。', 'Choose where to insert it in the note.')
      return
    }
    dialog.close()
    editor.commands.focus()
  }
  document.body.append(dialog)
  render()
  dialog.showModal()
  return true
}
