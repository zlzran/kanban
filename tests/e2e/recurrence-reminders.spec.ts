import { expect, test, createTestProject } from './fixtures'
import { seedBranch } from './seedBranch'
import { cardFixture } from '../contracts/cardFixture'

test('rule reminders propagate except to individually muted occurrences', async ({ mainPage: page, userDataPath }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await seedBranch(page, userDataPath, [
    cardFixture({ id: 'rule', boardId, title: 'Rule', repeatEnabled: true, repeatPaused: true,
      repeatStart: '2026-01-01T08:00', cardType: 'recurrence_rule', isDirectory: true }),
    ...['first', 'second', 'third'].map((id, i) => cardFixture({ id, boardId, parentId: 'rule',
      generatedByRuleId: 'rule', repeatInstance: true, triggerAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
      title: id, sort: i, availableAt: null, status: 'staged', executionStatus: 'staged' }))
  ])
  await page.reload()
  const settings = (id: string) => page.evaluate(key => window.api.loadCardReminderSettings(key), id)
  const editor = page.locator('.card-time-disclosure')
  async function edit(id: string) {
    const row = page.locator('article[data-page-focus-id="' + id + '"]')
    await row.getByText(id === 'rule' ? 'Rule' : id, { exact: true }).first().hover()
    await row.locator('.card-edit-button').first().click()
    await editor.locator('summary').click()
    await expect(editor.getByText('指定时间', { exact: true })).toHaveCount(id === 'rule' ? 0 : 1)
  }
  const start = editor.getByRole('button', { name: '开始时', exact: true })
  await edit('rule')
  await start.click()
  await expect.poll(() => settings('first')).toEqual([{ anchor: 'start', offsetMinutes: 0 }])
  await page.keyboard.press('Escape')
  await edit('first')
  await expect(start).toHaveAttribute('aria-pressed', 'true')
  await start.click()
  await expect.poll(() => settings('first')).toEqual([])
  await page.keyboard.press('Escape')
  await edit('third')
  await editor.getByRole('button', { name: '开始前10分钟', exact: true }).click()
  await expect.poll(async () => (await settings('third')).length).toBe(2)
  await page.keyboard.press('Escape')
  await edit('rule')
  await editor.getByRole('button', { name: '开始前5分钟', exact: true }).click()
  await expect.poll(async () => (await settings('second')).length).toBe(2)
  await page.reload()
  expect(await settings('first')).toEqual([])
  expect(await settings('second')).toEqual(await settings('rule'))
  expect((await settings('third')).map(spec => spec.offsetMinutes).sort((a, b) => a - b)).toEqual([0, 10])
})
