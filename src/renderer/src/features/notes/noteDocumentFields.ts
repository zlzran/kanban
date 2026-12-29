import type { NoteBlockDocument } from '../../../../shared/types'

// noteFields travels with the first root's existing JSON props. Move it when the root changes.
export function withFields(doc: NoteBlockDocument, fields: unknown): NoteBlockDocument {
  const root = doc.blocks[0]
  if (fields && root) root.props = { ...root.props, noteFields: fields }
  return doc
}
