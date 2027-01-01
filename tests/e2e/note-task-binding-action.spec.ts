import { seedUnboundText } from './noteTodoFixture'
import { randomUUID } from 'node:crypto'
import { cardFixture } from '../contracts/cardFixture'
import { expect, test } from './fixtures'
import { openProjectView } from './openProjectView'

test('note task actions stay available without card-note conversion entries', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('笔记待办按钮测试')
  await projectTitle.press('Enter')

  await expect.poll(() => mainPage.evaluate(async () => {
    const state = await window.api.loadBoards() as { projects: Array<{ id: string; title: string }>; boards: Array<{ projectId: string }> }
    const project = state.projects.find(candidate => candidate.title === '笔记待办按钮测试')
    return !!project && state.boards.some(board => board.projectId === project.id)
  })).toBe(true)
  const target = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards() as {
      projects: Array<{ id: string; title: string }>
      boards: Array<{ id: string; projectId: string | null }>
    }
    const project = state.projects.find((candidate) => candidate.title === '笔记待办按钮测试')
    const board = state.boards.find((candidate) => candidate.projectId === project?.id)
    if (!project || !board) throw new Error('Could not find the test project kanban')
    return { projectId: project.id, boardId: board.id }
  })
  const noteId = randomUUID()
  const taskId = randomUUID()
  const timestamp = new Date().toISOString()
  const note = cardFixture({
    id: noteId,
    boardId: target.boardId,
    title: '待办按钮笔记',
    kind: 'note',
    cardType: 'note',
    contentMode: 'note',
    executionStatus: 'staged',
    status: 'staged',
    createdAt: timestamp,
    updatedAt: timestamp
  })
  const task = cardFixture({
    id: taskId,
    boardId: target.boardId,
    title: '已绑定测试任务',
    status: 'done',
    executionStatus: 'done',
    createdAt: timestamp,
    updatedAt: timestamp
  })
  await mainPage.evaluate(async ({ note, task }) => {
    await window.api.createCards([note, task])
    await window.api.saveNoteBlockDocument(note.id, {
      document: {
        version: 1,
        documentId: note.id,
        blocks: [{
          id: 'todo-list',
          type: 'task_list',
          children: [{
            id: 'todo-item',
            type: 'task_list_item',
            props: { checked: false, bindingState: 'active', reopenStatus: 'staged', boundTaskId: task.id, boundTaskTitle: task.title },
            children: [{ id: 'todo-text', type: 'paragraph', content: [{ type: 'text', text: '可见待办按钮' }] }]
          }]
        }]
      },
      markdownProjection: '- [ ] 可见待办按钮',
      plainTextProjection: '可见待办按钮',
      expectedRevision: 0
    })
  }, { note, task })

  await mainPage.reload()
  await openProjectView(mainPage, '笔记视图')
  await mainPage.locator(`[data-notes-note-id="${noteId}"]`).click()

  const action = mainPage.locator('.note-task-binding-action')
  const editor = mainPage.locator('.note-block-prosemirror')
  await expect(action).toBeVisible()
  const sidebar = mainPage.locator('.notes-sidebar')
  const width = (await editor.boundingBox())!.width
  await mainPage.getByRole('button', { name: '收起笔记目录' }).click()
  await expect(sidebar).toBeHidden()
  expect((await editor.boundingBox())!.width).toBeGreaterThanOrEqual(width)
  await mainPage.getByRole('button', { name: '展开笔记目录' }).click()
  await expect(sidebar).toBeVisible()
  await expect(mainPage.locator('.note-block-toolbar').getByRole('button', { name: '更多格式' })).toHaveCount(0)
  await expect(action).toHaveAccessibleName('待办菜单')
  await expect(action.locator('svg')).toBeVisible()
  await expect(action).toHaveText('')
  const [actionBox, editorBox] = await Promise.all([action.boundingBox(), editor.boundingBox()])
  expect(actionBox).not.toBeNull()
  expect(editorBox).not.toBeNull()
  expect(actionBox!.width).toBeLessThanOrEqual(24)
  expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(editorBox!.x + editorBox!.width)

  await action.dispatchEvent('mousedown', { button: 0 })
  const taskMenu = mainPage.locator('.note-task-binding-menu')
  await expect(taskMenu).toBeVisible()
  await expect(taskMenu.getByText('已绑定测试任务')).toHaveCount(0)
  await expect(taskMenu.getByRole('button', { name: '打开任务' })).toBeVisible()
  await taskMenu.getByRole('button', { name: '打开任务' }).click()
  const locatedTask = mainPage.locator(`[data-page-focus-id="${taskId}"]`)
  await expect(locatedTask).toBeVisible()
  await expect(locatedTask).toHaveClass(/current-page-focus/)
  await mainPage.getByRole('button', { name: '返回原位置' }).click()
  await expect(mainPage.getByRole('textbox', { name: '笔记标题' })).toHaveValue('待办按钮笔记')

  await mainPage.getByRole('button', { name: '前进', exact: true }).click()
  await expect(locatedTask).toBeVisible()
  await mainPage.keyboard.press('Escape')
  await expect(mainPage.getByRole('textbox', { name: '笔记标题' })).toHaveValue('待办按钮笔记')

  await mainPage.locator('.note-block-prosemirror p').filter({ hasText: '已绑定测试任务' }).click()
  await mainPage.keyboard.press('ControlOrMeta+A')
  const selectionToolbar = mainPage.getByRole('toolbar', { name: '所选文字格式' })
  await expect(selectionToolbar).toBeVisible()
  const formats = selectionToolbar.getByRole('button', { name: '更多格式' })
  await formats.click()
  await expect(selectionToolbar.getByRole('button', { name: '行内公式' })).toBeVisible()
  await formats.click()
  await expect(mainPage.locator('.note-extra-formats')).toHaveCount(0)
  await expect(selectionToolbar.getByRole('button', { name: '转为任务' })).toHaveCount(0)

  await action.dispatchEvent('mousedown', { button: 0 })
  await taskMenu.getByRole('button', { name: '打开任务' }).click()
  const taskCard = mainPage.locator(`[data-page-focus-id="${taskId}"]`)
  await expect(taskCard).toBeVisible()
  await taskCard.hover()
  await taskCard.getByRole('button', { name: '编辑卡片' }).click()
  const cardMenu = mainPage.getByRole('menu', { name: '卡片管理' })
  await expect(cardMenu).toBeVisible()
  await expect(cardMenu.getByRole('button', { name: '转为笔记' })).toHaveCount(0)
  await expect(cardMenu.getByRole('button', { name: '设为目录' })).toBeVisible()
  await mainPage.getByRole('button', { name: '留在当前位置' }).click()

  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const otherProjectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await otherProjectTitle.fill('足迹跳转来源项目')
  await otherProjectTitle.press('Enter')
  await mainPage.reload()
  await mainPage.getByRole('button', { name: /^足迹 ·/ }).click()
  const noteVisit = mainPage.getByRole('menu', { name: '最近访问' }).getByRole('menuitem').filter({ hasText: '待办按钮笔记' }).first()
  await expect(noteVisit).toBeVisible()
  await noteVisit.click()
  await expect(mainPage.getByRole('button', { name: '笔记视图' })).toHaveClass(/active/)
  await expect(mainPage.getByRole('textbox', { name: '笔记标题' })).toHaveValue('待办按钮笔记')
})

for (const trigger of ['Enter', 'continuous', 'idle', 'open', 'ime', 'blur', 'leave', 'switch', 'batch', 'close', 'whitespace'] as const) {
test('note todo creation follows document saves: ' + trigger, async ({ mainPage, electronApp, userDataPath }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('待办自动绑定测试')
  await projectTitle.press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const project = state.projects.find((candidate) => candidate.title === '待办自动绑定测试')
    const board = state.boards.find((candidate) => candidate.projectId === project?.id)
    if (!board) throw new Error('Could not find auto-binding test kanban')
    return board.id
  })
  const noteId = randomUUID()
  const timestamp = new Date().toISOString()
  const note = cardFixture({ id: noteId, boardId, title: '自动绑定笔记', kind: 'note', cardType: 'note',
    contentMode: 'note', executionStatus: 'staged', status: 'staged', createdAt: timestamp, updatedAt: timestamp })
  await mainPage.evaluate(async ({ note, batch }) => {
    await window.api.createCards([note, { ...note, id: 'another-note', title: '切换目标' }])
    await window.api.saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{ id: 'auto-list', type: 'task_list', children: [{
        id: 'auto-item', type: 'task_list_item', props: { checked: false },
        children: [{ id: 'auto-text', type: 'paragraph', content: [] }]
      }, ...(batch ? [{
        id: 'second-item', type: 'task_list_item' as const, props: { checked: false },
        children: [{ id: 'second-text', type: 'paragraph' as const, content: [] }]
      }] : [])] }, { id: 'after', type: 'paragraph', content: [{ type: 'text', text: '移出待办' }] }] },
      markdownProjection: '- [ ] ', plainTextProjection: '', expectedRevision: 0
    })
  }, { note, batch: trigger === 'batch' })
  if (trigger === 'open') await seedUnboundText(mainPage, userDataPath, noteId, new Map([['auto-text', '自动创建的任务']]))
  if (trigger === 'batch') await seedUnboundText(mainPage, userDataPath, noteId, new Map([['second-text', '第二个任务']]))

  await mainPage.reload()
  await openProjectView(mainPage, '笔记视图')
  await mainPage.locator('.notes-title-select').filter({ hasText: '自动绑定笔记' }).first().click()
  const item = mainPage.locator('li[data-type="taskItem"][data-id="auto-item"]')
  await item.locator('p').click()
  const tasks = () => mainPage.evaluate(async id => (await window.api.loadBoardCardPage(id)).cards
    .filter(card => card.cardType === 'task').map(card => card.title), boardId)
  if (trigger !== 'open') await mainPage.keyboard.insertText(trigger === 'whitespace' ? '  　 ' : '自动创建的任务')
  if (trigger === 'ime' || trigger === 'open') {
    if (trigger === 'ime') {
      await item.locator('p').evaluate(element => {
        element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
      })
      // A long composition must defer both idle and maximum-wait saves.
      await mainPage.waitForTimeout(3200)
      const duringComposition = await mainPage.evaluate(async id => (await window.api.loadNoteDocument(id)).plainTextProjection, noteId)
      expect(duringComposition).not.toContain('自动创建的任务')
      await item.locator('p').evaluate(element => {
        element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      })
      await expect.poll(() => mainPage.evaluate(async id => (await window.api.loadNoteDocument(id)).plainTextProjection, noteId))
        .toContain('自动创建的任务')
    }
    if (trigger === 'open') {
      await mainPage.waitForTimeout(1400)
      await expect(item).not.toHaveAttribute('data-bound-state', 'bound')
      expect(await tasks()).toEqual([])
      await mainPage.getByRole('textbox', { name: '笔记标题' }).click()
      await mainPage.waitForTimeout(1100)
      expect(await tasks()).toEqual([])
      return
    }
  } else if (trigger === 'continuous') {
    await mainPage.keyboard.insertText('｜尾')
    // Let Chromium settle the selection from insertText before moving it.
    await item.locator('p').evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await mainPage.keyboard.press('ArrowLeft')
    await expect.poll(() => item.locator('p').evaluate(p => {
      const selection = window.getSelection()
      if (!selection?.isCollapsed || !p.contains(selection.anchorNode)) return null
      const range = selection.getRangeAt(0).cloneRange()
      range.setEnd(p, p.childNodes.length)
      return range.toString()
    })).toBe('尾')
    const text = '持续输入期间保持光标位置并同步同一张卡片'
    for (const character of text) {
      await mainPage.waitForTimeout(175)
      await mainPage.keyboard.insertText(character)
    }
    expect(await tasks()).toEqual(['自动创建的任务'])
    await expect(item.locator('p')).toHaveText('自动创建的任务｜' + text + '尾')
    await expect.poll(() => mainPage.evaluate(async id => (await window.api.loadBoardCardPage(id)).cards
      .filter(card => card.cardType === 'task').map(card => card.content), boardId)).toEqual([text + '尾'])
    return
  } else if (trigger === 'idle') {
    expect(await tasks()).toEqual([])
    await expect.poll(tasks).toEqual(['自动创建的任务'])
    await expect(item.locator('p')).toHaveText('自动创建的任务')
    const groups = await mainPage.evaluate(id => window.api.loadNoteTaskGroups(id, new Date().toISOString()), boardId)
    expect(groups.map(group => group.noteId)).toEqual([noteId])
  } else if (trigger === 'Enter' || trigger === 'whitespace') {
    await mainPage.keyboard.press('Enter')
    expect(await tasks()).toEqual([])
  } else if (trigger === 'leave') {
    await mainPage.getByText('移出待办', { exact: true }).first().click()
  } else if (trigger === 'blur') {
    await mainPage.getByRole('textbox', { name: '笔记标题' }).click()
  } else if (trigger === 'switch' || trigger === 'batch') {
    await mainPage.locator('[data-notes-note-id="another-note"] .notes-title-select').click()
  } else {
    await electronApp.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('app:close-flush-complete')
      ipcMain.handle('app:close-flush-complete', (_event, _id, saved) => {
        ;(globalThis as typeof globalThis & { noteSaved?: boolean }).noteSaved = saved
        return true
      })
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!.close()
    })
    await expect.poll(() => electronApp.evaluate(() =>
      (globalThis as typeof globalThis & { noteSaved?: boolean }).noteSaved)).toBe(true)
    expect(await tasks()).toEqual(['自动创建的任务'])
  }
  const notice = mainPage.locator('.history-notice').filter({ hasText: '已创建并绑定' })
  if (trigger === 'batch') {
    await expect(notice).toHaveText('已创建并绑定 2 个任务')
    expect((await tasks()).sort()).toEqual(['第二个任务', '自动创建的任务'].sort())
    await expect(notice).toHaveCount(0, { timeout: 5000 })
    return
  }
  if (trigger === 'whitespace') {
    await expect(notice).toHaveCount(0)
    await mainPage.getByRole('textbox', { name: '笔记标题' }).click()
    await mainPage.waitForTimeout(1000)
    expect(await tasks()).toEqual([])
    return
  }
  await expect.poll(tasks).toEqual(['自动创建的任务'])
  await expect(notice).toHaveText('已创建并绑定任务「自动创建的任务」')
  if (trigger === 'Enter') {
    const readTasks = () => mainPage.evaluate(async id => (await window.api.loadBoardCardPage(id)).cards
      .filter(card => card.cardType === 'task').map(({ id, title, content }) => ({ id, title, content })), boardId)
    const [{ id }] = await readTasks()
    expect(id).toBe("todo-v1-YXV0by1pdGVt")
    expect(await readTasks()).toEqual([{ id, title: '自动创建的任务', content: '' }])
    const replaceTodo = async (text: string) => {
      await item.locator('p').click()
      await mainPage.keyboard.press(process.platform === 'win32' ? 'Home' : 'Meta+ArrowLeft')
      await mainPage.keyboard.press(process.platform === 'win32' ? 'Shift+End' : 'Meta+Shift+ArrowRight')
      await mainPage.keyboard.insertText(text)
      await expect(item.locator('p')).toHaveText(text)
    }
    await replaceTodo('😀一二三四五六七八九')
    await expect.poll(readTasks).toEqual([{ id, title: '😀一二三四五六七八九', content: '' }])
    await replaceTodo('新标题｜修改后的详情')
    await expect.poll(readTasks).toEqual([{ id, title: '新标题', content: '修改后的详情' }])
    await replaceTodo('第二次修改后的长待办内容')
    await mainPage.locator('[data-notes-note-id="another-note"] .notes-title-select').click()
    await expect.poll(readTasks).toEqual([{ id, title: '第二次修改后的长待办', content: '第二次修改后的长待办内容' }])
    await mainPage.locator(`[data-notes-note-id="${noteId}"] .notes-title-select`).click()
    await expect(item.locator('p')).toHaveText('第二次修改后的长待办内容')
    await replaceTodo('重新打开 | 更新详情')
    await mainPage.getByRole('textbox', { name: '笔记标题' }).click()
    await expect.poll(readTasks).toEqual([{ id, title: '重新打开', content: '更新详情' }])
  }
  if (trigger === 'switch') await mainPage.locator(`[data-notes-note-id="${noteId}"] .notes-title-select`).click()
  await expect(item).toHaveAttribute('data-bound-state', 'bound')
  await item.locator('.note-task-binding-action').click()
  const menu = mainPage.locator('.note-task-binding-menu')
  await expect(menu.getByRole('button', { name: '打开任务' })).toBeVisible()
  await expect(menu.getByRole('button', { name: '绑定任务' })).toHaveCount(0)
})
}

for (const scenario of ['first', 'middle', 'only'] as const) {
test(`confirming one empty bound todo preserves the rest of the note and caret (${scenario})`, async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('待办删除范围测试')
  await projectTitle.press('Enter')

  const target = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const project = state.projects.find((candidate) => candidate.title === '待办删除范围测试')
    const board = state.boards.find((candidate) => candidate.projectId === project?.id)
    if (!project || !board) throw new Error('Could not find the todo deletion test kanban')
    return { boardId: board.id }
  })
  const noteId = randomUUID()
  const taskId = randomUUID()
  const timestamp = new Date().toISOString()
  const note = cardFixture({
    id: noteId,
    boardId: target.boardId,
    title: '不能被删除的笔记',
    kind: 'note',
    cardType: 'note',
    contentMode: 'note',
    executionStatus: 'staged',
    status: 'staged',
    createdAt: timestamp,
    updatedAt: timestamp
  })
  const task = cardFixture({
    id: taskId,
    boardId: target.boardId,
    title: '删除目标待办',
    sourceNoteId: noteId,
    sourceNoteBlockId: 'delete-item',
    sourceNoteMissing: false,
    createdAt: timestamp,
    updatedAt: timestamp
  })
  await mainPage.evaluate(async ({ note, task, scenario }) => {
    await window.api.createCards([note])
    await window.api.saveNoteBlockDocument(note.id, {
      createdBoundTasks: [task],
      document: {
        version: 1,
        documentId: note.id,
        blocks: [...(scenario === 'first' ? [] : [{
          id: 'previous', type: 'paragraph' as const, content: [{ type: 'text' as const, text: '上一行' }]
        }]), {
          id: 'todo-list',
          type: 'task_list',
          children: [{
            id: 'delete-item',
            type: 'task_list_item',
            props: { checked: false, bindingState: 'active', reopenStatus: 'staged', boundTaskId: task.id, boundTaskTitle: task.title },
            children: [{ id: 'delete-text', type: 'paragraph', content: [{ type: 'text', text: '删除目标待办' }] }]
          }, ...(scenario === 'only' ? [] : [{
            id: 'other-empty-item',
            type: 'task_list_item' as const,
            props: { checked: false },
            children: [{ id: 'other-empty-text', type: 'paragraph' as const }]
          }])]
        }, {
          id: 'preserved-paragraph',
          type: 'paragraph',
          content: [{ type: 'text', text: '必须保留的正文' }]
        }]
      },
      markdownProjection: '- [ ] 删除目标待办\n- [ ] \n\n必须保留的正文',
      plainTextProjection: '删除目标待办\n必须保留的正文',
      expectedRevision: 0
    })
  }, { note, task, scenario })

  await mainPage.reload()
  await openProjectView(mainPage, '笔记视图')
  await mainPage.locator('.notes-title-select').filter({ hasText: '不能被删除的笔记' }).first().click()

  const editor = mainPage.locator('.note-block-prosemirror')
  const targetText = editor.locator('li[data-type="taskItem"]').filter({ hasText: '删除目标待办' }).locator('p').first()
  await targetText.selectText()
  if (scenario === 'middle') {
    await mainPage.keyboard.press('ArrowRight')
    for (let i = 0; i < 14; i++) await mainPage.keyboard.down('Backspace')
    await expect(editor.locator('li[data-id="delete-item"] p').first()).toHaveText('')
    await expect(mainPage.getByRole('dialog')).toHaveCount(0)
  } else {
    await mainPage.keyboard.down('Backspace')
  }
  await expect(mainPage.getByRole('dialog', { name: '确认删除卡片' })).toHaveCount(0)
  await mainPage.getByRole('textbox', { name: '笔记标题' }).click()

  const confirmation = mainPage.getByRole('dialog', { name: '删除空白待办？' })
  await expect(confirmation).toBeVisible()
  await confirmation.focus()
  // Hold through the change of focus and the confirmation.
  for (let i = 0; i < 4; i++) await mainPage.keyboard.down('Backspace')
  await confirmation.getByRole('button', { name: '删除', exact: true }).click()
  await expect(mainPage.getByRole('dialog', { name: '确认删除笔记' })).toHaveCount(0)
  await expect(confirmation).toHaveCount(0)
  await expect(mainPage.getByRole('dialog', { name: '删除空白待办？' })).toHaveCount(0)
  await expect(editor.getByText('必须保留的正文', { exact: true })).toBeVisible()
  await expect(editor.locator('li[data-type="taskItem"]')).toHaveCount(scenario === 'only' ? 0 : 1)
  await expect(mainPage.getByRole('textbox', { name: '笔记标题' })).toHaveValue('不能被删除的笔记')
  await expect.poll(async () => mainPage.evaluate(async (taskId) => {
    const context = await window.api.loadCardContext(taskId)
    const card = context?.board.cards.find((candidate) => candidate.id === taskId)
    return card?.lifecycleStatus === 'deleted' || card?.status === 'deleted'
  }, taskId)).toBe(true)
  await expect(editor).toBeFocused()
  for (let i = 0; i < 8; i++) await mainPage.keyboard.down('Backspace')
  await mainPage.keyboard.up('Backspace')
  await expect(mainPage.getByRole('dialog')).toHaveCount(0)
  await expect(editor.getByText('必须保留的正文', { exact: true })).toBeVisible()
  await mainPage.keyboard.type('光标测试')
  if (scenario === 'first') {
    await expect(editor.locator('li[data-type="taskItem"][data-id="other-empty-item"]')).toContainText('光标测试')
  } else {
    await expect(editor.locator('p').first()).toHaveText('上一行光标测试')
  }

  await expect.poll(async () => mainPage.evaluate(async ({ noteId, taskId }) => {
    const [noteContext, taskContext, document] = await Promise.all([
      window.api.loadCardContext(noteId),
      window.api.loadCardContext(taskId),
      window.api.loadNoteDocument(noteId)
    ])
    const noteCard = noteContext?.board.cards.find((card) => card.id === noteId)
    const taskCard = taskContext?.board.cards.find((card) => card.id === taskId)
    return {
      noteDeleted: noteCard?.lifecycleStatus === 'deleted' || noteCard?.status === 'deleted',
      taskDeleted: taskCard?.lifecycleStatus === 'deleted' || taskCard?.status === 'deleted',
      blockIds: document.document.blocks.flatMap((block) => [block.id, ...(block.children || []).map((child) => child.id)])
    }
  }, { noteId, taskId })).toEqual({
    noteDeleted: false,
    taskDeleted: true,
    blockIds: [...(scenario === 'first' ? [] : ['previous']),
      ...(scenario === 'only' ? [] : ['todo-list', 'other-empty-item']), 'preserved-paragraph']
  })
})
}
