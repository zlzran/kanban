import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Page } from '@playwright/test'
import { parseNoteBlockDocument, projectNoteBlockDocument } from '../../src/shared/utils/noteBlocks'
import type { NoteBlock } from '../../src/shared/types'

// Only for the disposable Electron profile. The production save now binds
// every eligible todo, so it cannot seed the older, partially bound input.
export async function seedUnboundText(page: Page, profile: string, note: string, lines: Map<string, string>) {
  const path = await realpath(await page.evaluate(async () => (await window.api.getDatabaseInfo()).path))
  if (!path.startsWith(await realpath(profile) + sep)) throw Error('Expected the isolated test workspace')
  const db = new DatabaseSync(path)
  try {
    const row = db.prepare('SELECT document_json FROM note_documents WHERE note_id=?').get(note)
    const document = parseNoteBlockDocument(JSON.parse(String(row?.document_json)))
    let changed = 0
    function visit(block: NoteBlock) {
      const text = lines.get(block.id)
      if (text && block.type === 'paragraph') {
        block.content = [{ type: 'text', text }]
        changed++
      }
      block.children?.forEach(visit)
    }
    document.blocks.forEach(visit)
    if (changed !== lines.size) throw Error('Missing fixture paragraphs')
    const projected = projectNoteBlockDocument(document)
    db.prepare('UPDATE note_documents SET document_json=?,markdown_projection=?,plain_text_projection=? WHERE note_id=?')
      .run(JSON.stringify(document), projected.markdownProjection, projected.plainTextProjection, note)
  } finally { db.close() }
}

// Older bound tasks can sit under a completed directory.
export async function seedLegacyTaskParent(page: Page, profile: string, task: string, parent: string) {
  const path = await realpath(await page.evaluate(async () => (await window.api.getDatabaseInfo()).path))
  if (!path.startsWith(await realpath(profile) + sep)) throw Error('Expected the isolated test workspace')
  const db = new DatabaseSync(path)
  try {
    db.prepare('UPDATE cards SET parent_id=? WHERE id=?').run(parent, task)
    if (db.prepare('SELECT parent_id FROM cards WHERE id=?').get(task)?.parent_id !== parent) throw Error('Missing task')
  } finally { db.close() }
}
