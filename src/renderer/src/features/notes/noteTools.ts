import type { NoteBlock, NoteBlockDocument } from '../../../../shared/types'
import { projectNoteBlockDocument } from '../../../../shared/utils/noteBlocks'
import {
  captureWorkspaceGuard,
  hasPendingNoteDraft,
  workspaceRepository as repo
} from '../../platform/electronWorkspaceRepository'
import { notifyReferenceRelationsChanged } from './referenceNavigation'
import { editorJsonToBlockDocument, restoreMarkdownReferences, type EditorJsonNode } from './noteBlockDocument'

export type Property = {
  name: string
  type: 'text' | 'date' | 'number' | 'select' | 'multi' | 'checkbox' | 'note'
  options: string[]
  value: string[]
}
export type Fields = { tags: string[]; aliases: string[]; properties: Property[] }
export const emptyFields: Fields = { tags: [], aliases: [], properties: [] }
export function readFields(value: unknown): Fields {
  const strings = (v: unknown) => Array.isArray(v) && v.every(item => typeof item === 'string')
  const fields = value as Fields
  if (
    !fields ||
    !strings(fields.tags) ||
    !strings(fields.aliases) ||
    !Array.isArray(fields.properties) ||
    !fields.properties.every(p => typeof p?.name === 'string' && strings(p.value) && strings(p.options) &&
      ['text','number','date','checkbox','select','multi','note'].includes(p.type))
  )
    return emptyFields
  return fields
}

type EditorTools = {
  fields: () => unknown
  update: (fields: Fields) => void
  parse: (text: string) => EditorJsonNode
}
const editors = new Map<string, EditorTools>()
export function registerTools(id: string, tools: EditorTools): () => void {
  editors.set(id, tools)
  return () => {
    if (editors.get(id) === tools) editors.delete(id)
  }
}
export function editorTools(id: string): EditorTools {
  const tools = editors.get(id)
  if (!tools) throw new Error('Unavailable')
  return tools
}

export { withFields } from './noteDocumentFields'

export async function linkMention(id: string, blockId: string, term: string, targetId: string): Promise<void> {
  const active = captureWorkspaceGuard()
  const note = await repo.loadNoteDocument(id)
  const visit = (blocks: NoteBlock[]): boolean =>
    blocks.some((block) => {
      if (block.id !== blockId) return visit(block.children || [])
      const parts = block.content || []
      for (const [index, part] of parts.entries()) {
        if (part.type !== 'text' || part.marks?.length) continue
        const offset = part.text.indexOf(term)
        if (offset < 0) continue
        const before = part.text.slice(0, offset),
          after = part.text.slice(offset + term.length)
        parts.splice(
          index,
          1,
          ...(before ? [{ ...part, text: before }] : []),
          { type: 'entity_reference', targetType: 'note', targetId, label: term },
          ...(after ? [{ ...part, text: after }] : [])
        )
        return true
      }
      return false
    })
  if (!active() || hasPendingNoteDraft(id) || editors.has(id) || !visit(note.document.blocks))
    throw new Error('Unavailable')
  await repo.saveNoteBlockDocument(id, {
    document: note.document,
    expectedRevision: note.revision,
    ...projectNoteBlockDocument(note.document)
  })
  notifyReferenceRelationsChanged()
}

export async function importMarkdown(
  files: File[],
  activeId: string,
  boardId: string,
  parentId: string | null
): Promise<string[]> {
  const active = captureWorkspaceGuard()
  const parser = editorTools(activeId)
  const paths = new Map(files.map((f) => [f.webkitRelativePath || f.name, f]))
  const sources = files.filter((f) => /\.(md|markdown)$/i.test(f.name))
  if (!sources.length || sources.length > 500) throw new Error('Invalid files')
  const drafts: Array<{ entry: { id: string; title: string; text: string }; document: NoteBlockDocument }> = []
  for (const file of sources) {
    const id = crypto.randomUUID()
    const original = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    const json = parser.parse(original)
    restoreMarkdownReferences(json)
    const visit = async (node: EditorJsonNode): Promise<void> => {
      if (node.attrs) {
        delete node.attrs.id
        delete node.attrs.taskId
        delete node.attrs.boundTaskId
      }
      if (node.type === 'image' && typeof node.attrs?.src === 'string') {
        const path = new URL(
          node.attrs.src,
          new URL(file.webkitRelativePath || file.name, 'https://local.invalid/')
        )
        if (path.origin === 'https://local.invalid') {
          const relative = decodeURIComponent(path.pathname.slice(1))
          const asset =
            paths.get(relative) || (!file.webkitRelativePath ? paths.get(relative.split('/').pop()!) : undefined)
          if (!asset) throw new Error('Missing image')
          const data = new Uint8Array(await asset.arrayBuffer())
          if (!active()) throw new Error('Unavailable')
          node.attrs.src = await repo.saveNoteImage(data, asset.type)
        }
      }
      for (const child of node.content || []) await visit(child)
    }
    await visit(json)
    const document = editorJsonToBlockDocument(id, json)
    if (!document.blocks.length) document.blocks.push({ type: 'paragraph', id: crypto.randomUUID() })
    drafts.push({ entry: { id, title: file.name.replace(/\.(md|markdown)$/i, ''), text: original }, document })
  }
  if (!active()) throw new Error('Unavailable')
  // Keep the original text if the structured conversion is interrupted.
  await repo.createNotes({ boardId, parentId, beforeId: null, entries: drafts.map((d) => d.entry) })
  for (const { entry, document } of drafts) {
    if (!active()) throw new Error('Unavailable')
    const initial = await repo.loadNoteDocument(entry.id)
    if (!active() || initial.plainTextProjection.trim() !== entry.text.trim()) throw new Error('Changed')
    await repo.saveNoteBlockDocument(entry.id, {
      document,
      expectedRevision: initial.revision,
      ...projectNoteBlockDocument(document)
    })
  }
  return drafts.map((d) => d.entry.id)
}
