import { test, expect, createTestProject } from './fixtures'

test.use({ freeEdition: false })

test('privacy setup requires two security questions and recovery verifies both', async ({ mainPage }) => {
  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '解锁隐私空间' }).click()

  const setup = mainPage.getByRole('dialog', { name: '设置隐私空间' })
  const password = setup.getByPlaceholder('新密码（至少 8 个字符）')
  await expect(setup).toBeVisible()
  await expect(setup.getByText('安全问题 1')).toBeVisible()
  await expect(setup.getByText('安全问题 2')).toBeVisible()
  await expect(setup.getByText(/恢复码/)).toHaveCount(0)

  const selects = setup.locator('.privacy-security-questions select')
  await expect(selects).toHaveCount(2)
  await expect(selects.nth(0)).not.toHaveValue(await selects.nth(1).inputValue())
  await setup.getByPlaceholder('答案 1').fill('第一小学')
  await setup.getByPlaceholder('答案 2').fill('小山')
  await password.fill('privacy-test-password')
  await setup.getByPlaceholder('再次输入新密码').fill('privacy-test-password')
  await setup.getByRole('button', { name: '确认' }).click()
  await expect(setup).toBeHidden()

  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '管理隐私空间' }).click()
  const manage = mainPage.getByRole('dialog', { name: '隐私空间' })
  await expect(manage.getByRole('menuitem', { name: '更改安全问题' })).toBeVisible()
  await expect(manage.getByText(/恢复码/)).toHaveCount(0)
  await manage.getByRole('menuitem', { name: '锁定', exact: true }).click()

  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '解锁隐私空间' }).click()
  const unlock = mainPage.getByRole('dialog', { name: '解锁隐私空间' })
  await unlock.getByRole('button', { name: '忘记密码' }).click()

  const recover = mainPage.getByRole('dialog', { name: '通过安全问题重置密码' })
  await expect(recover.locator('.privacy-security-questions select').nth(0)).toHaveValue('first_school')
  await expect(recover.locator('.privacy-security-questions select').nth(1)).toHaveValue('childhood_nickname')
  await recover.getByPlaceholder('答案 1').fill('第一小学')
  await recover.getByPlaceholder('答案 2').fill('小山')
  await recover.getByPlaceholder('新密码（至少 8 个字符）').fill('privacy-new-password')
  await recover.getByPlaceholder('再次输入新密码').fill('privacy-new-password')
  await recover.getByRole('button', { name: '确认' }).click()
  await expect(recover).toBeHidden()
})

test('privacy setup rejects duplicate security questions', async ({ mainPage }) => {
  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '解锁隐私空间' }).click()
  const dialog = mainPage.getByRole('dialog', { name: '设置隐私空间' })
  const selects = dialog.locator('.privacy-security-questions select')
  await selects.nth(1).selectOption(await selects.nth(0).inputValue())
  await dialog.getByPlaceholder('答案 1').fill('答案一')
  await dialog.getByPlaceholder('答案 2').fill('答案二')
  await dialog.getByPlaceholder('新密码（至少 8 个字符）').fill('privacy-test-password')
  await dialog.getByPlaceholder('再次输入新密码').fill('privacy-test-password')
  await dialog.getByRole('button', { name: '确认' }).click()
  await expect(dialog.getByText('请选择两个不同的安全问题')).toBeVisible()
})

test('a locked startup omits private projects and unlocking restores their shells', async ({ mainPage: page }) => {
  await createTestProject(page)
  const tab = page.locator('.project-tab', { hasText: '测试项目' })
  await expect(tab).toBeVisible()
  const password = 'workspace-only-fixture'
  const id = await page.evaluate(async secret => {
    const project = (await window.api.loadBoards()).projects.find(item => item.title === '测试项目')!
    await window.api.setupProjectPrivacy(secret, [
      { questionId: 'first_school', answer: 'test school' },
      { questionId: 'childhood_nickname', answer: 'test name' }
    ])
    await window.api.setProjectPrivate(project.id, true)
    await window.api.lockProjectPrivacy()
    return project.id
  }, password)
  await page.reload()
  await page.locator('.app-bottom-bar').hover()
  await expect(tab).toHaveCount(0)
  expect(await page.evaluate(async id => (await window.api.loadBoards()).projects.some(p => p.id === id), id)).toBe(false)
  await page.getByRole('button', { name: '解锁隐私空间' }).click()
  const input = page.getByRole('dialog', { name: '解锁隐私空间' }).getByPlaceholder('当前密码')
  await input.fill(password)
  await input.press('Enter')
  await expect(tab).toBeVisible()
})
