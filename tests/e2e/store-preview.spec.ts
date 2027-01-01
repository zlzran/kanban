import { expect, test } from './fixtures'
import { join } from 'node:path'

// Opt in explicitly. Never use an existing app profile for marketing artwork.
test.skip(process.env.YISHAN_CAPTURE_PREVIEW !== '1', 'Local storefront preview only')
const previewDirectory = process.env.YISHAN_PREVIEW_DIR || 'docs/launch'

test('Mac purchase review entry points', async ({ mainPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.locator('.settings-tabs').getByRole('button', { name: '系统' }).click()
  await page.locator('select.settings-select').filter({ hasText: 'English' }).selectOption('en')
  const tips = page.getByRole('button', { name: 'View tip options' })
  await tips.scrollIntoViewIfNeeded()
  await expect(tips).toBeInViewport()
  await expect(page.getByRole('button', { name: /Buy Pro for Mac/ })).toBeInViewport()
  await expect(page.locator('.device-about .device-name')).toBeVisible()
  await page.screenshot({
    path: join(previewDirectory, 'mac-review.png'), animations: 'disabled',
    mask: [page.locator('.device-about .device-name, .device-about code')], maskColor: '#a3abb2'
  })
})

for (const en of [false, true]) {
  test('sample project for ' + (en ? 'English' : 'Chinese'), async ({ mainPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    if (en) {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      await page.locator('.settings-tabs').getByRole('button', { name: '系统' }).click()
      await page.locator('select.settings-select').filter({ hasText: 'English' }).selectOption('en')
      await page.locator('button.brand-mark').click()
    }
    await page.locator('button.project-add-inline').click()
    const input = page.getByRole('textbox', { name: en ? 'Project name' : '项目名称' })
    await input.fill(en ? 'Field Notes' : '山野手记 · 创刊号')
    await input.press('Enter')
    const lists = en ? [
      ['Interview the trail guide', 'Review the route map', 'Order paper samples'],
      ['In the field', 'Record the sounds of dawn', 'Photograph the ridge', 'Collect pressed leaves', 'Sketch the lakeside trail'],
      ['Editorial', 'Write the opening essay', 'Choose the cover photo', 'Check place names'],
      ['Print', 'Set the type scale', 'Review a proof', 'Send files to the printer']
    ] : [
      ['约访山路向导', '核对徒步路线图', '订购纸张小样'],
      ['山野采集', '录下清晨的鸟鸣', '拍摄山脊日出', '采集落叶标本', '手绘湖边小径'],
      ['内容编辑', '撰写创刊寄语', '挑选封面照片', '核实沿途地名'],
      ['设计印刷', '确定正文字号', '检查纸质样书', '发送印刷文件']
    ]
    for (const [i, list] of lists.entries()) {
      if (i) {
        await page.locator('button.add-board').click()
        const name = page.locator('input.board-title-input')
        await name.fill(list.shift()!)
        await name.press('Enter')
        await expect(name).toBeHidden()
      }
      for (const text of list) {
        await page.locator('.board-column .add-card').nth(i).click()
        const editor = page.locator('input.card-inline-input.title')
        await editor.fill(text)
        await editor.press('Enter')
        await expect(page.getByText(text, { exact: true }).first()).toBeVisible()
      }
    }
    await expect(page.getByText(en ? '4 kanbans · 13 cards' : '4 个看板 · 13 张卡片', { exact: true })).toBeVisible()
    await page.mouse.click(820, 815)
    await page.mouse.move(0, 899)
    await page.screenshot({ path: join(previewDirectory, en ? 'en.png' : 'zh.png'), animations: 'disabled' })
    await page.locator('.nav-button[aria-label="' + (en ? 'Today' : '今天') + '"]').click()
    await expect(page.locator('.now-card.suggestion')).toHaveCount(6)
    await page.mouse.move(0, 899)
    await page.screenshot({ path: join(previewDirectory, en ? 'en-today.png' : 'zh-today.png'), animations: 'disabled' })
  })
}
