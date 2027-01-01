import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

test.beforeEach(async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(note => window.api.createCards([note, { ...note, id: 'other-note', title: '另一篇' }]), cardFixture({
    id: 'delete-note', boardId, title: '删除保护测试', kind: 'note', cardType: 'note', contentMode: 'note'
  }))
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="delete-note"]').click()
  await expect(page.locator('.note-block-prosemirror')).toBeVisible()
})

for (const competing of [false, true]) {
  test(competing ? 'conflicting draft blocks sidebar deletion' : 'sidebar soft delete preserves the final draft', async ({ mainPage: page }) => {
    if (competing) await page.evaluate(async () => {
      const latest = await window.api.loadNoteDocument('delete-note')
      const document = latest.document
      document.blocks[0].content = [{ type: 'text', text: '另一份内容' }]
      await window.api.saveNoteBlockDocument('delete-note', {
        document, expectedRevision: latest.revision, markdownProjection: '另一份内容', plainTextProjection: '另一份内容'
      })
    })
    const editor = page.locator('.note-block-prosemirror')
    await editor.click()
    await page.keyboard.insertText('最后一段未离开编辑器的文字')
    if (competing) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('yishankanban:entities-changed', {
        detail: [{ entityType: 'note_document', entityId: 'delete-note', operation: 'patch' }]
      })))
      await expect(page.locator('.note-version-conflict')).toBeVisible()
      await expect(editor).toContainText('最后一段未离开编辑器的文字')
    }
    const row = page.locator('[data-notes-note-id="delete-note"]')
    await row.hover()
    await row.getByRole('button', { name: '笔记管理' }).click()
    await page.getByRole('button', { name: '删除笔记', exact: true }).click()
    await page.getByRole('dialog', { name: '确认删除笔记' }).getByRole('button', { name: '确认删除' }).click()
    if (competing) {
      await expect(page.getByText(/笔记还有未保存的修改/)).toBeVisible()
      await expect(editor).toContainText('最后一段未离开编辑器的文字')
    } else await expect(row).toHaveCount(0)
    const stored = await page.evaluate(async () => {
      const card = (await window.api.loadCardEntities(['delete-note']))[0]
      const doc = await window.api.loadNoteDocument('delete-note')
      return { lifecycle: card.lifecycleStatus, text: doc.plainTextProjection }
    })
    expect(stored.lifecycle).toBe(competing ? 'normal' : 'deleted')
    const counter = page.locator('.notes-board-group').filter({ has: page.locator('[data-notes-note-id="other-note"]') })
      .locator('.notes-board-heading small')
    await expect(counter).toHaveText(competing ? '2' : '1')
    expect(stored.text).toContain(competing ? '另一份内容' : '最后一段未离开编辑器的文字')
    if (competing) {
      await page.locator('[data-notes-note-id="other-note"]').click()
      await expect(editor).not.toContainText('最后一段未离开编辑器的文字')
      await row.click()
      await expect(editor).toContainText('最后一段未离开编辑器的文字')
      await page.getByRole('button', { name: '加载最新版本' }).click()
      await page.getByRole('button', { name: '放弃草稿并加载' }).click()
      await expect(editor).toContainText('另一份内容')
      await row.hover()
      await row.getByRole('button', { name: '笔记管理' }).click()
      await page.getByRole('button', { name: '删除笔记', exact: true }).click()
      await page.getByRole('dialog', { name: '确认删除笔记' }).getByRole('button', { name: '确认删除' }).click()
      await expect(row).toHaveCount(0)
    }
  })
}

for (const fail of [false, true]) {
  test(fail ? 'failed note write rejects native close' : 'native close waits for the last note keystrokes', async ({ mainPage: page, electronApp }) => {
    if (fail) await electronApp.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('notes:save-block-document')
      ipcMain.handle('notes:save-block-document', () => { throw new Error('simulated disk full') })
    })
    await page.locator('.note-block-prosemirror').click()
    await page.keyboard.insertText('关闭前的最后输入')
    await electronApp.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('app:close-flush-complete')
      ipcMain.handle('app:close-flush-complete', (_event, _id, saved) => {
        ;(globalThis as typeof globalThis & { noteSaved?: boolean }).noteSaved = saved
        return true
      })
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!.close()
    })
    await expect.poll(() => electronApp.evaluate(() =>
      (globalThis as typeof globalThis & { noteSaved?: boolean }).noteSaved)).toBe(!fail)
    if (fail) {
      await expect(page.locator('.note-block-prosemirror')).toContainText('关闭前的最后输入')
      expect(await page.evaluate(async () => (await window.api.loadNoteDocument('delete-note')).plainTextProjection))
        .not.toContain('关闭前的最后输入')
      return
    }
    expect(await page.evaluate(async () => (await window.api.loadNoteDocument('delete-note')).plainTextProjection))
      .toContain('关闭前的最后输入')
  })
}

test('batch creation stores editable paragraphs under the selected note', async ({ mainPage: page }) => {
  const row = page.locator('[data-notes-note-id="delete-note"]')
  await row.hover()
  await row.getByRole('button', { name: '笔记管理' }).click()
  await page.getByRole('button', { name: '批量添加', exact: true }).click()
  const modal = page.locator('.batch-add-cards-modal')
  await modal.locator('textarea').fill('子笔记甲 | 正文甲 | 保留\n子笔记乙｜正文乙')
  await modal.getByRole('button', { name: '批量添加' }).click()
  await expect(modal).toBeHidden()
  await expect(page.locator('.notes-board-group').filter({ has: row }).locator('.notes-board-heading small')).toHaveText('4')
  await page.reload()
  await page.locator('[data-notes-note-id="delete-note"]').click()
  const children = await page.evaluate(async () => {
    const notes = (await window.api.loadCardChildren('delete-note')).cards
    return Promise.all(notes.sort((a,b) => a.sort - b.sort).map(async item =>
      [item.title, (await window.api.loadNoteDocument(item.id)).plainTextProjection]))
  })
  expect(children).toEqual([['子笔记甲', '正文甲 | 保留'], ['子笔记乙', '正文乙']])
})

test('hover does not move notes and dropping moves the unloaded branch together', async ({ mainPage: page }) => {
  const source = await page.evaluate(async () => {
    const [parent] = await window.api.loadCardEntities(['delete-note'])
    await window.api.createCards([{ ...parent, id: 'nested', parentId: parent.id, title: '深层笔记', content: '' }])
    return parent.boardId
  })
  await page.reload()
  const row = page.locator('[data-notes-note-id="delete-note"] .notes-title-select')
  await expect(row).toBeVisible()
  const show = page.getByRole('button', { name: '显示空看板和空目录' })
  if (await show.isVisible()) await show.click()
  const target = page.locator('.notes-board-heading').filter({ hasNotText: /^$/ }).and(page.locator(`[data-notes-board-id]:not([data-notes-board-id="${source}"])`)).first()
  if (!await target.isVisible()) {
    await page.locator('.notes-workspace').getByRole('button', { name: '添加看板' }).click()
    await page.keyboard.press('Enter')
  }
  await expect(target).toBeVisible()
  const destination = await target.getAttribute('data-notes-board-id')
  const locations = () => page.evaluate(async () => (await window.api.loadCardEntities(['delete-note','nested'])).map(item => item.boardId))
  await row.hover()
  await page.mouse.down()
  await target.hover()
  expect(await locations()).toEqual([source, source])
  const rename = await page.evaluate(async () => {
    const [note] = await window.api.loadCardEntities(['delete-note'])
    return window.api.updateNoteMetadata(note.id, { action: 'rename', title: '移动期间更新的标题' }, note.recordVersion!)
  })
  expect(rename.status).toBe('applied')
  await page.mouse.up()
  await expect.poll(locations).toEqual([destination, destination])
  await expect(row).toContainText('移动期间更新的标题')
})

test('note menu edits the requested body twice without opening title editing', async ({ mainPage: page }) => {
  const row = page.locator('[data-notes-note-id="other-note"]')
  for (const text of ['正文甲', '正文乙']) {
    await row.hover()
    await row.getByRole('button', { name: '笔记管理' }).click()
    const menu = page.getByRole('menu', { name: '笔记管理' })
    await expect(menu.getByText('设为目录')).toHaveCount(0)
    await menu.getByRole('button', { name: '编辑内容' }).click()
    await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('另一篇')
    await expect(page.locator('.note-block-prosemirror')).toBeFocused()
    await page.keyboard.insertText(text)
  }
  await expect.poll(() => page.evaluate(async () => (await window.api.loadNoteDocument('other-note')).plainTextProjection))
    .toBe('正文甲正文乙')
  await row.hover()
  await row.getByRole('button', { name: '笔记管理' }).click()
  await page.getByRole('menu', { name: '笔记管理' }).getByRole('button', { name: '版本历史' }).click()
  await expect(page.getByRole('dialog', { name: '版本历史' })).toBeVisible()
})

test('note status changes preserve the document and leave task timing empty', async ({ mainPage: page }) => {
  const row = page.locator('[data-notes-note-id="delete-note"]')
  const snapshot = () => page.evaluate(async () => {
    const [item] = await window.api.loadCardEntities(['delete-note'])
    const doc = await window.api.loadNoteDocument(item.id)
    return { status: item.executionStatus, startedAt: item.startedAt, dueAt: item.dueAt, revision: doc.revision, document: doc.document }
  })
  const before = await snapshot()
  expect(before.startedAt).toBeNull()
  expect(before.dueAt).toBeNull()
  for (const [index, status] of [[3, 'paused'], [0, 'in_progress']] as const) {
    await row.hover()
    await row.getByRole('button', { name: '笔记管理' }).click()
    await page.getByRole('radiogroup', { name: '笔记状态' }).locator('label').nth(index).click()
    await expect.poll(snapshot).toEqual({ ...before, status })
  }
})

test('note details show the note path without task metrics', async ({ mainPage: page }) => {
  const row = page.locator('[data-notes-note-id="delete-note"]')
  await row.hover()
  await row.getByRole('button', { name: '笔记管理' }).click()
  await page.getByRole('menu', { name: '笔记管理' }).getByRole('button', { name: '笔记信息' }).click()
  const info = page.getByRole('dialog', { name: '笔记信息' })
  await expect(info.getByText('笔记路径')).toBeVisible()
  await expect(info.getByText('delete-note', { exact: true })).toBeVisible()
  await expect(info.getByText(/累计用时|重复来源|截止时间|实际开始/)).toHaveCount(0)
})

test('note rename persists through the metadata endpoint and rejects stale delete', async ({ mainPage: page }) => {
  const version = await page.evaluate(async () => (await window.api.loadNoteSnapshot('delete-note')).metadataVersion)
  const title = page.getByRole('textbox', { name: '笔记标题' })
  await title.fill('独立笔记标题')
  await title.press('Enter')
  await expect.poll(() => page.evaluate(async () => (await window.api.loadCardEntities(['delete-note']))[0].title)).toBe('独立笔记标题')
  const stale = await page.evaluate(v => window.api.updateNoteMetadata('delete-note', { action: 'delete' }, v), version)
  expect(stale.status).toBe('conflict')
  expect(stale.note.lifecycle).toBe('normal')
  expect(stale.note.title).toBe('独立笔记标题')
  await page.reload()
  await page.locator('[data-notes-note-id="delete-note"]').click()
  await expect(title).toHaveValue('独立笔记标题')
})

test('only explicit outline focus allows a fresh Backspace to delete a note', async ({ mainPage: page }) => {
  const editor = page.locator('.note-block-prosemirror')
  const confirmation = page.getByRole('dialog', { name: '确认删除笔记' })
  await editor.click()
  await page.keyboard.insertText('文字编辑')
  await page.keyboard.down('Backspace')
  await page.keyboard.down('Backspace')
  await page.keyboard.up('Backspace')
  await expect(editor).toHaveText('文字')
  await editor.evaluate(el => el.blur())
  await page.keyboard.press('Backspace')
  await expect(confirmation).toHaveCount(0)
  const row = page.locator('[data-notes-note-id="delete-note"] .notes-title-select')
  await row.focus()
  await row.dispatchEvent('keydown', { key: 'Backspace', isComposing: true })
  await row.dispatchEvent('keydown', { key: 'Backspace', repeat: true })
  await expect(confirmation).toHaveCount(0)
  await page.keyboard.press('Backspace')
  await expect(confirmation).toBeVisible()
  await confirmation.getByRole('button', { name: '取消' }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(row).toBeVisible()
})
