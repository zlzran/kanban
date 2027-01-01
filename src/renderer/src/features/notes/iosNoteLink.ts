import { editorText } from './iosEditorText'
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'

function address(value: string) {
  if (!value || /[\s\u0000-\u001f]/.test(value)) return null
  const href = /^[a-z][\w+.-]*:/i.test(value) ? value : 'https://' + value
  try {
    const url = new URL(href)
    if (['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password) return href
    if (['mailto:', 'tel:'].includes(url.protocol) && url.pathname) return href
  } catch { return null }
  return null
}

export function editNoteLink(editor: Editor, open: (href: string) => void) {
  const { selection, doc } = editor.state
  if (!(selection instanceof TextSelection) || !selection.$from.sameParent(selection.$to) ||
      !selection.$from.parent.type.allowsMarkType(editor.schema.marks.link)) return false
  const current = editor.getAttributes('link').href as string | undefined
  const dialog = document.createElement('dialog')
  dialog.id = 'note-link'
  dialog.setAttribute('aria-label', editorText('链接', 'Link'))
  dialog.innerHTML = `<form>
    <header><button type="button">${editorText('取消', 'Cancel')}</button><strong>${editorText('链接', 'Link')}</strong><button type="submit">${editorText('应用', 'Apply')}</button></header>
    <label>${editorText('链接地址', 'URL')}<input inputmode="url" autocapitalize="off" spellcheck="false" autofocus placeholder="${editorText('输入链接地址', 'Enter a URL')}"></label>
    <div role="alert"></div>
    <footer><button type="button">${editorText('打开链接', 'Open link')}</button><button type="button">${editorText('移除', 'Remove')}</button></footer>
  </form>`
  const form = dialog.querySelector('form')!
  const input = form.querySelector('input')!
  const error = form.querySelector('[role=alert]')!
  const [cancel, , visit, remove] = Array.from(form.querySelectorAll('button'))
  input.value = current ?? ''
  remove.hidden = !current
  visit.hidden = !current || !address(current)
  input.oninput = () => { visit.hidden = !current || input.value !== current || !address(current) }
  cancel.onclick = () => dialog.close()
  dialog.onclose = () => dialog.remove()
  visit.onclick = () => {
    if (current && address(current)) { dialog.close(); open(current) }
  }
  function apply(value: string) {
    if (editor.isDestroyed || !editor.state.doc.eq(doc)) {
      error.textContent = editorText('笔记已更新，请取消后重新选择文字。', 'This note changed. Cancel and select the text again.')
      return
    }
    const href = address(value)
    if (!href && (value || !current)) {
      error.textContent = editorText('请输入有效的网页、邮件或电话链接。', 'Enter a valid web, email or phone link.')
      input.focus()
      return
    }
    const chain = editor.chain().setTextSelection({ from: selection.from, to: selection.to })
    if (current) chain.extendMarkRange('link')
    if (!href) chain.unsetLink()
    else if (selection.empty && !current) {
      chain.insertContent({ type: 'text', text: value, marks: [{ type: 'link', attrs: { href } }] })
        .command(({ tr }) => {
          tr.removeStoredMark(editor.schema.marks.link)
          return true
        })
    } else chain.setLink({ href })
    if (!chain.run()) {
      error.textContent = editorText('无法设置链接，请重新选择文字。', 'Select the text again to add a link.')
      return
    }
    dialog.close()
    editor.commands.focus()
  }
  remove.onclick = () => apply('')
  form.onsubmit = event => { event.preventDefault(); apply(input.value.trim()) }
  document.body.append(dialog)
  dialog.showModal()
  return true
}
