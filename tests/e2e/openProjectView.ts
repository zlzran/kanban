import type { Page } from '@playwright/test'

export async function openProjectView(page: Page, name: '状态视图' | '笔记视图'): Promise<void> {
  const manage = page.getByRole('button', { name: '视图管理' })
  await manage.waitFor()
  const view = page.getByRole('button', { name, exact: true })
  if (!await view.isVisible()) {
    await manage.click()
    await page.locator('.tag-view-menu-item.system').filter({ hasText: name })
      .getByRole('button', { name: '设为常驻', exact: true }).click()
    if (await manage.getAttribute('aria-expanded') === 'true') await manage.click()
  }
  await view.click()
}
