import { TextSelection } from '@tiptap/pm/state'
import { Extension, type Attributes, type Editor } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { ListItem } from '@tiptap/extension-list'
import Highlight from '@tiptap/extension-highlight'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import { UniqueID } from '@tiptap/extension-unique-id'
import StarterKit from '@tiptap/starter-kit'
import TaskList from '@tiptap/extension-task-list'

const NOTE_METADATA_NODE_TYPES = ['paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem',
  'blockquote', 'codeBlock', 'image', 'horizontalRule', 'table', 'tableRow', 'tableCell', 'tableHeader', 'details',
  'detailsSummary', 'detailsContent', 'blockMath', 'entityReferenceEmbed']
export const BlockMetadataAttributes = Extension.create({
  name: 'blockMetadataAttributes',
  addGlobalAttributes() {
    return [{
      types: NOTE_METADATA_NODE_TYPES,
      attributes: {
        blockName: { default: null, rendered: false },
        blockAliases: { default: [], rendered: false },
        blockMemo: { default: null, rendered: false }
      }
    }]
  }
})

export const NoteImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ratio: {
        default: 1,
        parseHTML: (element) => Math.min(1, Math.max(.05, Number(element.getAttribute('data-ratio')) || 1)),
        renderHTML: (attributes) => ({
          'data-ratio': String(attributes.ratio || 1),
          style: `width: ${Math.round((Number(attributes.ratio) || 1) * 100)}%`
        })
      },
      originalWidth: {
        default: null,
        parseHTML: (element) => Number(element.getAttribute('data-original-width')) || null,
        renderHTML: (attributes) => Number(attributes.originalWidth) > 0
          ? { 'data-original-width': String(Math.round(Number(attributes.originalWidth))) }
          : {}
      }
    }
  }
})

export const CompositeListItem = ListItem.extend({
  content: '(paragraph|heading) block*'
})


export function noteBaseExtensions(appendParagraph = true, openOnClick = true) {
  return [
    StarterKit.configure({ link: { openOnClick }, codeBlock: false, listItem: false, ...(appendParagraph ? {} : { trailingNode: false }) }),
    CompositeListItem,
    NoteImage.configure({ allowBase64: false, inline: true }),
    TaskList
  ]
}

// clearNodes resets stable IDs and lifts children out of lists and tables.
// Only reset text formatting and convert headings/code to ordinary paragraphs.
export function clearNoteFormatting(editor: Editor): boolean {
  if (!(editor.state.selection instanceof TextSelection)) return false
  return editor.chain().focus().unsetAllMarks().command(({ tr, state }) => {
    const { from, to } = tr.selection
    const paragraph = state.schema.nodes.paragraph
    tr.doc.nodesBetween(from, to, (node, pos, parent, index) => {
      if ((node.type.name === 'heading' || node.type.name === 'codeBlock') &&
          parent?.canReplaceWith(index, index + 1, paragraph) && paragraph.validContent(node.content)) {
        tr.setNodeMarkup(pos, paragraph, node.attrs)
      }
    })
    return true
  }).run()
}

export const CODE_LANGUAGES = ['javascript', 'typescript', 'jsx', 'tsx', 'json', 'css', 'scss', 'xml', 'markdown', 'bash', 'shell', 'python', 'java', 'kotlin', 'swift', 'go', 'rust', 'cpp', 'csharp', 'sql', 'yaml'] as const

export const noteMarks = [Highlight, Subscript, Superscript]
export const noteIds = UniqueID.configure({ types: 'all', attributeName: 'id' })

export function taskBindingAttributes(): Attributes {
  return {
    boundTaskId: {
      keepOnSplit: false,
      default: null,
      parseHTML: (element) => element.getAttribute('data-bound-task-id'),
      renderHTML: (attributes) => attributes.boundTaskId ? { 'data-bound-task-id': String(attributes.boundTaskId) } : {}
    },
    boundTaskTitle: {
      keepOnSplit: false,
      default: null,
      parseHTML: (element) => element.getAttribute('data-bound-task-title'),
      renderHTML: (attributes) => attributes.boundTaskTitle ? { 'data-bound-task-title': String(attributes.boundTaskTitle) } : {}
    },
    reopenStatus: {
      keepOnSplit: false,
      default: 'staged',
      parseHTML: (element) => element.getAttribute('data-reopen-status') || 'staged',
      renderHTML: (attributes) => ({ 'data-reopen-status': String(attributes.reopenStatus || 'staged') })
    },
    bindingState: {
      keepOnSplit: false,
      default: 'active',
      parseHTML: (element) => element.getAttribute('data-binding-state') || 'active',
      renderHTML: (attributes) => ({ 'data-binding-state': String(attributes.bindingState || 'active') })
    }
  }
}
