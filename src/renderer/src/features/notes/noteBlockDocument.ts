import type { NoteBlock, NoteBlockDocument, NoteBlockMetadata, NoteBlockType, NoteInlineContent } from '../../../../shared/types'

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
  if (node.type === 'image' && typeof node.attrs?.src === 'string' && node.attrs.src) return {
    type: 'image',
    id: typeof node.attrs.id === 'string' && node.attrs.id ? node.attrs.id : crypto.randomUUID(),
    props: blockProps(node),
    ...(blockMetadata(node) ? { metadata: blockMetadata(node) } : {})
  }
  return null
}

function blockProps(node: EditorJsonNode): Record<string, unknown> {
  return Object.fromEntries(Object.entries(node.attrs || {}).filter(([key, value]) => key !== 'id'
    && key !== 'blockName' && key !== 'blockAliases' && key !== 'blockMemo' && value !== null && value !== undefined))
}

function blockMetadata(node: EditorJsonNode): NoteBlockMetadata | undefined {
  const name = typeof node.attrs?.blockName === 'string' ? node.attrs.blockName.trim() : ''
  const memo = typeof node.attrs?.blockMemo === 'string' ? node.attrs.blockMemo.trim() : ''
  const aliases = Array.isArray(node.attrs?.blockAliases)
    ? node.attrs.blockAliases.filter((alias): alias is string => typeof alias === 'string' && Boolean(alias.trim())).map((alias) => alias.trim())
    : []
  return name || memo || aliases.length ? { ...(name ? { name } : {}), ...(aliases.length ? { aliases } : {}), ...(memo ? { memo } : {}) } : undefined
}

function metadataAttrs(metadata?: NoteBlockMetadata): Record<string, unknown> {
  return metadata ? { blockName: metadata.name || null, blockAliases: metadata.aliases || [], blockMemo: metadata.memo || null } : {}
}

function editorImageBlock(node: EditorJsonNode): NoteBlock {
  const props = blockProps(node)
  return {
    id: typeof node.attrs?.id === 'string' && node.attrs.id ? node.attrs.id : crypto.randomUUID(),
    type: 'image',
    ...(Object.keys(props).length ? { props } : {}),
    ...(blockMetadata(node) ? { metadata: blockMetadata(node) } : {})
  }
}

function editorBlocks(node: EditorJsonNode): NoteBlock[] {
  if (node.type === 'entityReferenceEmbed' && typeof node.attrs?.targetId === 'string') return [{
    id: typeof node.attrs.id === 'string' && node.attrs.id ? node.attrs.id : crypto.randomUUID(),
    type: 'block_embed',
    props: {
      targetType: node.attrs.targetType === 'note' || node.attrs.targetType === 'card' ? node.attrs.targetType : 'note_block',
      targetId: node.attrs.targetId,
      ...(typeof node.attrs.label === 'string' && node.attrs.label ? { label: node.attrs.label } : {})
    }
  }]
  if (node.type === 'image') return [editorImageBlock(node)]
  const type = typeof node.type === 'string' ? EDITOR_TO_BLOCK[node.type] : undefined
  if (!type) return []
  const inline: NoteInlineContent[] = []
  const children: NoteBlock[] = []
  for (const child of node.content || []) {
    const inlineValue = editorInline(child)
    if (inlineValue) inline.push(inlineValue)
    else {
      children.push(...editorBlocks(child))
    }
  }
  const id = typeof node.attrs?.id === 'string' && node.attrs.id ? node.attrs.id : crypto.randomUUID()
  const props = blockProps(node)
  return [{
    id,
    type,
    ...(Object.keys(props).length ? { props } : {}),
    ...(blockMetadata(node) ? { metadata: blockMetadata(node) } : {}),
    ...(inline.length ? { content: inline } : {}),
    ...(children.length ? { children } : {})
  }]
}

// Run only on parsed Markdown imports, never on an existing editor document.
export function restoreMarkdownReferences(root: EditorJsonNode): void {
  function reference(node: EditorJsonNode, embed: boolean): EditorJsonNode | undefined {
    const href = node.marks?.find(mark => mark.type === 'link')?.attrs?.href
    if (node.type !== 'text' || typeof href !== 'string') return
    const parts = /^yishankanban-(ref|embed):\/\/(note_block|note|card)\/([^/?#\s]+)$/.exec(href)
    if (!parts || (parts[1] === 'embed') !== embed) return
    let targetId: string
    try { targetId = decodeURIComponent(parts[3]) } catch { return }
    if (!targetId.trim() || /[\u0000-\u001f\u007f]/.test(targetId)) return
    return { type: embed ? 'entityReferenceEmbed' : 'entityReference',
      attrs: { targetType: parts[2], targetId, label: node.text || targetId } }
  }
  if (!root.content) return
  root.content = root.content.map(child => {
    if (child.type === 'paragraph' && child.content?.length === 1) {
      const embedded = reference(child.content[0], true)
      if (embedded) return embedded
    }
    const inline = reference(child, false)
    if (inline) return inline
    restoreMarkdownReferences(child)
    return child
  })
}

export function editorJsonToBlockDocument(noteId: string, json: EditorJsonNode): NoteBlockDocument {
  return {
    version: 1,
    documentId: noteId,
    blocks: (json.content || []).flatMap(editorBlocks)
  }
}

function inlineToEditor(inline: NoteInlineContent): EditorJsonNode {
  if (inline.type === 'line_break') return { type: 'hardBreak' }
  if (inline.type === 'math_inline') return { type: 'inlineMath', attrs: { latex: inline.latex } }
  if (inline.type === 'entity_reference') return {
    type: 'entityReference',
    attrs: { targetType: inline.targetType, targetId: inline.targetId, label: inline.label || inline.targetId }
  }
  if (inline.type === 'image') return {
    type: 'image', attrs: { ...inline.props, ...metadataAttrs(inline.metadata), id: inline.id }
  }
  return {
    type: 'text',
    text: inline.text,
    ...(inline.marks?.length ? { marks: inline.marks } : {})
  }
}

function blockToEditor(block: NoteBlock): EditorJsonNode | null {
  if (block.type === 'image') return {
    type: 'paragraph',
    attrs: { id: `image-line:${block.id}` },
    content: [{ type: 'image', attrs: { ...(block.props || {}), ...metadataAttrs(block.metadata), id: block.id } }]
  }
  if (block.type === 'block_embed' && typeof block.props?.targetId === 'string') return {
    type: 'entityReferenceEmbed',
    attrs: { id: block.id, ...metadataAttrs(block.metadata), targetType: block.props.targetType || 'note_block', targetId: block.props.targetId, label: block.props.label || '' }
  }
  const type = BLOCK_TO_EDITOR[block.type]
  if (!type) return null
  const attrs = { ...(block.props || {}), ...metadataAttrs(block.metadata), id: block.id }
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
