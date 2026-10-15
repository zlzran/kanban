import { expect, test } from './fixtures'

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
  await expect(parentCard.locator('.card-inline-display.title')).toHaveAttribute('data-tooltip', '点击编辑')
  await mainPage.keyboard.press('Meta+N')
  await cardTitle.fill('同级卡片')
  await cardTitle.press('Enter')
  await expect(mainPage.getByText('同级卡片', { exact: true })).toBeVisible()
  const siblingCard = mainPage.locator('.card-item', { hasText: '同级卡片' })
  await expect(parentCard).not.toHaveClass(/current-page-focus/)
  await expect(siblingCard).toHaveClass(/current-page-focus/)
  await expect(siblingCard.locator('.card-inline-display.title')).toHaveAttribute('data-tooltip', '点击编辑')

  await parentCard.click({ position: { x: 8, y: 8 } })
  await expect(parentCard).toHaveClass(/current-page-focus/)
  await mainPage.keyboard.press('Meta+Shift+N')
  await cardTitle.fill('子卡片')
  await cardTitle.press('Enter')
  await expect(mainPage.locator('.subcards-list').getByText('子卡片', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('Vistask 渲染时出现错误')).toHaveCount(0)
  expect(rendererErrors.filter((message) => message.includes('Maximum update depth') || message.includes('React error #185'))).toEqual([])

  await mainPage.reload()
  await expect(mainPage.getByText('父卡片', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('同级卡片', { exact: true })).toBeVisible()
  await expect(mainPage.locator('.subcards-list').getByText('子卡片', { exact: true })).toBeVisible()
})
