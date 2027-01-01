import { expect, test } from './fixtures'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('Mac diagnostics are previewed before export and omit workspace identifiers', async ({ mainPage, electronApp, userDataPath }) => {
  test.skip(process.platform !== 'darwin')
  const workspace = await mainPage.evaluate(() => window.api.getDatabaseInfo())
  const path = join(userDataPath, 'report.json')
  const preview = await electronApp.evaluate(async ({ Menu, dialog }, filePath) => {
    const entry = Menu.getApplicationMenu()?.items.flatMap(item => item.submenu?.items ?? [])
      .find(item => /导出诊断报告|Export Diagnostic Report/.test(item.label))
    if (!entry) throw Error('Missing diagnostics menu')
    const messages: string[] = []
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      messages.push(options && 'detail' in options ? options.detail ?? '' : '')
      return { response: messages.length === 1 ? 0 : 1, checkboxChecked: false }
    }
    let exports = 0
    dialog.showSaveDialog = async () => { exports++; return { canceled: false, filePath } }
    entry.click()
    await new Promise<void>(resolve => setImmediate(resolve))
    if (exports || messages.length !== 1) throw Error('Expected preview only')
    entry.click()
    await new Promise<void>(resolve => setImmediate(resolve))
    return messages
  }, path)
  await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toBe(preview[1])
  const report = JSON.parse(preview[1])
  expect(report.s3).toEqual({ configured: false })
  expect(report.schemaVersion).toBeGreaterThan(0)
  for (const value of [userDataPath, workspace.workspaceId, workspace.workspaceDirectory]) {
    expect(preview[1]).not.toContain(value)
  }
})
