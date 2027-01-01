export const NOTE_BLOCK_DOCUMENT_VERSION = 1 as const

export type NoteBlockType =
  | 'paragraph'
  | 'heading'
  | 'bullet_list'
  | 'ordered_list'
  | 'task_list'
  | 'list_item'
  | 'bullet_list_item'
  | 'ordered_list_item'
  | 'task_list_item'
  | 'blockquote'
  | 'code_block'
  | 'image'
  | 'divider'
  | 'table'
  | 'table_row'
  | 'table_cell'
  | 'table_header'
  | 'details'
  | 'details_summary'
  | 'details_content'
  | 'math_block'
  | 'block_embed'

export interface NoteTextInline {
  type: 'text'
  text: string
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>
}

export interface NoteEntityReferenceInline {
  type: 'entity_reference'
  targetType: 'note' | 'note_block' | 'card'
  targetId: string
  label?: string
}

export interface NoteLineBreakInline {
  type: 'line_break'
}

export interface NoteMathInline {
  type: 'math_inline'
  latex: string
}

export interface NoteBlockMetadata {
  name?: string
  aliases?: string[]
  memo?: string
}

export interface NoteImageInline {
  type: 'image'
  /** Stable identity for selection, links and sync-safe round trips. */
  id: string
  props: Record<string, unknown>
  metadata?: NoteBlockMetadata
}

export type NoteInlineContent = NoteTextInline | NoteEntityReferenceInline | NoteLineBreakInline | NoteMathInline | NoteImageInline

export interface NoteBlock {
  /** Stable across edits, moves, splits/merges and editor restarts. */
  id: string
  type: NoteBlockType
  props?: Record<string, unknown>
  metadata?: NoteBlockMetadata
  content?: NoteInlineContent[]
  children?: NoteBlock[]
}

export interface NoteBlockDocument {
  version: typeof NOTE_BLOCK_DOCUMENT_VERSION
  documentId: string
  blocks: NoteBlock[]
}

export interface StoredNoteDocument {
  noteId: string
  format: 'blocks_v1'
  schemaVersion: typeof NOTE_BLOCK_DOCUMENT_VERSION
  document: NoteBlockDocument
  markdownProjection: string
  plainTextProjection: string
  revision: number
  updatedAt: string
  affectedSourceTaskIds?: string[]
  /** Transaction results only, absent for ordinary edits. */
  updatedBoundTasks?: import('./card').BoardCard[]
  deletedBoundTasks?: import('./card').BoardCard[]
}

export interface SavedNoteDocument extends StoredNoteDocument {
  note: import('./note').NoteSnapshot
}

export type NoteVersionKind = 'automatic' | 'manual' | 'protection'

export interface NoteVersion {
  id: string
  noteId: string
  format: 'blocks_v1'
  schemaVersion: number
  document: NoteBlockDocument
  markdown: string
  plainText: string
  sourceRevision: number
  kind: NoteVersionKind
  name: string | null
  pinned: boolean
  assetNames: string[]
  missingAssetNames: string[]
  createdAt: string
}

export interface NoteHistoryRequest {
  noteId: string
  action: 'list' | 'capture' | 'pin' | 'delete'
  id?: string
  name?: string
  pinned?: boolean
  limit?: number
  cursor?: { id: string; createdAt: string } | null
}

export interface NoteVersionPage {
  items: NoteVersion[]
  nextCursor: { createdAt: string; id: string } | null
}

export interface SaveNoteBlockDocumentInput {
  document: NoteBlockDocument
  markdownProjection: string
  plainTextProjection: string
  expectedRevision?: number
  /** New generated tasks committed atomically with the document that binds them. */
  createdBoundTasks?: import('./card').BoardCard[]
  /** Mac command only. Absent means detach only. Never serialized into the document. */
  removedBoundTasks?: Array<{ blockId: string; taskId: string; expectedVersion?: number }>
}

export interface NoteBlockIndexEntry {
  blockId: string
  noteId: string
  parentBlockId: string | null
  blockType: NoteBlockType
  sort: number
  textPreview: string
  name: string
  aliases: string[]
  memo: string
}

export interface NoteEntityReference {
  sourceType: 'note_block' | 'card'
  sourceId: string
  sourceNoteId: string
  sourceBlockId: string
  targetType: 'note' | 'note_block' | 'card'
  targetId: string
  kind: 'inline' | 'embed' | 'task_binding' | 'supporting_note' | 'outcome_note' | 'related'
}

export interface EntityBacklink {
  sourceType: 'note_block' | 'card'
  sourceId: string
  sourceNoteId: string | null
  targetType: 'note' | 'note_block' | 'card'
  targetId: string
  kind: 'inline' | 'embed' | 'task_binding' | 'supporting_note' | 'outcome_note' | 'related'
  sourceTitle: string
  sourcePreview: string
  sourcePath?: string
}

export interface NoteReferenceTarget {
  targetType: 'note' | 'note_block' | 'card'
  targetId: string
  noteId: string | null
  title: string
  preview: string
  path?: string
}

export interface CardReference extends NoteReferenceTarget {
  cardId: string
  kind: 'inline' | 'embed' | 'task_binding' | 'supporting_note' | 'outcome_note' | 'related'
}

export interface ReferenceTargetLocation {
  targetType: 'note' | 'note_block' | 'card'
  targetId: string
  cardId: string
  noteId: string | null
  blockId: string | null
  title: string
  content: string
  path?: string
  projectId: string | null
  boardId: string
  cardKind: 'task' | 'note'
  lifecycle: 'active' | 'archived' | 'deleted'
  navigable: boolean
}
