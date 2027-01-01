import { expect, test } from './fixtures'

test('the last-subcard completion choice cannot be dismissed without choosing an outcome', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('父卡片完成选择测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('必须明确处理的父卡片')
  await titleInput.press('Enter')

  const parentCard = mainPage.locator('.card-item', { has: mainPage.getByText('必须明确处理的父卡片', { exact: true }) })
  await expect(parentCard).toBeVisible()
  await parentCard.hover()
  await parentCard.getByRole('button', { name: '添加子卡片', exact: true }).click()
  await titleInput.fill('最后一个子卡片')
  await titleInput.press('Enter')

  const childCard = mainPage.locator('.subcards-list .card-item', { has: mainPage.getByText('最后一个子卡片', { exact: true }) })
  await childCard.locator('.status-check').click()

  const dialog = mainPage.getByRole('dialog', { name: '子卡片已全部完成，请选择父卡片处理方式' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  await expect(dialog).toBeFocused()

  await mainPage.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await mainPage.mouse.click(2, 2)
  await expect(dialog).toBeVisible()

  await dialog.getByRole('button', { name: '保留父卡片' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(parentCard).toHaveClass(/status-in_progress/)
  await expect(childCard).toHaveCount(0)

  await parentCard.hover()
  await parentCard.getByRole('button', { name: '添加子卡片', exact: true }).click()
  await titleInput.fill('再次触发选择的子卡片')
  await titleInput.press('Enter')
  const secondChild = mainPage.locator('.subcards-list .card-item', { has: mainPage.getByText('再次触发选择的子卡片', { exact: true }) })
  await secondChild.locator('.status-check').click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '完成父卡片' }).click()
  await expect(dialog).toHaveCount(0)
  // Completed parents leave the default in-progress surface together with
  // their now-disabled descendants.
  await expect(parentCard).toHaveCount(0)
})
