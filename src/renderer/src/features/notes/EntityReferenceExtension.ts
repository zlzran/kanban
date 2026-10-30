import { mergeAttributes, Node } from '@tiptap/core'

export const EntityReferenceExtension = Node.create({
  name: 'entityReference',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      targetType: { default: 'note_block', parseHTML: (element) => element.getAttribute('data-target-type') || 'note_block' },
      targetId: { default: '', parseHTML: (element) => element.getAttribute('data-target-id') || '' },
      noteId: { default: null, parseHTML: (element) => element.getAttribute('data-note-id') },
      label: { default: '', parseHTML: (element) => element.getAttribute('data-label') || element.textContent || '' }
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-yishankanban-reference]' }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, {
      'data-yishankanban-reference': '',
      'data-target-type': node.attrs.targetType,
      'data-target-id': node.attrs.targetId,
      'data-note-id': node.attrs.noteId || '',
      'data-label': node.attrs.label || '',
      class: 'note-entity-reference',
      contenteditable: 'false'
    }), node.attrs.label || node.attrs.targetId]
  },
  renderText({ node }) {
    return node.attrs.label || node.attrs.targetId
  },
  markdownName: 'entityReference',
  renderMarkdown(node) {
    const label = String(node.attrs?.label || node.attrs?.targetId || '引用').replaceAll(']', '\\]')
    const targetType = String(node.attrs?.targetType || 'note_block')
    const targetId = encodeURIComponent(String(node.attrs?.targetId || ''))
    return `[${label}](yishankanban-ref://${targetType}/${targetId})`
  }
} as Parameters<typeof Node.create>[0] & {
  markdownName: string
  renderMarkdown: (node: { attrs?: Record<string, unknown> }) => string
})
