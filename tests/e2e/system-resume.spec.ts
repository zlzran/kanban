import { expect, test, createTestProject } from './fixtures'

test('a hidden project resumes after process suspension without losing its draft', async ({ electronApp, mainPage }) => {
  test.skip(process.platform !== 'darwin')
  await createTestProject(mainPage)
  await mainPage.locator('.add-card').first().click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('休眠前未提交')
  const main = electronApp.process()
  for (let round = 0; round < 3; round++) {
    await electronApp.evaluate(({ BrowserWindow, powerMonitor }) => {
      BrowserWindow.getAllWindows()[0].hide()
      powerMonitor.emit('suspend')
    })
    try {
      expect(main.kill('SIGSTOP')).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 1200))
    } finally { main.kill('SIGCONT') }
    const handlers = await electronApp.evaluate(({ powerMonitor }) => {
      for (let i = 0; i < 4; i++) powerMonitor.emit('resume')
      return powerMonitor.listeners('resume').length
    })
    expect(handlers).toBeGreaterThan(0)
    await new Promise(resolve => setTimeout(resolve, 1600))
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  }
  if (await title.isVisible()) {
    await expect(title).toHaveValue('休眠前未提交')
    await title.press('Enter')
  }
  await expect.poll(() => mainPage.evaluate(async () => {
    const state = await window.api.loadBoards() as import('../../src/shared/types').BoardState
    return state.boards.flatMap(board => board.cards).filter(card => card.title === '休眠前未提交').length
  })).toBe(1)
})
