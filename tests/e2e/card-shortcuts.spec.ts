import { expect, test, createTestProject } from './fixtures'

test('card menu omits duplicate edits and keeps both delete controls', async ({ mainPage }) => {
  await createTestProject(mainPage)
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('卡片菜单精简')
  await title.press('Enter')
  const card = mainPage.locator('.card-item', { hasText: '卡片菜单精简' })
  await card.hover()
  await expect(card.locator('.content-action')).toBeVisible()
  await expect(card.locator('.delete-card-action > button')).toBeVisible()
  await card.getByRole('button', { name: '编辑卡片', exact: true }).click()
  const menu = mainPage.locator('.card-management-popover')
  await expect(menu.getByRole('button', { name: '删除卡片' })).toBeVisible()
  await expect(menu.getByRole('button', { name: /^编辑(标题|内容)$/ })).toHaveCount(0)
  const toggle = menu.getByText('时间与提醒', { exact: true })
  const fields = menu.locator('.card-time-section')
  await expect(fields).toBeHidden()
  await toggle.click()
  await expect(fields.locator('.card-time-row')).toHaveCount(2)
  await expect(fields.locator('.card-reminder-settings')).toBeVisible()
  await toggle.press('Enter')
  await expect(fields).toBeHidden()
})

test('Edit details tooltip reflects the saved shortcut', async ({ mainPage }) => {
  await createTestProject(mainPage)
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('编辑提示测试')
  await title.press('Enter')
  const card = mainPage.locator('.card-item', { hasText: '编辑提示测试' })
  const edit = card.locator('.content-action')
  const windows = process.platform === 'win32'
  await expect(edit).toHaveAttribute('data-tooltip', windows ? '编辑内容 · Ctrl E' : '编辑内容 · ⌘ E')
  await mainPage.evaluate(primary => window.api.patchAppSetting('shortcuts', {
    editCardContent: primary + '+Shift+E', newChildCard: primary + '+Alt+N'
  }), windows ? 'Control' : 'Command')
  await mainPage.reload()
  await card.hover()
  await card.locator('.child-action-button').hover()
  await expect(mainPage.locator('.global-hover-tooltip')).toHaveText(windows ? '添加子卡片 · Ctrl Alt N' : '添加子卡片 · ⌘ ⌥ N')
  for (const [button, label] of [[edit, windows ? '编辑内容 · Ctrl Shift E' : '编辑内容 · ⌘ ⇧ E'], [card.locator('.delete-card-action > button'), '删除 · Backspace']] as const) {
    await button.hover()
    await expect(mainPage.getByRole('tooltip')).toHaveText(label)
    expect(await button.evaluate(element => getComputedStyle(element, '::after').content)).toBe('none')
  }
})

test('Desktop shortcuts create and persist sibling and child cards', async ({ mainPage }) => {
  const rendererErrors: string[] = []
  mainPage.on('console', (message) => {
    if (message.type() === 'error') rendererErrors.push(message.text())
  })

  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('快捷键测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const cardTitle = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await cardTitle.fill('父卡片')
  await cardTitle.press('Enter')

  const parentCard = mainPage.locator('.card-item', { hasText: '父卡片' })
  await expect(parentCard).toBeVisible()
  // The old (8, 8) point overlaps the status button and can complete the
  // parent before the shortcut arrives. Select the card's top padding.
  const selectParent = async () => {
    await parentCard.click({ position: { x: 42, y: 2 } })
    await expect(parentCard).toHaveClass(/status-in_progress/)
  }
  await selectParent()
  await expect(parentCard).toHaveClass(/current-page-focus/)
  await expect(parentCard.locator('.card-inline-display.title')).toBeVisible()
  await mainPage.keyboard.press('ControlOrMeta+N')
  await cardTitle.fill('同级卡片')
  await cardTitle.press('Enter')
  await expect(mainPage.getByText('同级卡片', { exact: true })).toBeVisible()
  const siblingCard = mainPage.locator('.card-item', { hasText: '同级卡片' })
  await expect(parentCard).not.toHaveClass(/current-page-focus/)
  await expect(siblingCard).toHaveClass(/current-page-focus/)
  await expect(siblingCard.locator('.card-inline-display.title')).toBeVisible()

  await selectParent()
  await expect(parentCard).toHaveClass(/current-page-focus/)
  await mainPage.keyboard.press('ControlOrMeta+Shift+N')
  await cardTitle.fill('子卡片')
  await cardTitle.press('Enter')
  await expect(mainPage.locator('.subcards-list').getByText('子卡片', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('移山看板渲染时出现错误')).toHaveCount(0)
  expect(rendererErrors.filter((message) => message.includes('Maximum update depth') || message.includes('React error #185'))).toEqual([])

  const menuButton = parentCard.getByRole('button', { name: '编辑卡片', exact: true }).first()
  await menuButton.click()
  const modes = mainPage.getByRole('radiogroup', { name: '子卡片执行方式' })
  await expect(modes.getByRole('radio')).toHaveCount(2)
  const next = await modes.getByRole('radio', { name: '顺序' }).isChecked() ? '并行' : '顺序'
  await modes.getByRole('radio', { name: next }).click()
  await expect(modes.getByRole('radio', { name: next })).toBeChecked()
  await mainPage.reload()
  await expect(mainPage.getByText('父卡片', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('同级卡片', { exact: true })).toBeVisible()
  await expect(mainPage.locator('.subcards-list').getByText('子卡片', { exact: true })).toBeVisible()
  await menuButton.click()
  await expect(modes.getByRole('radio', { name: next })).toBeChecked()
})

test('Backspace opens one card confirmation and cannot queue another inside it', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.add-card').first().click()
  const title = page.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('删除快捷键测试')
  await title.press('Enter')
  const card = page.locator('.card-item', { hasText: '删除快捷键测试' })
  await card.click({ position: { x: 4, y: 4 } })
  const dialog = page.getByRole('dialog', { name: '确认删除卡片' })
  await page.keyboard.down('Backspace')
  await expect(dialog).toBeVisible()
  await dialog.focus()
  await page.keyboard.down('Backspace')
  await page.keyboard.up('Backspace')
  await page.keyboard.press('Backspace')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(card).toBeVisible()
  await page.keyboard.press('Backspace')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await expect(card).toHaveCount(0)
})
