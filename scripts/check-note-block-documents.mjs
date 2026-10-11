import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const sourcePath = new URL('../src/shared/utils/noteBlocks.ts', import.meta.url)
const source = (await readFile(sourcePath, 'utf8')).replace(
  /import\s*\{[\s\S]*?\}\s*from '\.\.\/types\/noteBlock'/,
  'const NOTE_BLOCK_DOCUMENT_VERSION = 1'
)
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText
const moduleUrl = `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
const { buildNoteBlockDocumentFromRows, indexNoteBlockDocument, parseNoteBlockDocument, projectNoteBlockDocument } = await import(moduleUrl)

const converterPath = new URL('../src/renderer/src/features/notes/noteBlockDocument.ts', import.meta.url)
const converterSource = (await readFile(converterPath, 'utf8')).replace(/^import type .*$/m, '')
const converterCompiled = ts.transpileModule(converterSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText
const converterUrl = `data:text/javascript;base64,${Buffer.from(converterCompiled).toString('base64')}`
const { blockDocumentToEditorJson, editorJsonToBlockDocument } = await import(converterUrl)

const document = parseNoteBlockDocument({
  version: 1,
  documentId: 'note-1',
  blocks: [
    {
      id: 'table-1',
      type: 'table',
      children: [{
        id: 'row-1',
        type: 'table_row',
        children: [{ id: 'header-1', type: 'table_header', content: [{ type: 'text', text: '标题' }] }]
      }]
    },
    {
      id: 'details-1',
      type: 'details',
      children: [
        { id: 'summary-1', type: 'details_summary', content: [{ type: 'text', text: '摘要' }] },
        { id: 'content-1', type: 'details_content', children: [{ id: 'paragraph-1', type: 'paragraph', content: [{ type: 'math_inline', latex: 'a^2+b^2' }] }] }
      ]
    },
    { id: 'math-1', type: 'math_block', props: { latex: '\\int_0^1 x dx' } }
  ]
})

const indexed = indexNoteBlockDocument('note-1', document)
assert.equal(indexed.blocks.length, 8)
assert.equal(indexed.blocks.find((block) => block.blockId === 'paragraph-1')?.textPreview, 'a^2+b^2')
assert.equal(indexed.blocks.find((block) => block.blockId === 'math-1')?.textPreview, '\\int_0^1 x dx')
const projected = projectNoteBlockDocument(document)
assert.match(projected.markdownProjection, /摘要/)
assert.match(projected.markdownProjection, /\$\$\n\\int_0\^1 x dx\n\$\$/)
assert.match(projected.plainTextProjection, /a\^2\+b\^2/)

const mergedRows = buildNoteBlockDocumentFromRows('merged-note', [
  { blockId: 'moved', parentBlockId: 'parent', sort: 1, block: { id: 'moved', type: 'paragraph', content: [{ type: 'text', text: 'moved content' }] } },
  { blockId: 'orphan', parentBlockId: 'deleted-parent', sort: 0, block: { id: 'orphan', type: 'paragraph', content: [{ type: 'text', text: 'kept orphan' }] } },
  { blockId: 'parent', parentBlockId: null, sort: 0, block: { id: 'parent', type: 'details' } },
  { blockId: 'cycle-a', parentBlockId: 'cycle-b', sort: 0, block: { id: 'cycle-a', type: 'paragraph' } },
  { blockId: 'cycle-b', parentBlockId: 'cycle-a', sort: 0, block: { id: 'cycle-b', type: 'paragraph' } }
])
const mergedParent = mergedRows.blocks.find((block) => block.id === 'parent')
assert.equal(mergedParent.children[0].id, 'moved')
assert.ok(mergedRows.blocks.some((block) => block.id === 'orphan'))
const retainedIds = indexNoteBlockDocument('merged-note', mergedRows).blocks.map((block) => block.blockId)
assert.deepEqual(new Set(retainedIds), new Set(['parent', 'moved', 'orphan', 'cycle-a', 'cycle-b']))

const editorDocument = {
  type: 'doc',
  content: [
    {
      type: 'table', attrs: { id: 'editor-table' }, content: [{
        type: 'tableRow', attrs: { id: 'editor-row' }, content: [{
          type: 'tableHeader', attrs: { id: 'editor-header' },
          content: [{ type: 'paragraph', attrs: { id: 'editor-cell-paragraph' }, content: [{ type: 'text', text: '表头' }] }]
        }]
      }]
    },
    {
      type: 'details', attrs: { id: 'editor-details', open: true }, content: [
        { type: 'detailsSummary', attrs: { id: 'editor-summary' }, content: [{ type: 'text', text: '摘要' }] },
        { type: 'detailsContent', attrs: { id: 'editor-details-content' }, content: [{
          type: 'paragraph', attrs: { id: 'editor-math-paragraph' }, content: [{ type: 'inlineMath', attrs: { latex: 'x+y' } }]
        }] }
      ]
    },
    { type: 'blockMath', attrs: { id: 'editor-block-math', latex: 'x^2' } }
  ]
}
const converted = editorJsonToBlockDocument('note-roundtrip', editorDocument)
const reopened = blockDocumentToEditorJson(parseNoteBlockDocument(converted))
assert.equal(reopened.content[0].type, 'table')
assert.equal(reopened.content[0].content[0].content[0].type, 'tableHeader')
assert.equal(reopened.content[1].type, 'details')
assert.equal(reopened.content[1].content[1].content[0].content[0].type, 'inlineMath')
assert.equal(reopened.content[2].type, 'blockMath')
assert.equal(reopened.content[2].attrs.latex, 'x^2')

assert.throws(() => parseNoteBlockDocument({
  version: 1,
  documentId: 'note-1',
  blocks: [{ id: 'same', type: 'paragraph' }, { id: 'same', type: 'paragraph' }]
}), /Duplicate note block id/)

assert.throws(() => parseNoteBlockDocument({
  version: 1,
  documentId: 'note-1',
  blocks: [{ id: 'paragraph-1', type: 'paragraph', content: [{ type: 'math_inline', latex: 42 }] }]
}), /Invalid inline math/)

console.log('Note block document checks passed.')
