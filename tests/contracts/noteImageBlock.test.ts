import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { blockDocumentToEditorJson, editorJsonToBlockDocument } from '../../src/renderer/src/features/notes/noteBlockDocument'
import { noteImageInitialRatio } from '../../src/renderer/src/features/notes/noteImageSizing'

const editorSource = readFileSync(join(process.cwd(), 'src/renderer/src/features/notes/NoteBlockEditor.tsx'), 'utf8')
const noteStyles = readFileSync(join(process.cwd(), 'src/renderer/src/styles/notes.css'), 'utf8')

test('a legacy standalone image block loads as an inline atom inside list text', () => {
  const json = blockDocumentToEditorJson({
    version: 1,
    documentId: 'note-1',
    blocks: [{
      id: 'list-1', type: 'bullet_list', children: [{
        id: 'item-1', type: 'list_item', children: [{
          id: 'image-1', type: 'image', props: { src: 'asset://one', ratio: .5 }
        }]
      }]
    }]
  })
  const item = json.content?.[0]?.content?.[0]
  assert.equal(item?.type, 'listItem')
  assert.equal(item?.content?.[0]?.type, 'paragraph')
  assert.deepEqual(item?.content?.[0]?.content?.[0], {
    type: 'image', attrs: { src: 'asset://one', ratio: .5, id: 'image-1' }
  })
})

test('new images keep their intrinsic width and only shrink when wider than the editor', () => {
  assert.equal(noteImageInitialRatio(120, 800), .15)
  assert.equal(noteImageInitialRatio(400, 800), .5)
  assert.equal(noteImageInitialRatio(1600, 800), 1)
  assert.equal(noteImageInitialRatio(10, 800), .05)
  assert.equal(noteImageInitialRatio(0, 800), 1)
  assert.match(editorSource, /initialSizingForImageFile\(imageFile, view\)/)
  assert.doesNotMatch(editorSource, /nodes\.image\?\.create\(\{ src, ratio: 1 \}\)/)
})

test('text and an editor image persist in order inside one paragraph block', () => {
  const document = editorJsonToBlockDocument('note-1', {
    type: 'doc', content: [{
      type: 'bulletList', attrs: { id: 'list-1' }, content: [{
        type: 'listItem', attrs: { id: 'item-1' }, content: [{
          type: 'paragraph', attrs: { id: 'line-1' }, content: [
            { type: 'text', text: '上方' },
            { type: 'image', attrs: { id: 'image-1', src: 'asset://one', ratio: .75 } },
            { type: 'text', text: '下方' }
          ]
        }]
      }]
    }]
  })
  const paragraph = document.blocks[0]?.children?.[0]?.children?.[0]
  assert.equal(paragraph?.type, 'paragraph')
  assert.deepEqual(paragraph?.content, [
    { type: 'text', text: '上方' },
    { type: 'image', id: 'image-1', props: { src: 'asset://one', ratio: .75 } },
    { type: 'text', text: '下方' }
  ])
  assert.deepEqual(blockDocumentToEditorJson(document).content?.[0]?.content?.[0]?.content?.[0]?.content, [
    { type: 'text', text: '上方' },
    { type: 'image', attrs: { src: 'asset://one', ratio: .75, id: 'image-1' } },
    { type: 'text', text: '下方' }
  ])
})

test('the editor treats an image as an ordinary inline atom', () => {
  assert.match(editorSource, /NoteImage\.configure\(\{ allowBase64: false, inline: true \}\)/)
  assert.doesNotMatch(editorSource, /GapCursor|ImageBoundary|setImageBoundaryCursor/)
  assert.match(editorSource, /event\.key === 'ArrowLeft'[\s\S]*?nodeBefore[\s\S]*?selection\.from - image\.nodeSize/)
  assert.match(noteStyles, /\.note-block-prosemirror img \{ display:\s*inline-block;/)
})

test('image-leading and text-leading list items share the same marker styling', () => {
  assert.match(noteStyles, /width: calc\(var\(--note-list-marker-gutter\) - 9px\)/)
  assert.match(noteStyles, /ul:not\(\[data-type='taskList'\]\) > li::before \{\s*content: '';\s*top:\s*calc\(\.86em - 3px\);\s*left: -15px;\s*width: 6px;/)
  assert.match(noteStyles, /--note-block-gutter-width:\s*34px;[\s\S]*?--note-list-marker-gutter:\s*var\(--note-block-gutter-width\)/)
  assert.match(noteStyles, /ul:not\(\[data-type='taskList'\]\) > li::before \{[\s\S]*?content:\s*'';[\s\S]*?width:\s*6px;[\s\S]*?height:\s*6px;[\s\S]*?border-radius:\s*50%;[\s\S]*?background:\s*currentColor;/)
  assert.match(noteStyles, /ol > li::before \{[\s\S]*?content:\s*counter\(list-item\) '\.';[\s\S]*?top:\s*0;[\s\S]*?line-height:\s*1\.72;/)
  assert.doesNotMatch(noteStyles, /li:has\(> p:first-child > img:first-child\)/)
})

test('nested unordered and ordered lists use conventional level markers', () => {
  assert.match(noteStyles, /:is\(ul, ol\) ul:not\(\[data-type='taskList'\]\) > li::before \{[\s\S]*?border:\s*1\.5px solid currentColor;[\s\S]*?background:\s*transparent;/)
  assert.match(noteStyles, /:is\(ul, ol\) :is\(ul, ol\) ul:not\(\[data-type='taskList'\]\) > li::before \{[\s\S]*?border:\s*0;[\s\S]*?border-radius:\s*1px;[\s\S]*?background:\s*currentColor;/)
  assert.match(noteStyles, /:is\(ul, ol\) ol > li::before \{ content:\s*counter\(list-item, lower-alpha\) '\.'; \}/)
  assert.match(noteStyles, /:is\(ul, ol\) :is\(ul, ol\) ol > li::before \{ content:\s*counter\(list-item, lower-roman\) '\.'; \}/)
})

test('task controls and list folds occupy stable slots in the shared block gutter', () => {
  assert.match(noteStyles, /ul\[data-type='taskList'\] \{ padding-left:\s*var\(--note-list-marker-gutter\);/)
  assert.match(noteStyles, /ul\[data-type='taskList'\] > li > label \{ position:\s*absolute; left:\s*-23px;/)
  assert.match(noteStyles, /\.note-block-list-fold-toggle \{ position:\s*absolute; left:\s*calc\(-1 \* var\(--note-block-gutter-width\)\);/)
  assert.match(editorSource, /blockAction\.anchor\.left - 62/)
  const hover = editorSource.slice(editorSource.indexOf('const trackBlock ='), editorSource.indexOf('const clearBlock ='))
  assert.match(hover, /setBlockAction\(\{ blockId/)
  assert.doesNotMatch(hover, /setTimeout|requestAnimationFrame|event\.clientX > anchor\.left/)
  assert.match(noteStyles, /\.note-block-action-trigger \{[^}]*background:\s*transparent;[^}]*opacity:\s*\.56;/)
})

test('block focus is a renderer-only view with a navigable ancestor breadcrumb', () => {
  assert.match(editorSource, /const \[focusedBlock, setFocusedBlock\] = useState<FocusedBlock \| null>\(null\)/)
  assert.match(editorSource, /className="note-block-focus-breadcrumb"/)
  assert.match(editorSource, /localize\('聚焦此块', 'Focus block'\)/)
  assert.match(noteStyles, /\.note-block-prosemirror\.note-block-focus-active \[data-id\][^{]+\{ display:\s*none !important;/)
})

test('revision conflicts offer explicit latest-version and keep-current resolutions', () => {
  assert.match(editorSource, /localize\('版本冲突', 'Version conflict'\)/)
  assert.match(editorSource, /localize\('加载最新版本', 'Load latest'\)/)
  assert.match(editorSource, /localize\('保留当前内容', 'Keep current'\)/)
  assert.match(editorSource, /loadNoteDocument\(noteId\)[\s\S]*?revisionRef\.current = latest\.revision[\s\S]*?saveDocument\(saveInput\)/)
})

test('a revision-only race rebases once without overwriting divergent content', () => {
  assert.match(editorSource, /sameNoteDocument\(latest\.document, lastCommittedDocumentRef\.current\)/)
  assert.match(editorSource, /sameNoteDocument\(latest\.document, input\.document\)/)
  assert.match(editorSource, /workspaceRepository\.saveNoteBlockDocument\(noteId, \{[\s\S]*?expectedRevision: latest\.revision/)
  assert.match(editorSource, /if \(!isNoteVersionConflict\(error\)\) throw error/)
})

test('block properties round-trip through editor attributes and remain optional', () => {
  const json = blockDocumentToEditorJson({
    version: 1,
    documentId: 'note-1',
    blocks: [{ id: 'block-1', type: 'paragraph', metadata: { name: '摘要', aliases: ['概览'], memo: '仅供内部使用' }, content: [{ type: 'text', text: '正文' }] }]
  })
  assert.deepEqual(json.content?.[0]?.attrs, {
    blockName: '摘要', blockAliases: ['概览'], blockMemo: '仅供内部使用', id: 'block-1'
  })
  assert.deepEqual(editorJsonToBlockDocument('note-1', json).blocks[0]?.metadata, {
    name: '摘要', aliases: ['概览'], memo: '仅供内部使用'
  })
  assert.match(editorSource, /localize\('块属性', 'Block properties'\)/)
})

test('block dragging supports valid cross-parent and nested drops while preserving nodes', () => {
  assert.match(editorSource, /targetNode\.canReplace\(targetNode\.childCount, targetNode\.childCount, moving\)/)
  assert.match(editorSource, /note-block-drop-child/)
  assert.match(editorSource, /transaction = transaction\.delete\(block\.pos, block\.pos \+ block\.node\.nodeSize\)/)
  assert.match(editorSource, /transaction = transaction\.insert\(insertPos, fragment\)/)
  assert.doesNotMatch(editorSource, /withoutBlockIds\([^)]*moving/)
  assert.match(noteStyles, /\.note-block-prosemirror \.note-block-drop-child/)
})

test('image width choices remain in the right-click block menu', () => {
  assert.match(editorSource, /nodeAt\(blockAction\.pos\)\?\.type\.name === 'image'[\s\S]*?note-block-image-width-actions/)
  assert.match(editorSource, /IMAGE_WIDTH_OPTIONS\.map[\s\S]*?setImageWidth\(blockAction\.pos, percent\)/)
  assert.match(editorSource, /setImageOriginalWidth\(blockAction\.pos\)[\s\S]*?localize\('原始大小', 'Original size'\)/)
  assert.match(editorSource, /originalWidth = Number\(node\.attrs\.originalWidth\) \|\| imageElement\?\.naturalWidth/)
  assert.match(noteStyles, /note-block-image-width-actions > div \{ display:\s*grid; grid-template-columns:\s*repeat\(2,/)
})
