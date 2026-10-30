// Explicit, operator-approved recovery only. Never invoked during normal reads.
import assert from 'node:assert/strict'
import { DatabaseSync, backup } from 'node:sqlite'
import { readFile, writeFile, mkdir, cp } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import ts from 'typescript'
import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'

async function sourceModule(path, replace = (text) => text) {
  const source = replace(await readFile(new URL(path, import.meta.url), 'utf8'))
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)
}
const { parseNoteBlockDocument, indexNoteBlockDocument, projectNoteBlockDocument, flattenNoteBlockDocument } = await sourceModule('../src/shared/utils/noteBlocks.ts', (text) => text.replace(/import\s*\{[\s\S]*?\}\s*from '\.\.\/types\/noteBlock'/, 'const NOTE_BLOCK_DOCUMENT_VERSION = 1'))
const { editorJsonToBlockDocument } = await sourceModule('../src/renderer/src/features/notes/noteBlockDocument.ts')
const { enqueueSyncChange } = await sourceModule('../src/main/storage/syncOutbox.ts')
const parser = new MarkdownManager({ extensions: [StarterKit, Image] })
const [path, mode, backupDir] = process.argv.slice(2)
assert(path && ['--inspect', '--apply'].includes(mode), 'Usage: node scripts/recover-missing-note-documents.mjs DB --inspect|--apply [NEW_BACKUP_DIR]')
const db = new DatabaseSync(path, { readOnly: mode !== '--apply' })
db.exec('PRAGMA busy_timeout=5000')
const missing = () => db.prepare(`SELECT c.id,c.title,c.content,c.updated_at FROM cards c
  LEFT JOIN note_documents d ON d.note_id=c.id WHERE c.card_type='note' AND d.note_id IS NULL ORDER BY c.id`).all()
const rows = missing()
const prepared = rows.map((row) => {
  // Legacy image scheme is an alias for the same hash-named workspace asset.
  const markdown = row.content.replaceAll('vistask-attachment://image/', 'yishankanban-attachment://image/').replace(/<br\s*\/?\s*>/gi, '  \n')
  const document = parseNoteBlockDocument(editorJsonToBlockDocument(row.id, parser.parse(markdown)))
  const projection = projectNoteBlockDocument(document)
  const index = indexNoteBlockDocument(row.id, document)
  const flat = flattenNoteBlockDocument(document)
  assert(index.references.length === 0, 'References require a dedicated recovery path')
  // All original non-Markdown text must survive, including Chinese prose.
  const significant = (text) => [...text.replace(/^\s*\d+[.)]\s+/gm, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/&#x20;/gi, ' ').replace(/<br\s*\/?\s*>/gi, '').replace(/[\s\p{P}\p{S}]/gu, '')].sort().join('')
  assert.equal(significant(row.content), significant(projection.plainTextProjection), `Text loss in ${row.id}`)
  const imageUrls = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1])
  for (const url of imageUrls) assert(JSON.stringify(document).includes(url), `Image lost in ${row.id}`)
  return { row, document, projection, index, flat }
})
console.log(JSON.stringify({ missing: rows.length, blocks: prepared.reduce((sum, item) => sum + item.flat.length, 0), mode }))
if (mode === '--apply') {
  assert(backupDir, 'A new backup directory is required')
  await mkdir(backupDir, { recursive: false })
  await backup(db, join(backupDir, 'data.sqlite'))
  for (const name of ['assets', 'thumbnails', 'workspace.json']) {
    try { await cp(join(dirname(path), name), join(backupDir, name), { recursive: true, errorOnExist: true, force: false }) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  await writeFile(join(backupDir, 'original-missing-notes.json'), JSON.stringify(rows, null, 2), { flag: 'wx' })
  const backupDb = new DatabaseSync(join(backupDir, 'data.sqlite'), { readOnly: true })
  assert.equal(backupDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  backupDb.close()
  const existing = db.prepare('SELECT * FROM note_documents ORDER BY note_id').all()
  db.exec('BEGIN IMMEDIATE')
  try {
    assert.deepEqual(missing(), rows, 'Notes changed during backup; retry with a fresh backup')
    for (const { row, document, projection, index, flat } of prepared) {
      assert.equal(db.prepare('SELECT count(*) n FROM note_blocks WHERE note_id=?').get(row.id).n, 0)
      assert.equal(db.prepare('SELECT count(*) n FROM note_block_sync WHERE note_id=?').get(row.id).n, 0)
      db.prepare(`INSERT INTO note_documents(note_id,format,schema_version,document_json,markdown_projection,plain_text_projection,revision,updated_at)
        VALUES (?,'blocks_v1',1,?,?,?,1,?)`).run(row.id, JSON.stringify(document), projection.markdownProjection, projection.plainTextProjection, row.updated_at)
      for (const block of index.blocks) db.prepare(`INSERT INTO note_blocks(block_id,note_id,parent_block_id,block_type,sort,text_preview,updated_at)
        VALUES (?,?,?,?,?,?,?)`).run(block.blockId, row.id, block.parentBlockId, block.blockType, block.sort, block.textPreview, row.updated_at)
      for (const block of flat) {
        db.prepare(`INSERT INTO note_block_sync(block_id,note_id,parent_block_id,block_type,sort,block_json,updated_at)
          VALUES (?,?,?,?,?,?,?)`).run(block.block.id, row.id, block.parentBlockId, block.block.type, block.sort, JSON.stringify(block.block), row.updated_at)
        enqueueSyncChange(db, 'note_block', block.block.id, 'upsert', { noteId: row.id, parentBlockId: block.parentBlockId, blockType: block.block.type, sort: block.sort, block: block.block, deletedAt: null, updatedAt: row.updated_at })
      }
      db.prepare('UPDATE cards SET content=?,record_version=record_version+1 WHERE id=?').run(projection.markdownProjection, row.id)
      enqueueSyncChange(db, 'note_document', row.id, 'upsert', { format: 'blocks_v1', schemaVersion: 1, updatedAt: row.updated_at })
      parseNoteBlockDocument(JSON.parse(db.prepare('SELECT document_json FROM note_documents WHERE note_id=?').get(row.id).document_json))
    }
    assert.equal(missing().length, 0)
    assert.deepEqual(db.prepare('SELECT * FROM note_documents ORDER BY note_id').all().filter((row) => !rows.some((original) => original.id === row.note_id)), existing)
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    db.exec('COMMIT')
    console.log(JSON.stringify({ recovered: rows.length, preservedExisting: existing.length, backupDir }))
  } catch (error) { db.exec('ROLLBACK'); throw error }
}
db.close()
