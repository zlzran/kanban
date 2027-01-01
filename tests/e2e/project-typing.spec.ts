import { DatabaseSync } from 'node:sqlite'
import { realpathSync, writeFileSync } from 'node:fs'
import { sep } from 'node:path'
import { test, expect, createTestProject } from './fixtures'

test('project typing preserves IME drafts and rapid scrolling skips offscreen kanbans', async ({ mainPage: page, userDataPath, electronApp }, testInfo) => {
  const large = process.env.YISHAN_STRESS_100K === '1'
  if (large) test.setTimeout(150_000)
  await createTestProject(page)
  const { path, id, project } = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return { path: (await window.api.getDatabaseInfo()).path, id: state.boards.find(b => b.projectId === state.lastProjectId)!.id, project: state.lastProjectId! }
  })
  expect(realpathSync(path).startsWith(realpathSync(userDataPath) + sep)).toBe(true)
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE')
    const addBoard = db.prepare("INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES(?,?,'Fixture','#aaa',?,'2026-01-01','2026-01-01')")
    const addCard = db.prepare("INSERT INTO cards(id,board_id,title,sort,created_at,updated_at,parent_id,repeat_instance,generated_by_rule_id) VALUES(?,?,'Draft',?,'2026-01-01','2026-01-01',?,?,?)")
    for (let n = 0; n < 16; n++) {
      const board = n ? 'fixture-' + n : id
      if (n) addBoard.run(board, project, n)
      const count = large ? 6185 + Number(n < 5) : (n < 3 ? 50 : 49)
      for (let i = 0; i < count; i++) addCard.run('task-' + n + '-' + i, board, i, null, 0, null)
    }
    db.exec("UPDATE cards SET card_type='recurrence_rule',repeat_enabled=1,status='paused',execution_status='paused' WHERE id='task-1-0'")
    for (let i = 0; i < 1035; i++) addCard.run('generated-' + i, 'fixture-1', i, 'task-1-0', 1, 'task-1-0')
    if (large) expect(db.prepare("SELECT COUNT(*) n FROM workspace_items WHERE id GLOB 'task-*' OR id GLOB 'generated-*'").get()?.n).toBe(100000)
    db.exec('COMMIT')
  } finally { db.close() }

  await page.addInitScript(() => {
    const probe = { commits: 0, reads: 0, times: [] as number[] }
    Object.assign(window, { probe, __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true, inject: () => 1, onCommitFiberUnmount: () => {},
      onCommitFiberRoot: () => { probe.commits++ }
    } })
    let start = 0
    document.addEventListener('input', () => { start = performance.now() }, true)
    document.addEventListener('input', () => { probe.times.push(performance.now() - start) })
    const height = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!.get!
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      get() { probe.reads++; return height.call(this) }
    })
  })
  await page.reload()
  const card = page.locator('[data-page-focus-id="task-0-0"]')
  await expect(card).toBeVisible()
  await page.evaluate(() => new Promise<void>(resolve => {
    const probe = Reflect.get(window, 'probe')
    let last = probe.commits, frames = 0, total = 0
    function tick() {
      frames = last === probe.commits ? frames + 1 : 0
      last = probe.commits
      if (frames >= 12 || ++total === 180) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
  const initial = await page.locator('.boards-viewport').evaluate(viewport => {
    const columns = [...viewport.querySelectorAll('.board-column')]
    return { shells: columns.length, loaded: columns.filter(el => el.querySelector('.card-item')).length,
      cards: viewport.querySelectorAll('.card-item').length, height: viewport.scrollHeight, view: viewport.clientHeight }
  })
  console.log('initial', initial)
  const typing: Record<string, unknown>[] = []
  // Test-only heartbeat. Main and renderer have independent clocks.
  await electronApp.evaluate(() => {
    const delays: number[] = []
    let last = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      delays.push(Math.max(0, now - last - 10))
      last = now
    }, 10)
    Object.assign(globalThis, { projectHeartbeat: { timer, delays } })
  })
  const display = card.locator('.card-inline-display.title')
  await display.click()
  if (!await card.locator('input.card-inline-input').isVisible()) await display.click()
  const title = card.locator('input.card-inline-input')
  await expect(title).toBeFocused()
  const measure = async (field: string) => {
    await page.evaluate(() => Object.assign(Reflect.get(window, 'probe'), { commits: 0, reads: 0, times: [] }))
    await page.evaluate(() => new Promise<void>(resolve => {
      let i = 0
      const gaps: number[] = []
      let last = performance.now()
      function type() {
        const now = performance.now()
        if (i) gaps.push(now - last)
        if (i++ === 40) {
          Reflect.get(window, 'probe').gaps = gaps.sort((a, b) => a - b)
          resolve()
          return
        }
        last = now
        document.execCommand('insertText', false, '山')
        requestAnimationFrame(type)
      }
      requestAnimationFrame(type)
    }))
    const { times, commits, reads, gaps } = await page.evaluate(() => Reflect.get(window, 'probe'))
    times.sort((a: number, b: number) => a - b)
    const sample = { field, commits, reads, maxFrame: gaps[39], frame95: gaps[37], median: times[19], p95: times[37] }
    typing.push(sample)
    console.log(sample)
    console.log('PERF mac.typing n=40 field=' + field + ' p95=' + sample.p95 + ' frame95=' + sample.frame95)
    expect(times).toHaveLength(40)
    return reads
  }
  expect(await measure('title')).toBe(0)
  await title.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(title).toBeFocused()
  await title.press('Escape')
  await expect(card.locator('.card-inline-display.title')).toHaveText('Draft')
  // The row's capture handler is created by BoardsView. Its identity exposes
  // parent renders without adding production instrumentation.
  const rowHandler = () => page.locator('.boards-row').evaluate(row => {
    const key = Object.keys(row).find(name => name.startsWith('__reactProps$'))
    if (!key) throw new Error('Missing React host props for kanban render probe')
    const handler = Reflect.get(row, key).onPointerDownCapture
    const probe = Reflect.get(window, 'probe')
    probe.initialHandler ??= handler
    return typeof handler === 'function' && handler === probe.initialHandler
  })
  expect(await rowHandler()).toBe(true)
  await page.keyboard.press('ControlOrMeta+E')
  const content = card.locator('textarea.card-inline-input')
  await expect(content).toBeFocused()
  expect(await rowHandler()).toBe(true)
  const reads = await measure('content')
  expect(reads).toBe(0)
  await expect(content).toHaveValue('山'.repeat(40))
  await content.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(content).toBeFocused()
  await content.fill('一行')
  const single = await content.evaluate(el => el.clientHeight)
  await content.fill('测试\n'.repeat(45))
  await expect.poll(() => content.evaluate(el => el.clientHeight)).toBeGreaterThan(single)
  expect(await content.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  await content.fill('验收草稿')
  await expect.poll(() => content.evaluate(el => el.clientHeight)).toBe(single)
  await content.press('ControlOrMeta+Enter')
  await expect.poll(() => page.evaluate(async () => (await window.api.loadCardEntities(['task-0-0']))[0].content)).toBe('验收草稿')
  const viewport = page.locator('.boards-viewport')
  const scroll = async () => viewport.evaluate(async el => {
    const probe = Reflect.get(window, 'probe')
    probe.commits = 0
    const gaps: number[] = []
    let last = performance.now()
    for (let i = 0; i <= 120; i++) {
      el.scrollTop = (el.scrollHeight - el.clientHeight) * (1 - Math.abs(i % 60 - 30) / 30)
      await new Promise(requestAnimationFrame)
      const now = performance.now()
      if (i) gaps.push(now - last)
      last = now
    }
    gaps.sort((a,b) => a-b)
    return { p95: gaps[113], over33: gaps.filter(t => t > 33).length, max: gaps.at(-1), commits: probe.commits }
  })
  const first = await scroll()
  console.log('scroll', first)
  const repeated = await scroll()
  console.log('repeat', repeated)
  // Crossing both bottom edges should not mount and unmount the arrow four times.
  expect(repeated.commits).toBeLessThan(4)
  const board = page.locator('.board-column[data-page-focus-id="fixture-1"]')
  await board.locator('button.board-title').click()
  const name = board.locator('input.board-title')
  await name.fill('看板输入测试')
  await name.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(name).toBeFocused()
  await name.press('Enter')
  await expect(board.locator('button.board-title')).toHaveText('看板输入测试')
  expect(initial.loaded).toBeLessThan(initial.shells)
  await page.evaluate(() => {
    const probe = Reflect.get(window, 'probe')
    document.addEventListener('click', () => { probe.addStart = performance.now() }, { capture: true, once: true })
    window.addEventListener('yishankanban:entities-changed', event => {
      if (probe.addStart && probe.notifyDelay === undefined && (event as CustomEvent).detail.some(
        (change: { entityType: string; operation: string }) => change.entityType === 'card' && change.operation === 'upsert'
      )) probe.notifyDelay = performance.now() - probe.addStart
    })
    document.addEventListener('focusin', event => {
      if ((event.target as Element).matches('input.card-inline-input')) probe.focusDelay = performance.now() - probe.addStart
    })
  })
  await page.locator('.board-column').first().locator('.add-card').click()
  const added = page.locator('input.card-inline-input')
  await expect(added).toBeFocused()
  const addToFocusMs = await page.evaluate(() => Reflect.get(window, 'probe').focusDelay)
  expect(Number.isFinite(addToFocusMs)).toBe(true)
  const addToNotificationMs = await page.evaluate(() => Reflect.get(window, 'probe').notifyDelay)
  console.log('PERF mac.create focus=' + addToFocusMs + ' notification=' + addToNotificationMs)
  expect(await measure('new title')).toBe(0)
  await expect(added).toHaveValue('山'.repeat(40))
  await added.press('Enter')
  const mainDelayMs = await electronApp.evaluate(() => {
    const { timer, delays } = Reflect.get(globalThis, 'projectHeartbeat') as { timer: NodeJS.Timeout; delays: number[] }
    clearInterval(timer)
    delays.sort((a, b) => a - b)
    return { samples: delays.length, max: delays.at(-1), p95: delays[Math.ceil(delays.length * .95) - 1] }
  })
  // Optional burst on the same fixture. Keep these samples separate from
  // independent launches and from the typing / scrolling heartbeat above.
  const burst: number[] = []
  if (process.env.YISHAN_PROFILE_ADDS === '1') {
    for (let index = 0; index < 30; index++) {
      await page.evaluate(() => {
        const probe = Reflect.get(window, 'probe')
        probe.focusDelay = undefined
        document.addEventListener('click', () => { probe.addStart = performance.now() }, { capture: true, once: true })
      })
      await page.locator('.board-column').first().locator('.add-card').click()
      await expect(added).toBeFocused()
      const delay = await page.evaluate(() => Reflect.get(window, 'probe').focusDelay)
      expect(Number.isFinite(delay)).toBe(true)
      burst.push(delay)
      await added.fill('连续新增 ' + index)
      await added.press('Enter')
      await expect(added).toHaveCount(0)
    }
    const sorted = [...burst].sort((a, b) => a - b)
    console.log('add burst', { samples: burst.length, p95: sorted[28], max: sorted[29] })
  }
  const report = testInfo.outputPath('project-performance.json')
  writeFileSync(report, JSON.stringify({
    version: 1, platform: process.platform, arch: process.arch, initial, typing,
    scroll: [first, repeated], addToFocusMs, addToNotificationMs, mainDelayMs, burst
  }, null, 2))
  await testInfo.attach('project-performance', { path: report, contentType: 'application/json' })
  const far = page.locator('.board-column[data-page-focus-id="fixture-15"]')
  await far.scrollIntoViewIfNeeded()
  await expect(far.locator('.card-item').first()).toBeVisible()
})
