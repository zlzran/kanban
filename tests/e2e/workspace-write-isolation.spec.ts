import { expect, test } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'
import { INBOX_BOARD_ID } from '../../src/shared/constants'

// The A → B → A scenario requires two disposable workspaces.
test.use({ freeEdition: false })

test('a delayed remote read cannot publish after switching A to B and back to A', async ({ mainPage, electronApp }) => {
  const id = 'same-id'
  const makeCard = (title: string) => cardFixture({ id, boardId: INBOX_BOARD_ID, title })
  await mainPage.evaluate(card => window.api.createCards([card]), makeCard('原空间'))
  const settings = mainPage.getByRole('button', { name: '设置', exact: true })
  await settings.click()
  const select = mainPage.locator('#workspace-select')
  await expect(select).toBeEnabled()
  const original = await select.inputValue()
  await mainPage.evaluate(() => {
    document.body.dataset.staleEvents = '0'
    document.body.dataset.switches = '0'
    window.addEventListener('yishankanban:workspace-switched', () => {
      document.body.dataset.switches = String(Number(document.body.dataset.switches) + 1)
    })
    window.addEventListener('yishankanban:card-entities-refreshed', event => {
      if ((event as CustomEvent).detail.some((card: { title: string }) => card.title === '过期内容')) {
        document.body.dataset.staleEvents = '1'
      }
    })
  })
  await electronApp.evaluate(({ ipcMain, BrowserWindow }, card) => {
    const state = globalThis as typeof globalThis & { releaseRead?: () => void }
    ipcMain.removeHandler('cards:load-entities')
    ipcMain.handle('cards:load-entities', () => new Promise(resolve => {
      if (state.releaseRead) return resolve([])
      state.releaseRead = () => resolve([card])
    }))
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!.webContents
      .send('workspace:entities-changed', [{ entityType:'card',entityId:card.id,operation:'patch' }])
  }, { ...makeCard('过期内容'), recordVersion: 99 })
  await expect.poll(() => electronApp.evaluate(() => 'releaseRead' in globalThis)).toBe(true)
  await mainPage.getByRole('button', { name: '新建空间' }).click()
  await mainPage.getByPlaceholder('输入空间名称').fill('隔离测试')
  await mainPage.getByRole('button', { name: '创建', exact: true }).click()
  await expect(mainPage.locator('body')).toHaveAttribute('data-switches','1')
  await expect(select).toBeHidden()
  await mainPage.evaluate(card => window.api.createCards([card]), makeCard('另一空间'))
  await settings.click()
  await expect(select).toBeEnabled()
  await expect(select).not.toHaveValue(original)
  await select.selectOption(original)
  await expect(mainPage.locator('body')).toHaveAttribute('data-switches','2')
  await electronApp.evaluate(() => (globalThis as typeof globalThis & { releaseRead: () => void }).releaseRead())
  await mainPage.locator('.nav-button[aria-label="收件箱"]').click()
  await expect(mainPage.locator('.card-item', {hasText:'原空间'})).toBeVisible()
  await expect(mainPage.locator('body')).toHaveAttribute('data-stale-events','0')
  await expect(mainPage.locator('.card-item', {hasText:/过期内容|另一空间/})).toHaveCount(0)
})
