import { expect } from './fixtures'
import { DatabaseSync } from 'node:sqlite'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import type { Page } from '@playwright/test'
import { cardFixture } from '../contracts/cardFixture'

// Generated children cannot be created through the ordinary task command.
// Seed the same persisted rows as recurrence maintenance in the disposable profile.
export async function seedBranch(page: Page, userDataPath: string, cards: ReturnType<typeof cardFixture>[]) {
  const path = await page.evaluate(async () => (await window.api.getDatabaseInfo()).path)
  expect(realpathSync(path).startsWith(realpathSync(userDataPath) + sep)).toBe(true)
  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    const insert = db.prepare(`INSERT INTO cards(id,board_id,parent_id,title,card_type,is_directory,
      repeat_enabled,repeat_paused,repeat_start,generated_by_rule_id,repeat_instance,trigger_at,
      available_at,sort,status,execution_status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    for (const c of cards) insert.run(c.id, c.boardId, c.parentId, c.title, c.cardType, Number(c.isDirectory),
      Number(c.repeatEnabled), Number(c.repeatPaused), c.repeatStart, c.generatedByRuleId, Number(c.repeatInstance),
      c.triggerAt, c.availableAt, c.sort, c.status, c.executionStatus, c.createdAt, c.updatedAt)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
