import { expect, test } from './fixtures'

async function createNamedProjectWithKanban(page: import('@playwright/test').Page, project: string, kanban: string): Promise<void> {
  await page.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = page.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill(project)
  await projectTitle.press('Enter')
  await page.getByRole('button', { name: '＋ 添加看板' }).click()
  const kanbanTitle = page.getByRole('textbox', { name: '重命名看板' })
  await kanbanTitle.fill(kanban)
  await kanbanTitle.press('Enter')
}

test('project switching never commits an empty kanban frame while target shells load', async ({ mainPage }) => {
  await createNamedProjectWithKanban(mainPage, '驻留项目', '驻留看板')
  await createNamedProjectWithKanban(mainPage, '延迟项目', '延迟看板')
  await mainPage.reload()
  await expect(mainPage.locator('.board-column').filter({ hasText: '延迟看板' })).toBeVisible()

  await mainPage.evaluate(() => {
    const workspace = document.querySelector('.workspace')
    ;(window as typeof window & { projectSwitchFrames: number[] }).projectSwitchFrames = []
    const sample = (): void => {
      ;(window as typeof window & { projectSwitchFrames: number[] }).projectSwitchFrames.push(
        workspace?.querySelectorAll('.board-column').length || 0
      )
    }
    sample()
    const observer = new MutationObserver(sample)
    if (workspace) observer.observe(workspace, { childList: true, subtree: true })
    window.setTimeout(() => observer.disconnect(), 900)
  })
  await mainPage.locator('.project-tab').filter({ hasText: '驻留项目' }).click()
  await expect(mainPage.locator('.board-column').filter({ hasText: '驻留看板' })).toBeVisible()
  await expect(mainPage.locator('.project-switch-status')).toHaveCount(0)
  expect(await mainPage.evaluate(() => (window as typeof window & { projectSwitchFrames: number[] }).projectSwitchFrames)).not.toContain(0)

  // Both projects are now resident. Repeated switching must be immediate and
  // must not re-enter the shell-loading presentation.
  for (const name of ['延迟项目', '驻留项目', '延迟项目']) {
    await mainPage.locator('.project-tab').filter({ hasText: name }).click()
    await expect(mainPage.locator('.project-switch-status')).toHaveCount(0)
  }
})
