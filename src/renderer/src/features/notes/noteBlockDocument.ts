import type { NoteBlock, NoteBlockDocument, NoteBlockType, NoteInlineContent } from '../../../../shared/types'

export interface EditorJsonNode {
  type?: string
  attrs?: Record<string, unknown>
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>
  text?: string
  content?: EditorJsonNode[]
}

const EDITOR_TO_BLOCK: Record<string, NoteBlockType> = {
  paragraph: 'paragraph',
  heading: 'heading',
  bulletList: 'bullet_list',
  orderedList: 'ordered_list',
  listItem: 'list_item',
  taskList: 'task_list',
  taskItem: 'task_list_item',
  blockquote: 'blockquote',
  codeBlock: 'code_block',
  image: 'image',
  horizontalRule: 'divider',
  table: 'table',
  tableRow: 'table_row',
  tableCell: 'table_cell',
  tableHeader: 'table_header',
  details: 'details',
  detailsSummary: 'details_summary',
  detailsContent: 'details_content',
  blockMath: 'math_block'
}
const BLOCK_TO_EDITOR: Partial<Record<NoteBlockType, string>> = {
  paragraph: 'paragraph',
  heading: 'heading',
  bullet_list: 'bulletList',
  ordered_list: 'orderedList',
  task_list: 'taskList',
  list_item: 'listItem',
  bullet_list_item: 'listItem',
  ordered_list_item: 'listItem',
  task_list_item: 'taskItem',
  blockquote: 'blockquote',
  code_block: 'codeBlock',
  image: 'image',
  divider: 'horizontalRule',
  table: 'table',
  table_row: 'tableRow',
  table_cell: 'tableCell',
  table_header: 'tableHeader',
  details: 'details',
  details_summary: 'detailsSummary',
  details_content: 'detailsContent',
  math_block: 'blockMath'
}

function editorInline(node: EditorJsonNode): NoteInlineContent | null {
  if (node.type === 'text' && typeof node.text === 'string') return {
    type: 'text',
    text: node.text,
    ...(node.marks?.length ? { marks: node.marks } : {})
  }
  if (node.type === 'hardBreak') return { type: 'line_break' }
  if (node.type === 'inlineMath' && typeof node.attrs?.latex === 'string') return { type: 'math_inline', latex: node.attrs.latex }
  if (node.type === 'entityReference' && typeof node.attrs?.targetId === 'string') return {
    type: 'entity_reference',
    targetType: node.attrs.targetType === 'note' || node.attrs.targetType === 'card' ? node.attrs.targetType : 'note_block',
    targetId: node.attrs.targetId,
    ...(typeof node.attrs.label === 'string' && node.attrs.label ? { label: node.attrs.label } : {})
  }
  return null
}

function editorBlock(node: EditorJsonNode): NoteBlock | null {
  if (node.type === 'entityReferenceEmbed' && typeof node.attrs?.targetId === 'string') return {
    id: typeof node.attrs.id === 'string' && node.attrs.id ? node.attrs.id : crypto.randomUUID(),
    type: 'block_embed',
    props: {
      targetType: node.attrs.targetType === 'note' || node.attrs.targetType === 'card' ? node.attrs.targetType : 'note_block',
      targetId: node.attrs.targetId,
      ...(typeof node.attrs.label === 'string' && node.attrs.label ? { label: node.attrs.label } : {})
    }
  }
  const type = typeof node.type === 'string' ? EDITOR_TO_BLOCK[node.type] : undefined
  if (!type) return null
  const inline: NoteInlineContent[] = []
  const children: NoteBlock[] = []
  for (const child of node.content || []) {
    const inlineValue = editorInline(child)
    if (inlineValue) inline.push(inlineValue)
    else {
      const blockValue = editorBlock(child)
      if (blockValue) children.push(blockValue)
    }
  }
  const id = typeof node.attrs?.id === 'string' && node.attrs.id ? node.attrs.id : crypto.randomUUID()
  const props = Object.fromEntries(Object.entries(node.attrs || {}).filter(([key, value]) => key !== 'id' && value !== null && value !== undefined))
  return {
    id,
    type,
    ...(Object.keys(props).length ? { props } : {}),
    ...(inline.length ? { content: inline } : {}),
    ...(children.length ? { children } : {})
  }
}

export function editorJsonToBlockDocument(noteId: string, json: EditorJsonNode): NoteBlockDocument {
  return {
    version: 1,
    documentId: noteId,
    blocks: (json.content || []).flatMap((node) => {
      const block = editorBlock(node)
      return block ? [block] : []
    })
  }
}

function inlineToEditor(inline: NoteInlineContent): EditorJsonNode {
  if (inline.type === 'line_break') return { type: 'hardBreak' }
  if (inline.type === 'math_inline') return { type: 'inlineMath', attrs: { latex: inline.latex } }
  if (inline.type === 'entity_reference') return {
    type: 'entityReference',
    attrs: { targetType: inline.targetType, targetId: inline.targetId, label: inline.label || inline.targetId }
  }
  return {
    type: 'text',
    text: inline.text,
    ...(inline.marks?.length ? { marks: inline.marks } : {})
  }
}

function blockToEditor(block: NoteBlock): EditorJsonNode | null {
  if (block.type === 'block_embed' && typeof block.props?.targetId === 'string') return {
    type: 'entityReferenceEmbed',
    attrs: { id: block.id, targetType: block.props.targetType || 'note_block', targetId: block.props.targetId, label: block.props.label || '' }
  }
  const type = BLOCK_TO_EDITOR[block.type]
  if (!type) return null
  const attrs = { ...(block.props || {}), id: block.id }
  const content = [
    ...(block.content || []).map(inlineToEditor),
    ...(block.children || []).flatMap((child) => {
      const value = blockToEditor(child)
      return value ? [value] : []
    })
  ]
  return {
    type,
    attrs,
    ...(content.length ? { content } : {})
  }
}

export function blockDocumentToEditorJson(document: NoteBlockDocument): EditorJsonNode {
  return {
    type: 'doc',
    content: document.blocks.flatMap((block) => {
      const value = blockToEditor(block)
      return value ? [value] : []
    })
  }
}
