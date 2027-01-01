import {
  NOTE_BLOCK_DOCUMENT_VERSION,
  type NoteBlock,
  type NoteBlockDocument,
  type NoteBlockIndexEntry,
  type NoteBlockType,
  type NoteEntityReference,
  type NoteInlineContent
} from '../types/noteBlock'

// Keep this exhaustive so adding an editor block cannot silently create a
// document that the main-process persistence boundary later rejects.
const BLOCK_TYPE_FLAGS: Record<NoteBlockType, true> = {
  paragraph: true,
  heading: true,
  bullet_list: true,
  ordered_list: true,
  task_list: true,
  list_item: true,
  bullet_list_item: true,
  ordered_list_item: true,
  task_list_item: true,
  blockquote: true,
  code_block: true,
  image: true,
  divider: true,
  table: true,
  table_row: true,
  table_cell: true,
  table_header: true,
  details: true,
  details_summary: true,
  details_content: true,
  math_block: true,
  block_embed: true
}
const BLOCK_TYPES = new Set<NoteBlockType>(Object.keys(BLOCK_TYPE_FLAGS) as NoteBlockType[])
const TARGET_TYPES = new Set(['note', 'note_block', 'card'])
const MAX_BLOCKS = 100_000
const MAX_DEPTH = 128

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireIdentifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new TypeError(`Invalid ${label}`)
  return value
}

function parseBlockMetadata(value: unknown): import('../types/noteBlock').NoteBlockMetadata | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new TypeError('Invalid note block metadata')
  const name = value.name === undefined ? '' : typeof value.name === 'string' ? value.name.trim() : null
  const memo = value.memo === undefined ? '' : typeof value.memo === 'string' ? value.memo.trim() : null
  if (name === null || name.length > 120 || memo === null || memo.length > 1000) throw new TypeError('Invalid note block metadata')
  if (value.aliases !== undefined && (!Array.isArray(value.aliases) || value.aliases.length > 20
    || value.aliases.some((alias) => typeof alias !== 'string' || !alias.trim() || alias.trim().length > 120))) {
    throw new TypeError('Invalid note block aliases')
  }
  const aliases = value.aliases === undefined ? [] : [...new Set(value.aliases.map((alias) => alias.trim()))]
  const metadata = { ...(name ? { name } : {}), ...(aliases.length ? { aliases } : {}), ...(memo ? { memo } : {}) }
  return Object.keys(metadata).length ? metadata : undefined
}

function parseBlock(value: unknown, ids: Set<string>, count: { value: number }, depth: number): NoteBlock {
  if (!isRecord(value) || depth > MAX_DEPTH) throw new TypeError('Invalid note block')
  const id = requireIdentifier(value.id, 'block id')
  if (ids.has(id)) throw new TypeError('Duplicate note block id')
  ids.add(id)
  count.value += 1
  if (count.value > MAX_BLOCKS) throw new TypeError('Note block limit exceeded')
  if (typeof value.type !== 'string' || !BLOCK_TYPES.has(value.type as NoteBlockType)) throw new TypeError('Invalid note block type')
  const content = value.content === undefined ? undefined : (() => {
    if (!Array.isArray(value.content)) throw new TypeError('Invalid note block content')
    return value.content.map((inline) => {
      if (!isRecord(inline)) throw new TypeError('Invalid inline content')
      if (inline.type === 'text') {
        if (typeof inline.text !== 'string') throw new TypeError('Invalid inline text')
        const marks = inline.marks === undefined ? undefined : (() => {
          if (!Array.isArray(inline.marks)) throw new TypeError('Invalid inline marks')
          return inline.marks.map((mark) => {
            if (!isRecord(mark) || typeof mark.type !== 'string' || !mark.type) throw new TypeError('Invalid inline mark')
            if (mark.attrs !== undefined && !isRecord(mark.attrs)) throw new TypeError('Invalid inline mark attributes')
            return { type: mark.type, ...(mark.attrs ? { attrs: mark.attrs } : {}) }
          })
        })()
        return { type: 'text', text: inline.text, ...(marks?.length ? { marks } : {}) } satisfies NoteInlineContent
      }
      if (inline.type === 'entity_reference') {
        const targetId = requireIdentifier(inline.targetId, 'reference target')
        if (typeof inline.targetType !== 'string' || !TARGET_TYPES.has(inline.targetType)) throw new TypeError('Invalid reference target type')
        if (inline.label !== undefined && typeof inline.label !== 'string') throw new TypeError('Invalid reference label')
        return {
          type: 'entity_reference',
          targetType: inline.targetType as 'note' | 'note_block' | 'card',
          targetId,
          ...(inline.label ? { label: inline.label } : {})
        } satisfies NoteInlineContent
      }
      if (inline.type === 'line_break') return { type: 'line_break' } as const
      if (inline.type === 'math_inline') {
        if (typeof inline.latex !== 'string') throw new TypeError('Invalid inline math')
        return { type: 'math_inline', latex: inline.latex } satisfies NoteInlineContent
      }
      if (inline.type === 'image') {
        const id = requireIdentifier(inline.id, 'inline image id')
        if (ids.has(id)) throw new TypeError('Duplicate note block id')
        ids.add(id)
        count.value += 1
        if (count.value > MAX_BLOCKS) throw new TypeError('Note block limit exceeded')
        if (!isRecord(inline.props) || typeof inline.props.src !== 'string' || !inline.props.src) {
          throw new TypeError('Invalid inline image')
        }
        const metadata = parseBlockMetadata(inline.metadata)
        return { type: 'image', id, props: inline.props, ...(metadata ? { metadata } : {}) } satisfies NoteInlineContent
      }
      throw new TypeError('Invalid inline content type')
    })
  })()
  const children = value.children === undefined ? undefined : (() => {
    if (!Array.isArray(value.children)) throw new TypeError('Invalid note block children')
    return value.children.map((child) => parseBlock(child, ids, count, depth + 1))
  })()
  const metadata = parseBlockMetadata(value.metadata)
  return {
    id,
    type: value.type as NoteBlockType,
    ...(isRecord(value.props) ? { props: value.props } : {}),
    ...(metadata && Object.keys(metadata).length ? { metadata } : {}),
    ...(content ? { content } : {}),
    ...(children ? { children } : {})
  }
}

export function parseNoteBlockDocument(value: unknown): NoteBlockDocument {
  if (!isRecord(value) || value.version !== NOTE_BLOCK_DOCUMENT_VERSION || !Array.isArray(value.blocks)) {
    throw new TypeError('Invalid note block document')
  }
  const documentId = requireIdentifier(value.documentId, 'document id')
  const ids = new Set<string>()
  const count = { value: 0 }
  return {
    version: NOTE_BLOCK_DOCUMENT_VERSION,
    documentId,
    blocks: value.blocks.map((block) => parseBlock(block, ids, count, 0))
  }
}

function blockText(block: NoteBlock): string {
  const inlineText = (block.content || []).flatMap((inline) => {
    if (inline.type === 'text') return [inline.text]
    if (inline.type === 'entity_reference') return [inline.label || '']
    if (inline.type === 'math_inline') return [inline.latex]
    if (inline.type === 'image') return [typeof inline.props.alt === 'string' ? inline.props.alt : '']
    return ['\n']
  }).join('')
  const blockMath = block.type === 'math_block' && typeof block.props?.latex === 'string' ? block.props.latex : ''
  return [inlineText, blockMath].filter(Boolean).join('\n')
}

export function indexNoteBlockDocument(noteId: string, document: NoteBlockDocument): {
  blocks: NoteBlockIndexEntry[]
  references: NoteEntityReference[]
} {
  const blocks: NoteBlockIndexEntry[] = []
  const references: NoteEntityReference[] = []
  const visit = (values: NoteBlock[], parentBlockId: string | null): void => {
    values.forEach((block, sort) => {
      blocks.push({
        blockId: block.id,
        noteId,
        parentBlockId,
        blockType: block.type,
        sort,
        textPreview: blockText(block).trim().slice(0, 500),
        name: block.metadata?.name || '',
        aliases: block.metadata?.aliases || [],
        memo: block.metadata?.memo || ''
      })
      for (const [inlineSort, inline] of (block.content || []).entries()) {
        if (inline.type === 'entity_reference') references.push({
          sourceType: 'note_block',
          sourceId: block.id,
          sourceNoteId: noteId,
          sourceBlockId: block.id,
          targetType: inline.targetType,
          targetId: inline.targetId,
          kind: block.type === 'block_embed' ? 'embed' : 'inline'
        })
        else if (inline.type === 'image') blocks.push({
          blockId: inline.id, noteId, parentBlockId: block.id, blockType: 'image', sort: inlineSort,
          textPreview: typeof inline.props.alt === 'string' ? inline.props.alt : '',
          name: inline.metadata?.name || '', aliases: inline.metadata?.aliases || [], memo: inline.metadata?.memo || ''
        })
      }
      if (block.type === 'block_embed' && typeof block.props?.targetId === 'string'
        && typeof block.props.targetType === 'string' && TARGET_TYPES.has(block.props.targetType)) {
        references.push({
          sourceType: 'note_block',
          sourceId: block.id,
          sourceNoteId: noteId,
          sourceBlockId: block.id,
          targetType: block.props.targetType as NoteEntityReference['targetType'],
          targetId: block.props.targetId,
          kind: 'embed'
        })
      }
      if (block.type === 'task_list_item' && typeof block.props?.boundTaskId === 'string' && block.props.boundTaskId) {
        references.push({
          sourceType: 'note_block', sourceId: block.id, sourceNoteId: noteId, sourceBlockId: block.id,
          targetType: 'card', targetId: block.props.boundTaskId, kind: 'task_binding'
        })
      }
      if (block.children?.length) visit(block.children, block.id)
    })
  }
  visit(document.blocks, null)
  return { blocks, references }
}

/** Flatten the authoritative tree into independently syncable block records.
 * Child identity/order lives in the child rows, so each payload owns only the
 * block's attributes and inline content. */
export function flattenNoteBlockDocument(document: NoteBlockDocument): Array<{
  block: NoteBlock
  parentBlockId: string | null
  sort: number
}> {
  const rows: Array<{ block: NoteBlock; parentBlockId: string | null; sort: number }> = []
  const visit = (blocks: NoteBlock[], parentBlockId: string | null): void => {
    blocks.forEach((block, sort) => {
      const { children: _children, ...ownBlock } = block
      rows.push({ block: ownBlock, parentBlockId, sort })
      if (block.children?.length) visit(block.children, block.id)
    })
  }
  visit(document.blocks, null)
  return rows
}

export interface SyncedNoteBlockRow {
  blockId: string
  parentBlockId: string | null
  sort: number
  block: NoteBlock
}

/** Rebuild a valid tree from independently delivered block rows. Orphans and
 * cycles are retained as roots so synchronization can never make content
 * unreachable merely because its parent was deleted or arrived later. */
export function buildNoteBlockDocumentFromRows(noteId: string, rows: SyncedNoteBlockRow[]): NoteBlockDocument {
  const values = new Map<string, { block: NoteBlock; parentId: string | null; sort: number }>()
  for (const row of rows) values.set(row.blockId, {
    block: { ...row.block, id: row.blockId, children: undefined },
    parentId: row.parentBlockId,
    sort: Number(row.sort) || 0
  })
  const children = new Map<string | null, string[]>()
  for (const [id, value] of values) {
    const parentId = value.parentId && values.has(value.parentId) && value.parentId !== id ? value.parentId : null
    children.set(parentId, [...(children.get(parentId) || []), id])
  }
  for (const ids of children.values()) ids.sort((left, right) => {
    const a = values.get(left), b = values.get(right)
    return (a?.sort || 0) - (b?.sort || 0) || left.localeCompare(right)
  })
  const emitted = new Set<string>()
  const visiting = new Set<string>()
  const build = (id: string): NoteBlock | null => {
    const value = values.get(id)
    if (!value || visiting.has(id) || emitted.has(id)) return null
    visiting.add(id)
    const nested = (children.get(id) || []).flatMap((childId) => {
      const child = build(childId)
      return child ? [child] : []
    })
    visiting.delete(id)
    emitted.add(id)
    return { ...value.block, ...(nested.length ? { children: nested } : {}) }
  }
  const blocks = (children.get(null) || []).flatMap((id) => {
    const block = build(id)
    return block ? [block] : []
  })
  for (const id of values.keys()) if (!emitted.has(id)) {
    const block = build(id)
    if (block) blocks.push(block)
  }
  return parseNoteBlockDocument({ version: NOTE_BLOCK_DOCUMENT_VERSION, documentId: noteId, blocks })
}

function escapeMarkdownText(value: string): string {
  return value.replace(/([\\`*_[\]<>])/g, '\\$1')
}

function referenceUrl(kind: 'ref' | 'embed', targetType: string, targetId: string): string {
  return `yishankanban-${kind}://${targetType}/${encodeURIComponent(targetId)}`
}

function inlineProjection(content: NoteInlineContent[] = []): { markdown: string; plainText: string } {
  let markdown = ''
  let plainText = ''
  for (const inline of content) {
    if (inline.type === 'line_break') {
      markdown += '  \n'
      plainText += '\n'
      continue
    }
    if (inline.type === 'math_inline') {
      markdown += `$${inline.latex.replaceAll('$', '\\$')}$`
      plainText += inline.latex
      continue
    }
    if (inline.type === 'entity_reference') {
      const label = inline.label || inline.targetId
      markdown += `[${escapeMarkdownText(label)}](${referenceUrl('ref', inline.targetType, inline.targetId)})`
      plainText += label
      continue
    }
    if (inline.type === 'image') {
      const src = typeof inline.props.src === 'string' ? inline.props.src : ''
      const alt = typeof inline.props.alt === 'string' ? inline.props.alt : ''
      markdown += `![${escapeMarkdownText(alt)}](${src})`
      plainText += alt
      continue
    }
    let value = escapeMarkdownText(inline.text)
    for (const mark of inline.marks || []) {
      if (mark.type === 'bold') value = `**${value}**`
      else if (mark.type === 'italic') value = `*${value}*`
      else if (mark.type === 'strike') value = `~~${value}~~`
      else if (mark.type === 'code') value = `\`${value.replaceAll('`', '\\`')}\``
      else if (mark.type === 'link' && typeof mark.attrs?.href === 'string') value = `[${value}](${mark.attrs.href})`
      else if (mark.type === 'subscript') value = `<sub>${value}</sub>`
      else if (mark.type === 'superscript') value = `<sup>${value}</sup>`
      else if (mark.type === 'highlight') value = `==${value}==`
    }
    markdown += value
    plainText += inline.text
  }
  return { markdown, plainText }
}

/** Build compatibility/search projections after independently synced blocks are
 * merged. The block document remains authoritative; these strings are derived. */
export function projectNoteBlockDocument(document: NoteBlockDocument): {
  markdownProjection: string
  plainTextProjection: string
} {
  const renderBlocks = (blocks: NoteBlock[], depth = 0): { markdown: string[]; plain: string[] } => {
    const markdown: string[] = []
    const plain: string[] = []
    for (const block of blocks) {
      const inline = inlineProjection(block.content)
      const nested = renderBlocks(block.children || [], depth + 1)
      const level = Math.min(6, Math.max(1, Number(block.props?.level) || 1))
      const language = typeof block.props?.language === 'string' ? block.props.language : ''
      const checked = block.props?.checked === true
      const src = typeof block.props?.src === 'string' ? block.props.src : ''
      const alt = typeof block.props?.alt === 'string' ? block.props.alt : ''
      const latex = typeof block.props?.latex === 'string' ? block.props.latex : inline.plainText
      const targetType = typeof block.props?.targetType === 'string' ? block.props.targetType : 'note_block'
      const targetId = typeof block.props?.targetId === 'string' ? block.props.targetId : ''
      const label = typeof block.props?.label === 'string' ? block.props.label : targetId
      let line = inline.markdown
      if (block.type === 'heading') line = `${'#'.repeat(level)} ${line}`
      else if (block.type === 'blockquote') line = inline.markdown.split('\n').map((part) => `> ${part}`).join('\n')
      else if (block.type === 'code_block') line = `\`\`\`${language}\n${inline.plainText}\n\`\`\``
      else if (block.type === 'divider') line = '---'
      else if (block.type === 'image') line = `![${escapeMarkdownText(alt)}](${src})`
      else if (block.type === 'math_block') line = `$$\n${latex}\n$$`
      else if (block.type === 'block_embed' && targetId) line = `[${escapeMarkdownText(label)}](${referenceUrl('embed', targetType, targetId)})`
      else if (block.type === 'task_list_item') line = `- [${checked ? 'x' : ' '}] ${line}`
      else if (block.type === 'bullet_list_item' || block.type === 'list_item') line = `- ${line}`
      else if (block.type === 'ordered_list_item') line = `1. ${line}`
      if (!['bullet_list', 'ordered_list', 'task_list', 'table', 'table_row', 'details', 'details_content'].includes(block.type)) {
        markdown.push(line)
        if (inline.plainText || block.type === 'math_block') plain.push(block.type === 'math_block' ? latex : inline.plainText)
      }
      if (nested.markdown.length) {
        const indent = block.type.endsWith('_list_item') || block.type === 'list_item' ? '  ' : ''
        markdown.push(...nested.markdown.map((part) => indent + part))
        plain.push(...nested.plain)
      }
    }
    return { markdown, plain }
  }
  const rendered = renderBlocks(document.blocks)
  return {
    markdownProjection: rendered.markdown.join('\n\n').replace(/\n{3,}/g, '\n\n').trimEnd(),
    plainTextProjection: rendered.plain.join('\n').trimEnd()
  }
}
