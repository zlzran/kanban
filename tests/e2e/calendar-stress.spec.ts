import { _electron as electron } from "@playwright/test"
import { test, expect, macWindowRestoreArgs } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

const inbox = '__yishankanban_inbox__'
test.skip(!process.env.CALENDAR_STRESS, 'Opt in with CALENDAR_STRESS=1')
test.setTimeout(480000)

test('calendar 10k mixed timestamps, paging, rapid navigation and rendering', async ({ mainPage: page }) => {
  const count = 10000
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const day = [start.getFullYear(), String(start.getMonth() + 1).padStart(2, '0'), String(start.getDate()).padStart(2, '0')].join('-')
  const end = new Date(start)
  end.setHours(23, 59, 59, 999)
  for (let i = 0; i < count; i += 200) {
    const rows = Array.from({ length: 200 }, (_, j) => {
      const id = i + j
      const at = new Date(start)
      at.setMinutes((id * 37) % 1440)
      const availableAt = id % 2 ? at.toISOString() : day + 'T' + at.toTimeString().slice(0, 5)
      return cardFixture({ id: 'bench-' + id, boardId: inbox, title: '负载 ' + id, availableAt, flagged: id % 7 === 0 })
    })
    await page.evaluate(cards => window.api.createCards(cards), rows)
    if (i % 2000 === 0) console.log('seeded', i + rows.length)
  }
  await page.reload()
  const query = { now: start.toISOString(), rangeStart: start.toISOString(), rangeEnd: end.toISOString(),
    projectIds: [inbox], statuses: ['waiting', 'in_progress'] as const, flaggedOnly: false }
  const metrics = await page.evaluate(async q => {
    const ids = new Set<string>()
    const elapsed: number[] = []
    let cursor = null
    do {
      const before = performance.now()
      const result = await window.api.loadCalendarCards({ ...q, statuses: [...q.statuses] }, cursor, 120)
      elapsed.push(performance.now() - before)
      for (const card of result.cards) {
        if (ids.has(card.id)) throw Error('duplicate ' + card.id)
        ids.add(card.id)
      }
      cursor = result.nextCursor
    } while (cursor && elapsed.length < 100)
    return { size: ids.size, pages: elapsed.length, first: elapsed[0], total: elapsed.reduce((x,y) => x+y), p95: elapsed.sort((x,y) => x-y)[Math.floor(elapsed.length * .95)] }
  }, query)
  console.log('calendar IPC ms', metrics)
  expect(metrics.size).toBe(count)
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  const began = Date.now()
  await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  const range = page.getByRole('navigation', { name: '日历范围' })
  await range.getByRole('button', { name: '今天' }).click()
  await page.locator('.calendar-time-event').first().waitFor({ timeout: 60000 })
  console.log('first UI ms', Date.now() - began)
  await range.getByRole('button', { name: '本周' }).click()
  await range.getByRole('button', { name: '本月' }).click()
  await page.getByRole('button', { name: '下个月' }).click()
  await page.getByRole('button', { name: '上个月' }).click()
  const ready = Date.now()
  const cell = page.locator('.calendar-day.today')
  await expect.poll(() => cell.evaluate(el => el.querySelectorAll('.calendar-event').length +
    Number(el.querySelector('.calendar-month-overflow-count')?.textContent?.match(/\d+/)?.[0] || 0)), { timeout: 180000 }).toBe(count)
  console.log('full month UI ms', Date.now() - ready)
  await range.getByRole('button', { name: '今天' }).click()
  const dayStart = Date.now()
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('.calendar-time-event').length +
    Array.from(document.querySelectorAll('.calendar-time-overlap-count')).reduce((n, el) => n + Number(el.textContent?.match(/\d+/)?.[0]), 0)), { timeout: 180000 }).toBe(count)
  console.log('full day UI ms', Date.now() - dayStart)
  const frames = await page.locator('.calendar-time-scroll').evaluate(async el => {
    const samples = []
    for (let i = 0; i < 60; i++) {
      const t = performance.now()
      el.scrollTop = i * 25
      await new Promise(requestAnimationFrame)
      samples.push(performance.now() - t)
    }
    return samples.sort((a,b) => a-b)[57]
  })
  console.log('scroll frame p95 ms', frames)
  // Measure the visible week separately from completion. Scope to seven
  // columns so the outgoing day cannot satisfy the first-card check.
  const weekStart = Date.now()
  await range.getByRole('button', { name: '本周' }).click()
  const columns = page.locator('.calendar-time-column')
  await expect(columns).toHaveCount(7)
  await columns.locator('.calendar-time-event').first().waitFor({ timeout: 60000 })
  console.log('week first visible ms', Date.now() - weekStart)
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('.calendar-time-event').length +
    Array.from(document.querySelectorAll('.calendar-time-overlap-count')).reduce((n, el) => n + Number(el.textContent?.match(/\d+/)?.[0]), 0)), { timeout: 180000 }).toBe(count)
  console.log('week complete ms', Date.now() - weekStart)
  const monthStart = Date.now()
  await range.getByRole('button', { name: '本月' }).click()
  await cell.locator('.calendar-event').first().waitFor({ timeout: 60000 })
  console.log('month first visible ms', Date.now() - monthStart)
  await expect.poll(() => cell.evaluate(el => el.querySelectorAll('.calendar-event').length +
    Number(el.querySelector('.calendar-month-overflow-count')?.textContent?.match(/\d+/)?.[0] || 0)), { timeout: 180000 }).toBe(count)
  expect(await page.locator('.calendar-load-error').count()).toBe(0)
})

test('calendar seeded mutation and cursor oracle', async ({ mainPage: page }) => {
  const rows = Array.from({ length: 160 }, (_, i) => cardFixture({ id: 'fuzz-' + i, boardId: inbox, title: '随机任务' + i }))
  await page.evaluate(cards => window.api.createCards(cards), rows)
  const model = new Map(rows.map(card => [card.id, card]))
  for (let seed = 1; seed <= 50; seed++) {
    let state = seed
    const pick = (n: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return Math.floor(state * n / 4294967296)
    }
    for (let step = 0; step < 200; step += 20) {
      const ids = new Set<string>()
      while (ids.size < 20) ids.add('fuzz-' + pick(rows.length))
      const patches = Array.from(ids, cardId => {
        const card = model.get(cardId)!
        const date = ['2028-02-28', '2028-02-29', '2028-03-01', '2027-12-31', '2028-01-01'][pick(5)]
        const time = ['00:00', '23:59:59.999', '12:20', '00:05', '18:30'][pick(5)]
        const local = date + 'T' + time
        const value = pick(2) ? local : new Date(local).toISOString()
        const mode = pick(6)
        const patch = mode === 0 ? { flagged: !card.flagged }
          : mode === 1 ? { availableAt: null, dueAt: null }
          : mode === 2 ? { availableAt: date + 'T00:00', dueAt: date + 'T23:59:59.999' }
          : mode === 3 ? { title: '种子' + seed + '-' + step + cardId }
          : mode === 4 ? { availableAt: value, dueAt: null } : { dueAt: value, availableAt: null }
        Object.assign(card, patch)
        return { cardId, patch }
      })
      const label = 'seed=' + seed + ', step=' + step
      try {
        await page.evaluate(patches => window.api.applyCardMutationBatch({ patches, creates: [] }), patches)
        const date = ['2028-02-28', '2028-02-29', '2028-03-01', '2027-12-31', '2028-01-01'][pick(5)]
        const query = { projectIds: [inbox], flaggedOnly: pick(4) === 0, unscheduled: pick(6) === 0,
          now: '2028-02-01T00:00', rangeStart: date + 'T00:00', rangeEnd: date + 'T23:59:59.999' }
        const expected = [...model.values()].filter(c => {
          if (query.flaggedOnly && !c.flagged) return false
          const value = c.dueAt || c.availableAt
          if (query.unscheduled) return !value
          return !!value && Date.parse(value) >= Date.parse(query.rangeStart) && Date.parse(value) <= Date.parse(query.rangeEnd)
        }).map(c => [c.id, c.title, c.availableAt, c.dueAt, c.flagged]).sort()
        const actual = await page.evaluate(async ({ query, limit }) => {
          const result = []
          let cursor = null
          do {
            const next = await window.api.loadCalendarCards({ ...query, statuses: ['waiting', 'in_progress'] }, cursor, limit)
            result.push(...next.cards.map(c => [c.id, c.title, c.availableAt, c.dueAt, c.flagged]))
            if (result.length > 160 || (!next.cards.length && next.nextCursor)) throw Error('cursor stalled')
            cursor = next.nextCursor
          } while (cursor)
          return result.sort()
        }, { query, limit: [7, 17, 119, 120, 121][pick(5)] })
        expect(actual, label).toEqual(expected)
      } catch (error) { console.error(label); throw error }
    }
    if (seed % 10 === 0) { console.log('completed seed', seed); await page.reload() }
  }
})

test('calendar random pointer targets after scrolling, cancellation, undo and reload', async ({ mainPage: page }) => {
  const start = new Date()
  const day = [start.getFullYear(), String(start.getMonth() + 1).padStart(2, '0'), String(start.getDate()).padStart(2, '0')].join('-')
  const at = (slot: number) => day + 'T' + String(Math.floor(slot / 2)).padStart(2, '0') + (slot % 2 ? ':30' : ':00')
  let slot = 18
  await page.evaluate(card => window.api.createCards([card]), cardFixture({
    id: 'pointer', boardId: inbox, title: '落位测试', availableAt: at(slot), dueAt: at(slot + 2)
  }))
  const open = async () => {
    await page.reload()
    await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
    await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
    await page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  }
  await open()
  const row = page.locator('.calendar-time-event').filter({ hasText: '落位测试' })
  const assertSaved = async (n: number) => {
    await expect.poll(() => page.evaluate(async () => {
      const [card] = await window.api.loadCardEntities(['pointer'])
      return [card.availableAt, card.dueAt]
    })).toEqual([at(n), at(n + 2)])
    await expect(row).toHaveCSS('top', n * 40 + 'px')
  }
  let reloadedBeforeUndo = false
  let seed = 41173
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed * n / 4294967296)
  }
  for (let i = 0; i < 60; i++) {
    if (i % 10 === 0) {
      await page.setViewportSize({ width: 950 + pick(360), height: 705 + pick(140) })
      await open()
    }
    await assertSaved(slot)
    const dest = (slot + 1 + pick(45)) % 46
    const cancel = pick(5) === 0
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const box = (await row.boundingBox())!
    await page.mouse.move(box.x + 30, box.y + 5 + pick(59))
    await page.mouse.down()
    await page.locator('.calendar-time-scroll').evaluate((el, n) => { el.scrollTop = n * 40 - el.clientHeight / 2 }, dest)
    const col = (await page.locator('.calendar-time-column').boundingBox())!
    await page.mouse.move(col.x + col.width / 2, col.y + dest * 40 + 3 + pick(32))
    const preview = page.locator('.calendar-time-event:has(.calendar-drop-preview)')
    await expect(preview, 'step ' + i).toHaveCSS('top', dest * 40 + 'px')
    await expect(preview).toContainText(at(dest).slice(11))
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await assertSaved(cancel ? slot : dest)
    if (!cancel && (pick(4) === 0 || !reloadedBeforeUndo)) {
      if (!reloadedBeforeUndo) {
        reloadedBeforeUndo = true
        await open()
        await assertSaved(dest)
      }
      await page.keyboard.press('ControlOrMeta+z')
      await assertSaved(slot)
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await assertSaved(dest)
    }
    if (!cancel) slot = dest
  }
})

test.describe('isolated workspace', () => {
  test.use({ freeEdition: false })
  test('calendar switching workspaces does not leak identically keyed task data', async ({ mainPage: page }) => {
    const query = { projectIds: [inbox], statuses: ['waiting', 'in_progress'] as const, now: '2028-02-29T08:00',
      rangeStart: '2028-02-29T00:00', rangeEnd: '2028-02-29T23:59', flaggedOnly: false }
    const write = async (title: string) => page.evaluate(c => window.api.createCards([c]),
      cardFixture({ id: 'same-id', boardId: inbox, availableAt: query.now, title }))
    const first = await page.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)
    await write('甲')
    const second = await page.evaluate(async () => (await window.api.createWorkspace('隔离乙'))!.info.workspaceId)
    await write('乙')
    for (const id of [first, second, first]) {
      await page.evaluate(id => window.api.switchWorkspace(id), id)
      await page.reload()
      await expect.poll(() => page.evaluate(async q =>
        (await window.api.loadCalendarCards({ ...q, statuses: [...q.statuses] })).cards.map(c => c.title), query))
        .toEqual([id === first ? '甲' : '乙'])
    }
  })
})

test('calendar seeded completion, pause, deletion, parent visibility and split filters', async ({ mainPage: page }) => {
  const cards = Array.from({ length: 40 }, (_, index) => cardFixture({
    id: 'life-' + index, title: '状态' + index, boardId: inbox,
    parentId: index % 2 ? 'life-' + (index - 1) : null,
    availableAt: index % 2 ? '2021-01-01T13:00' : '2021-01-01T09:00'
  }))
  await page.evaluate(cards => window.api.createCards(cards), cards)
  let seed = 8703
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed * max / 4294967296)
  }
  const statuses: string[] = cards.map(() => 'in_progress')
  for (let i = 0; i < 120; i++) {
    const index = random(20) * 2
    if (statuses[index] !== 'deleted') {
      const status = i > 90 && random(3) === 0 ? 'deleted' : (['done', 'abandoned', 'in_progress'] as const)[random(3)]
      const patch = status === 'deleted' ? { status, lifecycleStatus: 'deleted' as const } :
        { status, executionStatus: status === 'abandoned' ? 'paused' as const : status }
      const result = await page.evaluate(({ id, patch }) => window.api.patchCard(id, patch), { id: cards[index].id, patch })
      expect(result.status).toBe('applied')
      statuses[index] = status
    }
    const filter = (['waiting', 'in_progress', 'done', 'abandoned'] as const)[random(4)]
    const expected = cards.filter((_, n) => {
      if (n % 2) return !['done', 'deleted'].includes(statuses[n - 1]) && filter === 'waiting'
      return statuses[n] === filter
    }).map(c => c.id).sort()
    const actual = await page.evaluate(async status => (await window.api.loadCalendarCards({
      projectIds: ['__yishankanban_inbox__'], statuses: [status], flaggedOnly: false,
      now: '2021-01-01T12:00', rangeStart: '2021-01-01T00:00', rangeEnd: '2021-01-01T23:59:59.999'
    }, null, 120)).cards.map(c => c.id).sort(), filter)
    expect(actual, 'seed 8703 step ' + i + ' filter ' + filter).toEqual(expected)
  }
})

test('calendar committed reschedule survives abrupt exit and repeated navigation', async ({ mainPage, electronApp, userDataPath }) => {
  const now = new Date()
  const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
  const rows = Array.from({ length: 240 }, (_, i) => cardFixture({
    id: 'recover-' + i, boardId: inbox, title: '恢复' + i, availableAt: date + 'T11:00'
  }))
  await mainPage.evaluate(cards => window.api.createCards(cards), rows)
  const result = await mainPage.evaluate(day => window.api.patchCard('recover-0', {
    availableAt: day + 'T08:00', dueAt: day + 'T08:45'
  }), date)
  expect(result.status).toBe('applied')
  const child = electronApp.process()
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  expect(child.kill('SIGKILL')).toBeTruthy()
  await exited
  const app = await electron.launch({
    args: ['.', '--user-data-dir=' + userDataPath, ...macWindowRestoreArgs],
    env: { ...process.env, YISHANKANBAN_TEST_FREE: '1', YISHANKANBAN_E2E: '1' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('.app-shell')
    const saved = await page.evaluate(async () => (await window.api.loadCardEntities(['recover-0']))[0])
    expect([saved.availableAt, saved.dueAt]).toEqual([date + 'T08:00', date + 'T08:45'])
    await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
    await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
    const cdp = await page.context().newCDPSession(page)
    const samples = []
    for (let round = 0; round <= 100; round++) {
      for (const name of ['本周', '本月', '今天']) {
        await page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name }).click()
        await expect(page.locator(name === '本月' ? '.calendar-day.today .calendar-event' : '.calendar-time-column.today .calendar-event').first()).toBeVisible()
      }
      if (round % 20 === 0) {
        await expect(page.locator('.calendar-time-column.today')).toContainText('08:45')
        await cdp.send('HeapProfiler.collectGarbage')
        const { usedSize } = await cdp.send('Runtime.getHeapUsage')
        const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
        samples.push({ round, heapMB: Math.round(usedSize / 1048576 * 10) / 10, nodes, jsEventListeners })
        console.log('calendar memory', samples.at(-1))
      }
    }
    expect(samples.at(-1)!.heapMB).toBeLessThan(samples[1].heapMB + 30)
  } finally {
    const proc = app.process()
    if (proc.exitCode === null && proc.signalCode === null) {
      const done = new Promise<void>(resolve => proc.once('exit', () => resolve()))
      if (proc.kill('SIGKILL')) await done
    }
  }
})
