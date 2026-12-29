import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './fixtures'

test('QA navigation soak records resource use and renderer failures', async ({ mainPage: page, electronApp }) => {
  const minutes = Number(process.env.YS_QA_MINUTES)
  const output = process.env.YS_QA_OUTPUT
  test.skip(!output || !minutes, 'Run npm run qa -- soak')
  const duration = minutes * 60000
  test.setTimeout(duration + 90000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('crash', () => errors.push('renderer crashed'))
  const start = Date.now()
  let nextSample = start
  let cycle = 0
  do {
    const before = Date.now()
    await page.locator('.nav-button[aria-label="日历"]').click({ timeout: 8000 })
    await expect(page.locator('.plan-filter-region')).toBeVisible()
    await page.locator('.nav-button[aria-label="收件箱"]').click({ timeout: 8000 })
    await expect(page.locator('.plan-filter-region')).toBeHidden()
    cycle++
    const elapsed = Date.now() - start
    if (Date.now() >= nextSample || elapsed >= duration) {
      const processes = await electronApp.evaluate(({ app }) => app.getAppMetrics().map(p => ({
        type: p.type, pid: p.pid, cpuPercent: p.cpu.percentCPUUsage, workingSetKB: p.memory.workingSetSize
      })))
      const dom = await page.locator('*').count()
      appendFileSync(join(output!, 'resources.jsonl'), JSON.stringify({
        elapsed, cycle, navigationMs: Date.now() - before, dom, processes, errors
      }) + '\n')
      nextSample += 60000
    }
    expect(errors).toEqual([])
    await expect(page.getByText('移山看板渲染时出现错误')).toHaveCount(0)
    if (elapsed >= duration) break
    await page.waitForTimeout(2000)
  } while (true)
})
