import { randomUUID } from 'node:crypto'
import { cardFixture } from '../contracts/cardFixture'
import { expect, test } from './fixtures'

test('note task actions stay available without card-note conversion entries', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('笔记待办按钮测试')
  await projectTitle.press('Enter')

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
  await mainPage.getByRole('button', { name: '笔记视图' }).click()
  await mainPage.getByRole('button', { name: '待办按钮笔记', exact: true }).click()

  const action = mainPage.locator('.note-task-binding-action')
  const editor = mainPage.locator('.note-block-prosemirror')
  await expect(action).toBeVisible()
  await expect(action).toHaveAccessibleName('在任务视图中查看')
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
  await expect(mainPage.locator(`[data-page-focus-id="${taskId}"]`)).toBeVisible()
  await mainPage.getByRole('button', { name: '返回原位置' }).click()
  await expect(mainPage.getByRole('textbox', { name: '笔记标题' })).toHaveValue('待办按钮笔记')

  await mainPage.locator('.note-block-prosemirror p').filter({ hasText: '已绑定测试任务' }).click()
  await mainPage.keyboard.press('Meta+A')
  const selectionToolbar = mainPage.getByRole('toolbar', { name: '所选文字格式' })
  await expect(selectionToolbar).toBeVisible()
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
  const otherProjectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await otherProjectTitle.fill('足迹跳转来源项目')
  await otherProjectTitle.press('Enter')
  await mainPage.reload()
  await mainPage.locator('.bottom-bar-history-button').click()
  const noteVisit = mainPage.getByRole('menu', { name: '最近访问' }).getByRole('menuitem').filter({ hasText: '待办按钮笔记' }).first()
  await expect(noteVisit).toBeVisible()
  await noteVisit.click()
  await expect(mainPage.getByRole('button', { name: '笔记视图' })).toHaveClass(/active/)
  await expect(mainPage.getByRole('textbox', { name: '笔记标题' })).toHaveValue('待办按钮笔记')
})
