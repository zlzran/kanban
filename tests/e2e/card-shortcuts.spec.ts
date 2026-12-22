import { expect, test } from './fixtures'

test('Edit details tooltip reflects the saved shortcut', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('编辑提示测试')
  await title.press('Enter')
  const card = mainPage.locator('.card-item', { hasText: '编辑提示测试' })
  const edit = card.locator('.content-action')
  await expect(edit).toHaveAttribute('data-tooltip', '编辑内容 · ⌘ E')
  await mainPage.evaluate(() => window.api.patchAppSetting('shortcuts', { editCardContent: 'Command+Shift+E', newChildCard: 'Command+Alt+N' }))
  await mainPage.reload()
  await card.hover()
  await card.locator('.child-action-button').hover()
  await expect(mainPage.locator('.global-hover-tooltip')).toHaveText('添加子卡片 · ⌘ ⌥ N')
  for (const [button, label] of [[edit, '编辑内容 · ⌘ ⇧ E'], [card.locator('.delete-card-action > button'), '删除 · Backspace']] as const) {
    await button.hover()
    await expect.poll(() => button.evaluate(element => {
      const style = getComputedStyle(element, '::after')
      return style.opacity === '1' ? style.content : ''
    })).toContain(label)
  }
})

test('Command+N and Command+Shift+N create and persist sibling and child cards', async ({ mainPage }) => {
  const rendererErrors: string[] = []
  mainPage.on('console', (message) => {
    if (message.type() === 'error') rendererErrors.push(message.text())
  })

  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('快捷键测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const cardTitle = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await cardTitle.fill('父卡片')
  await cardTitle.press('Enter')

  const parentCard = mainPage.locator('.card-item', { hasText: '父卡片' })
  await expect(parentCard).toBeVisible()
  await parentCard.click({ position: { x: 8, y: 8 } })
  await expect(parentCard).toHaveClass(/current-page-focus/)
  await expect(parentCard.locator('.card-inline-display.title')).toBeVisible()
  await mainPage.keyboard.press('Meta+N')
  await cardTitle.fill('同级卡片')
  await cardTitle.press('Enter')
  await expect(mainPage.getByText('同级卡片', { exact: true })).toBeVisible()
  const siblingCard = mainPage.locator('.card-item', { hasText: '同级卡片' })
  await expect(parentCard).not.toHaveClass(/current-page-focus/)
  await expect(siblingCard).toHaveClass(/current-page-focus/)
  await expect(siblingCard.locator('.card-inline-display.title')).toBeVisible()

  await parentCard.click({ position: { x: 8, y: 8 } })
  await expect(parentCard).toHaveClass(/current-page-focus/)
  await mainPage.keyboard.press('Meta+Shift+N')
  await cardTitle.fill('子卡片')
  await cardTitle.press('Enter')
  await expect(mainPage.locator('.subcards-list').getByText('子卡片', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('移山看板渲染时出现错误')).toHaveCount(0)
  expect(rendererErrors.filter((message) => message.includes('Maximum update depth') || message.includes('React error #185'))).toEqual([])

  await mainPage.reload()
  await expect(mainPage.getByText('父卡片', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('同级卡片', { exact: true })).toBeVisible()
  await expect(mainPage.locator('.subcards-list').getByText('子卡片', { exact: true })).toBeVisible()
})
