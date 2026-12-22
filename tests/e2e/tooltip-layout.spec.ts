import { expect, test } from './fixtures'

test('right-edge toolbar hints stay on one line inside the window', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')

  for (const name of ['视图管理', '项目管理']) {
    await mainPage.getByRole('button', { name, exact: true }).hover()
    const hint = mainPage.getByRole('tooltip', { name, exact: true })
    await expect(hint).toBeVisible()
    const layout = await hint.evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const rect = element.getBoundingClientRect()
      return { lines: range.getClientRects().length, rightGap: window.innerWidth - rect.right }
    })
    expect(layout.lines).toBe(1)
    expect(layout.rightGap).toBeGreaterThanOrEqual(8)
  }
})
