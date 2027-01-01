import { expect, test } from './fixtures'

test('settings panels keep their lower corners above the footer', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '设置' }).click()
  for (const name of ['显示', '卡片', '系统']) {
    await mainPage.locator('.settings-tabs').getByRole('button', { name }).click()
    const panel = mainPage.locator('.settings-panel.settings-content-region')
    await expect(panel).toHaveCSS('border-bottom-left-radius', '12px')
    const gap = await panel.evaluate(element =>
      document.querySelector('.app-bottom-bar')!.getBoundingClientRect().top - element.getBoundingClientRect().bottom)
    expect(gap).toBeCloseTo(14, 0)
  }
})
