import { expect, test } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

test('Backspace from the following list item stops after the image before deleting it', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await mainPage.evaluate(async note => {
    await window.api.createCards([note])
    await window.api.saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'list', type: 'bullet_list', children: [{
          id: 'item', type: 'list_item', children: [{
            id: 'pic', type: 'image', props: { src: 'yishankanban-attachment://image/test.png', ratio: .5 }
          }]
        }]
      }] },
      expectedRevision: 0, markdownProjection: '', plainTextProjection: ''
    })
  }, cardFixture({ id: 'image-note', boardId, title: '图片退格', kind: 'note', cardType: 'note', contentMode: 'note' }))
  await mainPage.reload()
  await openProjectView(mainPage, '笔记视图')
  await mainPage.locator('[data-notes-note-id="image-note"]').click()
  const editor = mainPage.locator('.note-block-prosemirror')
  const image = editor.locator('li img[data-id="pic"]')
  await image.click()
  await mainPage.keyboard.press('Enter')
  await expect(editor.locator('li')).toHaveCount(2)
  await mainPage.keyboard.insertText('保留文字')
  // Place the caret explicitly. The hidden Electron window may not receive
  // macOS menu accelerators while another test window is closing.
  await editor.locator('li').last().locator('p').evaluate(p => {
    window.getSelection()?.collapse(p.firstChild, 0)
  })
  await expect.poll(() => editor.evaluate(() => window.getSelection()?.anchorOffset)).toBe(0)
  await mainPage.keyboard.press('Backspace')
  await expect(image).toHaveClass(/note-image-caret/)
  expect(await image.evaluate(img => {
    const sel = window.getSelection()
    return sel?.anchorNode?.childNodes[sel.anchorOffset - 1] === img
  })).toBe(true)
  await mainPage.keyboard.insertText('字')
  await expect(editor.locator('li').first()).toContainText('字')
  await mainPage.keyboard.press('Backspace')
  await expect(editor.locator('li').first()).not.toContainText('字')
  await mainPage.keyboard.press('Backspace')
  await expect(image).toHaveClass(/note-image-caret/)
  await mainPage.keyboard.press('Backspace')
  await expect(image).toHaveCount(0)
  await expect(editor).toContainText('保留文字')
})
