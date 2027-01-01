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

test('failed kernel admission keeps the original workspace and recovery can reopen another', async ({ mainPage, electronApp, userDataPath }) => {
  test.skip(process.platform !== 'darwin', 'macOS file permissions')
  const { chmod, readdir, stat } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const first = await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)
  const second = await mainPage.evaluate(async () => (await window.api.createWorkspace('备用空间')).info.workspaceId)
  const root = join(userDataPath, 'dev-kernels')
  const executable = join(root, (await readdir(root))[0], 'yishankanban-kernel')
  expect((await stat(executable)).ino).not.toBe((await stat('build/native/yishankanban-kernel')).ino)
  await chmod(executable, 0o400)
  try {
    expect(await mainPage.evaluate(id => window.api.switchWorkspace(id).then(() => false, () => true), first)).toBe(true)
    expect(await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)).toBe(second)
    await mainPage.evaluate(card => window.api.createCards([card]), cardFixture({ id: 'after-failure', boardId: INBOX_BOARD_ID, title: '仍可写入' }))
  } finally { await chmod(executable, 0o500) }
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('boards:load')
    ipcMain.handle('boards:load', () => { throw new Error('simulated bootstrap failure') })
  })
  await mainPage.reload()
  await expect(mainPage.getByText('诊断信息')).toBeVisible()
  await mainPage.getByRole('combobox', { name: '切换工作空间' }).selectOption(first)
  await expect.poll(() => mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId).catch(() => '')).toBe(first)
})

test('a crashed private kernel is replaced on the next read', async ({ mainPage, electronApp, userDataPath }) => {
  test.skip(process.platform !== 'darwin', 'macOS process listing')
  const { execFileSync } = await import('node:child_process')
  const parent = electronApp.process().pid
  const kernelChild = () => {
    const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\n')
    const row = rows.find(line => line.trim().split(/\s+/, 3)[1] === String(parent) &&
      line.includes(userDataPath + '/dev-kernels/') && line.includes('/yishankanban-kernel --watch-stdin'))
    return row ? Number(row.trim().split(/\s+/)[0]) : null
  }
  const id = await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)
  const pid = kernelChild()
  if (!pid || !parent) throw new Error('Missing test-only child kernel')
  process.kill(pid, 'SIGKILL')
  await expect.poll(() => kernelChild()).not.toBe(pid)
  await expect.poll(() => mainPage.evaluate(async () => Boolean(await window.api.loadBoards())).catch(() => false)).toBe(true)
  expect(kernelChild()).toBeTruthy()
  expect(await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)).toBe(id)
})
