import { test, expect } from './fixtures'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

test('project focus shortcut toggles the menu and sidebar clicks dismiss it', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+F')
  await expect(mainPage.getByRole('menu', { name: '聚焦' })).toBeVisible()

  await mainPage.keyboard.press('Control+Shift+F')
  await expect(mainPage.getByRole('menu', { name: '聚焦' })).toHaveCount(0)

  await mainPage.getByRole('button', { name: /聚焦/ }).click()
  await expect(mainPage.getByRole('menu', { name: '聚焦' })).toBeVisible()
  await mainPage.getByRole('button', { name: '设置' }).click()
  await expect(mainPage.getByRole('menu', { name: '聚焦' })).toHaveCount(0)

  await mainPage.evaluate(() => {
    const input = document.createElement('input')
    input.setAttribute('aria-label', '快捷键输入焦点测试')
    input.addEventListener('keydown', (event) => event.stopPropagation())
    document.body.append(input)
    input.focus()
  })
  await mainPage.keyboard.press('Control+Shift+F')
  await expect(mainPage.getByRole('menu', { name: '聚焦' })).toBeVisible()
})

test('sync shortcut reports that the isolated workspace has not enabled sync', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+S')

  const alert = mainPage.getByRole('alertdialog', { name: '当前空间未启用同步' })
  await expect(alert).toBeVisible()
  await expect(alert).toContainText('请先在设置的当前空间中开启“同步到远程”')
  await alert.getByRole('button', { name: '知道了' }).click()
  await expect(alert).toHaveCount(0)
})

test('reminder center opens from the bottom bar and dismisses outside', async ({ mainPage }) => {
  const databasePath = await mainPage.evaluate(() => window.api.getDatabaseInfo().then((info) => info.path))
  const database = new DatabaseSync(databasePath)
  const now = new Date().toISOString()
  database.prepare(`INSERT INTO reminder_activity(
    id,reminder_id,card_id,project_id,title,anchor,scheduled_at,occurred_at,kind,read_at
  ) VALUES(?,?,?,?,?,?,?,?,?,NULL)`).run(randomUUID(), randomUUID(), randomUUID(), null,
    '提醒中心测试卡片', 'due', now, now, 'delivered')
  database.close()

  await mainPage.getByRole('button', { name: '提醒中心' }).click()
  const center = mainPage.locator('.reminder-center-popover')
  await expect(center).toBeVisible()
  await expect(center).toContainText('提醒中心测试卡片')
  await expect(center).toContainText('已投递')
  await center.getByRole('button', { name: '清空' }).click()
  await expect(center).toContainText('暂无提醒记录')

  await mainPage.getByRole('button', { name: '设置' }).click()
  await expect(center).toHaveCount(0)
})

test('sidebar manager closes from content, blank space, and the bottom bar', async ({ mainPage }) => {
  const managerButton = mainPage.getByRole('button', { name: '管理侧边栏' })
  const manager = mainPage.getByRole('menu', { name: '管理侧边栏' })

  await managerButton.click()
  await expect(manager).toBeVisible()
  await mainPage.getByRole('button', { name: '关闭侧边栏管理' }).click()
  await expect(manager).toHaveCount(0)

  await managerButton.click()
  await expect(manager).toBeVisible()
  await mainPage.locator('.app-bottom-bar').click({ position: { x: 420, y: 12 }, force: true })
  await expect(manager).toHaveCount(0)
})

test('project and kanban focus totals are read-only while task focus still starts', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await mainPage.getByRole('button', { name: /添加看板/ }).click()
  const title = mainPage.getByRole('textbox', { name: '重命名看板' })
  await title.fill('统计看板')
  await title.press('Enter')
  const board = mainPage.locator('.board-column', { hasText: '统计看板' })
  for (const total of [mainPage.locator('.project-focus-stat'), board.locator('.board-focus-stat')]) {
    await expect(total).toHaveRole('img')
    await expect(total).toHaveAttribute('data-tooltip', '已累计 0 个番茄，共 0 分钟')
    await total.click()
    await expect(mainPage.locator('.focus-panel')).toHaveCount(0)
  }
  await board.locator('.add-card').click()
  const card = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await card.fill('推进测试')
  await card.press('Enter')
  await board.locator('.card-item').hover()
  await board.locator('.focus-action').click()
  await expect(mainPage.locator('.focus-panel')).toContainText('推进测试')
})

test('global focus is always visible and can be stopped from its banner', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: /开始全局推进/ }).click()
  const durationMenu = mainPage.getByRole('menu', { name: '选择全局推进时长' })
  await expect(durationMenu.getByRole('menuitem')).toHaveCount(5)
  await expect(durationMenu.getByRole('menuitem', { name: '推进 | 60分钟（当前设置）' })).toBeVisible()
  await expect(durationMenu.getByRole('menuitem', { name: '推进 | 20分钟' })).toBeVisible()
  await expect(durationMenu.getByRole('menuitem', { name: '推进 | 40分钟' })).toBeVisible()
  await expect(durationMenu.getByRole('menuitem', { name: '推进 | 1小时' })).toBeVisible()
  await expect(durationMenu.getByRole('menuitem', { name: '推进 | 2小时' })).toBeVisible()
  await durationMenu.getByRole('menuitem', { name: '推进 | 20分钟' }).click()
  const banner = mainPage.locator('.focus-panel')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('全局推进')
  await expect(mainPage.locator('.bottom-bar-global-focus-time')).toBeVisible()

  await banner.getByRole('button', { name: '结束' }).click()
  const confirmation = mainPage.getByRole('dialog', { name: '确认结束并记录推进' })
  await expect(confirmation).toBeVisible()
  await expect(mainPage.locator('.bottom-bar-focus-allocation-button')).toHaveCount(0)
  await expect(confirmation.getByRole('button', { name: '分配' })).toHaveCount(0)
  await expect(confirmation.getByPlaceholder('搜索项目、看板或任务')).toHaveCount(0)
  await expect(confirmation.getByRole('combobox', { name: '选择项目' })).toBeVisible()
  await expect(confirmation.getByRole('combobox', { name: '选择项目' })).toHaveValue('')
  await expect(confirmation.getByRole('combobox', { name: '选择看板' })).toBeDisabled()
  await expect(confirmation.getByRole('combobox', { name: '选择卡片' })).toBeDisabled()
  await expect(confirmation.getByRole('button', { name: /进入/ })).toHaveCount(0)
  await confirmation.getByRole('button', { name: '结束并计入' }).click()
  await expect(banner).toHaveCount(0)
})
