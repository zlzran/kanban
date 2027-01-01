import { editorText } from './iosEditorText'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection } from '@tiptap/pm/state'

export function editBlockProperties(editor: Editor, blockStart?: number) {
  const selection = editor.state.selection
  const pos = selection instanceof NodeSelection && selection.node.attrs.id ? selection.from : blockStart
  if (pos === undefined) return false
  const block = editor.state.doc.nodeAt(pos)
  if (!block?.attrs.id || !('blockName' in block.attrs)) return false

  const dialog = document.createElement('dialog')
  dialog.id = 'block-properties'
  dialog.setAttribute('aria-labelledby', 'block-properties-title')
  dialog.innerHTML = `<form>
    <header><button type="button">${editorText('取消', 'Cancel')}</button><strong id="block-properties-title">${editorText('块属性', 'Block properties')}</strong><button type="submit">${editorText('完成', 'Done')}</button></header>
    <label>${editorText('名称', 'Name')}<input name="title" maxlength="120" autofocus></label>
    <label>${editorText('别名', 'Aliases')}<input name="aliases" placeholder="${editorText('用逗号分隔', 'Separate with commas')}"></label>
    <label>${editorText('备注', 'Notes')}<textarea name="memo" maxlength="1000" rows="3"></textarea></label>
    <div role="alert"></div>
  </form>`
  const form = dialog.querySelector('form')!
  const [title, aliases] = Array.from(form.querySelectorAll('input'))
  const memo = form.querySelector('textarea')!
  const error = form.querySelector('[role=alert]')!
  title.value = block.attrs.blockName ?? ''
  const initialAliases = (block.attrs.blockAliases as string[]).join(', ')
  aliases.value = initialAliases
  memo.value = block.attrs.blockMemo ?? ''
  form.querySelector('button')!.onclick = () => dialog.close()
  dialog.onclose = () => dialog.remove()
  form.onsubmit = event => {
    event.preventDefault()
    const values = aliases.value === initialAliases ? block.attrs.blockAliases as string[]
      : [...new Set(aliases.value.split(/[,，]/).map(part => part.trim()).filter(Boolean))]
    if (values.length > 20 || values.some(value => value.length > 120)) {
      error.textContent = editorText('最多填写 20 个别名，每个别名最多 120 个字符。', 'Enter up to 20 aliases of at most 120 characters each.')
      aliases.focus()
      return
    }
    // A binding refresh can update attributes while the form is open.
    const current = pos < editor.state.doc.content.size ? editor.state.doc.nodeAt(pos) : null
    if (!current || current.attrs.id !== block.attrs.id || current.type !== block.type) {
      error.textContent = editorText('内容块已变动，请取消后重新打开。', 'This block changed. Cancel and reopen it.')
      return
    }
    const attrs = { ...current.attrs, blockName: title.value.trim() || null,
      blockAliases: values, blockMemo: memo.value.trim() || null }
    if (!current.hasMarkup(current.type, attrs, current.marks)) {
      editor.view.dispatch(closeHistory(editor.state.tr).setNodeMarkup(pos, undefined, attrs, current.marks))
    }
    dialog.close()
  }
  document.body.append(dialog)
  dialog.showModal()
  return true
}
