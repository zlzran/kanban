import assert from 'node:assert/strict'
import test from 'node:test'
import { displayLocationPath, INBOX_BOARD_ID, INBOX_BOARD_TITLE, projectInboxBoardId } from '../../src/shared/constants/specialIds'

test('location labels translate inbox segments without rewriting surrounding user text', () => {
  for (const marker of [INBOX_BOARD_TITLE, INBOX_BOARD_ID, projectInboxBoardId('p'), projectInboxBoardId('p').toUpperCase()]) {
    assert.equal(displayLocationPath('A > ' + marker, '收件箱'), 'A > 收件箱')
    assert.equal(displayLocationPath(marker, '收件箱'), '收件箱')
    assert.equal(displayLocationPath('Project / ' + marker + ' / Note', 'Inbox'), 'Project / Inbox / Note')
  }
  const ordinary = '交易记录 / 示例 ' + INBOX_BOARD_TITLE + ' / 复盘'
  assert.equal(displayLocationPath(ordinary, '收件箱'), ordinary)
})
