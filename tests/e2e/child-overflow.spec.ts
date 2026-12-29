import { expect, test, createTestProject } from './fixtures'
import { seedBranch } from './seedBranch'
import { cardFixture } from '../contracts/cardFixture'

for (const [visible, total] of [[1, 121], [5, 121], [1, 2081]]) {
  test(`a recurring branch with ${visible} visible rows out of ${total} checks filtered pages without a false arrow`, async ({ mainPage, userDataPath }) => {
    const errors: string[] = []
    mainPage.on('console', message => {
      if (/Maximum update depth|React error #185/.test(message.text())) errors.push(message.text())
    })
    await createTestProject(mainPage)
    const boardId = await mainPage.evaluate(async () => {
      const state = await window.api.loadBoards()
      return state.boards.find(board => board.projectId === state.lastProjectId)!.id
    })
    await seedBranch(mainPage, userDataPath, [
      cardFixture({ id: 'rule', boardId, repeatEnabled: true, repeatPaused: true,
        repeatStart: '2026-01-01T08:00', cardType: 'recurrence_rule', isDirectory: true }),
      ...Array.from({ length: total }, (_, i) => {
        const shown = i < visible || (visible === 5 && i === total - 1)
        const triggerAt = new Date(Date.UTC(2026, 0, i + 1)).toISOString()
        return cardFixture({ id: 'instance-' + i, boardId, parentId: 'rule', generatedByRuleId: 'rule',
          repeatInstance: true, triggerAt, title: (shown ? 'Occurrence ' : 'Hidden waiting ') + i, sort: i,
          availableAt: shown ? null : '2099-01-01T08:00',
          status: shown ? 'staged' : 'in_progress', executionStatus: shown ? 'staged' : 'in_progress' })
      })
    ])
    await mainPage.addInitScript(() => {
      // Count across the whole scan, independently of the rolling diagnostic buffer.
      let stalls = 0
      const observer = new PerformanceObserver(list => { stalls += list.getEntries().length })
      observer.observe({ type: 'longtask' })
      Object.assign(window, { childScanStalls: () => stalls + observer.takeRecords().length })
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node instanceof Element && node.textContent?.includes('Hidden waiting ') &&
            (node.closest('.subcards-list') || node.querySelector('.subcards-list'))) {
            document.documentElement.dataset.waitingFlash = 'true'
          }
        }
      }).observe(document, { childList: true, subtree: true })
    })
    await mainPage.reload()
    const list = mainPage.locator('.subcards-list').first()
    await expect(list.getByText('Occurrence 0', { exact: true })).toBeVisible({ timeout: 20_000 })
    expect(errors).toEqual([])
    if (total === 2081) {
      const stalls = await mainPage.evaluate(() => Reflect.get(window, 'childScanStalls')())
      console.log('PERF mac.child-scan rows=' + total + ' longTasks=' + stalls)
      // Allow isolated startup/layout work, never one blocking task per page.
      expect(stalls).toBeLessThan(5)
    }
    if (visible === 5) await expect(list.getByText('Occurrence 120', { exact: true })).toHaveCount(1)
    await expect(list.locator('.cards-load-more.parent-level')).toHaveCount(0)
    await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight + 1)).toBe(visible === 5)
    expect(await mainPage.locator('html').getAttribute('data-waiting-flash')).toBeNull()
  })
}

test('a staged rule with an existing visible child can reveal waiting instances on demand', async ({ mainPage, userDataPath }) => {
  await createTestProject(mainPage)
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await seedBranch(mainPage, userDataPath, [
    cardFixture({ id: 'rule', boardId, repeatEnabled: true, repeatPaused: true, title: 'Rule',
      status: 'staged', executionStatus: 'staged', repeatStart: '2026-01-01T08:00', cardType: 'recurrence_rule', isDirectory: true }),
    ...(['staged', 'in_progress'] as const).map((status, sort) =>
      cardFixture({ id: 'instance-' + sort, boardId, parentId: 'rule', generatedByRuleId: 'rule',
        repeatInstance: true, triggerAt: new Date(Date.UTC(2026, 0, sort + 1)).toISOString(),
        title: 'Instance ' + sort, sort, status, executionStatus: status }))
  ])
  await mainPage.reload()
  const parent = mainPage.locator('[data-page-focus-id="rule"]')
  await expect(parent.getByText('Instance 0', { exact: true })).toBeVisible()
  const ruleIcon = parent.locator('.recurrence-rule .card-kind-symbol svg')
  const instanceIcon = parent.locator('.repeat-instance-sync-icon svg')
  await expect(ruleIcon).toHaveCSS('width', '17px')
  await expect(instanceIcon).toHaveCSS('width', '13px')
  expect(await ruleIcon.locator('path').getAttribute('d')).not.toEqual(await instanceIcon.locator('path').getAttribute('d'))
  await expect(parent.getByText('Instance 1', { exact: true })).toHaveCount(0)
  await parent.hover()
  await parent.locator('.child-display-button').first().click()
  const waiting = mainPage.locator('.board-display-popover input[value="waiting"]')
  await waiting.click()
  await expect(waiting).toBeChecked()
  await expect(parent.getByText('Instance 1', { exact: true })).toBeVisible()
})
