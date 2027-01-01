import { cardFixture } from '../contracts/cardFixture'
import { closeDrawerAtEdge } from './statistics-drawer'
import { expect, test } from './fixtures'

test('statistics uses adjacent local date ranges and recovers from failed reads', async ({ mainPage: page, electronApp }) => {
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  await expect(page.locator('.statistics-tabs button')).toHaveText(['总览', '任务', '推进', '项目', '标签', '复盘'])
  await page.locator('.statistics-tabs').getByText('复盘', { exact: true }).click()
  const rows = page.locator('.statistics-trend tbody tr')
  await expect(rows).toHaveCount(3)
  const select = page.locator('.statistics-period-select')
  await select.selectOption('year')
  await expect(rows.first().locator('th')).toContainText(' – ')
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('statistics:load-tasks')
    let fail = true
    ipcMain.handle('statistics:load-tasks', (_, _ids, _now, ...bounds: string[]) => {
      if (fail) {
        fail = false
        throw new Error('test')
      }
      const days = bounds.slice(0, 4).map(value => {
        const date = new Date(value)
        if (date.getHours() !== 0) throw new Error('expected local midnight')
        return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
      })
      if (days.some((day, i) => i && days[i - 1] - day !== 7)) throw new Error('expected weekly boundaries')
      return { trend: { supportsDetails: true }, todayCompletedCards: 1, weekCompletedCards: 5, monthCompletedCards: 7, yearCompletedCards: 10 }
    })
  })
  await select.selectOption('custom')
  await expect(page.getByRole('alert')).toContainText('统计加载失败')
  await expect(rows).toHaveCount(0)
  await page.getByRole('button', { name: '重试' }).click()
  await expect(rows.locator('td:first-of-type')).toHaveText(['4', '2', '3'])
  await page.locator('.statistics-range input').first().fill('')
  await expect(page.getByRole('alert')).toContainText('近 365 天')
  await expect(rows).toHaveCount(0)
})

test('task trends group live tasks and open matching details', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('统计项目')
  await projectTitle.press('Enter')

  await mainPage.getByRole('button', { name: /添加看板/ }).click()
  const boardTitle = mainPage.getByRole('textbox', { name: '重命名看板' })
  await boardTitle.fill('统计看板')
  await boardTitle.press('Enter')
  const board = mainPage.locator('.board-column', { has: mainPage.getByRole('button', { name: '统计看板', exact: true }) })
  await board.locator('.add-card').click()
  const cardTitle = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await cardTitle.fill('统计卡片')
  await cardTitle.press('Enter')


  await mainPage.getByRole('button', { name: '管理侧边栏' }).click()
  await mainPage.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  await expect(mainPage.locator('.current-lifecycle-metrics .important')).toBeDisabled()
  await mainPage.locator('.statistics-tabs').getByText('项目', { exact: true }).click()
  await expect(mainPage.locator('.backlog')).toHaveCount(3)
  await mainPage.getByRole('button', { name: '看板对比', exact: true }).click()
  const comparison = mainPage.locator('.comparison tbody tr').filter({ hasText: '统计项目 / 统计看板' })
  await expect(comparison).toHaveCount(1)
  await comparison.locator('td button').first().click()
  await expect(mainPage.locator('.trend-details')).toContainText('统计卡片')
  await mainPage.keyboard.press('Escape')
  await expect(mainPage.locator('.trend-details')).toBeHidden()
  await mainPage.locator('.statistics-tabs').getByText('任务', { exact: true }).click()
  await expect(mainPage.locator('.backlog')).toHaveCount(3)
  const type = mainPage.getByLabel('任务类型', { exact: true })
  await type.selectOption('recurring')
  await expect(mainPage.locator('.task-trend .created b')).toHaveText('0')
  await type.selectOption('ordinary')
  const chart = mainPage.locator('.task-trend')
  await expect(chart.locator('.trend-legend .created b')).toHaveText('1')
  await expect(chart.locator('.trend-legend strong')).toHaveText('净增 +1')
  const heat = chart.locator('.task-heatmap')
  await heat.locator('summary').click()
  await expect(heat.locator('.focus-calendar button:enabled')).toHaveCount(0)
  await heat.getByRole('button', { name: '新增', exact: true }).click()
  const date = heat.locator('.focus-calendar button:enabled')
  await expect(date).toHaveAttribute('data-level', '4')
  await date.click()
  await expect(mainPage.locator('.trend-details')).toContainText('统计卡片')
  await closeDrawerAtEdge(mainPage.locator('.trend-details'), 'top')
  await expect(date).toBeFocused()
  await heat.locator('summary').click()
  await chart.locator('.trend-bars .created').click()
  const dialog = mainPage.locator('.trend-details')
  await expect(dialog).toContainText('统计卡片')
  await expect(dialog).toContainText('统计项目 · 统计看板')
  const top = await mainPage.locator('.statistics-page').evaluate(el => el.scrollTop)
  await dialog.locator('.statistics-task').click()
  await expect(mainPage.locator('.project-location-banner')).toContainText('统计卡片')
  await mainPage.getByRole('button', { name: '返回原位置' }).click()
  await expect(dialog.locator('.statistics-task')).toBeFocused()
  await expect.poll(() => mainPage.locator('.statistics-page').evaluate(el => el.scrollTop)).toBe(top)
  await closeDrawerAtEdge(dialog, 'top')
  await expect(dialog).toBeHidden()
  await expect(chart.locator('.trend-bars .created')).toBeFocused()
  await mainPage.locator('.statistics-period-select').selectOption('week')
  await expect(chart.locator('.trend-group')).toHaveCount(7)
  await chart.getByRole('button', { name: '周', exact: true }).click()
  await expect(chart.locator('.trend-group').last().locator('.created')).toHaveAttribute('aria-label', /新增 1$/)
  await mainPage.locator('.statistics-period-select').selectOption('year')
  await expect(chart.getByRole('button', { name: '月', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(chart.locator('.trend-legend .created b')).toHaveText('1')
})

test('statistics detects a running host that only understands the earlier trend query', async ({ mainPage: page, electronApp }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('statistics:load-tasks')
    ipcMain.handle('statistics:load-tasks', () => ({ important: 3, trend: { days: [] } }))
  })
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  await page.locator('.current-lifecycle-metrics .important').click()
  await expect(page.getByRole('alert')).toContainText(process.platform === 'win32' ? '系统托盘' : '⌘Q')
  await expect(page.locator('.trend-details')).toHaveCount(0)
})

test('overdue age and project groups open the same current tasks', async ({ mainPage: page }) => {
  await page.evaluate(cards => window.api.createCards(cards), [cardFixture({
    boardId: '__yishankanban_inbox__', title: '积压样本', dueAt: '2020-01-01T09:00'
  })])
  await page.reload()
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  for (const [tab, label] of [['任务', '＞30 天'], ['项目', '未分配']]) {
    await page.locator('.statistics-tabs').getByText(tab, { exact: true }).click()
    const row = page.locator('.backlog button').filter({ hasText: label }).first()
    await expect(row.locator('strong')).toHaveText('1')
    await row.click()
    await expect(page.locator('.statistics-task')).toContainText('积压样本')
    await page.keyboard.press('Escape')
    await expect(row).toBeFocused()
  }
})

test('tag comparison respects direct assignments, sorting and untagged details', async ({ mainPage: page }) => {
  const now = new Date().toISOString()
  await page.evaluate(async ({ now, cards }) => {
    for (const id of ['优先级', '高', '紧急']) {
      await window.api.createTag({ id, parentId: id === '高' ? '优先级' : null, title: id, titleAutoGenerated: false,
        sort: 0, createdAt: now, updatedAt: now, deletedAt: null })
    }
    await window.api.createCards(cards)
  }, { now, cards: ['多标签任务', '未分类任务'].map((title, i) => cardFixture({
    id: 'comparison-' + i, title, boardId: '__yishankanban_inbox__', createdAt: now, updatedAt: now,
    tagIds: i ? [] : ['高', '紧急'], flagged: !i
  })) })
  await page.reload()
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  await page.locator('.statistics-tabs').getByText('标签', { exact: true }).click()
  const table = page.locator('.comparison')
  const rows = table.locator('tbody tr')
  await expect(rows).toHaveCount(3)
  await table.locator('thead').getByText('重要').click()
  await expect(rows.last()).toContainText('无标签')
  await rows.last().locator('td button').first().click()
  await expect(page.locator('.statistics-task')).toHaveText(/未分类任务/)
  await page.keyboard.press('Escape')
  await table.locator('input').fill('优先级')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('优先级 / 高')
  await rows.first().locator('td button').nth(3).click()
  await expect(page.locator('.statistics-task')).toHaveText(/多标签任务/)
  await expect(page.locator('#trend-heading')).toContainText('当前 · 1')
})

test('review separates undated completions and opens period details', async ({ mainPage: page }) => {
  const now = new Date().toISOString()
  const createdAt = new Date(Date.now() - 3600000).toISOString()
  const cards = ['按时样本', '迟交样本', '无期限样本'].map((title, i) => cardFixture({
    id: 'review-' + i, title, boardId: '__yishankanban_inbox__', status: 'done', executionStatus: 'done',
    createdAt, updatedAt: now, statusChangedAt: now, dueAt: ['2099-01-01T09:00', '2020-01-01T09:00', null][i]
  }))
  await page.evaluate(cards => window.api.createCards(cards), cards)
  await page.reload()
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  await page.locator('.statistics-tabs').getByText('复盘', { exact: true }).click()
  const review = page.locator('.review-card')
  await expect(review).toHaveCount(3)
  await expect(review.first().locator('.focus-totals strong')).toHaveText('50%')
  await expect(review.nth(1).locator('.focus-totals strong')).toHaveText('—')
  await review.first().getByText('逾期完成').click()
  await expect(page.locator('.statistics-task')).toContainText('迟交样本')
  await expect(page.locator('.statistics-task')).toContainText('截止')
  await page.keyboard.press('Escape')
  await review.last().getByText('有效样本').click()
  await expect(page.locator('.statistics-task')).toHaveCount(3)
  await page.keyboard.press('Escape')
  await page.locator('.statistics-scope').selectOption('ordinary')
  await expect(review).toHaveCount(2)
})

test('local review generates weekly and monthly reports and copies only on request', async ({ mainPage: page }) => {
  const now = new Date().toISOString()
  await page.evaluate(async card => {
    await window.api.createCards([card])
    await window.api.recordFocusCredit({ id: 'report-credit', targetType: 'global', targetId: '__global_focus__',
      projectId: null, completedAt: card.updatedAt, minutes: 35, pomodoros: 0 })
  }, cardFixture({ id: 'report-task', title: '报告样本', boardId: '__yishankanban_inbox__',
    status: 'done', executionStatus: 'done', createdAt: now, updatedAt: now, statusChangedAt: now }))
  await page.reload()
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => {
      document.body.dataset.reportCopy = text
    } })
  })
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  await page.locator('.statistics-tabs').getByText('复盘', { exact: true }).click()
  const report = page.locator('.period-report')
  await report.getByText('本周', { exact: true }).click()
  await expect(report.locator('header')).toContainText('周报')
  await expect(report).toContainText('完成 1 项')
  await expect(report).toContainText('35m')
  await expect(page.locator('body')).not.toHaveAttribute('data-report-copy')
  await report.getByText('复制报告').click()
  await expect(page.locator('body')).toHaveAttribute('data-report-copy', /## 周报[\s\S]*完成 1 项[\s\S]*35m/)
  await report.getByText('上月', { exact: true }).click()
  await expect(report.locator('header')).toContainText('月报')
  await expect(report).toContainText('完成 0 项')
  await expect(report).not.toContainText('35m')
  await report.getByText('本月', { exact: true }).click()
  await expect(report).toContainText('完成 1 项')
  await page.locator('.statistics-scope').selectOption('recurring')
  await expect(report).toContainText('完成 0 项')
  await expect(report).toContainText('35m')
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async () => { throw new Error('denied') } })
  })
  await report.getByText('复制报告').click()
  await expect(report.locator('textarea')).toHaveValue(/## 月报[\s\S]*周期任务/)
})

test('statistics reuses panel reads across tabs and isolates task filters', async ({ mainPage: page, electronApp }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    let calls = 0
    ipcMain.removeHandler('statistics:load-tasks')
    ipcMain.handle('statistics:load-tasks', (_event, ...args) => {
      const query = args.at(-1)
      if (query.metric === 'backlog') return { trend: { backlog: { counts: { old: ++calls, idle7: 4, idle14: 3, idle30: 2 }, groups: [] } } }
      return { trend: { supportsDetails: true, days: [] } }
    })
  })
  await page.getByRole('button', { name: '管理侧边栏' }).click()
  await page.locator('.sidebar-more-link').filter({ hasText: '统计' }).click()
  const tab = (name: string) => page.locator('.statistics-tabs').getByText(name, { exact: true }).click()
  const old = page.locator('.backlog button').filter({ hasText: '创建满 30 天仍未完成' }).locator('strong')
  await tab('任务')
  await expect(page.locator('.backlog button').filter({ hasText: '近 30 天无直接推进' }).locator('strong')).toHaveText('2')
  await expect(old).toHaveText('1')
  await tab('总览')
  await tab('任务')
  await expect(old).toHaveText('1')
  await page.locator('.statistics-scope').selectOption('ordinary')
  await expect(old).toHaveText('2')
  await page.locator('.statistics-scope').selectOption('')
  await expect(old).toHaveText('1')
})
