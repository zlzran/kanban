import { DatabaseSync } from 'node:sqlite'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { expect, test, createTestProject } from './fixtures'

test('fixed visible pages and title edits at 10k, 50k and 100k cards', async ({ mainPage, userDataPath, electronApp }) => {
  test.skip(process.env.YISHAN_SCALE !== '1', 'Run separately with YISHAN_SCALE=1')
  test.setTimeout(300_000)
  await createTestProject(mainPage)
  const { path, id } = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return { path:(await window.api.getDatabaseInfo()).path, id:state.boards.find(b => b.projectId === state.lastProjectId)!.id }
  })
  expect(realpathSync(path).startsWith(realpathSync(userDataPath) + sep)).toBe(true)
  await mainPage.addInitScript(() => {
    const probe = window as Window & { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown; commits?: number }
    probe.commits = 0
    probe.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber:true, inject:() => 1, onCommitFiberUnmount:() => {},
      onCommitFiberRoot:() => { probe.commits = (probe.commits ?? 0) + 1 }
    }
  })
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const timings: Record<string, number[]> = {}
    Object.assign(globalThis, {timings})
    for (const [channel, original] of handlers) {
      if (!channel.startsWith('cards:') && !channel.startsWith('boards:') && !channel.startsWith('notes:')) continue
      handlers.set(channel, async (...args) => {
        const start = performance.now()
        try { return await original(...args) }
        finally { (timings[channel] ??= []).push(performance.now()-start) }
      })
    }
  })
  let seeded = 0
  for (const size of [10000,50000,100000]) {
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
      const insert = db.prepare("INSERT INTO cards(id,board_id,title,sort,created_at,updated_at) VALUES(?,?,'Benchmark',?,'2026-01-01','2026-01-01')")
      for (;seeded<size;seeded++) insert.run('bench-'+seeded,id,seeded)
      db.exec('COMMIT')
    } finally { db.close() }
    const start = performance.now()
    await mainPage.reload()
    const card = mainPage.locator('[data-page-focus-id="bench-0"]')
    await expect(card).toBeVisible()
    const reload = performance.now()-start
    const statsMs = await mainPage.evaluate(async ({id,size}) => {
      const samples = []
      for (let n = 0; n < 7; n++) {
        const start = performance.now()
        const stats = (await window.api.loadBoardStatistics([id]))[id]
        samples.push(performance.now() - start)
        if (stats.cardCount !== size || stats.noteCardCount || stats.cardFocusMinutes || stats.cardPomodoroCount) {
          throw new Error('Incorrect kanban statistics at ' + size)
        }
      }
      return samples.sort((a,b) => a-b)[3]
    }, {id,size})
    const count = await mainPage.locator('.card-item').count()
    expect(count).toBeLessThan(200)
    const input = mainPage.getByRole('textbox',{name:'编辑卡片标题'})
    const display = card.locator('.card-inline-display.title')
    await electronApp.evaluate(() => {
      for (const values of Object.values((globalThis as unknown as {timings: Record<string, number[]>}).timings)) values.length=0
    })
    const samples: number[][] = []
    for (let i=-5;i<30;i++) {
      const title = 'Edit-'+size+'-'+i
      await display.click()
      if (!await input.isVisible()) await display.click()
      await input.fill(title)
      const before = await mainPage.evaluate(() => (window as Window & {commits?:number}).commits ?? 0)
      const submit = performance.now()
      await input.press('Enter')
      await expect(display).toHaveText(title)
      const visible = performance.now()-submit
      const result = await mainPage.evaluate(async () => {
        const t = performance.now()
        const [stored] = await window.api.loadCardEntities(['bench-0'])
        return {title:stored.title,ipc:performance.now()-t,commits:(window as Window & {commits?:number}).commits ?? 0}
      })
      expect(result.title).toBe(title)
      if (i>=0) samples.push([visible,result.ipc,result.commits-before])
    }
    const last = 'Edit-'+size+'-29'
    const storedTitle = () => mainPage.evaluate(async () => (await window.api.loadCardEntities(['bench-0']))[0].title)
    await mainPage.keyboard.press('ControlOrMeta+Z')
    await expect(display).not.toHaveText(last)
    expect(await storedTitle()).toBe(await display.innerText())
    await mainPage.keyboard.press('ControlOrMeta+Shift+Z')
    await expect(display).toHaveText(last)
    expect(await storedTitle()).toBe(last)
    expect(await mainPage.locator('.card-item').count()).toBeLessThan(200)
    const stats = [0,1,2].map(j => {
      const sorted = samples.map(row=>row[j]).sort((a,b)=>a-b)
      return [sorted[14],sorted[28]].map(n=>+n.toFixed(2))
    })
    const handlers = await electronApp.evaluate(() => Object.entries((globalThis as unknown as {timings: Record<string, number[]>}).timings)
      .filter(([,ms]) => ms.length).map(([name,ms]) => [name,ms.length,+ms.sort((a,b)=>a-b)[Math.floor(ms.length/2)].toFixed(2)]))
    console.log(JSON.stringify({size,statsMs,handlers,reload:Math.round(reload),count,submitToText:stats[0],readIPC:stats[1],commits:stats[2]}))
  }
})
