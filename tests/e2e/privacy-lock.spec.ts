import { openProjectView } from './openProjectView'
import { expect, test } from './fixtures'

test.use({ freeEdition: false })

for (const count of [1, 2]) test('locking active private project stays stable with ' + count + ' projects', async ({ mainPage: page }) => {
  for (let i = 0; i < count; i++) {
    await page.getByRole('button', { name: '添加项目' }).click()
    const input = page.getByRole('textbox', { name: '项目名称' })
    await input.fill(i === count - 1 ? 'PrivateTarget' : 'PublicTarget')
    await input.press('Enter')
  }
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('.notes-sidebar').waitFor()
  await page.evaluate(async () => {
    const id = (await window.api.loadBoards()).projects.find(p => p.title === 'PrivateTarget')!.id
    await window.api.setupProjectPrivacy('privacy-test-password', [{ questionId: 'first_school', answer: 'school' }, { questionId: 'childhood_nickname', answer: 'name' }])
    await window.api.setProjectPrivate(id, true)
  })
  await page.reload()
  await page.locator('.notes-sidebar').waitFor()
  await page.locator('.app-bottom-bar').hover()
  await page.getByRole('button', { name: '管理隐私空间' }).click()
  await page.evaluate(() => {
    const frames: string[] = []
    Object.assign(window, { framesAfterLock: frames })
    new MutationObserver(() => {
      if (document.querySelector('.bottom-bar-privacy-button.active')) return
      const frame = document.querySelector('.notes-sidebar') ? 'private'
        : document.querySelector('.board-column') ? 'public' : 'empty'
      if (frames.length < 20 && frames.at(-1) !== frame) frames.push(frame)
    }).observe(document.body, { childList: true, subtree: true, attributes: true })
  })
  await page.getByRole('menuitem', { name: '锁定', exact: true }).click()
  await expect(page.getByRole('button', { name: '解锁隐私空间' })).toBeAttached()
  await expect(page.locator('.project-tab', { hasText: 'PrivateTarget' })).toHaveCount(0)
  await expect(page.locator('.board-column')).toHaveCount(count - 1)
  await page.waitForTimeout(1200)
  const frames = await page.evaluate(() => (window as Window & { framesAfterLock?: string[] }).framesAfterLock)
  expect(frames).not.toContain('private')
  expect(frames?.join(',')).toMatch(count === 1 ? /^empty$/ : /^(empty,)?public$/)
})

test('privacy timeout remembers Never and resets on activity', async ({ mainPage: page }) => {
  await page.evaluate(() => window.api.setupProjectPrivacy('privacy-test-password', [
    { questionId: 'first_school', answer: 'school' }, { questionId: 'childhood_nickname', answer: 'name' }
  ]))
  const manage = page.getByRole('button', { name: '管理隐私空间' })
  const select = page.locator('.privacy-management-menu select')
  const open = async () => {
    await page.reload()
    await page.locator('.app-bottom-bar').hover()
    await manage.click()
  }
  await open()
  await expect(select).toHaveValue('5')
  await select.selectOption('0')
  await page.clock.install()
  await open()
  await expect(select).toHaveValue('0')
  await page.clock.fastForward(3601000)
  await expect(manage).toBeAttached()
  await select.selectOption('1')
  await page.clock.fastForward(40000)
  await page.keyboard.press('Shift')
  await page.clock.fastForward(30000)
  await expect(manage).toBeAttached()
  await page.clock.fastForward(31000)
  await expect(page.getByRole('button', { name: '解锁隐私空间' })).toBeAttached()
  await expect(select).toHaveCount(0)
  expect(await page.evaluate(async () => (await window.api.getProjectPrivacyState()).unlocked)).toBe(false)
})

test('locking between two notes views never brings the private outline back', async ({ mainPage: page }) => {
  for (const name of ['PublicNotes', 'PrivateNotes']) {
    await page.getByRole('button', { name: '添加项目' }).click()
    const input = page.getByRole('textbox', { name: '项目名称' })
    await input.fill(name)
    await input.press('Enter')
    await page.getByRole('button', { name: '＋ 添加看板' }).click()
    const title = page.getByRole('textbox', { name: '重命名看板' })
    await title.fill(name + 'Outline')
    await title.press('Enter')
    await openProjectView(page, '笔记视图')
    await expect(page.locator('.notes-sidebar')).toContainText(name + 'Outline')
  }
  await page.evaluate(async () => {
    const id = (await window.api.loadBoards()).projects.find(p => p.title === 'PrivateNotes')!.id
    await window.api.setupProjectPrivacy('privacy-test-password', [
      { questionId: 'first_school', answer: 'school' }, { questionId: 'childhood_nickname', answer: 'name' }
    ])
    await window.api.setProjectPrivate(id, true)
  })
  await page.reload()
  const sidebar = page.locator('.notes-sidebar')
  await expect(sidebar).toContainText('PrivateNotesOutline')
  await page.locator('.app-bottom-bar').hover()
  await page.getByRole('button', { name: '管理隐私空间' }).click()
  await page.getByRole('menuitem', { name: '锁定', exact: true }).click()
  await expect(sidebar).toContainText('PublicNotesOutline')
  const stable = await sidebar.evaluate(async element => {
    let changed = false
    const observer = new MutationObserver(() => {
      if (!element.isConnected || !element.textContent?.includes('PublicNotesOutline')
        || document.body.textContent?.includes('PrivateNotesOutline')) changed = true
    })
    observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    await new Promise(resolve => setTimeout(resolve, 1500))
    observer.disconnect()
    return !changed
  })
  expect(stable).toBe(true)
})
