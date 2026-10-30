import assert from 'node:assert/strict'
import test from 'node:test'
import { renderNoteMarkdownPreview } from '../../src/shared/utils/noteMarkdown'

test('note card previews format task lists instead of exposing markdown markers', () => {
  const html = renderNoteMarkdownPreview('- [x] 已完成\n- [ ] 待处理')
  assert.match(html, /<li><input type="checkbox"/)
  assert.match(html, /type="checkbox" disabled="" checked=""/)
  assert.match(html, /type="checkbox" disabled=""/)
  assert.doesNotMatch(html, /\[x\]|\[ \]/)
})

test('note card previews repair block-nested task markers from existing notes', () => {
  const html = renderNoteMarkdownPreview('- [x]\n\n吞字的问题还是没有解决\n\n- [ ]\n\n继续测试')
  assert.equal((html.match(/type="checkbox"/g) || []).length, 2)
  assert.match(html, /checked=""/)
  assert.match(html, /吞字的问题还是没有解决/)
  assert.match(html, /继续测试/)
  assert.doesNotMatch(html, />\[x\]</)
  assert.doesNotMatch(html, />\[ \]</)
})

test('note card previews format GFM tables and strikethrough', () => {
  const html = renderNoteMarkdownPreview('| 列一 | 列二 |\n| --- | --- |\n| 内容 | ~~删除~~ |')
  assert.match(html, /<table>/)
  assert.match(html, /<del>删除<\/del>/)
})
