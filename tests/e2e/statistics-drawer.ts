import { expect, type Locator } from '@playwright/test'

export async function closeDrawerAtEdge(dialog: Locator, corner: 'top' | 'bottom') {
  const button = dialog.getByRole('button', { name: '关闭', exact: true })
  const box = await button.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height, region: getComputedStyle(el).getPropertyValue('-webkit-app-region') }
  })
  expect(box.width).toBeLessThan(corner === 'top' ? 60 : 36)
  expect(box.height).toBeLessThanOrEqual(32)
  expect(box.region).toBe('no-drag')
  await expect(dialog.page().locator('.topbar').first()).toHaveCSS('-webkit-app-region', 'no-drag')
  // Hit the transparent padding, outside the painted button in both axes.
  const x = corner === 'top' ? box.left - 6 : box.right + 6
  const y = corner === 'top' ? box.top - 7 : box.bottom + 7
  await dialog.page().mouse.click(x, y)
  await expect(dialog).toBeHidden()
}
