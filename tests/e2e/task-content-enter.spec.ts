import { expect, test } from './fixtures'

test('task details accept Shift+Enter, ignore IME confirmation and save on Enter', async ({ mainPage: page, electronApp }) => {
  await page.getByRole('button', { name: '添加项目' }).click()
  const project = page.getByRole('textbox', { name: /项目名称|重命名项目/ })
  await project.fill('测试项目')
  await project.press('Enter')
  await page.locator('.add-card').first().click()
  const title = page.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('正文快捷键测试')
  await title.press('Enter')
  const card = page.locator('.card-item', { hasText: '正文快捷键测试' })
  await card.hover()
  await card.locator('.content-action').click()
  const input = card.locator('textarea.card-inline-input')
  await input.fill('第一行')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(input).toBeFocused()
  await input.press('Shift+Enter')
  await expect(input).toHaveValue('第一行\n')
  await input.pressSequentially('second')
  // Delay the real write so an intermediate render cannot hide between frames.
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const channel = 'boards:save-card-content'
    const save = handlers.get(channel)!
    handlers.set(channel, async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 350))
      if (args[2] === '模拟写入失败') throw new Error('Test write failure')
      return save(...args)
    })
  })
  await card.evaluate(element => {
    const heights: number[] = []
    Object.assign(window, { contentHeights: heights })
    const sample = () => {
      heights.push(element.querySelector('.card-content-row')?.getBoundingClientRect().height ?? 0)
      if (heights.length < 120) requestAnimationFrame(sample)
    }
    sample()
  })
  await input.press('Enter')
  await expect(input).toHaveCount(0)
  await expect(card.locator('.card-inline-display.content')).toHaveText('第一行\nsecond')
  await expect.poll(() => card.evaluate(async element => {
    const id = element.getAttribute('data-page-focus-id')!
    return (await window.api.loadCardEntities([id]))[0]?.content
  })).toBe('第一行\nsecond')
  const heights = await page.evaluate(() => Reflect.get(window, 'contentHeights') as number[])
  expect(heights).not.toContain(0)
  await card.hover()
  await card.locator('.content-action').click()
  await input.fill('模拟写入失败')
  await input.press('Enter')
  const display = card.locator('.card-inline-display.content')
  await expect(display).toHaveText('模拟写入失败')
  await expect(display).toHaveText('第一行\nsecond')
  await page.reload()
  await card.hover()
  await card.locator('.content-action').click()
  await expect(input).toHaveValue('第一行\nsecond')
})
