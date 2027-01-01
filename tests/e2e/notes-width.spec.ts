import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'
import { cardFixture } from '../contracts/cardFixture'

test('reload restores the selected child note, reading position and directory', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(async cards => {
    await window.api.createCards(cards)
    const state = await window.api.loadBoards()
    await window.api.patchPageFocusTarget('boards:' + state.lastProjectId + ':__notes_view__', { type: 'card', id: 'reading' })
    const text = '阅读位置'.repeat(3000)
    await window.api.saveNoteBlockDocument('reading', {
      document: { version: 1, documentId: 'reading', blocks: [{ id: 'long', type: 'paragraph', content: [{ type: 'text', text }] }] },
      expectedRevision: 0, markdownProjection: text, plainTextProjection: text
    })
  }, [cardFixture({ boardId, id: 'folder', cardType: 'directory', isDirectory: true }),
    cardFixture({ boardId, id: 'reading', parentId: 'folder', cardType: 'note', kind: 'note', contentMode: 'note' })])
  await page.reload()
  await openProjectView(page, '笔记视图')
  const folder = page.locator('[data-notes-note-id="folder"] .notes-title-select')
  const body = page.locator('.note-block-editor')
  await expect(body).toBeVisible()
  await expect.poll(() => body.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(500)
  await body.evaluate(el => { el.scrollTop = 450 })
  await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(450)
  await page.reload()
  await expect(body).toBeVisible()
  await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(450)
  await folder.click()
  await expect(page.locator('.note-container-heading')).toBeVisible()
  await page.reload()
  await expect(page.locator('.note-container-heading')).toBeVisible()
})

test('notes sidebar remembers each project after dragging and reloading', async ({ mainPage: page }) => {
  const sidebar = page.locator('.notes-sidebar')
  const width = () => sidebar.evaluate(node => node.offsetWidth)
  for (const [name, target] of [['目录甲', 280], ['目录乙', 180]] as const) {
    await page.getByRole('button', { name: '添加项目' }).click()
    const input = page.getByRole('textbox', { name: '项目名称' })
    await input.fill(name)
    await input.press('Enter')
    // The previous project can still show its pinned Notes button while creation commits.
    await expect(page.locator('.project-tab', { hasText: name })).toHaveClass(/\bactive\b/)
    await openProjectView(page, '笔记视图')
    const handle = page.locator('.notes-outline-resizer')
    await expect(handle).toBeVisible()
    const box = (await handle.boundingBox())!
    const x = box.x + box.width / 2
    await page.mouse.move(x, box.y + 80)
    await expect(handle).toHaveCSS('cursor', 'col-resize')
    expect(await handle.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none')
    await page.mouse.down()
    await page.mouse.move(x + target - await width(), box.y + 80, { steps: 5 })
    await page.mouse.up()
    await expect.poll(width).toBe(target)
  }
  await page.reload()
  await expect(sidebar).toBeVisible()
  await expect.poll(width).toBe(180)
  await page.locator('.project-tab', { hasText: '目录甲' }).click()
  await expect.poll(width).toBe(280)
})

test('sticky notes toolbar matches the custom panel background', async ({ mainPage: page }) => {
  await createTestProject(page)
  await openProjectView(page, '笔记视图')
  for (const [mode, color] of [['light', 'rgb(229, 236, 236)'], ['dark', 'rgb(28, 38, 48)']]) {
    await page.locator('html').evaluate((root, [mode, color]) => {
      root.dataset.appearance = mode
      root.style.setProperty('--area-kanban', color)
    }, [mode, color])
    await expect(page.locator('.notes-sidebar')).toHaveCSS('background-color', color)
    await expect(page.locator('.notes-outline-toolbar')).toHaveCSS('background-color', color)
    await expect(page.locator('.note-editor > header')).toHaveCSS('border-bottom-width', '1px')
    await expect(page.locator('.note-editor > header')).toHaveCSS('border-bottom-style', 'solid')
  }
})
