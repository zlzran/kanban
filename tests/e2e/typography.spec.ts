import { expect, test } from './fixtures'

test('Today, Habits and Statistics follow shared surface and type sizes', async ({ mainPage: page }) => {
  const open = async (label: string) => {
    await page.getByRole('button', { name: '管理侧边栏' }).click()
    await page.locator('.sidebar-more-link').filter({ hasText: label }).click()
  }
  await open('今天')
  await page.evaluate(() => { document.documentElement.dataset.fontSize = 'extra-large' })
  await expect(page.locator('.now-section-heading h2').first()).toHaveCSS('font-size', '15.5px')
  await open('习惯')
  await expect(page.locator('.habit-grid')).toHaveCSS('border-radius', '12px')
  await open('统计')
  const overview = page.locator('.current-lifecycle-metrics')
  await expect(overview.locator('.statistics-metric')).toHaveCount(7)
  await expect(page.locator('.statistics-card.current')).toHaveCSS('border-radius', '12px')
  await expect(overview.locator('.statistics-metric').first()).toHaveCSS('border-radius', '8px')
  for (const [width, expected] of [[1100, [4, 3]], [860, [2, 2, 2, 1]]] as const) {
    await page.setViewportSize({ width, height: 760 })
    await expect.poll(() => overview.evaluate(el => {
      const counts = new Map<number, number>()
      for (const item of el.children) {
        const y = item.getBoundingClientRect().top
        counts.set(y, (counts.get(y) ?? 0) + 1)
      }
      return [...counts.values()]
    })).toEqual(expected)
    expect(await overview.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
})

test('kanban text follows each root typography preset', async ({ mainPage }) => {
  await mainPage.locator('.app-shell').waitFor()
  for (const [preset, expected] of Object.entries({
    small: [12, 12, 11.5, 10.5, 10],
    medium: [13, 13, 12.5, 11.5, 10.5],
    large: [14, 14, 14, 13, 11.5],
    'extra-large': [16, 15.5, 16, 14.5, 12.5]
  })) {
    const actual = await mainPage.evaluate(size => {
      document.documentElement.dataset.fontSize = size
      const sample = document.createElement('div')
      sample.hidden = true
      sample.innerHTML = '<button class="project-tab"></button><header class="board-header"><button class="board-title"></button></header>' +
        '<div class="card-item"><button class="card-inline-display title"></button><button class="card-inline-display content"></button>' +
        '<button class="card-action-button due-button time-overdue"></button></div>'
      document.querySelector('.app-shell')!.append(sample)
      const sizes = Array.from(sample.querySelectorAll('button'), button => parseFloat(getComputedStyle(button).fontSize))
      sample.remove()
      return sizes
    }, preset)
    expect(actual).toEqual(expected)
  }
})
