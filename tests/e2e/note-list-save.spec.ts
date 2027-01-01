import { compareNoteText } from '../../src/renderer/src/features/notes/compareNoteText'
import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

async function openListNote(page: import('@playwright/test').Page) {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(async note => {
    await window.api.createCards([note])
    await window.api.saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'list', type: 'bullet_list', children: ['第一条', '第二条'].map((text, i) => ({
          id: 'item-' + i, type: 'list_item' as const, children: [{
            id: 'p-' + i, type: 'paragraph' as const, content: [{ type: 'text' as const, text }]
          }]
        }))
      }] },
      expectedRevision: 0, markdownProjection: '- 第一条\n- 第二条', plainTextProjection: '第一条\n第二条'
    })
  }, cardFixture({ id: 'list-note', boardId, title: '列表保存', kind: 'note', cardType: 'note', contentMode: 'note' }))
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="list-note"]').click()
  const items = page.locator('.note-editor .note-block-prosemirror li')
  await expect(items).toHaveCount(2)
  return items
}

test('block context menus flip at viewport edges and stay reachable after growing', async ({ mainPage: page }) => {
  const items = await openListNote(page)
  const paragraph = items.first().locator('p')
  const menu = page.locator('.note-block-action-menu')
  await paragraph.hover({ position: { x: 24, y: 8 } })
  await page.locator('.note-block-action-trigger').click({ button: 'right' })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const openAt = (x: number, y: number) => paragraph.evaluate((el, point) => {
    el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: point.x, clientY: point.y
    }))
  }, { x, y })
  for (const x of [2, width - 2]) {
    for (const y of [2, height - 2]) {
      await openAt(x, y)
      await expect(menu).toBeVisible()
      const rect = (await menu.boundingBox())!
      expect(rect.x).toBeGreaterThanOrEqual(8)
      expect(rect.y).toBeGreaterThanOrEqual(8)
      expect(rect.x + rect.width).toBeLessThanOrEqual(width - 8)
      expect(rect.y + rect.height).toBeLessThanOrEqual(height - 8)
      expect(x === 2 ? rect.x : width - rect.x - rect.width).toBeCloseTo(8, 0)
      expect(y === 2 ? rect.y : height - rect.y - rect.height).toBeCloseTo(8, 0)
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
    }
  }
  await openAt(width - 16, height - 16)
  const flipped = (await menu.boundingBox())!
  expect(flipped.x + flipped.width).toBeLessThan(width - 16)
  expect(flipped.y + flipped.height).toBeLessThan(height - 16)
  await menu.evaluate(el => { el.lastElementChild!.setAttribute('style', 'min-height: 150vh') })
  await expect.poll(async () => (await menu.boundingBox())?.y).toBe(8)
  expect(await menu.evaluate(el => { el.scrollTop = 100; return el.scrollTop })).toBe(100)
  await menu.getByText('块属性', { exact: true }).click()
  const properties = page.locator('.note-block-metadata-editor')
  await expect(properties).toBeVisible()
  const panel = (await properties.boundingBox())!
  expect(panel.x + panel.width).toBeLessThan(width - 16)
  expect(panel.y + panel.height).toBeLessThan(height - 16)
})

test('a blank third bullet saves and survives reopening the note', async ({ mainPage: page }) => {
  const items = await openListNote(page)
  const handle = page.locator('.note-block-action-trigger')
  await items.first().locator('p').hover({ position: { x: 24, y: 8 } })
  await expect(handle).toBeVisible()
  await handle.hover({ trial: true })
  await handle.click()
  await expect(items.first()).toHaveClass(/note-block-multi-selected/)
  await items.last().locator('p').hover()
  await expect(handle).toHaveAttribute('aria-pressed', 'false')
  await handle.click({ modifiers: ['Shift'] })
  await expect(page.locator('li.note-block-multi-selected')).toHaveCount(2)
  await handle.click({ modifiers: ['ControlOrMeta'] })
  await expect(page.locator('li.note-block-multi-selected')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('.note-block-multi-toolbar')).toHaveCount(0)
  const markerGap = await items.first().evaluate(item => {
    const marker = getComputedStyle(item, '::before')
    const text = item.querySelector('p')!.getBoundingClientRect()
    return text.left - item.getBoundingClientRect().left - parseFloat(marker.left) - parseFloat(marker.width)
  })
  expect(markerGap).toBeCloseTo(9)
  await items.last().locator('p').click()
  await items.last().locator('p').evaluate(p => {
    window.getSelection()?.collapse(p.firstChild, p.textContent?.length || 0)
  })
  await expect.poll(() => items.last().evaluate(item => {
    const selection = window.getSelection()
    return selection && item.contains(selection.anchorNode) ? selection.anchorOffset : -1
  })).toBe(3)
  await page.keyboard.press('Enter')
  await expect(items).toHaveText(['第一条', '第二条', ''])
  await expect.poll(() => page.evaluate(async () =>
    (await window.api.loadNoteDocument('list-note')).document.blocks[0]?.children?.length
  )).toBe(3)
  const saved = page.locator('.note-editor > header .note-block-save-state.saved')
  await expect(saved).toHaveCount(1)
  await expect(saved).toBeHidden()
  await page.getByRole('button', { name: '版本历史' }).click()
  const history = page.getByRole('region', { name: '版本历史' })
  await history.getByRole('textbox', { name: '版本名称' }).fill('测试列表版本')
  await history.getByRole('button', { name: '保存版本' }).click()
  const preview = page.locator('.nw-history-preview')
  await expect(preview).toHaveCount(0)
  await history.getByText('测试列表版本').click()
  await expect(preview.locator('.note-version-prosemirror')).toHaveAttribute('contenteditable', 'false')
  await expect(items.first()).toBeHidden()
  await preview.getByText('与当前版本对比').click()
  await expect(preview.getByText('与当前版本的 Markdown 内容一致')).toBeVisible()
  await preview.getByText('返回历史预览').click()
  await expect(history.locator('.note-version-list .selected')).toContainText('测试列表版本')
  await expect(preview.locator('.note-version-preview-actions strong')).toHaveText('测试列表版本')
  await expect(preview.locator('.note-version-prosemirror')).toContainText('第一条')
  await expect(history.locator('.note-version-day').first()).toBeVisible()
  await expect(history.locator('.note-version-list .selected time')).toHaveText(/^\d{2}:\d{2}$/)
  if (process.env.NOTE_HISTORY_PREVIEW) await history.screenshot({path: process.env.NOTE_HISTORY_PREVIEW,scale:'css'})
  for (const width of [620, 1440]) {
    await page.setViewportSize({width, height: 800})
    await expect(preview.getByRole('button', { name: '恢复此版本' })).toBeInViewport()
    expect(await preview.evaluate(panel => panel.scrollWidth - panel.clientWidth)).toBeLessThan(2)
  }
  await preview.getByText('返回当前版本').click()
  await expect(items.first()).toBeVisible()
  await history.getByText('测试列表版本').click()
  await page.locator('.note-outline-toggle').click()
  await expect(preview).toHaveCount(0)
  await expect(items.first()).toBeVisible()
  await page.locator('.note-quick-actions .note-version-history-button').click()
  await page.getByRole('button', { name: '固定版本历史', exact: true }).click()
  await page.reload()
  await page.locator('[data-notes-note-id="list-note"]').click()
  await expect(history).toBeHidden()
  await expect(items).toHaveText(['第一条', '第二条', ''])
  let previousWidth = 0
  for (const width of [900, 1380, 2100, 2800]) {
    await page.setViewportSize({ width, height: 820 })
    await expect(page.locator('.note-block-toolbar')).toBeHidden()
    const layout = await page.locator('.notes-workspace .note-block-prosemirror').evaluate(body => {
      const pane = body.closest('.nw-primary')!.getBoundingClientRect()
      const rect = body.getBoundingClientRect()
      return { width: rect.width, pane: pane.width, left: rect.left - pane.left, right: pane.right - rect.right }
    })
    const gutter = Math.min(36, Math.max(18, layout.pane * 0.025))
    expect(Math.abs(layout.left - gutter)).toBeLessThan(1)
    expect(Math.abs(layout.right - gutter)).toBeLessThan(1)
    expect(layout.width).toBeGreaterThan(previousWidth)
    previousWidth = layout.width
  }
  await items.first().locator('p').click()
  await page.keyboard.press('ControlOrMeta+f')
  const find = page.getByRole('textbox', { name: '查找内容' })
  await expect(find).toBeFocused()
  await find.press('Escape')
  await expect(find).toBeHidden()
  await expect(page.locator('.note-editor .note-block-prosemirror')).toBeFocused()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('ControlOrMeta+Shift+7')
  const numbered = page.locator('.note-block-prosemirror ol > li')
  await expect(numbered).toHaveCount(3)
  for (const item of await numbered.all()) {
    const offset = await item.evaluate(li => {
      const marker = getComputedStyle(li, '::before')
      const paragraph = li.querySelector('p')!
      const text = getComputedStyle(paragraph)
      return li.getBoundingClientRect().top + parseFloat(marker.top) + parseFloat(marker.lineHeight) / 2
        - paragraph.getBoundingClientRect().top - parseFloat(text.lineHeight) / 2
    })
    expect(Math.abs(offset)).toBeLessThan(1)
  }
  await numbered.first().locator('p').click()
  await numbered.first().locator('p').evaluate(p => window.getSelection()?.selectAllChildren(p))
  await page.keyboard.insertText('恢复前新增👩‍💻')
  await page.locator('.note-quick-actions .note-version-history-button').click()
  await history.getByText('测试列表版本').click()
  await expect(preview.locator('.note-version-prosemirror')).not.toContainText('恢复前新增')
  const revision = () => page.evaluate(async () => (await window.api.loadNoteDocument('list-note')).revision)
  const savedRevision = await revision()
  await preview.getByText('与当前版本对比').click()
  const diff = preview.locator('.note-diff-content')
  await expect(diff).toBeVisible()
  const left = diff.locator('.left').first()
  const right = diff.locator('.right').first()
  const l = (await left.boundingBox())!
  const r = (await right.boundingBox())!
  expect(r.x).toBeGreaterThan(l.x)
  expect(r.y).toBe(l.y)
  await expect(diff.locator('.left ins, .right del')).toHaveCount(0)
  await preview.getByRole('button', { name: '下一处差异' }).click()
  await expect(diff.locator('[aria-current=true]').first()).toBeVisible()
  expect((await diff.locator('ins').allTextContents()).join('')).toContain('恢复前新增👩‍💻')
  expect((await diff.locator('del').allTextContents()).join('')).toContain('第一条')
  await preview.getByText('返回历史预览').click()
  await expect(diff).toHaveCount(0)
  expect(await revision()).toBe(savedRevision)
  await page.evaluate(() => { window.confirm = () => true })
  await preview.getByText('恢复此版本').click()
  await expect(preview).toHaveCount(0)
  await expect(items).toHaveText(['第一条', '第二条', ''])
  const protectedText = await page.evaluate(async () =>
    (await window.api.loadNoteVersions('list-note')).items.find(item => item.kind === 'protection')?.plainText)
  expect(protectedText).toContain('恢复前新增')
})

test('Markdown prefixes and slash commands work without the fixed format controls', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(async note => {
    await window.api.createCards([note])
    await window.api.saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{ id: 'empty', type: 'paragraph', content: [] }] },
      expectedRevision: 0, markdownProjection: '', plainTextProjection: ''
    })
  }, cardFixture({ id: 'markdown-note', boardId, title: '快捷输入', kind: 'note', cardType: 'note', contentMode: 'note' }))
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="markdown-note"]').click()
  const body = page.locator('.note-block-prosemirror')
  await body.locator('p').first().click()
  await expect(page.locator('.note-block-toolbar select')).toHaveCount(0)
  for (const [prefix, selector] of [['* ', 'ul'], ['- ', 'ul'], ['+ ', 'ul'], ['1. ', 'ol'], ['# ', 'h1'], ['## ', 'h2'], ['> ', 'blockquote'], ['[ ] ', 'ul[data-type="taskList"]']]) {
    await page.keyboard.type(prefix)
    await expect(body.locator(':scope > ' + selector), prefix).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await expect(body.locator(':scope > p').first()).toBeVisible()
  }
  await page.keyboard.type('/heading2')
  await expect(page.getByRole('option', { name: /二级标题/ })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(body.locator('h2')).toBeVisible()
  await page.keyboard.insertText('章节')
  await page.keyboard.press('Enter')
  await page.keyboard.type('### ')
  await page.keyboard.insertText('小节')
  await expect(body.locator('h3')).toHaveText('小节')
  await page.locator('.note-outline-toggle').click()
  const outline = page.locator('.nw-outline')
  await outline.getByLabel('折叠 章节').click()
  await expect(outline.getByText('小节')).toBeHidden()
  await outline.getByLabel('展开 章节').click()
  await outline.getByText('章节', { exact: true }).click()
  await expect(outline.locator('[aria-current]')).toHaveText('章节')
  await expect(outline.getByText('小节')).toBeVisible()
})

test('version comparison skips blank paragraphs without renumbering content', () => {
  const before = '甲\r\n&nbsp; &nbsp;\r\n\t\u00a0\n&#160;\n&#xA0;\n乙'
  const { groups, rows } = compareNoteText(before, '甲\n\n乙')
  expect(groups).toBe(0)
  expect(rows.map(row => [row.left, row.right])).toEqual([[1, 1], [6, 3]])
  const changed = compareNoteText(before, '甲\n新内容\n乙')
  expect(changed.groups).toBe(1)
  expect(changed.rows[1]).toMatchObject({ left: undefined, right: 2 })
  expect(compareNoteText('代码 &nbsp;', '代码').groups).toBe(0)
  const inline = compareNoteText('  A&nbsp;B&#160;C&#xA0;D\u00a0E\n&amp;nbsp;', '  A B C D E')
  expect(inline.groups).toBe(0)
  expect(inline.rows[0].changes).toEqual([{ kind: 'same', text: '  A B C D E' }])
})
