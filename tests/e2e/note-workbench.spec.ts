import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, createTestProject } from './fixtures'
import { openProjectView } from './openProjectView'

test('note favorites, properties, search, mentions and file round trip', async ({
  mainPage: page,
  electronApp,
  userDataPath
}) => {
  test.setTimeout(60000)
  await createTestProject(page)
  await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    const boardId = state.boards.find((b) => b.projectId === state.lastProjectId && b.id.startsWith('__yishankanban_project_inbox__:'))!.id
    await window.api.createNotes({
      boardId,
      parentId: null,
      beforeId: null,
      entries: [
        { id: 'source-note', title: '日记', text: '今天复盘结果' },
        { id: 'target-note', title: '复盘', text: '测试内容' }
      ]
    })
    await window.api.noteLibrary({ projectId: state.lastProjectId!, mode: 'search' })
  })
  await page.reload()
  await openProjectView(page, '笔记视图')
  const select = (id: string) => page.locator('[data-notes-note-id="' + id + '"] .notes-title-select')
  await select('source-note').click()
  await select('target-note').click()
  await expect(page.locator('.nw-bar')).toHaveCount(0)
  await expect(page.locator('.project-info-copy')).toHaveCount(0)
  await expect(page.locator('.note-editor > header')).toHaveCSS('border-bottom-width', '1px')
  const recentButton = page.getByRole('button', { name: '最近笔记', exact: true })
  const favorites = page.getByRole('region', { name: '收藏的笔记' })
  const recent = page.getByRole('region', { name: '最近的笔记' })
  const outline = page.getByRole('button', { name: '文档大纲' })
  const tree = page.locator('.notes-outline')
  const tallTree = await page.addStyleTag({ content: '.notes-board-group { min-height: 150vh; }' })
  await tree.evaluate(el => { el.scrollTop = 100 })
  const historyButton = page.getByRole('button', { name: '版本历史', exact: true })
  const pane = await page.locator('.note-editor-pane').boundingBox()
  const star = page.locator('.note-current-star')
  await expect(star).toHaveAttribute('aria-pressed', 'false')
  const trigger = await star.boundingBox()
  const historyBounds = await historyButton.boundingBox()
  expect(historyBounds!.x).toBe(trigger!.x)
  expect(historyBounds!.y).toBeGreaterThan(trigger!.y + trigger!.height)
  expect(pane!.x + pane!.width - trigger!.x - trigger!.width).toBeLessThan(20)
  const outlineBounds = await outline.boundingBox()
  expect(outlineBounds!.x).toBe(trigger!.x)
  expect(trigger!.y).toBeGreaterThan(outlineBounds!.y + outlineBounds!.height)
  await expect(page.locator('.note-block-toolbar').getByRole('button', { name: /撤销|重做|文档大纲/ })).toHaveCount(0)
  const editorWidth = async () => (await page.locator('.nw-primary').boundingBox())!.width
  const fullWidth = await editorWidth()
  await outline.click()
  expect(await editorWidth()).toBe(fullWidth)
  await expect(page.locator('.note-block-document-outline')).toBeVisible()
  await page.getByRole('button', { name: '关闭大纲' }).click()
  const header = await page.locator('.note-editor > header').boundingBox()
  expect(outlineBounds!.y).toBeGreaterThan(header!.y + header!.height)
  await star.click()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await expect(star.locator('svg')).toHaveAttribute('fill', 'currentColor')
  await expect(recent).toBeHidden()
  await recentButton.click()
  await expect(favorites.locator('.nf-row')).toHaveText(['复盘'])
  await favorites.getByLabel('取消收藏').click()
  await expect(star).toHaveAttribute('aria-pressed', 'false')
  await expect(select('source-note')).toBeVisible()
  expect((await favorites.boundingBox())!.x).toBeGreaterThan(pane!.x + pane!.width / 2)
  await expect(recent.locator('.nf-row')).toHaveText(['复盘', '日记'])
  const sidebar = page.locator('.note-favorites')
  const handle = page.getByRole('separator', { name: '调整收藏栏宽度' })
  const initial = (await sidebar.boundingBox())!.width
  const grip = (await handle.boundingBox())!
  await page.mouse.move(grip.x + 4, grip.y + 80)
  await page.mouse.down()
  await page.mouse.move(grip.x - 56, grip.y + 80, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeCloseTo(initial + 60, 0)
  await page.getByRole('button', { name: '固定收藏栏', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(sidebar).toBeVisible()
  await recent.locator('.nf-row').last().getByLabel('收藏笔记').click()
  await expect(favorites.locator('.nf-row')).toHaveText(['日记'])
  await expect(page.locator('.note-editor')).toHaveAttribute('data-note-document', 'target-note')
  await favorites.getByText('日记').click()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await expect(recent.locator('.nf-row')).toHaveText(['日记', '复盘'])
  await recent.getByText('复盘').click()
  await recentButton.click()
  await expect(tree).toHaveJSProperty('scrollTop', 100)
  await tallTree.evaluate(el => el.remove())
  const action = async (name: string) => {
    await page.locator('.note-editor > header').getByRole('button', { name: '笔记管理' }).click()
    const menu = page.getByRole('menu', { name: '笔记管理' })
    await expect(menu.getByText(/搜索|编辑标题|编辑内容|批量添加|设置状态|在项目中定位/)).toHaveCount(0)
    await menu.getByRole('button', { name, exact: true }).click()
  }
  await expect(page.locator('.note-block-prosemirror')).toHaveText('测试内容')
  await action('分屏')
  await expect(page.locator('.nw-preview')).toContainText('今天复盘结果')
  await expect(page.locator('.note-block-prosemirror')).toHaveCount(1)
  await action('关闭分屏')
  await action('属性')
  await page.getByLabel('笔记标签', { exact: true }).fill('测试,计划')
  await page.getByPlaceholder('属性名称').fill('负责人')
  await page.locator('.nw-panel').getByText('添加属性').click()
  await page.locator('.nw-panel label').filter({ hasText: '负责人' }).locator('input').fill('甲')
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.api.loadNoteDocument('target-note')).document.blocks[0].props?.noteFields
      )
    )
    .toMatchObject({ tags: ['测试', '计划'], properties: [{ name: '负责人', value: ['甲'] }] })
  await action('反链')
  await page.locator('.nw-list').getByRole('button', { name: '链接', exact: true }).click()
  await expect(page.locator('.nw-list')).toContainText('反向链接 · 1')
  await action('反链')
  await action('分屏')
  await expect(page.locator('.nw-preview a')).toHaveAttribute('href', '#ys-link/note/target-note')
  await action('关闭分屏')
  const globalSearch = page.getByRole('button', { name: '搜索', exact: true })
  await globalSearch.click()
  await expect(page.locator('.search-scopes').getByText('笔记')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.search-modal header input').fill('fp')
  await expect(page.locator('.nw-result')).toContainText('复盘')
  const kanbans = page.getByRole('combobox', { name: '搜索看板' })
  await expect(kanbans.locator('option')).toContainText(['全部看板', '收件箱'])
  await kanbans.selectOption({ label: '收件箱' })
  await expect(kanbans).toHaveValue(/^__yishankanban_project_inbox__:/)
  await expect(page.locator('.nw-result')).toContainText('收件箱')
  await expect(page.locator('.search-modal')).not.toContainText('__YISHANKANBAN_INBOX__')
  const titleSize = await page.locator('.note-hit-content strong').first().evaluate(el => {
    const style = getComputedStyle(el)
    return parseFloat(style.fontSize) - parseFloat(style.getPropertyValue('--font-offset'))
  })
  expect(titleSize).toBeCloseTo(10.5)
  await page.locator('.search-modal header input').fill('测试内容')
  await expect(page.locator('.note-hit-excerpt mark')).toHaveText('测试内容')
  await page.locator('.search-modal header input').fill('fp')
  await page.locator('.search-scopes').getByText('全部').click()
  await expect(page.locator('.search-modal header input')).toHaveValue('fp')
  await page.keyboard.press('Escape')
  await action('文件')
  await electronApp.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, userDataPath)
  for (const format of ['Markdown', 'HTML', 'PDF']) {
    await page.locator('.nw-list').getByText(format, { exact: true }).click()
    await expect(page.locator('.nw-list [role=status]')).toHaveCount(0)
  }
  const dirs = (await readdir(userDataPath)).filter((d) => d.startsWith('Notes-'))
  expect(dirs).toHaveLength(3)
  for (const dir of dirs) {
    const root = join(userDataPath, dir)
    const file = (await readdir(root)).find((f) => f !== 'assets')!
    const data = await readFile(join(root, file))
    expect(data.toString()).toContain(file.endsWith('.pdf') ? '%PDF' : '测试内容')
  }
  await page
    .locator('.nw-list input[type=file]')
    .first()
    .setInputFiles([
      {
        name: '样例.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('# 测试导入\n\n正文\n\n![图](assets/test.png)')
      },
      {
        name: 'test.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
          'base64'
        )
      }
    ])
  await expect(page.locator('.note-block-prosemirror h1')).toHaveText('测试导入')
  await expect(page.locator('.note-block-prosemirror img[src]')).toHaveAttribute(
    'src',
    /^yishankanban-attachment:/
  )
  await action('文件')
  await expect(page.locator('.nw-list')).toContainText('项目图片 · 1')
  await page.locator('.nw-list').getByText('Markdown', { exact: true }).click()
  await expect(page.locator('.nw-list [role=status]')).toHaveCount(0)
  const exported = (await readdir(userDataPath)).find((d) => d.startsWith('Notes-') && !dirs.includes(d))!
  const folder = join(userDataPath, exported)
  const [image] = await readdir(join(folder, 'assets'))
  const md = (await readdir(folder)).find((f) => f.endsWith('.md'))!
  expect(await readFile(join(folder, md), 'utf8')).toContain('assets/' + image)
  await page.reload()
  await expect(sidebar).toBeVisible()
  expect((await sidebar.boundingBox())!.width).toBeCloseTo(initial + 60, 0)
  await page.getByRole('button', { name: '取消固定收藏栏' }).click()
  await expect(favorites.locator('.nf-row')).toHaveText(['日记'])
  await expect(recent.getByText('样例')).toBeVisible()
  await favorites.getByLabel('取消收藏').click()
  await expect(favorites.locator('.nf-row')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(recent).toBeHidden()
  await select('target-note').click()
  await expect(page.locator('.note-block-prosemirror')).toHaveText('测试内容')
  await action('属性')
  await expect(page.getByLabel('笔记标签', { exact: true })).toHaveValue('测试, 计划')
  await expect(page.locator('.nw-panel label').filter({ hasText: '负责人' }).locator('input')).toHaveValue('甲')
  await globalSearch.click()
  await expect(page.locator('.search-scopes').getByText('笔记')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.search-modal header input').fill('样例')
  await page.locator('.search-modal').getByRole('button', { name: '分屏' }).click()
  await expect(page.locator('.nw-preview img')).toHaveAttribute('src', 'yishankanban-attachment://image/' + image)
})

test('favorites width and pin are independent across projects', async ({ mainPage: page }) => {
  const createProject = async (name: string) => {
    await page.getByRole('button', { name: '添加项目' }).click()
    const input = page.getByRole('textbox', { name: '项目名称' })
    await input.fill(name)
    await input.press('Enter')
    await openProjectView(page, '笔记视图')
  }
  const sidebar = page.locator('.note-favorites')
  const recentButton = page.getByRole('button', { name: '最近笔记', exact: true })
  const handle = page.getByRole('separator', { name: '调整收藏栏宽度' })
  await createProject('项目甲')
  const star = page.locator('.note-quick-actions .note-current-star')
  await expect(star).toBeEnabled()
  expect((await star.boundingBox())!.y).toBeLessThan((await recentButton.boundingBox())!.y)
  await star.click()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await recentButton.click()
  await expect(sidebar.locator('.nf-row')).toHaveCount(1)
  await page.reload()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await recentButton.click()
  await expect(sidebar.locator('.nf-row')).toHaveCount(1)
  await handle.press('ArrowLeft')
  await page.getByRole('button', { name: '固定收藏栏', exact: true }).click()
  const width = (await sidebar.boundingBox())!.width
  const outline = page.locator('.note-outline-toggle')
  const rail = await outline.boundingBox()
  await outline.click()
  await expect(sidebar.locator('.nw-outline')).toBeVisible()
  await expect(sidebar.locator('.nf-row')).toHaveCount(0)
  expect(await outline.boundingBox()).toEqual(rail)
  await page.reload()
  await expect(sidebar.locator('.nw-outline')).toBeVisible()
  await createProject('项目乙')
  await expect(sidebar).toBeHidden()
  await recentButton.click()
  await expect(sidebar).toBeVisible()
  expect((await sidebar.boundingBox())!.width).toBeLessThan(width)
  await page.locator('.note-editor > header').click()
  await expect(sidebar).toBeHidden()
  await page.locator('.project-tab', { hasText: '项目甲' }).click()
  await expect(sidebar).toBeVisible()
  await expect(page.getByRole('button', { name: '取消固定大纲' })).toBeVisible()
  await recentButton.click()
  await expect(page.getByRole('button', { name: '取消固定收藏栏' })).toBeVisible()
  expect((await sidebar.boundingBox())!.width).toBe(width)
})

test('clearing the note project filter searches across visible projects', async ({ mainPage: page }) => {
  for (const name of ['甲项目', '乙项目']) {
    await page.getByRole('button', { name: '添加项目' }).click()
    const input = page.getByRole('textbox', { name: '项目名称' })
    await input.fill(name)
    await input.press('Enter')
    await page.evaluate(async title => {
      const state = await window.api.loadBoards()
      const project = state.projects.find(p => p.title === title)!
      const boardId = state.boards.find(b => b.projectId === project.id && b.id.startsWith('__yishankanban_project_inbox__:'))!.id
      await window.api.createNotes({ boardId, parentId: null, beforeId: null,
        entries: [{ id: 'search-' + project.id, title: '回顾', text: title }] })
    }, name)
  }
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  const query = page.locator('.search-modal header input')
  await query.fill('回顾')
  const hits = page.locator('.note-hit')
  const project = page.getByRole('combobox', { name: '搜索项目' })
  const board = page.getByRole('combobox', { name: '搜索看板' })
  await expect(hits).toHaveCount(1)
  await board.selectOption({ label: '收件箱' })
  const clear = page.getByRole('button', { name: '清除项目筛选' })
  await query.focus()
  await query.hover()
  await expect(clear).toHaveCSS('opacity', '0')
  const arrow = await board.evaluate(el => getComputedStyle(el).backgroundSize)
  await expect(project).toHaveCSS('background-size', arrow)
  expect(await page.locator('.note-project-filter').evaluate(el => getComputedStyle(el, '::after').content)).toBe('none')
  await project.hover()
  await expect(project).toHaveCSS('background-size', '0px auto')
  await expect(clear).toHaveCSS('opacity', '1')
  await clear.click()
  await expect(clear).toBeHidden()
  await expect(project).toHaveCSS('background-size', arrow)
  await expect(query).toHaveValue('回顾')
  await expect(project).toHaveValue('')
  await expect(board).toHaveValue('')
  await expect(hits).toHaveCount(2)
  for (const name of ['甲项目', '乙项目']) await expect(hits.filter({ hasText: name })).toHaveCount(1)
  await project.selectOption({ label: '甲项目' })
  await expect(hits).toHaveCount(1)
  await expect(clear).toBeVisible()
  await hits.locator('.nw-result').click()
  await expect(page.locator('.search-modal')).toBeHidden()
  await expect(page.locator('.note-block-prosemirror')).toHaveText('甲项目')
})

test('Mac editing preserves the same seven property types as iOS', async ({ mainPage: page }) => {
  await createTestProject(page)
  const fields = JSON.parse(await readFile(join(process.cwd(), 'tests/fixtures/note-parity-fields.json'), 'utf8'))
  await page.evaluate(async fields => {
    const state = await window.api.loadBoards()
    const boardId = state.boards.find(b => b.projectId === state.lastProjectId)!.id
    const id = 'parity-note'
    await window.api.createNotes({ boardId, parentId: null, beforeId: null, entries: [{ id, title: '属性对照', text: '正文' }] })
    const base = await window.api.loadNoteDocument(id)
    base.document.blocks[0].props = { ...base.document.blocks[0].props, noteFields: fields }
    await window.api.saveNoteBlockDocument(id, { document: base.document, expectedRevision: base.revision,
      markdownProjection: base.markdownProjection, plainTextProjection: base.plainTextProjection })
  }, fields)
  await page.reload()
  await openProjectView(page, '笔记视图')
  await page.locator('[data-notes-note-id="parity-note"] .notes-title-select').click()
  await page.locator('.note-block-prosemirror p').first().click()
  await page.keyboard.insertText('新内容')
  const read = () => page.evaluate(() => window.api.loadNoteDocument('parity-note'))
  await expect.poll(async () => (await read()).plainTextProjection).toContain('新内容')
  await page.reload()
  expect((await read()).document.blocks[0].props?.noteFields).toEqual(fields)
})
