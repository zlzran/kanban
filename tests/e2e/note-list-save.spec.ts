import { expect, test } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

test('a blank third bullet saves and survives reopening the note', async ({ mainPage: page }) => {
  await page.getByRole('button', { name: '添加项目' }).click()
  await page.getByRole('textbox', { name: '重命名项目' }).press('Enter')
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
  const items = page.locator('.note-block-prosemirror li')
  await expect(items).toHaveCount(2)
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
  await expect(page.locator('.note-block-save-state.saved')).toBeVisible()
  await page.getByRole('button', { name: '版本历史' }).click()
  const history = page.getByRole('dialog', { name: '版本历史' })
  await history.getByRole('textbox', { name: '版本名称' }).fill('测试列表版本')
  await history.getByRole('button', { name: '保存版本' }).click()
  await expect(history.locator('.note-version-list .selected')).toContainText('测试列表版本')
  await expect(history.locator('.note-version-preview-actions strong')).toHaveText('测试列表版本')
  await expect(history.locator('.note-version-prosemirror')).toContainText('第一条')
  for (const width of [620, 1440]) {
    await page.setViewportSize({width, height: 800})
    await expect(history.getByRole('button', { name: '恢复此版本' })).toBeInViewport()
    expect(await history.evaluate(panel => panel.scrollWidth - panel.clientWidth)).toBeLessThan(2)
  }
  await history.getByRole('button', { name: '关闭', exact: true }).click()
  await page.reload()
  await page.locator('[data-notes-note-id="list-note"]').click()
  await expect(items).toHaveText(['第一条', '第二条', ''])
  let previousWidth = 0
  for (const width of [900, 1380, 2100, 2800]) {
    await page.setViewportSize({ width, height: 820 })
    const centers = await page.locator('.note-block-toolbar').evaluate(bar =>
      Array.from(bar.children, child => {
        const rect = child.getBoundingClientRect()
        return rect.top + rect.height / 2
      }))
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1)
    const layout = await page.locator('.notes-workspace .note-block-prosemirror').evaluate(body => {
      const pane = body.closest('.note-editor-pane')!.getBoundingClientRect()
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
  await page.keyboard.press('Meta+A')
  await page.getByRole('button', { name: '更多格式' }).click()
  await page.getByRole('button', { name: '有序列表', exact: true }).click()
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
})

test('Markdown prefixes and slash commands work without the fixed format controls', async ({ mainPage: page }) => {
  await page.getByRole('button', { name: '添加项目' }).click()
  await page.getByRole('textbox', { name: '重命名项目' }).press('Enter')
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
    await page.keyboard.press('Meta+A')
    await page.keyboard.press('Backspace')
    await expect(body.locator(':scope > p').first()).toBeVisible()
  }
  await page.keyboard.type('/heading2')
  await expect(page.getByRole('option', { name: /二级标题/ })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(body.locator('h2')).toBeVisible()
})
