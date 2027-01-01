import { expect, test, createTestProject } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

async function openDeletedNote(page: import('@playwright/test').Page) {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(note => window.api.createCards([note, { ...note, id: 'other-note', title: '另一篇' }]), cardFixture({
    id: 'delete-note', boardId, title: '删除保护测试', kind: 'note', cardType: 'note', contentMode: 'note'
  }))
  const remove = () => page.evaluate(async () => {
    const [note] = await window.api.loadCardEntities(['delete-note'])
    return (await window.api.updateNoteMetadata(note.id, { action: 'delete' }, note.recordVersion!)).status
  })
  expect(await remove()).toBe('applied')
  await page.reload()
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  await page.getByLabel('搜索关键词').fill('删除保护测试')
  const dialog = page.locator('.search-modal')
  const status = dialog.locator('.search-filter-button').filter({ hasText: /^数据范围/ })
  await status.click()
  await dialog.getByRole('checkbox', { name: '已删除', exact: true }).check()
  await status.click()
  const result = page.locator('.search-result-row').filter({ hasText: '删除保护测试' })
  await expect(result.locator('.search-type')).toHaveText('笔记')
  await expect(result.locator('.search-card-status')).toHaveCount(0)
  await result.locator('.search-locate-button').click()
  const row = page.locator('.data-management-row').filter({ hasText: '删除保护测试' })
  await expect(row.locator('.data-kind')).toHaveText('笔记')
  return { row, remove }
}

test('search locates a deleted note, restores it and protects it against stale purge', async ({ mainPage: page }) => {
  const { row, remove } = await openDeletedNote(page)
  const snapshot = await page.evaluate(async () => (await window.api.loadDataManagementPage('deleted', 50))
    .records.find(record => record.id === 'delete-note')!.noteTarget!)
  expect(snapshot.id).toBe('delete-note')
  await row.locator('.data-restore-button').click()
  await page.getByRole('alertdialog', { name: '确认恢复笔记' }).locator('.confirm').click()
  await expect(row).toHaveCount(0)
  expect(await page.evaluate(target => window.api.manageNote('purge', target), snapshot)).toBe(false)
  expect(await remove()).toBe('applied')
  await page.reload()
  await page.getByRole('button', { name: '已删除', exact: true }).click()
  await row.locator('.data-delete-button').click()
  await page.getByRole('alertdialog', { name: '确认彻底删除笔记' }).getByRole('button', { name: '确认彻底删除' }).click()
  await expect(row).toHaveCount(0)
  expect(await page.evaluate(async () => (await window.api.loadCardEntities(['delete-note','other-note'])).map(item => item.id))).toEqual(['other-note'])
})

test('a stale trash confirmation cannot delete a restored note', async ({ mainPage: page }) => {
  const { row } = await openDeletedNote(page)
  await row.locator('.data-delete-button').click()
  const confirm = page.getByRole('alertdialog', { name: '确认彻底删除笔记' }).getByRole('button', { name: '确认彻底删除' })
  await expect(confirm).toBeEnabled()
  // Send both IPC requests in order, before a restoration notification can
  // refresh the list and remove the confirmation button.
  const restored = await confirm.evaluate(async button => {
    const page = await window.api.loadDataManagementPage('deleted', 50)
    const restore = window.api.manageNote('restore', page.records.find(item => item.id === 'delete-note')!.noteTarget!)
    ;(button as HTMLButtonElement).click()
    return restore
  })
  expect(restored).toBe(true)
  await expect(page.getByText('笔记已变更，未执行永久删除。请重新核对。')).toBeVisible()
  await expect(row).toHaveCount(0)
  expect(await page.evaluate(async () => (await window.api.loadCardEntities(['delete-note']))[0].lifecycleStatus)).toBe('normal')
})
