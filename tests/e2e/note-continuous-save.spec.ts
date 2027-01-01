import { _electron as electron } from '@playwright/test'
import { expect, test, createTestProject, macWindowRestoreArgs } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

test('continuous typing survives a hard exit up to the latest periodic save', async ({
  mainPage: page, electronApp, userDataPath
}) => {
  test.setTimeout(45000)
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(note => window.api.createCards([note]), cardFixture({
    id: 'typing-note', boardId, title: '连续输入', kind: 'note', cardType: 'note', contentMode: 'note'
  }))
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="typing-note"]').click()
  const editor = page.locator('.note-block-prosemirror')
  await editor.click()
  await page.keyboard.insertText('起点')
  const stored = () => page.evaluate(async () => (await window.api.loadNoteDocument('typing-note')).plainTextProjection.trim())
  await expect.poll(stored).toBe('起点')
  const text = '一二三四五六七八九十'.repeat(6)
  const checkpoints: string[] = []
  for (let i = 0; i < text.length; i++) {
    if (i > 0) await page.waitForTimeout(170)
    await page.keyboard.insertText(text[i])
    if (i === 20 || i === 40) checkpoints.push(await stored())
  }
  await expect(editor).toContainText('起点' + text)
  const closed = electronApp.waitForEvent('close')
  electronApp.process().kill('SIGKILL')
  await closed
  const restarted = await electron.launch({
    args: ['.', `--user-data-dir=${userDataPath}`, ...macWindowRestoreArgs], cwd: process.cwd(),
    env: { ...process.env, YISHANKANBAN_TEST_FREE: '1', YISHANKANBAN_E2E: '1' }
  })
  try {
    const reopened = await restarted.firstWindow()
    await reopened.waitForSelector('.app-shell')
    const saved = await reopened.evaluate(async () => (await window.api.loadNoteDocument('typing-note')).plainTextProjection.trim())
    console.log('Continuous typing, saved characters at checkpoints and restart', [...checkpoints, saved].map(v => v.length - 2))
    expect(checkpoints[0].length).toBeGreaterThan(2)
    expect(checkpoints[1].length).toBeGreaterThan(checkpoints[0].length)
    expect(saved.length).toBeGreaterThanOrEqual(2 + 60 - 19)
    expect(('起点' + text).startsWith(saved)).toBe(true)
    await openProjectView(reopened, '笔记视图')
    await reopened.locator('[data-notes-note-id="typing-note"]').click()
    await expect(reopened.locator('.note-block-prosemirror')).toContainText('起点' + text)
    await expect.poll(() => reopened.evaluate(async () =>
      (await window.api.loadNoteDocument('typing-note')).plainTextProjection.trim())).toBe('起点' + text)
    await expect.poll(() => reopened.evaluate(async () =>
      (await window.api.readNoteJournal('typing-note'))?.data)).toBeNull()
  } finally {
    restarted.process().kill('SIGKILL')
  }
})

test('a divergent crash draft cannot replace another device on blur or reload', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(note => window.api.createCards([note]), cardFixture({
    id: 'diverged', boardId, title: '恢复冲突', kind: 'note', cardType: 'note', contentMode: 'note'
  }))
  await page.evaluate(async () => {
    const { document, revision } = await window.api.loadNoteDocument('diverged')
    const journal = await window.api.readNoteJournal('diverged')
    const body = (text: string) => ({ ...document, blocks: [
      { id: 'divergent-block', type: 'paragraph', content: [{ type: 'text', text }] }
    ] })
    await window.api.writeNoteJournal('diverged', journal!.scope, JSON.stringify({
      base: body('另一端修改前'), input: { expectedRevision: revision, document: body('本机草稿') }
    }))
  })
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="diverged"]').click()
  await expect(page.locator('.note-version-conflict')).toBeVisible()
  await page.locator('.note-block-prosemirror').click()
  await page.locator('.note-version-conflict').click({ position: { x: 2, y: 2 } })
  await page.reload()
  await page.waitForSelector('.app-shell')
  expect(await page.evaluate(async () => (await window.api.loadNoteDocument('diverged')).plainTextProjection)).not.toContain('本机草稿')
  expect(await page.evaluate(async () => (await window.api.readNoteJournal('diverged'))?.data)).toContain('本机草稿')
})
