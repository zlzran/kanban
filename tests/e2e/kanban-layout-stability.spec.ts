import { expect, test } from './fixtures'
import { build } from 'esbuild'
import { resolve } from 'node:path'

test('page appends do not cancel pending execution checks or flash earlier rows', async ({ mainPage }) => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { usePagedCardExecutionFacts } from ${JSON.stringify(resolve('src/renderer/src/hooks/usePagedCardExecutionFacts.ts'))};
    import { workspaceRepository } from ${JSON.stringify(resolve('src/renderer/src/platform/electronWorkspaceRepository.ts'))};
    const calls = []; const pending = [];
    workspaceRepository.loadCardExecutionContexts = ids => { calls.push(ids); return new Promise(resolve => pending.push(resolve)); };
    window.resolveExecution = () => pending.shift()?.({});
    const makeCard = id => ({ id, boardId:'test', status:'in_progress', updatedAt:'fixed', recordVersion:1 });
    function Harness() {
      const [cards, setCards] = useState([makeCard('a')]);
      window.appendExecutionCard = () => setCards(current => [...current, makeCard('b')]);
      const result = usePagedCardExecutionFacts(cards, {boards:[],projects:[]}, 0);
      return <pre data-testid="execution-cache">{JSON.stringify({checks:result.checks,calls})}</pre>;
    }
    const host = document.createElement('div'); document.body.appendChild(host); createRoot(host).render(<Harness />);
  ` }, bundle: true, write: false, format: 'iife', platform: 'browser' })
  await mainPage.evaluate(bundle.outputFiles[0].text)
  const output = mainPage.getByTestId('execution-cache')
  const read = async () => JSON.parse(await output.innerText()) as { checks: Record<string, { classified: boolean }>; calls: string[][] }
  await expect(output).toContainText('loading')
  await mainPage.evaluate('window.appendExecutionCard()')
  await expect.poll(async () => (await read()).calls).toEqual([['a'], ['b']])
  expect(Object.keys((await read()).checks)).toEqual(['a', 'b'])
  await mainPage.evaluate('window.resolveExecution()')
  await expect.poll(async () => Object.keys((await read()).checks)).toEqual(['b'])
  await mainPage.evaluate('window.resolveExecution()')
  await expect.poll(async () => Object.keys((await read()).checks)).toEqual([])
  expect((await read()).calls).toEqual([['a'], ['b']])
  await mainPage.evaluate(() => window.dispatchEvent(new CustomEvent('yishankanban:entities-changed', { detail: [
    {entityType:'card',entityId:'predecessor',operation:'patch',fields:['status']}
  ] })))
  await expect.poll(async () => (await read()).checks.a?.classified).toBe(true)
  await mainPage.evaluate(() => window.dispatchEvent(new Event('yishankanban:workspace-switched')))
  await expect.poll(async () => (await read()).checks.a?.classified).toBe(false)
})

test('a stalled execution check becomes retryable instead of loading forever', async ({ mainPage }) => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { usePagedCardExecutionFacts } from ${JSON.stringify(resolve('src/renderer/src/hooks/usePagedCardExecutionFacts.ts'))};
    import { workspaceRepository } from ${JSON.stringify(resolve('src/renderer/src/platform/electronWorkspaceRepository.ts'))};
    workspaceRepository.loadCardExecutionContexts = () => new Promise(() => {});
    function Harness() {
      const result = usePagedCardExecutionFacts([{id:'stalled',boardId:'test',status:'in_progress',updatedAt:'fixed',recordVersion:1}], {boards:[],projects:[]}, 0);
      return <pre data-testid="execution-timeout">{JSON.stringify(result.checks)}</pre>;
    }
    const host = document.createElement('div'); document.body.appendChild(host); createRoot(host).render(<Harness />);
  ` }, bundle: true, write: false, format: 'iife', platform: 'browser' })
  await mainPage.evaluate(bundle.outputFiles[0].text)
  const output = mainPage.getByTestId('execution-timeout')
  await expect(output).toContainText('loading')
  await expect(output).toContainText('error', { timeout: 7_000 })
})

test('StrictMode remount accepts the completed execution check', async ({ mainPage }) => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React, { StrictMode } from 'react';
    import { createRoot } from 'react-dom/client';
    import { usePagedCardExecutionFacts } from ${JSON.stringify(resolve('src/renderer/src/hooks/usePagedCardExecutionFacts.ts'))};
    import { workspaceRepository } from ${JSON.stringify(resolve('src/renderer/src/platform/electronWorkspaceRepository.ts'))};
    workspaceRepository.loadCardExecutionContexts = async () => ({});
    function Harness() {
      const result = usePagedCardExecutionFacts([{id:'strict',boardId:'test',status:'in_progress',updatedAt:'fixed',recordVersion:1}], {boards:[],projects:[]}, 0);
      return <pre data-testid="strict-execution-check">{JSON.stringify(result.checks)}</pre>;
    }
    const host = document.createElement('div'); document.body.appendChild(host);
    createRoot(host).render(<StrictMode><Harness /></StrictMode>);
  ` }, bundle: true, write: false, format: 'iife', platform: 'browser' })
  await mainPage.evaluate(bundle.outputFiles[0].text)
  await expect(mainPage.getByTestId('strict-execution-check')).toHaveText('{}')
})

test('execution rechecks and retry keep the task card height stable', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await mainPage.getByRole('button', { name: '＋ 添加看板' }).click()
  await mainPage.getByRole('textbox', { name: '重命名看板' }).press('Enter')
  // A parallel root without a future start is deliberately exempt from
  // blocker evaluation. Use sequential execution so completing the first
  // card must reclassify the second one and exercise the pending/retry UI.
  await mainPage.getByRole('button', { name: '切换为顺序执行' }).click()
  const testKanban = mainPage.locator('.board-column').last()
  for (const name of ['完成此卡片', '位置保持稳定']) {
    await testKanban.locator('.add-card').click()
    const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
    await title.fill(name)
    await title.press('Enter')
  }
  const stable = mainPage.locator('.card-item').filter({ hasText: '位置保持稳定' })
  await expect(stable.locator('.status-check')).toBeEnabled()
  const before = (await stable.boundingBox())!.height
  await electronApp.evaluate(({ ipcMain }) => {
    const control = globalThis as typeof globalThis & { failLayoutCheck: boolean }
    control.failLayoutCheck = true
    ipcMain.removeHandler('cards:load-execution-contexts')
    ipcMain.handle('cards:load-execution-contexts', async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      if (control.failLayoutCheck) throw new Error('Injected check failure')
      return {}
    })
  })
  await mainPage.locator('.card-item').filter({ hasText: '完成此卡片' }).locator('.status-check').click()
  await expect(stable.getByRole('button', { name: '正在确认执行条件…' })).toBeVisible()
  expect((await stable.boundingBox())!.height).toBeCloseTo(before, 0)
  const retry = stable.getByRole('button', { name: '执行条件加载失败，点击重试' })
  await expect(retry).toBeEnabled()
  expect((await stable.boundingBox())!.height).toBeCloseTo(before, 0)
  await electronApp.evaluate(() => { (globalThis as typeof globalThis & { failLayoutCheck: boolean }).failLayoutCheck = false })
  await retry.click()
  await expect(stable.locator('.execution-check-pending')).toHaveCount(0)
  expect((await stable.boundingBox())!.height).toBeCloseTo(before, 0)
})

test('kanban visibility changes do not reset the viewport scroll', async ({ mainPage }) => {
  // Exercise the production hook with deterministic overflow, independently
  // of the machine's window size and its saved kanban layout preferences.
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React, { useRef, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { useBoardsViewport } from ${JSON.stringify(resolve('src/renderer/src/hooks/useBoardsViewport.ts'))};
    const noop = () => {};
    function Harness() {
      const ref = useRef(null); const [key, setKey] = useState('a|b');
      window.changeTestKanbans = () => setKey('b');
      useBoardsViewport({ boardsViewportRef: ref, view: 'boards', activeProjectId: 'project',
        boardColumns: 1, boardWidth: 'wide', visibleBoardLayoutKey: key, locatedSearchResult: null,
        setLocatedSearchResult: noop, setHasMoreBoardsRight: noop, setHasMoreBoardsBelow: noop });
      return <div data-testid="scroll-harness" ref={ref} style={{width:300,height:200,overflow:'auto'}}>
        <div className="boards-row" style={{width:2000,height:2000}}><div className="board-column">{key}</div></div></div>;
    }
    const host = document.createElement('div'); document.body.appendChild(host); createRoot(host).render(<Harness />);
  ` }, bundle: true, write: false, format: 'iife', platform: 'browser' })
  await mainPage.evaluate(bundle.outputFiles[0].text)
  const viewport = mainPage.getByTestId('scroll-harness')
  await expect(viewport).toContainText('a|b')
  await viewport.evaluate((element) => { element.scrollTop = 350; element.scrollLeft = 250 })
  await mainPage.evaluate(() => (window as typeof window & { changeTestKanbans: () => void }).changeTestKanbans())
  await expect(viewport).toHaveText('b')
  await mainPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await viewport.evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual([250, 350])
})
