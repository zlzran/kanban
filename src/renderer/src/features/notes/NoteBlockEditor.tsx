import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { EditorContent, useEditor } from '@tiptap/react'
import { Extension, mergeAttributes, type Editor, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { UniqueID } from '@tiptap/extension-unique-id'
import { Markdown } from '@tiptap/markdown'
import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { canJoin } from '@tiptap/pm/transform'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import Image from '@tiptap/extension-image'
import { ListItem } from '@tiptap/extension-list'
import TaskList from '@tiptap/extension-task-list'
import TaskItem, { type TaskItemOptions } from '@tiptap/extension-task-item'
import { TableKit } from '@tiptap/extension-table'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import Mathematics from '@tiptap/extension-mathematics'
import Highlight from '@tiptap/extension-highlight'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { common, createLowlight } from 'lowlight'
import 'katex/dist/katex.min.css'
import type { EntityBacklink, NoteReferenceTarget, ReferenceTargetLocation, SaveNoteBlockDocumentInput, StoredNoteDocument } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { blockDocumentToEditorJson, editorJsonToBlockDocument } from './noteBlockDocument'
import { EntityReferenceExtension } from './EntityReferenceExtension'
import { EntityReferenceEmbedExtension } from './EntityReferenceEmbedExtension'
import { NoteReferencePicker } from './NoteReferencePicker'
import { noteImageInitialRatio } from './noteImageSizing'
import { finishBlockReveal, navigateToReference, notifyReferenceRelationsChanged, pendingRevealForNote } from './referenceNavigation'
import { BoldIcon, ItalicIcon, StrikeIcon, HighlightIcon, QuoteIcon, CheckSquareOutlined, OrderedListOutlined, RedoOutlined, UndoOutlined, UnorderedListOutlined } from '../../components/icons/Glyph'
import { VersionHistoryIcon } from '../../components/icons/AppIcons'
import { showAppAlert, showAppConfirm } from '../../components/feedback/AppDialogPopover'
import { isNoteGeneratedTaskOwnedByBlock } from '../../../../shared/utils/noteTaskBinding'

const SAVE_DELAY_MS = 500
const IMAGE_WIDTH_OPTIONS = [25, 50, 75, 100] as const
function isNoteVersionConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '')
  return /changed elsewhere|其他位置更新|version conflict|revision|\bconflict\b/i.test(message)
}
function sameNoteDocument(left: StoredNoteDocument['document'], right: StoredNoteDocument['document']): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}
const NOTE_METADATA_NODE_TYPES = ['paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem',
  'blockquote', 'codeBlock', 'image', 'horizontalRule', 'table', 'tableRow', 'tableCell', 'tableHeader', 'details',
  'detailsSummary', 'detailsContent', 'blockMath', 'entityReferenceEmbed']
const BlockMetadataAttributes = Extension.create({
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
const CODE_LANGUAGES = ['javascript', 'typescript', 'jsx', 'tsx', 'json', 'css', 'scss', 'xml', 'markdown', 'bash', 'shell', 'python', 'java', 'kotlin', 'swift', 'go', 'rust', 'cpp', 'csharp', 'sql', 'yaml'] as const
export const noteBlockLowlight = createLowlight(common)
const BLOCK_REFERENCE_PATTERN = /^\[([^\]]+)\]\(yishankanban-ref:\/\/(note|note_block|card)\/([^\s)]+)\)$/
const INTERNAL_BLOCK_CLIPBOARD_PATTERN = /data-yishankanban-note-blocks="([A-Za-z0-9+/=]+)"/
const TASK_REFERENCE_TARGET_TYPES: NoteReferenceTarget['targetType'][] = ['card']
type SlashCommandId = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'heading4' | 'heading5' | 'heading6' | 'bulletList' | 'orderedList' | 'taskList' | 'blockquote' | 'codeBlock' | 'horizontalRule' | 'table' | 'details' | 'blockMath' | 'image' | 'inlineMath' | 'reference'
type TextBlockConversion = 'paragraph' | `heading${1 | 2 | 3 | 4 | 5 | 6}`
type SlashMenuState = { query: string; from: number; to: number; anchor: DOMRect; selected: number }
type SelectionMenuState = { text: string; anchor: DOMRect }
type DocumentHeading = { id: string; level: number; text: string; pos: number }
type TextMatch = { from: number; to: number }
type LocatedBlock = { id: string; pos: number; node: ProseMirrorNode; parent: ProseMirrorNode }
type FocusedBlock = { id: string; path: Array<{ id: string; label: string }> }
type BlockMetadataEditorState = { blockId: string; pos: number; anchor: DOMRect; name: string; aliases: string; memo: string }
type ListKind = 'bulletList' | 'orderedList' | 'taskList'
type BoundTaskBinding = { taskId: string; blockId: string }
interface BoundTaskItemOptions extends TaskItemOptions {
  showTaskBindingAction: boolean
}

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

function precedingImageEnd(view: EditorView): number | null {
  const { $from } = view.state.selection
  if ($from.nodeBefore?.type.name === 'hardBreak') {
    const end = $from.pos - $from.nodeBefore.nodeSize
    return view.state.doc.resolve(end).nodeBefore?.type.name === 'image' ? end : null
  }
  if ($from.parentOffset !== 0 || !$from.parent.isTextblock || !$from.depth) return null
  const before = $from.before()
  const previous = view.state.doc.resolve(before).nodeBefore
  if (previous?.isTextblock && previous.lastChild?.type.name === 'image') return before - 1
  if (previous || $from.depth < 3) return null
  const item = $from.node(-1)
  if (!['listItem', 'taskItem'].includes(item.type.name)) return null
  const itemStart = $from.before(-1)
  const sibling = view.state.doc.resolve(itemStart).nodeBefore
  // Step inside both the preceding item and its closing paragraph.
  return sibling?.type === item.type && sibling.lastChild?.isTextblock
    && sibling.lastChild.lastChild?.type.name === 'image' ? itemStart - 2 : null
}

function insertNoteImageNode(view: EditorView, image: ProseMirrorNode, position?: number): void {
  const insertionPosition = Math.max(0, Math.min(position ?? view.state.selection.from, view.state.doc.content.size))
  const transaction = position === undefined
    ? view.state.tr.replaceSelectionWith(image)
    : view.state.tr.insert(insertionPosition, image)
  view.dispatch(transaction.scrollIntoView())
}

function noteEditorContentWidth(view: EditorView): number {
  const style = window.getComputedStyle(view.dom)
  const horizontalPadding = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
  return Math.max(1, (view.dom.clientWidth || view.dom.getBoundingClientRect().width) - horizontalPadding)
}

async function initialSizingForImageFile(file: File, view: EditorView): Promise<{ ratio: number; originalWidth: number | null }> {
  try {
    const bitmap = await createImageBitmap(file)
    const width = bitmap.width
    bitmap.close()
    return { ratio: noteImageInitialRatio(width, noteEditorContentWidth(view)), originalWidth: width }
  } catch { return { ratio: 1, originalWidth: null } }
}

function synchronizeTaskBindingAction(action: HTMLButtonElement, node: ProseMirrorNode, item?: HTMLElement): void {
  const bound = typeof node.attrs.boundTaskId === 'string' && Boolean(node.attrs.boundTaskId)
  const bindingDeleted = node.attrs.bindingState === 'deleted'
  const label = localize('待办菜单', 'Todo menu')
  if (item) item.dataset.boundState = bound ? 'bound' : 'unbound'
  action.className = `note-task-binding-action${bindingDeleted ? ' missing' : ''}`
  action.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8h.01M8 8h.01M12.8 8h.01"/></svg>'
  action.dataset.tooltip = label
  action.setAttribute('aria-label', label)
}

export const BoundTaskItem = TaskItem.extend<BoundTaskItemOptions>({
  // Match CompositeListItem so checking an item never forces its heading back
  // to a paragraph (and applying a heading never removes the checkbox).
  content: '(paragraph|heading) block*',
  addOptions() {
    const parent = this.parent?.()
    return {
      nested: parent?.nested ?? false,
      HTMLAttributes: parent?.HTMLAttributes ?? {},
      taskListTypeName: parent?.taskListTypeName ?? 'taskList',
      onReadOnlyChecked: parent?.onReadOnlyChecked,
      a11y: parent?.a11y,
      showTaskBindingAction: false
    }
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      boundTaskId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-bound-task-id'),
        renderHTML: (attributes) => attributes.boundTaskId ? { 'data-bound-task-id': String(attributes.boundTaskId) } : {}
      },
      boundTaskTitle: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-bound-task-title'),
        renderHTML: (attributes) => attributes.boundTaskTitle ? { 'data-bound-task-title': String(attributes.boundTaskTitle) } : {}
      },
      reopenStatus: {
        default: 'staged',
        parseHTML: (element) => element.getAttribute('data-reopen-status') || 'staged',
        renderHTML: (attributes) => ({ 'data-reopen-status': String(attributes.reopenStatus || 'staged') })
      },
      bindingState: {
        default: 'active',
        parseHTML: (element) => element.getAttribute('data-binding-state') || 'active',
        renderHTML: (attributes) => ({ 'data-binding-state': String(attributes.bindingState || 'active') })
      }
    }
  },
  renderHTML({ node, HTMLAttributes }) {
    const bound = typeof node.attrs.boundTaskId === 'string' && Boolean(node.attrs.boundTaskId)
    const bindingDeleted = node.attrs.bindingState === 'deleted'
    const label = localize('待办菜单', 'Todo menu')
    const icon = ['svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
      ['path', { d: 'M3.2 8h.01M8 8h.01M12.8 8h.01' }]]
    return ['li', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
      'data-type': this.name,
      'data-bound-state': bound ? 'bound' : 'unbound'
    }), ['label', ['input', { type: 'checkbox', checked: node.attrs.checked ? 'checked' : null }], ['span']], ['div', 0],
    ['button', {
      type: 'button', class: `note-task-binding-action${bindingDeleted ? ' missing' : ''}`,
      contenteditable: 'false', tabindex: '-1', 'data-tooltip': label, 'aria-label': label
    }, icon]]
  },
  addNodeView() {
    const renderParentNodeView = this.parent?.()
    if (!renderParentNodeView) return null
    return (props) => {
      const nodeView = renderParentNodeView(props)
      if (!this.options.showTaskBindingAction
        || !(nodeView.dom instanceof HTMLElement)) return nodeView

      // TaskItem supplies its own node view, so renderHTML is not used for the
      // live editor. Add the action to that owned DOM before ProseMirror starts
      // observing it; appending it later from an effect is treated as an
      // unmanaged mutation and immediately removed.
      const listItem = nodeView.dom
      const action = document.createElement('button')
      action.type = 'button'
      action.contentEditable = 'false'
      action.tabIndex = -1
      synchronizeTaskBindingAction(action, props.node, listItem)
      listItem.appendChild(action)

      const updateParentNodeView = nodeView.update?.bind(nodeView)
      return {
        ...nodeView,
        update: (updatedNode, decorations, innerDecorations) => {
          const updated = updateParentNodeView?.(updatedNode, decorations, innerDecorations) ?? false
          if (updated) {
            synchronizeTaskBindingAction(action, updatedNode, listItem)
          }
          return updated
        }
      }
    }
  }
})

const LIST_KINDS = new Set<ListKind>(['bulletList', 'orderedList', 'taskList'])

function currentListItemName(editor: Editor): 'listItem' | 'taskItem' | null {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name
    if (name === 'listItem' || name === 'taskItem') return name
  }
  return null
}

/**
 * Indents the current list item. Imported Markdown and independently created
 * blocks can leave visually adjacent items in separate list containers. The
 * stock ProseMirror command only sees siblings in the same container, so join
 * compatible adjacent containers before retrying the indent.
 */
export function indentCurrentListItem(editor: Editor): boolean {
  const itemName = currentListItemName(editor)
  if (!itemName) return false
  if (editor.commands.sinkListItem(itemName)) return true

  const { $from } = editor.state.selection
  let listDepth = -1
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if (LIST_KINDS.has($from.node(depth).type.name as ListKind)) {
      listDepth = depth
      break
    }
  }
  if (listDepth < 1) return false

  const listStart = $from.before(listDepth)
  const list = $from.node(listDepth)
  const previous = editor.state.doc.resolve(listStart).nodeBefore
  if (!previous || previous.type !== list.type || !canJoin(editor.state.doc, listStart)) return false

  editor.view.dispatch(editor.state.tr.join(listStart))
  return editor.commands.sinkListItem(itemName)
}

function outdentCurrentListItem(editor: Editor): boolean {
  const itemName = currentListItemName(editor)
  return itemName ? editor.commands.liftListItem(itemName) : false
}

/**
 * Changes only the nearest list container around the cursor. Tiptap's generic
 * toggleList command cannot directly convert listItem <-> taskItem, so its
 * fallback can unwrap and re-wrap an ancestor list. Rebuilding this one node
 * preserves its outer list, nested children, headings, marks and block ids.
 */
function convertCurrentListLevel(editor: Editor, targetKind: ListKind): boolean {
  const { $from } = editor.state.selection
  let listDepth = -1
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if (LIST_KINDS.has($from.node(depth).type.name as ListKind)) {
      listDepth = depth
      break
    }
  }

  if (listDepth < 0) return false
  const sourceList = $from.node(listDepth)
  if (sourceList.type.name === targetKind) return false

  const targetListType = editor.schema.nodes[targetKind]
  const targetItemType = editor.schema.nodes[targetKind === 'taskList' ? 'taskItem' : 'listItem']
  if (!targetListType || !targetItemType) return false

  const items: ProseMirrorNode[] = []
  sourceList.forEach((item) => {
    const attrs = targetKind === 'taskList'
      ? { id: item.attrs.id ?? null, checked: item.type.name === 'taskItem' && item.attrs.checked === true }
      : { id: item.attrs.id ?? null }
    const converted = targetItemType.createAndFill(attrs, item.content)
    if (converted) items.push(converted)
  })
  if (items.length !== sourceList.childCount) return false

  const listAttrs = targetKind === 'orderedList' ? { start: 1, type: null } : null
  const convertedList = targetListType.createAndFill(listAttrs, Fragment.fromArray(items))
  if (!convertedList) return false

  const from = $from.before(listDepth)
  editor.view.dispatch(editor.state.tr
    .replaceWith(from, from + sourceList.nodeSize, convertedList)
    .scrollIntoView())
  editor.commands.focus()
  return true
}

function toggleListKind(editor: Editor | null, targetKind: ListKind): void {
  if (!editor) return
  const { doc, selection } = editor.state
  // Select-all includes the editor's empty continuation paragraph after a list.
  if (selection.from === 0 && selection.to === doc.content.size && doc.childCount === 2 &&
      doc.firstChild && LIST_KINDS.has(doc.firstChild.type.name as ListKind) &&
      doc.lastChild?.type.name === 'paragraph' && !doc.lastChild.content.size) {
    editor.commands.setTextSelection({ from: TextSelection.atStart(doc).from,
      to: TextSelection.near(doc.resolve(doc.firstChild.nodeSize), -1).from })
  }
  if (convertCurrentListLevel(editor, targetKind)) return
  const chain = editor.chain().focus()
  if (targetKind === 'bulletList') chain.toggleBulletList().run()
  else if (targetKind === 'orderedList') chain.toggleOrderedList().run()
  else chain.toggleTaskList().run()
}

function withoutBlockIds(value: JSONContent): JSONContent {
  return {
    ...value,
    ...(value.attrs ? { attrs: { ...value.attrs, id: null } } : {}),
    ...(value.content ? { content: value.content.map(withoutBlockIds) } : {})
  }
}

function encodeClipboardBlocks(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decodeClipboardBlocks(value: string): JSONContent[] | null {
  try {
    if (value.length > 10_000_000) return null
    const binary = atob(value)
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { version?: unknown; blocks?: unknown }
    if (parsed.version !== 1 || !Array.isArray(parsed.blocks) || parsed.blocks.length > 10_000) return null
    return parsed.blocks as JSONContent[]
  } catch { return null }
}

function escapeClipboardHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function taskFieldsFromTodoText(value: string): { title: string; content: string } {
  const text = value.trim()
  const separator = text.search(/[|｜]/)
  if (separator >= 0) {
    const left = text.slice(0, separator).trim()
    const right = text.slice(separator + 1).trim()
    return { title: left || Array.from(right).slice(0, 10).join('') || localize('未命名', 'Untitled'), content: right }
  }
  return { title: Array.from(text).slice(0, 10).join('') || localize('未命名', 'Untitled'), content: text }
}

function todoTextFromTask(card: Pick<BoardCard, 'title' | 'content'>, previousText: string): string {
  const content = card.content.trim()
  const characters = Array.from(content)
  const generatedTitles = new Set([characters.slice(0, 10).join(''), characters.slice(0, 6).join('')])
  if (!/[|｜]/.test(previousText) && generatedTitles.has(card.title)) return content
  return content ? `${card.title} | ${content}` : card.title
}

function taskItemPrimaryText(node: ProseMirrorNode): string {
  let value = ''
  let found = false
  node.descendants((child) => {
    if (!found && child.isTextblock) {
      found = true
      value = child.textContent
      return false
    }
    return !found
  })
  return value.trim()
}

function parentBoundTaskIdAt(document: ProseMirrorNode, nodePos: number): string | null {
  const resolved = document.resolve(Math.max(0, Math.min(nodePos, document.content.size)))
  for (let depth = resolved.depth; depth > 0; depth -= 1) {
    const ancestor = resolved.node(depth)
    if (ancestor.type.name === 'taskItem' && typeof ancestor.attrs.boundTaskId === 'string' && ancestor.attrs.boundTaskId) {
      return ancestor.attrs.boundTaskId
    }
  }
  return null
}

function boundTaskBindingsInDocument(document: ProseMirrorNode): Map<string, string> {
  const bindings = new Map<string, string>()
  document.descendants((node) => {
    if (node.type.name === 'taskItem' && typeof node.attrs.boundTaskId === 'string' && node.attrs.boundTaskId
      && typeof node.attrs.id === 'string' && node.attrs.id) {
      bindings.set(node.attrs.boundTaskId, node.attrs.id)
    }
    return true
  })
  return bindings
}

function focusEditorAtDocumentEnd(editor: Editor): void {
  const document = editor.state.doc
  let lastTextblockEnd: number | null = null
  let lastContentBlockEnd: number | null = null
  document.descendants((node, position, parent) => {
    if (!node.isTextblock) return
    const blockEnd = position + 1 + node.content.size
    lastTextblockEnd = blockEnd
    // Empty nested blocks (for example a blank list item) are real caret
    // targets. Ignore only an empty top-level continuation paragraph.
    if (node.content.size > 0 || node.type.name !== 'paragraph' || parent !== document) {
      lastContentBlockEnd = blockEnd
    }
  })
  const caretPosition = lastContentBlockEnd ?? lastTextblockEnd
  const selection = caretPosition === null
    ? TextSelection.atStart(document)
    : TextSelection.near(document.resolve(caretPosition), -1)
  editor.view.dispatch(editor.state.tr.setSelection(selection))
  editor.view.focus()
}

export function NoteBlockEditor({ noteId, source, autoFocusAtEnd = false, boundTaskRootParentId = null, onCreateBoundTask, onMoveBoundTask, onCreateReferencedNote, onOpenVersionHistory }: {
  noteId: string
  source: StoredNoteDocument
  autoFocusAtEnd?: boolean
  boundTaskRootParentId?: string | null
  onCreateBoundTask?: (title: string, content: string, blockId: string, parentTaskId: string | null) => Promise<BoardCard | null>
  onMoveBoundTask?: (taskId: string, parentTaskId: string | null) => Promise<boolean>
  onCreateReferencedNote?: (title: string) => Promise<NoteReferenceTarget | null>
  onOpenVersionHistory?: () => void
}): React.JSX.Element {
  const revisionRef = useRef(source.revision)
  const lastCommittedDocumentRef = useRef(source.document)
  const editVersionRef = useRef(0)
  const saveTimerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  const observedDocumentRef = useRef<ProseMirrorNode | null>(null)
  const compositionActiveRef = useRef(false)
  const compositionChangedRef = useRef(false)
  const compositionEndFrameRef = useRef<number | null>(null)
  const pendingReferenceNotificationRef = useRef(false)
  const editorInstanceRef = useRef<Editor | null>(null)
  const imageCaret = useRef<TextSelection | null>(null)
  const placeAfterImage = (view: EditorView, pos: number): void => {
    imageCaret.current = TextSelection.create(view.state.doc, pos)
    view.dispatch(view.state.tr.setSelection(imageCaret.current).scrollIntoView())
  }
  const initialFocusAppliedRef = useRef(false)
  const pendingBoundTaskCardsRef = useRef(new Map<string, BoardCard>())
  const pendingCreatedBoundTasksRef = useRef(new Map<string, BoardCard>())
  const boundTaskCardsRef = useRef(new Map<string, BoardCard>())
  const boundTaskSyncTimersRef = useRef(new Map<string, number>())
  const boundTaskSyncFrameRef = useRef<number | null>(null)
  const syncingBoundTaskBlockIdsRef = useRef(new Set<string>())
  const creatingBoundTaskIdsRef = useRef(new Set<string>())
  const pendingBoundTaskCommitIdsRef = useRef(new Set<string>())
  const pendingBoundTaskStatusMutationsRef = useRef(new Map<string, {
    checked: boolean
    reopenStatus: 'staged' | 'in_progress' | 'abandoned'
  }>())
  const pendingBoundTaskContentMutationsRef = useRef(new Map<string, {
    blockId: string
    title: string
    content: string
  }>())
  const flushingBoundTaskMutationIdsRef = useRef(new Set<string>())
  const synchronizeBoundTasksRef = useRef<(editor: NonNullable<ReturnType<typeof useEditor>>) => void>(() => undefined)
  const finalizeTaskItemsRef = useRef<(editor: NonNullable<ReturnType<typeof useEditor>>, blockId: string | null) => void>(() => undefined)
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error' | 'conflict'>('saved')
  const [documentVersion, setDocumentVersion] = useState(0)
  const [referenceAnchor, setReferenceAnchor] = useState<DOMRect | null>(null)
  const [taskBindingPicker, setTaskBindingPicker] = useState<{ blockId: string; text: string; anchor: DOMRect } | null>(null)
  const [taskBindingMenu, setTaskBindingMenu] = useState<{ blockId: string; taskId: string | null; title: string; text: string; anchor: DOMRect } | null>(null)
  const boundTaskCheckedRef = useRef(new Map<string, boolean>())
  const applyingBoundTaskStateRef = useRef(false)
  const pendingTaskDeletionConfirmationRef = useRef(false)
  const resolvingEmptyTaskItemsRef = useRef(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkValue, setLinkValue] = useState('')
  const [slashMenu, setSlashMenu] = useState<SlashMenuState | null>(null)
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenuState | null>(null)
  const [mathEditor, setMathEditor] = useState<{ kind: 'inline' | 'block'; value: string; pos?: number } | null>(null)
  const [imageUploading, setImageUploading] = useState(false)
  const [imageError, setImageError] = useState(false)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const collapsedListBlockIdsRef = useRef(new Set<string>())
  const foldSaveTimerRef = useRef<number | null>(null)
  const [moreFormats, setMoreFormats] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const outlineOpenRef = useRef(false)
  const [documentHeadings, setDocumentHeadings] = useState<DocumentHeading[]>([])
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [replaceValue, setReplaceValue] = useState('')
  const [findIndex, setFindIndex] = useState(0)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [selectedBlockIds, setSelectedBlockIds] = useState<string[]>([])
  const documentVersionConsumersActiveRef = useRef(false)
  const [multiBlockCopyState, setMultiBlockCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const [backlinks, setBacklinks] = useState<EntityBacklink[]>([])
  const [backlinksOpen, setBacklinksOpen] = useState(false)
  const [relatedTasksOpen, setRelatedTasksOpen] = useState(true)
  const [referencePreview, setReferencePreview] = useState<{ location: ReferenceTargetLocation | null; anchor: DOMRect } | null>(null)
  const [referenceRepair, setReferenceRepair] = useState<{ targetType: NoteReferenceTarget['targetType']; targetId: string; pos: number; anchor: DOMRect; choosing: boolean } | null>(null)
  const referencePreviewTimerRef = useRef<number | null>(null)
  const draggedBlockRef = useRef<{ blockIds: string[]; blocks: LocatedBlock[]; parent: ProseMirrorNode } | null>(null)
  const dragTargetElementRef = useRef<HTMLElement | null>(null)
  const blockActionHoverTimerRef = useRef<number | null>(null)
  const blockActionHoverIdRef = useRef<string | null>(null)
  const [blockAction, setBlockAction] = useState<{ blockId: string; pos: number; nodeSize: number; label: string; anchor: DOMRect; open: boolean; context?: boolean } | null>(null)
  const [blockCopyState, setBlockCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const [focusedBlock, setFocusedBlock] = useState<FocusedBlock | null>(null)
  const [blockMetadataEditor, setBlockMetadataEditor] = useState<BlockMetadataEditorState | null>(null)
  const [dragValidationMessage, setDragValidationMessage] = useState('')

  const relatedTasks = useMemo(() => backlinks.filter((backlink) => backlink.sourceType === 'card'
    && (backlink.kind === 'supporting_note' || backlink.kind === 'outcome_note' || backlink.kind === 'related')), [backlinks])
  const ordinaryBacklinks = useMemo(() => backlinks.filter((backlink) => !relatedTasks.includes(backlink)), [backlinks, relatedTasks])

  const openTaskBindingAction = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null
    const action = target?.closest<HTMLButtonElement>('.note-task-binding-action')
    if (!action) return
    const item = action.closest<HTMLElement>('li[data-type="taskItem"]')
    const blockId = item?.dataset.id || ''
    if (!item || !blockId) return
    event.preventDefault()
    event.stopPropagation()
    const taskId = item.dataset.boundTaskId || null
    const text = item.querySelector<HTMLElement>(':scope > div')?.textContent?.trim() || ''
    const anchor = item.getBoundingClientRect()
    setTaskBindingPicker(null)
    setTaskBindingMenu((current) => current?.blockId === blockId ? null : ({
      blockId, taskId, text,
      title: item.dataset.boundTaskTitle || text || localize('未命名待办', 'Untitled todo'), anchor
    }))
  }, [])

  useEffect(() => { outlineOpenRef.current = outlineOpen }, [outlineOpen])
  useEffect(() => {
    documentVersionConsumersActiveRef.current = Boolean(findQuery || selectedBlockIds.length)
  }, [findQuery, selectedBlockIds])

  useEffect(() => {
    if (!taskBindingMenu) return
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.note-task-binding-menu, .note-task-binding-action')) return
      setTaskBindingMenu(null)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setTaskBindingMenu(null)
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer, true)
    document.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer, true)
      document.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [taskBindingMenu])


  const refreshSlashMenu = useCallback((currentEditor: NonNullable<ReturnType<typeof useEditor>>): void => {
    const { $from } = currentEditor.state.selection
    if (!currentEditor.state.selection.empty || !$from.parent.isTextblock) { setSlashMenu(null); return }
    const text = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
    const match = /^\s*[\/／]([^\s/／]*)$/.exec(text)
    if (!match) { setSlashMenu(null); return }
    const from = $from.pos - match[1].length - 1
    const coordinates = currentEditor.view.coordsAtPos($from.pos)
    setSlashMenu((current) => ({
      query: match[1].toLocaleLowerCase(),
      from,
      to: $from.pos,
      anchor: new DOMRect(coordinates.left, coordinates.bottom, 0, 0),
      selected: current && current.from === from && current.query === match[1].toLocaleLowerCase() ? current.selected : 0
    }))
  }, [])

  const refreshSelectionMenu = useCallback((currentEditor: NonNullable<ReturnType<typeof useEditor>>): void => {
    const { from, to, empty } = currentEditor.state.selection
    if (empty) { setSelectionMenu(null); setMoreFormats(false); return }
    const text = currentEditor.state.doc.textBetween(from, to, '\n', '\n').trim()
    if (!text) { setSelectionMenu(null); return }
    try {
      const start = currentEditor.view.coordsAtPos(from)
      const end = currentEditor.view.coordsAtPos(to)
      setSelectionMenu({
        text,
        anchor: new DOMRect(Math.min(start.left, end.left), Math.min(start.top, end.top), Math.max(1, Math.abs(end.left - start.left)), Math.max(start.bottom, end.bottom) - Math.min(start.top, end.top))
      })
    } catch { setSelectionMenu(null) }
  }, [])

  const refreshDocumentOutline = useCallback((currentEditor: NonNullable<ReturnType<typeof useEditor>>): void => {
    const headings: DocumentHeading[] = []
    currentEditor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'heading') return true
      headings.push({
        id: typeof node.attrs.id === 'string' && node.attrs.id ? node.attrs.id : `heading-${pos}`,
        level: Number(node.attrs.level) || 1,
        text: node.textContent.trim() || localize('未命名标题', 'Untitled heading'),
        pos
      })
      return false
    })
    setDocumentHeadings(headings)
    const cursor = currentEditor.state.selection.from
    setActiveHeadingId([...headings].reverse().find((heading) => heading.pos <= cursor)?.id || null)
  }, [])

  const refreshActiveHeading = useCallback((currentEditor: NonNullable<ReturnType<typeof useEditor>>): void => {
    const cursor = currentEditor.state.selection.from
    let activeId: string | null = null
    currentEditor.state.doc.descendants((node, pos) => {
      if (pos > cursor) return false
      if (node.type.name === 'heading') activeId = typeof node.attrs.id === 'string' && node.attrs.id ? node.attrs.id : `heading-${pos}`
      return true
    })
    setActiveHeadingId(activeId)
  }, [])

  useEffect(() => {
    let active = true
    const reload = (): void => { void workspaceRepository.loadEntityBacklinks('note', noteId).then((values) => {
      if (active) setBacklinks(values)
    }).catch(() => undefined) }
    reload()
    window.addEventListener('yishankanban:reference-relations-changed', reload)
    return () => { active = false; window.removeEventListener('yishankanban:reference-relations-changed', reload) }
  }, [noteId])

  const buildSaveInput = useCallback((editor: NonNullable<ReturnType<typeof useEditor>>, includeRevision = true): SaveNoteBlockDocumentInput => ({
    document: editorJsonToBlockDocument(noteId, editor.getJSON()),
    markdownProjection: editor.getMarkdown(),
    plainTextProjection: editor.getText({ blockSeparator: '\n' }),
    ...(includeRevision ? { expectedRevision: revisionRef.current } : {}),
    ...(pendingCreatedBoundTasksRef.current.size
      ? { createdBoundTasks: [...pendingCreatedBoundTasksRef.current.values()] }
      : {})
  }), [noteId])

  const saveDocument = useCallback(async (input: SaveNoteBlockDocumentInput): Promise<StoredNoteDocument> => {
    try {
      const saved = await workspaceRepository.saveNoteBlockDocument(noteId, input, revisionRef)
      lastCommittedDocumentRef.current = saved.document
      return saved
    } catch (error) {
      if (!isNoteVersionConflict(error)) throw error
      const latest = await workspaceRepository.loadNoteDocument(noteId)
      // Internal mirroring, a clean duplicate editor, or a delayed response
      // can advance only the revision token. Rebase and retry that case once;
      // a real content divergence still goes to the explicit conflict UI.
      if (!sameNoteDocument(latest.document, lastCommittedDocumentRef.current)
        && !sameNoteDocument(latest.document, input.document)) throw error
      revisionRef.current = latest.revision
      const saved = await workspaceRepository.saveNoteBlockDocument(noteId, {
        ...input,
        expectedRevision: latest.revision
      }, revisionRef)
      lastCommittedDocumentRef.current = saved.document
      return saved
    }
  }, [noteId])

  const acknowledgeCreatedBoundTasks = useCallback((input: SaveNoteBlockDocumentInput): void => {
    for (const card of input.createdBoundTasks || []) {
      if (pendingCreatedBoundTasksRef.current.get(card.id) === card) pendingCreatedBoundTasksRef.current.delete(card.id)
    }
  }, [])

  const flushPendingBoundTaskMutations = useCallback((): void => {
    const taskIds = new Set([
      ...pendingBoundTaskStatusMutationsRef.current.keys(),
      ...pendingBoundTaskContentMutationsRef.current.keys()
    ])
    for (const taskId of taskIds) {
      if (flushingBoundTaskMutationIdsRef.current.has(taskId)) continue
      const statusMutation = pendingBoundTaskStatusMutationsRef.current.get(taskId)
      const contentMutation = pendingBoundTaskContentMutationsRef.current.get(taskId)
      const source = boundTaskCardsRef.current.get(taskId)
      if (!source) continue
      flushingBoundTaskMutationIdsRef.current.add(taskId)
      if (contentMutation) syncingBoundTaskBlockIdsRef.current.add(contentMutation.blockId)
      void workspaceRepository.patchCard(taskId, {
        ...(statusMutation ? {
          status: statusMutation.checked ? 'done' as const : statusMutation.reopenStatus,
          executionStatus: statusMutation.checked ? 'done' as const : statusMutation.reopenStatus === 'abandoned' ? 'paused' as const : statusMutation.reopenStatus,
          statusChangedAt: new Date().toISOString()
        } : {}),
        ...(contentMutation ? {
          title: contentMutation.title,
          titleAutoGenerated: false,
          content: contentMutation.content
        } : {})
      }, source.recordVersion).then((result) => {
        boundTaskCardsRef.current.set(taskId, result.card)
        if (result.status === 'conflict') {
          setSaveState('error')
          return
        }
        if (statusMutation && pendingBoundTaskStatusMutationsRef.current.get(taskId) === statusMutation) {
          pendingBoundTaskStatusMutationsRef.current.delete(taskId)
        }
        if (contentMutation && pendingBoundTaskContentMutationsRef.current.get(taskId) === contentMutation) {
          pendingBoundTaskContentMutationsRef.current.delete(taskId)
        }
      }).catch((error) => {
        console.error('Mirror note todo to task failed', error)
        // Keep the mutation queued for the next successful document save.
        setSaveState('error')
      }).finally(() => {
        flushingBoundTaskMutationIdsRef.current.delete(taskId)
        if (contentMutation) syncingBoundTaskBlockIdsRef.current.delete(contentMutation.blockId)
      })
    }
  }, [])

  const captureBoundTaskChecks = useCallback((currentEditor: NonNullable<ReturnType<typeof useEditor>>, synchronize: boolean): void => {
    const next = new Map<string, boolean>()
    const mutations = new Map<string, { checked: boolean; reopenStatus: 'staged' | 'in_progress' | 'abandoned' }>()
    const handledTaskIds = new Set<string>()
    currentEditor.state.doc.descendants((node) => {
      if (node.type.name !== 'taskItem' || typeof node.attrs.boundTaskId !== 'string' || !node.attrs.boundTaskId) return true
      const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
      if (!blockId) return true
      const checked = node.attrs.checked === true
      next.set(blockId, checked)
      const taskId = node.attrs.boundTaskId as string
      const boundCard = boundTaskCardsRef.current.get(taskId)
      if ((boundCard?.sourceNoteId && boundCard.sourceNoteId !== noteId)
        || (boundCard?.sourceNoteBlockId && boundCard.sourceNoteBlockId !== blockId)
        || handledTaskIds.has(taskId)) return true
      handledTaskIds.add(taskId)
      if (synchronize && !applyingBoundTaskStateRef.current && boundTaskCheckedRef.current.has(blockId)
        && boundTaskCheckedRef.current.get(blockId) !== checked) {
        const reopenStatus = node.attrs.reopenStatus === 'in_progress' || node.attrs.reopenStatus === 'abandoned'
          ? node.attrs.reopenStatus as 'in_progress' | 'abandoned' : 'staged'
        mutations.set(taskId, { checked, reopenStatus })
      }
      return true
    })
    boundTaskCheckedRef.current = next
    // These mutations are intentionally not submitted here. The note document
    // is the source side of the binding and must commit first; the latest
    // successful document save flushes this queue.
    for (const [taskId, mutation] of mutations) pendingBoundTaskStatusMutationsRef.current.set(taskId, mutation)
  }, [noteId])

  const processDocumentUpdate = useCallback((updatedEditor: NonNullable<ReturnType<typeof useEditor>>): void => {
    captureBoundTaskChecks(updatedEditor, true)
    updatedEditor.state.doc.descendants((node) => {
      if (node.type.name !== 'taskItem') return true
      const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
      const taskId = typeof node.attrs.boundTaskId === 'string' ? node.attrs.boundTaskId : ''
      if (blockId && !taskId && taskItemPrimaryText(node)) pendingBoundTaskCommitIdsRef.current.add(blockId)
      return true
    })
    if (boundTaskSyncFrameRef.current !== null) window.cancelAnimationFrame(boundTaskSyncFrameRef.current)
    boundTaskSyncFrameRef.current = window.requestAnimationFrame(() => {
      boundTaskSyncFrameRef.current = null
      synchronizeBoundTasksRef.current(updatedEditor)
    })
    if (documentVersionConsumersActiveRef.current) setDocumentVersion((current) => current + 1)
    refreshSlashMenu(updatedEditor)
    refreshSelectionMenu(updatedEditor)
    if (outlineOpenRef.current) refreshDocumentOutline(updatedEditor)
    // Task-side edits are already mirrored into this note atomically by the
    // main-process writer. Reflect them in the open editor without submitting
    // a second stale-revision save.
    if (applyingBoundTaskStateRef.current) return
    const editVersion = ++editVersionRef.current
    dirtyRef.current = true
    setSaveState('saving')
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      // The editor can receive its first update before the synchronization
      // effect has installed the ref. Re-run at the actual typing debounce so
      // non-empty todos never depend on Enter or blur to create their task.
      synchronizeBoundTasksRef.current(updatedEditor)
      const saveInput = buildSaveInput(updatedEditor)
      void saveDocument(saveInput).then((saved) => {
        acknowledgeCreatedBoundTasks(saveInput)
        revisionRef.current = saved.revision
        // An earlier save can finish while the IME is still composing the
        // next character. Updating React state at that point rerenders the
        // editor shell underneath ProseMirror's live composition and can make
        // the browser discard part of the composed text. The composition-end
        // path will submit the newer draft and publish the final saved state.
        if (editVersion === editVersionRef.current
          && !compositionActiveRef.current && !updatedEditor.view.composing) {
          dirtyRef.current = false
          setSaveState('saved')
          flushPendingBoundTaskMutations()
        }
        if (compositionActiveRef.current || updatedEditor.view.composing) pendingReferenceNotificationRef.current = true
        else notifyReferenceRelationsChanged()
      }).catch((error) => {
        console.error('Save note block document failed', error)
        if (editVersion === editVersionRef.current
          && !compositionActiveRef.current && !updatedEditor.view.composing) {
          setSaveState(isNoteVersionConflict(error) ? 'conflict' : 'error')
        }
      })
    }, SAVE_DELAY_MS)
  }, [acknowledgeCreatedBoundTasks, buildSaveInput, captureBoundTaskChecks, flushPendingBoundTaskMutations, noteId, refreshDocumentOutline, refreshSelectionMenu, refreshSlashMenu, saveDocument])

  const commitTodoRemoval = useCallback(async (
    currentEditor: NonNullable<ReturnType<typeof useEditor>>,
    requestedDocument: ProseMirrorNode,
    previousDocument: ProseMirrorNode,
    removedBindings: BoundTaskBinding[],
    caretPosition: number
  ): Promise<boolean> => {
    // Resolve deletion authority before changing either side. Only a task that
    // was generated by this exact note block is allowed to follow the block to
    // Deleted. Manual bindings are simply detached by the document save.
    const deletableCards: BoardCard[] = []
    for (const binding of removedBindings) {
      const cached = boundTaskCardsRef.current.get(binding.taskId)
      const context = cached ? null : await workspaceRepository.loadCardContext(binding.taskId).catch(() => null)
      const card = cached || context?.board.cards.find((candidate) => candidate.id === binding.taskId)
      if (card && isNoteGeneratedTaskOwnedByBlock(card, noteId, binding.blockId, binding.taskId)) deletableCards.push(card)
    }

    // Commit the note first. Deleting a task while its source block still
    // exists makes the task writer mirror a second edit back into the open
    // note, which used to start a destructive save/delete feedback loop.
    applyingBoundTaskStateRef.current = true
    const deletionTransaction = currentEditor.state.tr.replaceWith(
      0,
      currentEditor.state.doc.content.size,
      requestedDocument.content
    )
    const boundedCaretPosition = Math.max(0, Math.min(caretPosition, deletionTransaction.doc.content.size))
    let nextTextPosition: number | null = null
    let previousTextPosition: number | null = null
    let nextTextBlockId: string | null = null
    let previousTextBlockId: string | null = null
    deletionTransaction.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true
      const start = pos + 1
      const end = pos + node.nodeSize - 1
      const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : null
      if (start >= boundedCaretPosition && nextTextPosition === null) {
        nextTextPosition = start
        nextTextBlockId = blockId
      }
      if (end <= boundedCaretPosition) {
        previousTextPosition = end
        previousTextBlockId = blockId
      }
      return nextTextPosition === null
    })
    const resolvedCaretPosition = previousTextPosition ?? nextTextPosition
      ?? TextSelection.atStart(deletionTransaction.doc).from
    deletionTransaction.setSelection(TextSelection.create(deletionTransaction.doc, resolvedCaretPosition))
    currentEditor.view.dispatch(deletionTransaction.scrollIntoView())
    applyingBoundTaskStateRef.current = false
    observedDocumentRef.current = currentEditor.state.doc

    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
    const editVersion = ++editVersionRef.current
    dirtyRef.current = true
    setSaveState('saving')
    try {
      const saveInput = buildSaveInput(currentEditor)
      const saved = await saveDocument(saveInput)
      acknowledgeCreatedBoundTasks(saveInput)
      revisionRef.current = saved.revision
      if (editVersion === editVersionRef.current) {
        dirtyRef.current = false
        setSaveState('saved')
      }
      notifyReferenceRelationsChanged()
    } catch (error) {
      console.error('Save note todo deletion failed', error)
      applyingBoundTaskStateRef.current = true
      currentEditor.view.dispatch(currentEditor.state.tr.replaceWith(
        0,
        currentEditor.state.doc.content.size,
        previousDocument.content
      ))
      applyingBoundTaskStateRef.current = false
      observedDocumentRef.current = currentEditor.state.doc
      dirtyRef.current = false
      setSaveState(isNoteVersionConflict(error) ? 'conflict' : 'error')
      await showAppAlert({
        title: localize('删除失败', 'Delete failed'),
        message: localize('笔记待办未被删除，请重试。', 'The note todo was not deleted. Please try again.')
      })
      return false
    }

    const failedTaskIds: string[] = []
    for (const card of deletableCards) {
      if (card.lifecycleStatus === 'deleted' || card.status === 'deleted') continue
      try {
        const result = await workspaceRepository.patchCard(card.id, {
          status: 'deleted',
          lifecycleStatus: 'deleted',
          statusBeforeDelete: card.status,
          statusChangedAt: new Date().toISOString()
        }, card.recordVersion)
        boundTaskCardsRef.current.set(card.id, result.card)
      } catch (error) {
        console.error('Delete task generated from note todo failed', error)
        failedTaskIds.push(card.id)
      }
    }
    if (failedTaskIds.length) {
      await showAppAlert({
        title: localize('对应任务未删除', 'Linked task was not deleted'),
        message: localize('待办已经从笔记中删除，但对应任务仍被保留，请稍后手动处理。', 'The todo was removed from the note, but its linked task was kept. You can handle it manually later.')
      })
    }
    const caretBlockId = previousTextPosition !== null ? previousTextBlockId : nextTextBlockId
    let focusAttempts = 0
    const restoreCaret = (): void => {
      const activeEditor = editorInstanceRef.current
      let target = caretBlockId && activeEditor
        ? Array.from(activeEditor.view.dom.querySelectorAll<HTMLElement>('[data-id]'))
          .find((element) => element.dataset.id === caretBlockId)
        : null
      if (!target && activeEditor && !activeEditor.isDestroyed) {
        const domPosition = activeEditor.view.domAtPos(activeEditor.state.selection.from)
        const positionElement = domPosition.node instanceof HTMLElement
          ? domPosition.node
          : domPosition.node.parentElement
        target = positionElement?.matches('p, h1, h2, h3, h4, h5, h6')
          ? positionElement
          : positionElement?.querySelector<HTMLElement>('p, h1, h2, h3, h4, h5, h6') || null
      }
      if (!activeEditor || activeEditor.isDestroyed || !target) {
        if (focusAttempts++ < 30) window.requestAnimationFrame(restoreCaret)
        return
      }
      activeEditor.setEditable(true)
      const range = document.createRange()
      range.selectNodeContents(target)
      range.collapse(previousTextPosition === null)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      activeEditor.view.dom.focus({ preventScroll: true })
    }
    window.requestAnimationFrame(restoreCaret)
    return true
  }, [acknowledgeCreatedBoundTasks, buildSaveInput, noteId, saveDocument])

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ codeBlock: false, listItem: false }),
      CompositeListItem,
      CodeBlockLowlight.configure({ lowlight: noteBlockLowlight, defaultLanguage: null }),
      NoteImage.configure({ allowBase64: false, inline: true }),
      TaskList,
      BoundTaskItem.configure({
        nested: true,
        HTMLAttributes: { 'data-type': 'taskItem' },
        showTaskBindingAction: true
      }),
      TableKit.configure({ table: { resizable: true, lastColumnResizable: false } }),
      Details.configure({ persist: true }),
      DetailsSummary,
      DetailsContent,
      Highlight,
      Subscript,
      Superscript,
      Mathematics.configure({
        katexOptions: { throwOnError: false },
        inlineOptions: { onClick: (node, pos) => setMathEditor({ kind: 'inline', value: String(node.attrs.latex || ''), pos }) },
        blockOptions: { onClick: (node, pos) => setMathEditor({ kind: 'block', value: String(node.attrs.latex || ''), pos }) }
      }),
      EntityReferenceExtension,
      EntityReferenceEmbedExtension,
      BlockMetadataAttributes,
      Markdown,
      UniqueID.configure({ types: 'all', attributeName: 'id' })
    ],
    content: blockDocumentToEditorJson(source.document),
    contentType: 'json',
    editorProps: {
      decorations: ({ selection, doc }) => {
        if (selection !== imageCaret.current || selection.$from.nodeBefore?.type.name !== 'image') return null
        return DecorationSet.create(doc, [Decoration.node(selection.from - 1, selection.from, { class: 'note-image-caret' })])
      },
      attributes: {
        class: 'note-block-prosemirror',
        'aria-label': localize('块笔记内容', 'Block note content')
      },
      handleKeyDown: (view, event) => {
        // The document-level Backspace shortcut cancels the selected card. A
        // todo deletion can synchronously make this editor non-editable while
        // the same key event is still bubbling, so retain ownership here.
        if (event.key === 'Backspace' || event.key === 'Delete') event.stopPropagation()
        if (view.state.selection.empty && event.key === 'Backspace' && !event.isComposing && !view.composing
          && !event.metaKey && !event.altKey && !event.ctrlKey) {
          const end = precedingImageEnd(view)
          if (end !== null) {
            event.preventDefault()
            placeAfterImage(view, end)
            return true
          }
          const image = view.state.selection.$from.nodeBefore
          if (image?.type.name === 'image') {
            event.preventDefault()
            if (event.repeat) return true
            if (imageCaret.current !== view.state.selection) {
              placeAfterImage(view, view.state.selection.from)
              return true
            }
            view.dispatch(view.state.tr.delete(view.state.selection.from - image.nodeSize, view.state.selection.from).scrollIntoView())
            return true
          }
        }
        if (view.state.selection.empty && event.key === 'Delete') {
          const image = view.state.selection.$from.nodeAfter
          if (image?.type.name === 'image') {
            event.preventDefault()
            view.dispatch(view.state.tr.delete(view.state.selection.from, view.state.selection.from + image.nodeSize).scrollIntoView())
            return true
          }
        }
        if (event.key === 'ArrowLeft' && view.state.selection.empty) {
          const image = view.state.selection.$from.nodeBefore
          if (image?.type.name === 'image') {
            event.preventDefault()
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.from - image.nodeSize)))
            return true
          }
        }
        if (event.key === 'ArrowRight' && view.state.selection.empty) {
          const image = view.state.selection.$from.nodeAfter
          if (image?.type.name === 'image') {
            event.preventDefault()
            const afterImage = view.state.selection.from + image.nodeSize
            placeAfterImage(view, afterImage)
            return true
          }
        }
        if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
          const currentEditor = editorInstanceRef.current
          if (!currentEditor) return false
          const handled = event.shiftKey
            ? outdentCurrentListItem(currentEditor)
            : indentCurrentListItem(currentEditor)
          if (handled) event.preventDefault()
          return handled
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          const { $from } = view.state.selection
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            const node = $from.node(depth)
            if (node.type.name !== 'taskItem') continue
            const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
            if (blockId) pendingBoundTaskCommitIdsRef.current.add(blockId)
            break
          }
        }
        if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey
          && !event.shiftKey && !event.isComposing) {
          const { doc, selection } = view.state
          const firstBlock = doc.firstChild
          // ProseMirror keeps at least one top-level block. Its default
          // Backspace command therefore cannot remove an empty first block.
          // When another real block follows it, explicitly remove that empty
          // first line and move the caret to the new document start.
          if (selection.empty && selection.from === 1 && doc.childCount > 1
            && firstBlock?.isTextblock && firstBlock.content.size === 0) {
            event.preventDefault()
            const transaction = view.state.tr.delete(0, firstBlock.nodeSize)
            transaction.setSelection(TextSelection.atStart(transaction.doc))
            view.dispatch(transaction.scrollIntoView())
            return true
          }
        }
        if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false
        const targetKind = event.key === '8' ? 'bulletList'
          : event.key === '7' ? 'orderedList'
            : event.key === '9' ? 'taskList' : null
        const currentEditor = editorInstanceRef.current
        if (!targetKind || !currentEditor) return false
        event.preventDefault()
        toggleListKind(currentEditor, targetKind)
        return true
      },
      handleDOMEvents: {
        compositionstart: () => {
          compositionActiveRef.current = true
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current)
            saveTimerRef.current = null
            compositionChangedRef.current = true
          }
          if (compositionEndFrameRef.current !== null) window.cancelAnimationFrame(compositionEndFrameRef.current)
          compositionEndFrameRef.current = null
          return false
        },
        compositionend: (view) => {
          if (compositionEndFrameRef.current !== null) window.cancelAnimationFrame(compositionEndFrameRef.current)
          let settleAttempts = 0
          // Chromium can emit compositionend before ProseMirror clears its
          // composing flag and commits the final transaction. Keep all React
          // state updates and autosave work paused until both layers agree the
          // composition has ended; one animation frame is not always enough.
          const finishComposition = (): void => {
            compositionEndFrameRef.current = null
            if (view.composing && settleAttempts < 30) {
              settleAttempts += 1
              compositionEndFrameRef.current = window.requestAnimationFrame(finishComposition)
              return
            }
            compositionActiveRef.current = false
            if (pendingReferenceNotificationRef.current) {
              pendingReferenceNotificationRef.current = false
              notifyReferenceRelationsChanged()
            }
            const currentEditor = editorInstanceRef.current
            if (!compositionChangedRef.current || !currentEditor) return
            compositionChangedRef.current = false
            processDocumentUpdate(currentEditor)
          }
          compositionEndFrameRef.current = window.requestAnimationFrame(finishComposition)
          return false
        }
      },
      handlePaste: (view, event) => {
        const internalMatch = INTERNAL_BLOCK_CLIPBOARD_PATTERN.exec(event.clipboardData?.getData('text/html') || '')
        const internalBlocks = internalMatch ? decodeClipboardBlocks(internalMatch[1]) : null
        if (internalBlocks?.length) {
          try {
            const nodes = internalBlocks.map((block) => view.state.schema.nodeFromJSON(withoutBlockIds(block)))
            event.preventDefault()
            view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0)).scrollIntoView())
            view.focus()
            return true
          } catch { /* Fall back to the ordinary HTML or text clipboard payload. */ }
        }
        const imageFile = Array.from(event.clipboardData?.files || []).find((file) => file.type.startsWith('image/'))
        if (imageFile) {
          event.preventDefault()
          setImageUploading(true)
          setImageError(false)
          void Promise.all([
            imageFile.arrayBuffer().then((buffer) => workspaceRepository.saveNoteImage(new Uint8Array(buffer), imageFile.type)),
            initialSizingForImageFile(imageFile, view)
          ]).then(([src, sizing]) => {
              const node = view.state.schema.nodes.image?.create({ src, ...sizing })
              if (node) insertNoteImageNode(view, node)
              view.focus()
            }).catch(() => setImageError(true)).finally(() => setImageUploading(false))
          return true
        }
        const text = event.clipboardData?.getData('text/plain').trim() || ''
        const match = BLOCK_REFERENCE_PATTERN.exec(text)
        if (!match) return false
        const targetType = match[2]
        if (targetType !== 'note' && targetType !== 'note_block' && targetType !== 'card') return false
        event.preventDefault()
        const referenceNode = view.state.schema.nodes.entityReference?.create({ targetType, targetId: decodeURIComponent(match[3]), label: match[1] })
        if (!referenceNode) return false
        view.dispatch(view.state.tr.replaceSelectionWith(referenceNode).insertText(' '))
        view.focus()
        return true
      },
      handleDrop: (view, event) => {
        const imageFile = Array.from(event.dataTransfer?.files || []).find((file) => file.type.startsWith('image/'))
        if (!imageFile) return false
        event.preventDefault()
        const dropPosition = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        setImageUploading(true)
        setImageError(false)
        void Promise.all([
          imageFile.arrayBuffer().then((buffer) => workspaceRepository.saveNoteImage(new Uint8Array(buffer), imageFile.type)),
          initialSizingForImageFile(imageFile, view)
        ]).then(([src, sizing]) => {
            const node = view.state.schema.nodes.image?.create({ src, ...sizing })
            if (!node) return
            insertNoteImageNode(view, node, dropPosition)
            view.focus()
          }).catch(() => setImageError(true)).finally(() => setImageUploading(false))
        return true
      },
      handleClickOn: (view, _pos, node, nodePos, event) => {
        if (node.type.name === 'taskItem') {
          const target = event.target as HTMLElement
          if (!target.closest('.note-task-binding-action')) return false
          const item = target.closest<HTMLElement>('li[data-type="taskItem"]')
          if (!item) return false
          const rect = item.getBoundingClientRect()
          event.preventDefault()
          const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
          const taskId = typeof node.attrs.boundTaskId === 'string' ? node.attrs.boundTaskId : ''
          if (!blockId) return false
          const text = taskItemPrimaryText(node)
          setTaskBindingPicker(null)
          setTaskBindingMenu((current) => current?.blockId === blockId ? null : ({
            blockId, taskId: taskId || null, text,
            title: typeof node.attrs.boundTaskTitle === 'string' && node.attrs.boundTaskTitle
              ? node.attrs.boundTaskTitle : text || localize('未命名待办', 'Untitled todo'),
            anchor: rect
          }))
          return true
        }
        if (node.type.name !== 'image') return false
        const afterImage = nodePos + node.nodeSize
        placeAfterImage(view, afterImage)
        return true
      }
    },
    onCreate: ({ editor: createdEditor }) => {
      editorInstanceRef.current = createdEditor
      observedDocumentRef.current = createdEditor.state.doc
      captureBoundTaskChecks(createdEditor, false)
      refreshDocumentOutline(createdEditor)
    },
    onUpdate: ({ editor: updatedEditor }) => {
      const previousDocument = observedDocumentRef.current
      if (previousDocument?.eq(updatedEditor.state.doc)) return
      if (previousDocument && !applyingBoundTaskStateRef.current && !resolvingEmptyTaskItemsRef.current
        && !compositionActiveRef.current && !updatedEditor.view.composing && !pendingTaskDeletionConfirmationRef.current) {
        const previousBindings = boundTaskBindingsInDocument(previousDocument)
        const nextBindings = boundTaskBindingsInDocument(updatedEditor.state.doc)
        const removedBindings = [...previousBindings].flatMap(([taskId, blockId]) => nextBindings.has(taskId)
          ? [] : [{ taskId, blockId }])
        if (removedBindings.length) {
          const requestedDocument = updatedEditor.state.doc
          const removalPosition = updatedEditor.state.selection.from
          applyingBoundTaskStateRef.current = true
          updatedEditor.view.dispatch(updatedEditor.state.tr.replaceWith(
            0,
            updatedEditor.state.doc.content.size,
            previousDocument.content
          ))
          applyingBoundTaskStateRef.current = false
          observedDocumentRef.current = previousDocument
          pendingTaskDeletionConfirmationRef.current = true
          updatedEditor.setEditable(false)
          void (async () => {
            const confirmed = await showAppConfirm({
              title: localize('删除待办及对应任务？', 'Delete todo and linked task?'),
              message: removedBindings.length === 1
                ? localize('这个待办已生成任务。确认后，待办和对应任务会一起移到已删除。', 'This todo has a linked task. Confirming moves both the todo and its task to Deleted.')
                : localize(`这些待办已生成 ${removedBindings.length} 张任务。确认后，待办和对应任务会一起移到已删除。`, `These todos have ${removedBindings.length} linked tasks. Confirming moves the todos and their tasks to Deleted.`),
              confirmLabel: localize('删除', 'Delete'),
              cancelLabel: localize('取消', 'Cancel'),
              danger: true,
              returnFocus: () => editorInstanceRef.current?.view.dom || null
            })
            if (!confirmed) return
            try {
              await commitTodoRemoval(updatedEditor, requestedDocument, previousDocument, removedBindings,
                removalPosition)
            } catch (error) {
              console.error('Delete bound note todo failed', error)
              await showAppAlert({
                title: localize('删除失败', 'Delete failed'),
                message: localize('未能同时删除待办和对应任务，请重试。', 'The todo and its linked task could not be deleted together. Please try again.')
              })
            } finally {
              pendingTaskDeletionConfirmationRef.current = false
              updatedEditor.setEditable(true)
              updatedEditor.commands.focus()
            }
          })()
          return
        }
      }
      observedDocumentRef.current = updatedEditor.state.doc
      if (compositionActiveRef.current || updatedEditor.view.composing) {
        compositionChangedRef.current = true
        return
      }
      processDocumentUpdate(updatedEditor)
    },
    onSelectionUpdate: ({ editor: updatedEditor }) => {
      if (compositionActiveRef.current || updatedEditor.view.composing) return
      refreshSlashMenu(updatedEditor)
      refreshSelectionMenu(updatedEditor)
      refreshActiveHeading(updatedEditor)
    },
    onBlur: ({ editor: blurredEditor }) => {
      window.setTimeout(() => setSlashMenu(null), 120)
      const { $from } = blurredEditor.state.selection
      let focusedTaskBlockId: string | null = null
      for (let depth = $from.depth; depth > 0; depth -= 1) {
        const node = $from.node(depth)
        if (node.type.name !== 'taskItem') continue
        focusedTaskBlockId = typeof node.attrs.id === 'string' ? node.attrs.id : null
        break
      }
      finalizeTaskItemsRef.current(blurredEditor, focusedTaskBlockId)
    }
  }, [commitTodoRemoval, noteId])
  editorInstanceRef.current = editor

  const reloadConflictingDocument = useCallback((): void => {
    setSaveState('saving')
    dirtyRef.current = false
    window.dispatchEvent(new CustomEvent('yishankanban:note-editor-mode-changed', { detail: { noteId } }))
  }, [noteId])

  const keepCurrentConflictingDocument = useCallback(async (): Promise<void> => {
    if (!editor) return
    const confirmed = await showAppConfirm({
      title: localize('保留当前内容？', 'Keep current content?'),
      message: localize('这会以当前编辑器中的内容覆盖数据库里的较新版本。覆盖前仍可在版本历史中恢复旧内容。',
        'This replaces the newer database version with the content in this editor. The older content remains recoverable from version history.'),
      confirmLabel: localize('保留当前内容', 'Keep current'),
      cancelLabel: localize('取消', 'Cancel'),
      returnFocus: () => editor.view.dom
    })
    if (!confirmed) return
    setSaveState('saving')
    try {
      const latest = await workspaceRepository.loadNoteDocument(noteId)
      revisionRef.current = latest.revision
      const saveInput = buildSaveInput(editor)
      const saved = await saveDocument(saveInput)
      acknowledgeCreatedBoundTasks(saveInput)
      revisionRef.current = saved.revision
      dirtyRef.current = false
      setSaveState('saved')
      notifyReferenceRelationsChanged()
    } catch (error) {
      setSaveState(isNoteVersionConflict(error) ? 'conflict' : 'error')
    }
  }, [acknowledgeCreatedBoundTasks, buildSaveInput, editor, noteId, saveDocument])

  useEffect(() => {
    if (!autoFocusAtEnd || !editor || initialFocusAppliedRef.current) return
    initialFocusAppliedRef.current = true
    // Wait until EditorContent has committed its DOM before moving the caret.
    const frame = window.requestAnimationFrame(() => {
      if (!editor.isDestroyed) focusEditorAtDocumentEnd(editor)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [autoFocusAtEnd, editor])

  useEffect(() => () => {
    if (compositionEndFrameRef.current !== null) window.cancelAnimationFrame(compositionEndFrameRef.current)
    compositionEndFrameRef.current = null
    compositionActiveRef.current = false
    compositionChangedRef.current = false
    pendingReferenceNotificationRef.current = false
    if (boundTaskSyncFrameRef.current !== null) window.cancelAnimationFrame(boundTaskSyncFrameRef.current)
    boundTaskSyncFrameRef.current = null
    editorInstanceRef.current = null
    pendingBoundTaskCardsRef.current.clear()
    pendingCreatedBoundTasksRef.current.clear()
    for (const timer of boundTaskSyncTimersRef.current.values()) window.clearTimeout(timer)
    boundTaskSyncTimersRef.current.clear()
    syncingBoundTaskBlockIdsRef.current.clear()
    creatingBoundTaskIdsRef.current.clear()
    pendingBoundTaskCommitIdsRef.current.clear()
    finalizeTaskItemsRef.current = () => undefined
  }, [])

  useEffect(() => {
    if (outlineOpen && editor) refreshDocumentOutline(editor)
  }, [editor, outlineOpen, refreshDocumentOutline])

  const updateBoundTaskNode = useCallback((blockId: string, attributes: Record<string, unknown>): void => {
    if (!editor) return
    let target: { pos: number; attrs: Record<string, unknown> } | null = null
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'taskItem' && node.attrs.id === blockId) {
        target = { pos, attrs: node.attrs as Record<string, unknown> }
        return false
      }
      return true
    })
    if (!target) return
    const found = target as { pos: number; attrs: Record<string, unknown> }
    if (Object.entries(attributes).every(([key, value]) => found.attrs[key] === value)) return
    applyingBoundTaskStateRef.current = true
    editor.view.dispatch(editor.state.tr.setNodeMarkup(found.pos, undefined, { ...found.attrs, ...attributes }))
    applyingBoundTaskStateRef.current = false
    if (typeof attributes.boundTaskId === 'string' && attributes.boundTaskId) {
      setTaskBindingMenu((current) => current?.blockId === blockId
        ? { ...current, taskId: attributes.boundTaskId as string,
            title: typeof attributes.boundTaskTitle === 'string' ? attributes.boundTaskTitle : current.title }
        : current)
    }
    // The dispatch above is intentionally ignored by the generic update hook
    // while the guard is active. Submit the resulting document once after the
    // guard is released so a newly-created task binding is not merely an
    // in-memory editor attribute that disappears on note reload.
    processDocumentUpdate(editor)
  }, [editor, processDocumentUpdate])

  const synchronizeBoundTaskItems = useCallback((currentEditor: NonNullable<ReturnType<typeof useEditor>>): void => {
    if (applyingBoundTaskStateRef.current || compositionActiveRef.current || currentEditor.view.composing) return
    // ProseMirror copies node attributes when Enter splits a task item. That is
    // correct for presentation attributes such as `checked`, but a persisted
    // task binding belongs to exactly one stable block id. Without normalizing
    // here, every item split from a bound todo can inherit the same task id and
    // later edits make all of those todos appear to control one task.
    const bindings = new Map<string, Array<{ blockId: string; pos: number; attrs: Record<string, unknown> }>>()
    currentEditor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'taskItem') return true
      const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
      const taskId = typeof node.attrs.boundTaskId === 'string' ? node.attrs.boundTaskId : ''
      if (!blockId || !taskId) return true
      const entries = bindings.get(taskId) || []
      entries.push({ blockId, pos, attrs: node.attrs as Record<string, unknown> })
      bindings.set(taskId, entries)
      return true
    })
    const duplicateBindings: Array<{ pos: number; attrs: Record<string, unknown> }> = []
    for (const [taskId, entries] of bindings) {
      if (entries.length < 2) continue
      const sourceBlockId = boundTaskCardsRef.current.get(taskId)?.sourceNoteBlockId
      const keeper = sourceBlockId ? entries.find((entry) => entry.blockId === sourceBlockId) || entries[0] : entries[0]
      for (const entry of entries) if (entry !== keeper) duplicateBindings.push(entry)
    }
    if (duplicateBindings.length) {
      applyingBoundTaskStateRef.current = true
      let transaction = currentEditor.state.tr
      for (const duplicate of duplicateBindings) transaction = transaction.setNodeMarkup(duplicate.pos, undefined, {
        ...duplicate.attrs,
        boundTaskId: null,
        boundTaskTitle: null,
        bindingState: 'active'
      })
      currentEditor.view.dispatch(transaction)
      applyingBoundTaskStateRef.current = false
      // Persist the repaired one-block/one-task relation and immediately run
      // normal creation for the newly-unbound todo items.
      processDocumentUpdate(currentEditor)
      return
    }
    const liveBlockIds = new Set<string>()
    const handledTaskIds = new Set<string>()
    currentEditor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'taskItem') return true
      const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
      const text = taskItemPrimaryText(node)
      const parentTaskId = parentBoundTaskIdAt(currentEditor.state.doc, pos)
      if (!blockId) return true
      liveBlockIds.add(blockId)
      const taskId = typeof node.attrs.boundTaskId === 'string' ? node.attrs.boundTaskId : ''
      const shouldCommit = pendingBoundTaskCommitIdsRef.current.delete(blockId)
      if (!shouldCommit) return true
      if (!text) return true
      if (!taskId) {
        // Later keystrokes must not cancel the creation timer scheduled by the
        // first non-empty update. The timer reads the latest document text.
        if (!onCreateBoundTask || creatingBoundTaskIdsRef.current.has(blockId)) return true
        creatingBoundTaskIdsRef.current.add(blockId)
        const timer = window.setTimeout(async () => {
          boundTaskSyncTimersRef.current.delete(blockId)
          let latestText = text
          let latestParentTaskId = parentTaskId
          currentEditor.state.doc.descendants((latestNode, latestPos) => {
            if (latestNode.type.name !== 'taskItem' || latestNode.attrs.id !== blockId) return true
            latestText = taskItemPrimaryText(latestNode)
            latestParentTaskId = parentBoundTaskIdAt(currentEditor.state.doc, latestPos)
            return false
          })
          const fields = taskFieldsFromTodoText(latestText)
          const created = latestText ? await onCreateBoundTask(fields.title, fields.content, blockId, latestParentTaskId) : null
          if (created) {
            pendingCreatedBoundTasksRef.current.set(created.id, created)
            boundTaskCardsRef.current.set(created.id, created)
            updateBoundTaskNode(blockId, {
              boundTaskId: created.id,
              boundTaskTitle: created.title,
              reopenStatus: created.status === 'done' ? 'staged' : created.status,
              checked: created.status === 'done',
              bindingState: 'active'
            })
          }
          creatingBoundTaskIdsRef.current.delete(blockId)
        }, SAVE_DELAY_MS + 150)
        boundTaskSyncTimersRef.current.set(blockId, timer)
        return true
      }
      const previousTimer = boundTaskSyncTimersRef.current.get(blockId)
      if (previousTimer !== undefined) window.clearTimeout(previousTimer)
      boundTaskSyncTimersRef.current.delete(blockId)
      const card = boundTaskCardsRef.current.get(taskId)
      if (!card) return true
      if ((card.sourceNoteId && card.sourceNoteId !== noteId)
        || (card.sourceNoteBlockId && card.sourceNoteBlockId !== blockId)
        || handledTaskIds.has(taskId)) return true
      handledTaskIds.add(taskId)
      const desiredParentId = parentTaskId || boundTaskRootParentId
      if (onMoveBoundTask && card.parentId !== desiredParentId) {
        void onMoveBoundTask(taskId, parentTaskId).then((moved) => {
          if (moved) boundTaskCardsRef.current.set(taskId, { ...card, parentId: desiredParentId })
        })
      }
      const fields = taskFieldsFromTodoText(text)
      if (fields.title === card.title && fields.content === card.content) return true
      // The note block is the source side of this binding. Queue the task
      // projection now, but submit it only after the note document commit that
      // contains this text succeeds.
      pendingBoundTaskContentMutationsRef.current.set(taskId, {
        blockId,
        title: fields.title,
        content: fields.content
      })
      return true
    })
    for (const blockId of pendingBoundTaskCommitIdsRef.current) if (!liveBlockIds.has(blockId)) pendingBoundTaskCommitIdsRef.current.delete(blockId)
    for (const [blockId, timer] of boundTaskSyncTimersRef.current) {
      if (liveBlockIds.has(blockId)) continue
      window.clearTimeout(timer)
      boundTaskSyncTimersRef.current.delete(blockId)
      creatingBoundTaskIdsRef.current.delete(blockId)
    }
  }, [boundTaskRootParentId, noteId, onCreateBoundTask, onMoveBoundTask, processDocumentUpdate, updateBoundTaskNode])

  useEffect(() => {
    synchronizeBoundTasksRef.current = synchronizeBoundTaskItems
    if (editor) {
      editor.state.doc.descendants((node) => {
        if (node.type.name !== 'taskItem') return true
        const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
        const taskId = typeof node.attrs.boundTaskId === 'string' ? node.attrs.boundTaskId : ''
        if (blockId && !taskId && taskItemPrimaryText(node)) pendingBoundTaskCommitIdsRef.current.add(blockId)
        return true
      })
      synchronizeBoundTaskItems(editor)
    }
    return () => { synchronizeBoundTasksRef.current = () => undefined }
  }, [editor, synchronizeBoundTaskItems])

  useEffect(() => {
    if (!editor) return
    finalizeTaskItemsRef.current = (currentEditor, focusedTaskBlockId): void => {
      if (!focusedTaskBlockId || resolvingEmptyTaskItemsRef.current
        || compositionActiveRef.current || currentEditor.view.composing) return
      const emptyItems: Array<{ blockId: string; taskId: string; pos: number; nodeSize: number; hasChildren: boolean }> = []
      currentEditor.state.doc.descendants((node, pos) => {
        if (node.type.name !== 'taskItem') return true
        const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
        if (!blockId) return true
        if (taskItemPrimaryText(node)) pendingBoundTaskCommitIdsRef.current.add(blockId)
        else if (blockId === focusedTaskBlockId) emptyItems.push({
          blockId,
          taskId: typeof node.attrs.boundTaskId === 'string' ? node.attrs.boundTaskId : '',
          pos,
          nodeSize: node.nodeSize,
          hasChildren: node.childCount > 1
        })
        return true
      })
      synchronizeBoundTasksRef.current(currentEditor)
      if (!emptyItems.length) return
      resolvingEmptyTaskItemsRef.current = true
      void (async () => {
        for (const empty of emptyItems) {
          if (!empty.taskId) {
            if (empty.hasChildren) {
              await showAppAlert({
                title: localize('待办内容不能为空', 'Todo text cannot be empty'),
                message: localize('这个空白待办下面还有子项，请填写内容或先调整子项。', 'This empty todo has child items. Enter text or move its children first.')
              })
              continue
            }
            let found: { pos: number; nodeSize: number } | null = null
            currentEditor.state.doc.descendants((node, pos) => {
              if (node.type.name === 'taskItem' && node.attrs.id === empty.blockId) {
                found = { pos, nodeSize: node.nodeSize }
                return false
              }
              return true
            })
            if (found) {
              const target = found as { pos: number; nodeSize: number }
              currentEditor.view.dispatch(currentEditor.state.tr.delete(target.pos, target.pos + target.nodeSize))
            }
            continue
          }
          const confirmed = await showAppConfirm({
            title: localize('删除空白待办？', 'Delete empty todo?'),
            message: empty.hasChildren
              ? localize('这个待办内容为空，且包含子待办。删除后，对应任务和这些待办结构也会一起删除。', 'This todo is empty and has child todos. Deleting it also deletes the linked task and this todo structure.')
              : localize('这个待办内容为空。是否将待办及对应任务一起移到已删除？', 'This todo is empty. Move both the todo and its linked task to Deleted?'),
            confirmLabel: localize('删除', 'Delete'),
            cancelLabel: localize('恢复原内容', 'Restore previous text'),
            danger: true,
            returnFocus: () => editorInstanceRef.current?.view.dom || null
          })
          if (!confirmed) {
            const cached = boundTaskCardsRef.current.get(empty.taskId)
            const context = cached ? null : await workspaceRepository.loadCardContext(empty.taskId).catch(() => null)
            const card = cached || context?.board.cards.find((candidate) => candidate.id === empty.taskId)
            const restoredText = card ? todoTextFromTask(card, '') : localize('未命名待办', 'Untitled todo')
            let textFrom = -1
            currentEditor.state.doc.descendants((node, pos) => {
              if (node.type.name !== 'taskItem' || node.attrs.id !== empty.blockId) return true
              node.descendants((child, offset) => {
                if (textFrom >= 0 || !child.isTextblock) return textFrom < 0
                textFrom = pos + 1 + offset + 1
                return false
              })
              return false
            })
            if (textFrom >= 0) currentEditor.view.dispatch(currentEditor.state.tr.insertText(restoredText, textFrom, textFrom))
            continue
          }
          let found: { pos: number; nodeSize: number } | null = null
          currentEditor.state.doc.descendants((node, pos, parent, index) => {
            if (node.type.name === 'taskItem' && node.attrs.id === empty.blockId) {
              found = parent?.type.name === 'taskList' && parent.childCount === 1 && index === 0
                ? { pos: pos - 1, nodeSize: parent.nodeSize }
                : { pos, nodeSize: node.nodeSize }
              return false
            }
            return true
          })
          if (found) {
            const target = found as { pos: number; nodeSize: number }
            const previousDocument = currentEditor.state.doc
            const requestedDocument = currentEditor.state.tr.delete(target.pos, target.pos + target.nodeSize).doc
            await commitTodoRemoval(currentEditor, requestedDocument, previousDocument, [{
              taskId: empty.taskId,
              blockId: empty.blockId
            }], target.pos)
          }
        }
      })().catch(async (error) => {
        console.error('Resolve empty note todo failed', error)
        await showAppAlert({
          title: localize('待办处理失败', 'Could not update todo'),
          message: localize('空白待办未能安全处理，请恢复内容后重试。', 'The empty todo could not be handled safely. Restore its text and try again.')
        })
      }).finally(() => {
        resolvingEmptyTaskItemsRef.current = false
      })
    }
    return () => { finalizeTaskItemsRef.current = () => undefined }
  }, [commitTodoRemoval, editor])

  const applyBoundTaskCard = useCallback((card: BoardCard, preserveEditorText = false): void => {
    if (!editor) return
    boundTaskCardsRef.current.set(card.id, card)
    if (compositionActiveRef.current || editor.view.composing) {
      pendingBoundTaskCardsRef.current.set(card.id, card)
      return
    }
    const updates: Array<{ pos: number; attrs: Record<string, unknown>; textFrom: number; textTo: number; text: string }> = []
    let matchedBinding = false
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'taskItem' || node.attrs.boundTaskId !== card.id) return true
      const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : ''
      if ((card.sourceNoteId && card.sourceNoteId !== noteId)
        || (card.sourceNoteBlockId && card.sourceNoteBlockId !== blockId)
        || matchedBinding) return true
      matchedBinding = true
      const selection = editor.state.selection
      const selectionInsideItem = selection.from >= pos && selection.to <= pos + node.nodeSize
      // Updating task-item attributes uses setNodeMarkup on the <li> itself.
      // Chromium may rebuild that DOM node and move a selection inside it to
      // the line end even when we deliberately preserve its text. Do not send
      // any asynchronous transaction to the item that currently owns the
      // caret (or to an item whose update was deferred during IME composition).
      if (preserveEditorText || editor.view.hasFocus() && selectionInsideItem) return true
      if (card.lifecycleStatus === 'deleted' || card.status === 'deleted') {
        updates.push({ pos, textFrom: -1, textTo: -1, text: '', attrs: {
          ...node.attrs, boundTaskId: null, boundTaskTitle: card.title, bindingState: 'deleted'
        } })
        return true
      }
      const checked = card.status === 'done'
      const statusChanged = card.status !== 'done' && node.attrs.reopenStatus !== card.status
      const previousText = taskItemPrimaryText(node)
      // A task item is the typing authority while its debounce or write is
      // pending. A local card-save event contains the older text captured when
      // that request started and must not overwrite characters typed since.
      // The same rule applies whenever the caret is inside this item: replacing
      // its whole text block maps ProseMirror's selection to the replacement
      // boundary, which is why the caret appeared to jump to the line end.
      const hasPendingLocalText = [...pendingBoundTaskContentMutationsRef.current.values()].some((mutation) => mutation.blockId === blockId)
        || boundTaskSyncTimersRef.current.has(blockId)
        || syncingBoundTaskBlockIdsRef.current.has(blockId)
      const nextText = hasPendingLocalText ? previousText : todoTextFromTask(card, previousText)
      let textFrom = -1
      let textTo = -1
      node.descendants((child, offset) => {
        if (textFrom >= 0 || !child.isTextblock) return textFrom < 0
        textFrom = pos + 1 + offset + 1
        textTo = textFrom + child.content.size
        return false
      })
      if (node.attrs.checked === checked && node.attrs.boundTaskTitle === card.title && !statusChanged
        && previousText === nextText) return true
      updates.push({
        pos,
        textFrom,
        textTo,
        text: nextText,
        attrs: {
          ...node.attrs,
          checked,
          boundTaskTitle: card.title,
          bindingState: 'active',
          ...(card.status !== 'done' ? { reopenStatus: card.status } : {})
        }
      })
      return true
    })
    if (!updates.length) return
    applyingBoundTaskStateRef.current = true
    let transaction = editor.state.tr
    // Apply from the end so replacing text cannot invalidate positions of
    // earlier task items in the same document transaction.
    for (const update of [...updates].sort((left, right) => right.pos - left.pos)) {
      if (update.textFrom >= 0 && update.textTo >= update.textFrom) {
        transaction = transaction.insertText(update.text, update.textFrom, update.textTo)
      }
      transaction = transaction.setNodeMarkup(update.pos, undefined, update.attrs)
    }
    editor.view.dispatch(transaction)
    applyingBoundTaskStateRef.current = false
  }, [editor, noteId])

  useEffect(() => {
    if (!editor) return
    const flushAfterComposition = (): void => {
      window.requestAnimationFrame(() => {
        if (compositionActiveRef.current || editor.view.composing) return
        const pending = [...pendingBoundTaskCardsRef.current.values()]
        pendingBoundTaskCardsRef.current.clear()
        // These mutations arrived while the browser owned an unfinished IME
        // composition. They may update binding/status metadata after commit,
        // but their older text must never replace the just-committed line or
        // ProseMirror will map the caret to that line's end.
        for (const card of pending) applyBoundTaskCard(card, true)
      })
    }
    editor.view.dom.addEventListener('compositionend', flushAfterComposition)
    return () => editor.view.dom.removeEventListener('compositionend', flushAfterComposition)
  }, [applyBoundTaskCard, editor])

  useEffect(() => {
    if (!editor) return
    const taskIds = new Set<string>()
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'taskItem' && typeof node.attrs.boundTaskId === 'string' && node.attrs.boundTaskId) taskIds.add(node.attrs.boundTaskId)
      return true
    })
    for (const taskId of taskIds) void workspaceRepository.loadCardContext(taskId)
      .then((context) => { const card = context?.board.cards.find((candidate) => candidate.id === taskId); if (card) applyBoundTaskCard(card) })
      .catch(() => undefined)
    const onCardEntitiesRefreshed = (event: Event): void => {
      const cards = (event as CustomEvent<BoardCard[]>).detail || []
      cards.filter((card) => taskIds.has(card.id)).forEach((card) => applyBoundTaskCard(card))
    }
    window.addEventListener('yishankanban:card-entities-refreshed', onCardEntitiesRefreshed)
    const onSourceNoteSynced = (event: Event): void => {
      const detail = (event as CustomEvent<{ noteId?: string; revision?: number }>).detail
      if (detail?.noteId === noteId && Number.isInteger(detail.revision)) revisionRef.current = detail.revision as number
    }
    const onNoteDocumentSaved = (event: Event): void => {
      const detail = (event as CustomEvent<{ noteId?: string; revision?: number }>).detail
      // A clean duplicate editor (for example, Notes view behind an edit
      // popup) may safely advance to the shared committed revision. A dirty
      // editor must keep its old revision so a genuine concurrent edit still
      // becomes an explicit conflict instead of silently overwriting content.
      if (!dirtyRef.current && detail?.noteId === noteId && Number.isInteger(detail.revision)) {
        revisionRef.current = Math.max(revisionRef.current, detail.revision as number)
      }
    }
    window.addEventListener('yishankanban:source-note-synced', onSourceNoteSynced)
    window.addEventListener('yishankanban:note-document-saved', onNoteDocumentSaved)
    const onBindingCreated = (event: Event): void => {
      const detail = (event as CustomEvent<{ noteId: string; blockId: string; taskId: string; title: string; status: BoardCard['status'] }>).detail
      if (!detail || detail.noteId !== noteId) return
      updateBoundTaskNode(detail.blockId, {
        boundTaskId: detail.taskId, boundTaskTitle: detail.title,
        reopenStatus: detail.status === 'done' ? 'staged' : detail.status, checked: detail.status === 'done', bindingState: 'active'
      })
    }
    window.addEventListener('yishankanban:note-task-binding-created', onBindingCreated)
    return () => {
      window.removeEventListener('yishankanban:card-entities-refreshed', onCardEntitiesRefreshed)
      window.removeEventListener('yishankanban:source-note-synced', onSourceNoteSynced)
      window.removeEventListener('yishankanban:note-document-saved', onNoteDocumentSaved)
      window.removeEventListener('yishankanban:note-task-binding-created', onBindingCreated)
    }
  }, [applyBoundTaskCard, editor, noteId, updateBoundTaskNode])

  const bindTask = useCallback((target: NoteReferenceTarget): void => {
    const picker = taskBindingPicker
    if (!picker || target.targetType !== 'card') return
    void workspaceRepository.loadCardContext(target.targetId).then((context) => {
      const card = context?.board.cards.find((candidate) => candidate.id === target.targetId)
      if (!card || card.cardType !== 'task') return
      updateBoundTaskNode(picker.blockId, {
        boundTaskId: card.id,
        boundTaskTitle: card.title,
        reopenStatus: card.status === 'done' ? 'staged' : card.status,
        checked: card.status === 'done',
        bindingState: 'active'
      })
      setTaskBindingPicker(null)
    }).catch(() => setTaskBindingPicker(null))
  }, [taskBindingPicker, updateBoundTaskNode])

  const locateBlocks = useCallback((ids: string[]): LocatedBlock[] => {
    if (!editor || !ids.length) return []
    const wanted = new Set(ids)
    const values: LocatedBlock[] = []
    editor.state.doc.descendants((node, pos) => {
      const id = typeof node.attrs.id === 'string' ? node.attrs.id : ''
      if (id && wanted.has(id)) values.push({ id, pos, node, parent: editor.state.doc.resolve(pos).parent })
      return true
    })
    return values.sort((left, right) => left.pos - right.pos)
  }, [editor, documentVersion])

  const focusBlock = useCallback((blockId: string): void => {
    if (!editor) return
    const target = locateBlocks([blockId])[0]
    if (!target) return
    const path: FocusedBlock['path'] = []
    editor.state.doc.descendants((node, pos) => {
      const id = typeof node.attrs.id === 'string' ? node.attrs.id : ''
      if (!id || pos > target.pos || pos + node.nodeSize < target.pos + target.node.nodeSize) return true
      const label = node.textContent.trim().slice(0, 36)
        || localize(({ bulletList: '无序列表', orderedList: '有序列表', taskList: '待办列表', listItem: '列表项', taskItem: '待办项', image: '图片' } as Record<string, string>)[node.type.name] || '内容块', node.type.name)
      path.push({ id, label })
      return true
    })
    if (!path.some((item) => item.id === target.id)) {
      path.push({ id: target.id, label: target.node.textContent.trim().slice(0, 36) || localize('内容块', 'Block') })
    }
    setFocusedBlock({ id: target.id, path })
    setBlockAction(null)
  }, [editor, locateBlocks])

  const openBlockMetadata = useCallback((): void => {
    if (!editor || !blockAction) return
    const node = editor.state.doc.nodeAt(blockAction.pos)
    if (!node) return
    setBlockMetadataEditor({
      blockId: blockAction.blockId,
      pos: blockAction.pos,
      anchor: blockAction.anchor,
      name: typeof node.attrs.blockName === 'string' ? node.attrs.blockName : '',
      aliases: Array.isArray(node.attrs.blockAliases) ? node.attrs.blockAliases.join(', ') : '',
      memo: typeof node.attrs.blockMemo === 'string' ? node.attrs.blockMemo : ''
    })
    setBlockAction(null)
  }, [blockAction, editor])

  const saveBlockMetadata = useCallback((): void => {
    if (!editor || !blockMetadataEditor) return
    const node = editor.state.doc.nodeAt(blockMetadataEditor.pos)
    if (!node || node.attrs.id !== blockMetadataEditor.blockId) {
      setBlockMetadataEditor(null)
      return
    }
    const aliases = [...new Set(blockMetadataEditor.aliases.split(/[,，]/).map((value) => value.trim()).filter(Boolean))].slice(0, 20)
    editor.view.dispatch(editor.state.tr.setNodeMarkup(blockMetadataEditor.pos, undefined, {
      ...node.attrs,
      blockName: blockMetadataEditor.name.trim().slice(0, 120) || null,
      blockAliases: aliases.map((alias) => alias.slice(0, 120)),
      blockMemo: blockMetadataEditor.memo.trim().slice(0, 1000) || null
    }))
    setBlockMetadataEditor(null)
    editor.commands.focus()
  }, [blockMetadataEditor, editor])

  useEffect(() => {
    if (!editor) return
    const root = editor.view.dom
    root.classList.toggle('note-block-focus-active', Boolean(focusedBlock))
    root.querySelectorAll('.note-block-focus-target').forEach((element) => element.classList.remove('note-block-focus-target'))
    if (!focusedBlock) return
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-id]'))
      .find((element) => element.dataset.id === focusedBlock.id)
    if (!target) {
      setFocusedBlock(null)
      return
    }
    target.classList.add('note-block-focus-target')
  }, [documentVersion, editor, focusedBlock])

  const toggleBlockSelection = useCallback((blockId: string): void => {
    if (!editor) return
    const target = locateBlocks([blockId])[0]
    if (!target) return
    setSelectedBlockIds((current) => {
      if (current.includes(blockId)) return current.filter((id) => id !== blockId)
      const existing = locateBlocks(current)
      if (existing.length && existing[0].parent !== target.parent) return [blockId]
      return [...current, blockId]
    })
    setMultiBlockCopyState('idle')
  }, [editor, locateBlocks])

  useEffect(() => {
    if (!editor) return
    const selected = new Set(selectedBlockIds)
    editor.view.dom.querySelectorAll<HTMLElement>('[data-id]').forEach((element) => {
      element.classList.toggle('note-block-multi-selected', selected.has(element.dataset.id || ''))
    })
  }, [documentVersion, editor, selectedBlockIds])

  const copySelectedBlocks = async (): Promise<void> => {
    const blocks = locateBlocks(selectedBlockIds)
    if (!blocks.length) return
    const json = blocks.map(({ node }) => node.toJSON())
    const fallbackText = blocks.map(({ node }) => node.textContent).filter(Boolean).join('\n\n')
    const markdown = editor?.markdown?.serialize({ type: 'doc', content: json }) || fallbackText
    try {
      const payload = encodeClipboardBlocks({ version: 1, blocks: json })
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([markdown], { type: 'text/plain' }),
          'text/html': new Blob([`<div data-yishankanban-note-blocks="${payload}"><pre>${escapeClipboardHtml(markdown)}</pre></div>`], { type: 'text/html' })
        })])
      } else await navigator.clipboard.writeText(markdown)
      setMultiBlockCopyState('copied')
    } catch { setMultiBlockCopyState('error') }
  }

  const duplicateSelectedBlocks = (): void => {
    if (!editor) return
    const blocks = locateBlocks(selectedBlockIds)
    if (!blocks.length || blocks.some((block) => block.parent !== blocks[0].parent)) return
    let transaction = editor.state.tr
    for (const block of [...blocks].reverse()) {
      const duplicate = editor.state.schema.nodeFromJSON(withoutBlockIds(block.node.toJSON()))
      transaction = transaction.insert(block.pos + block.node.nodeSize, duplicate)
    }
    editor.view.dispatch(transaction.scrollIntoView())
    editor.commands.focus()
    setSelectedBlockIds([])
  }

  const deleteSelectedBlocks = (): void => {
    if (!editor) return
    const blocks = locateBlocks(selectedBlockIds)
    if (!blocks.length || blocks.some((block) => block.parent !== blocks[0].parent)) return
    let transaction = editor.state.tr
    for (const block of [...blocks].reverse()) transaction = transaction.delete(block.pos, block.pos + block.node.nodeSize)
    editor.view.dispatch(transaction.scrollIntoView())
    editor.commands.focus()
    setSelectedBlockIds([])
  }

  const moveSelectedBlocks = (direction: 'up' | 'down'): void => {
    if (!editor) return
    const blocks = locateBlocks(selectedBlockIds)
    if (!blocks.length || blocks.some((block) => block.parent !== blocks[0].parent)) return
    const parent = blocks[0].parent
    const selected = new Set(selectedBlockIds)
    const children: ProseMirrorNode[] = []
    parent.forEach((child) => children.push(child))
    if (direction === 'up') {
      for (let index = 1; index < children.length; index += 1) {
        if (selected.has(String(children[index].attrs.id || '')) && !selected.has(String(children[index - 1].attrs.id || ''))) {
          [children[index - 1], children[index]] = [children[index], children[index - 1]]
        }
      }
    } else {
      for (let index = children.length - 2; index >= 0; index -= 1) {
        if (selected.has(String(children[index].attrs.id || '')) && !selected.has(String(children[index + 1].attrs.id || ''))) {
          [children[index], children[index + 1]] = [children[index + 1], children[index]]
        }
      }
    }
    const resolved = editor.state.doc.resolve(blocks[0].pos)
    const contentStart = resolved.start(resolved.depth)
    editor.view.dispatch(editor.state.tr.replaceWith(contentStart, contentStart + parent.content.size, Fragment.fromArray(children)).scrollIntoView())
    editor.commands.focus()
  }

  const convertSelectedTextBlocks = (type: TextBlockConversion): void => {
    if (!editor) return
    const blocks = locateBlocks(selectedBlockIds)
    if (!blocks.length || blocks.some((block) => block.parent !== blocks[0].parent)) return
    let transaction = editor.state.tr
    for (const block of blocks) {
      if (block.node.type.name !== 'paragraph' && block.node.type.name !== 'heading') continue
      const targetType = type === 'paragraph' ? editor.state.schema.nodes.paragraph : editor.state.schema.nodes.heading
      transaction = transaction.setNodeMarkup(block.pos, targetType, {
        id: block.node.attrs.id,
        ...(type === 'paragraph' ? {} : { level: Number(type.slice(-1)) })
      }, block.node.marks)
    }
    if (!transaction.docChanged) return
    editor.view.dispatch(transaction.scrollIntoView())
    editor.commands.focus()
  }


  const textMatches = useMemo<TextMatch[]>(() => {
    if (!editor || !findQuery) return []
    const matches: TextMatch[] = []
    const needle = findQuery.toLocaleLowerCase()
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return true
      const haystack = node.text.toLocaleLowerCase()
      let offset = 0
      while (offset <= haystack.length - needle.length) {
        const found = haystack.indexOf(needle, offset)
        if (found < 0) break
        matches.push({ from: pos + found, to: pos + found + findQuery.length })
        offset = found + Math.max(1, needle.length)
      }
      return true
    })
    return matches
  }, [documentVersion, editor, findQuery])

  const focusTextMatch = useCallback((index: number): void => {
    if (!editor || !textMatches.length) return
    const normalized = (index + textMatches.length) % textMatches.length
    const match = textMatches[normalized]
    setFindIndex(normalized)
    editor.chain().focus().setTextSelection(match).scrollIntoView().run()
  }, [editor, textMatches])

  useEffect(() => {
    if (!editor) return
    const onFindShortcut = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== 'f') return
      event.preventDefault()
      setFindOpen(true)
      window.setTimeout(() => findInputRef.current?.focus(), 0)
    }
    editor.view.dom.addEventListener('keydown', onFindShortcut)
    return () => editor.view.dom.removeEventListener('keydown', onFindShortcut)
  }, [editor])

  useEffect(() => {
    setFindIndex((current) => textMatches.length ? Math.min(current, textMatches.length - 1) : 0)
  }, [textMatches.length])

  useEffect(() => {
    if (!editor) return
    let active = true
    let syncFrame: number | null = null
    const saveFoldsSoon = (): void => {
      if (foldSaveTimerRef.current !== null) window.clearTimeout(foldSaveTimerRef.current)
      foldSaveTimerRef.current = window.setTimeout(() => {
        foldSaveTimerRef.current = null
        void workspaceRepository.saveNoteBlockFolds(noteId, [...collapsedListBlockIdsRef.current].sort())
      }, 400)
    }
    const syncListFolds = (): void => {
      if (!active) return
      editor.view.dom.querySelectorAll<HTMLElement>('li[data-id]').forEach((item) => {
        const blockId = item.dataset.id
        if (!blockId) return
        const nestedList = Array.from(item.children).find((child) => child.matches('ul, ol'))
          || item.querySelector<HTMLElement>(':scope > div > ul, :scope > div > ol')
        const existing = item.querySelector<HTMLButtonElement>(':scope > .note-block-list-fold-toggle')
        if (!nestedList) {
          item.classList.remove('note-block-list-foldable', 'note-block-list-collapsed')
          existing?.remove()
          return
        }
        item.classList.add('note-block-list-foldable')
        item.classList.toggle('note-block-list-collapsed', collapsedListBlockIdsRef.current.has(blockId))
        if (existing) {
          existing.setAttribute('aria-expanded', String(!collapsedListBlockIdsRef.current.has(blockId)))
          return
        }
        const button = document.createElement('button')
        button.type = 'button'
        button.contentEditable = 'false'
        button.className = 'note-block-list-fold-toggle'
        button.setAttribute('aria-label', localize('折叠或展开子列表', 'Collapse or expand nested list'))
        button.setAttribute('aria-expanded', String(!collapsedListBlockIdsRef.current.has(blockId)))
        button.addEventListener('pointerdown', (event) => { event.preventDefault(); event.stopPropagation() })
        button.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          const collapsed = collapsedListBlockIdsRef.current
          if (collapsed.has(blockId)) collapsed.delete(blockId)
          else collapsed.add(blockId)
          item.classList.toggle('note-block-list-collapsed', collapsed.has(blockId))
          button.setAttribute('aria-expanded', String(!collapsed.has(blockId)))
          saveFoldsSoon()
        })
        item.prepend(button)
      })
    }
    const scheduleSync = (): void => {
      if (compositionActiveRef.current || editor.view.composing) return
      if (syncFrame !== null) window.cancelAnimationFrame(syncFrame)
      syncFrame = window.requestAnimationFrame(() => { syncFrame = null; syncListFolds() })
    }
    const scheduleSyncAfterComposition = (): void => { window.requestAnimationFrame(scheduleSync) }
    editor.on('update', scheduleSync)
    editor.view.dom.addEventListener('compositionend', scheduleSyncAfterComposition)
    void workspaceRepository.loadNoteBlockFolds(noteId).then((ids) => {
      if (!active) return
      collapsedListBlockIdsRef.current = new Set(ids)
      scheduleSync()
    }).catch(() => scheduleSync())
    return () => {
      active = false
      editor.off('update', scheduleSync)
      editor.view.dom.removeEventListener('compositionend', scheduleSyncAfterComposition)
      if (syncFrame !== null) window.cancelAnimationFrame(syncFrame)
      if (foldSaveTimerRef.current !== null) {
        window.clearTimeout(foldSaveTimerRef.current)
        foldSaveTimerRef.current = null
        void workspaceRepository.saveNoteBlockFolds(noteId, [...collapsedListBlockIdsRef.current].sort())
      }
    }
  }, [editor, noteId])

  useEffect(() => {
    if (!editor) return
    const saveFinalDraft = async (): Promise<void> => {
      if (!dirtyRef.current) return
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      setSaveState('saving')
      const editVersion = editVersionRef.current
      const saveInput = buildSaveInput(editor)
      try {
        const saved = await saveDocument(saveInput)
        acknowledgeCreatedBoundTasks(saveInput)
        revisionRef.current = saved.revision
        if (editVersion === editVersionRef.current) {
          dirtyRef.current = false
          setSaveState('saved')
          flushPendingBoundTaskMutations()
        }
        notifyReferenceRelationsChanged()
      } catch (error) {
        console.error('Save final note draft failed', error)
        if (editVersion === editVersionRef.current) setSaveState(isNoteVersionConflict(error) ? 'conflict' : 'error')
        throw error
      }
    }
    const submitFinalDraft = (): void => { void saveFinalDraft().catch(() => undefined) }
    const flushBeforeUnload = (): void => {
      if (!dirtyRef.current) return
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      const saveInput = buildSaveInput(editor)
      if (workspaceRepository.flushNoteBlockDocument(noteId, saveInput)) {
        acknowledgeCreatedBoundTasks(saveInput)
        dirtyRef.current = false
      }
    }
    window.addEventListener('yishankanban:flush-before-close', submitFinalDraft)
    window.addEventListener('beforeunload', flushBeforeUnload)
    return () => {
      window.removeEventListener('yishankanban:flush-before-close', submitFinalDraft)
      window.removeEventListener('beforeunload', flushBeforeUnload)
      submitFinalDraft()
    }
  }, [acknowledgeCreatedBoundTasks, buildSaveInput, editor, flushPendingBoundTaskMutations, noteId, saveDocument])

  useEffect(() => {
    if (!editor) return
    const editorElement = editor.view.dom
    let highlightTimer: number | null = null
    let revealFrame: number | null = null
    let revealAttempts = 0
    const reveal = (blockId: string): void => {
      const element = Array.from(editorElement.querySelectorAll<HTMLElement>('[data-id]'))
        .find((candidate) => candidate.dataset.id === blockId)
      if (!element) {
        if (revealAttempts++ < 30) revealFrame = window.requestAnimationFrame(() => reveal(blockId))
        return
      }
      finishBlockReveal(noteId, blockId)
      element.scrollIntoView({ block: 'center', behavior: 'smooth' })
      element.classList.add('note-block-reference-target')
      highlightTimer = window.setTimeout(() => element.classList.remove('note-block-reference-target'), 1800)
    }
    const pending = pendingRevealForNote(noteId)
    if (pending) reveal(pending.blockId)
    const onReveal = (event: Event): void => {
      const detail = (event as CustomEvent<{ noteId: string; blockId: string }>).detail
      if (detail?.noteId === noteId) { revealAttempts = 0; reveal(detail.blockId) }
    }
    const onClick = (event: MouseEvent): void => {
      const reference = (event.target as Element).closest<HTMLElement>('.note-entity-reference')
      const targetType = reference?.dataset.targetType
      const targetId = reference?.dataset.targetId
      if (!targetId || (targetType !== 'note' && targetType !== 'note_block' && targetType !== 'card')) return
      event.preventDefault()
      const pos = editor.view.posAtDOM(reference!, 0)
      const anchor = reference!.getBoundingClientRect()
      void workspaceRepository.resolveReferenceTarget(targetType, targetId).then((location) => {
        if (location) navigateToReference({ targetType, targetId })
        else setReferenceRepair({ targetType, targetId, pos, anchor, choosing: false })
      }).catch(() => setReferenceRepair({ targetType, targetId, pos, anchor, choosing: false }))
    }
    const onPointerOver = (event: PointerEvent): void => {
      const reference = (event.target as Element).closest<HTMLElement>('.note-entity-reference')
      const targetType = reference?.dataset.targetType
      const targetId = reference?.dataset.targetId
      if (!reference || !targetId || (targetType !== 'note' && targetType !== 'note_block' && targetType !== 'card')) return
      if (referencePreviewTimerRef.current !== null) window.clearTimeout(referencePreviewTimerRef.current)
      const anchor = reference.getBoundingClientRect()
      referencePreviewTimerRef.current = window.setTimeout(() => {
        void workspaceRepository.resolveReferenceTarget(targetType, targetId).then((location) => setReferencePreview({ location, anchor }))
      }, 1200)
    }
    const onPointerOut = (event: PointerEvent): void => {
      const reference = (event.target as Element).closest<HTMLElement>('.note-entity-reference')
      if (!reference || reference.contains(event.relatedTarget as Node | null)) return
      if (referencePreviewTimerRef.current !== null) window.clearTimeout(referencePreviewTimerRef.current)
      referencePreviewTimerRef.current = null
      setReferencePreview(null)
    }
    window.addEventListener('yishankanban:reveal-note-block', onReveal)
    editorElement.addEventListener('click', onClick)
    editorElement.addEventListener('pointerover', onPointerOver)
    editorElement.addEventListener('pointerout', onPointerOut)
    return () => {
      window.removeEventListener('yishankanban:reveal-note-block', onReveal)
      editorElement.removeEventListener('click', onClick)
      editorElement.removeEventListener('pointerover', onPointerOver)
      editorElement.removeEventListener('pointerout', onPointerOut)
      if (referencePreviewTimerRef.current !== null) window.clearTimeout(referencePreviewTimerRef.current)
      if (highlightTimer !== null) window.clearTimeout(highlightTimer)
      if (revealFrame !== null) window.cancelAnimationFrame(revealFrame)
    }
  }, [editor, noteId])

  useEffect(() => {
    if (!editor) return
    const editorElement = editor.view.dom
    const cancelBlockHover = (): void => {
      if (blockActionHoverTimerRef.current !== null) window.clearTimeout(blockActionHoverTimerRef.current)
      blockActionHoverTimerRef.current = null
      blockActionHoverIdRef.current = null
    }
    const trackBlock = (event: PointerEvent): void => {
      if (blockAction?.open) return
      const element = (event.target as Element).closest<HTMLElement>('[data-id]')
      const blockId = element?.dataset.id
      if (!element || !blockId || !editorElement.contains(element)) { cancelBlockHover(); setBlockAction(null); return }
      const anchor = element.getBoundingClientRect()
      // The handle belongs to the outer block gutter. Moving through text or
      // over a list marker must not keep summoning it; approach the left edge
      // deliberately to reveal block operations.
      if (event.clientX < anchor.left - 74 || event.clientX > anchor.left + 12) {
        cancelBlockHover()
        setBlockAction(null)
        return
      }
      if (blockActionHoverIdRef.current === blockId) return
      cancelBlockHover()
      blockActionHoverIdRef.current = blockId
      try {
        const pos = editor.view.posAtDOM(element, 0)
        const node = editor.state.doc.nodeAt(pos)
        if (!node) return
        blockActionHoverTimerRef.current = window.setTimeout(() => {
          blockActionHoverTimerRef.current = null
          setBlockAction({ blockId, pos, nodeSize: node.nodeSize, label: (element.textContent || localize('内容块', 'Block')).trim().slice(0, 80), anchor, open: false })
        }, 220)
      } catch { cancelBlockHover(); setBlockAction(null) }
    }
    const clearBlock = (event: PointerEvent): void => {
      if (blockAction?.open || (event.relatedTarget as Element | null)?.closest?.('.note-block-action-trigger, .note-block-action-menu')) return
      cancelBlockHover()
      setBlockAction(null)
    }
    const openBlockContextMenu = (event: MouseEvent): void => {
      const element = (event.target as Element).closest<HTMLElement>('[data-id]')
      const blockId = element?.dataset.id
      if (!element || !blockId || !editorElement.contains(element)) return
      try {
        const pos = editor.view.posAtDOM(element, 0)
        const node = editor.state.doc.nodeAt(pos)
        if (!node) return
        event.preventDefault()
        setBlockCopyState('idle')
        setBlockAction({
          blockId,
          pos,
          nodeSize: node.nodeSize,
          label: (element.textContent || localize('内容块', 'Block')).trim().slice(0, 80),
          anchor: new DOMRect(event.clientX, event.clientY, 0, 0),
          open: true,
          context: true
        })
      } catch { /* Leave the native menu available when the block cannot be resolved. */ }
    }
    const clearDragTarget = (): void => {
      dragTargetElementRef.current?.classList.remove('note-block-drop-before', 'note-block-drop-after', 'note-block-drop-child')
      dragTargetElementRef.current = null
    }
    const dragOver = (event: DragEvent): void => {
      const source = draggedBlockRef.current
      if (!source) return
      const scrollContainer = editorElement.closest<HTMLElement>('.note-block-editor')
      if (scrollContainer) {
        const bounds = scrollContainer.getBoundingClientRect()
        const edge = Math.min(72, Math.max(36, bounds.height * .12))
        if (event.clientY < bounds.top + edge) scrollContainer.scrollBy({ top: -18 })
        else if (event.clientY > bounds.bottom - edge) scrollContainer.scrollBy({ top: 18 })
      }
      const element = (event.target as Element).closest<HTMLElement>('[data-id]')
      if (!element || !editorElement.contains(element) || source.blockIds.includes(element.dataset.id || '')) return
      let targetPos: number
      try { targetPos = editor.view.posAtDOM(element, 0) } catch { return }
      if (source.blocks.some((block) => targetPos > block.pos && targetPos < block.pos + block.node.nodeSize)) return
      const resolvedTarget = editor.state.doc.resolve(targetPos)
      const moving = Fragment.fromArray(source.blocks.map((block) => block.node))
      const targetNode = editor.state.doc.nodeAt(targetPos)
      if (!targetNode) return
      const bounds = element.getBoundingClientRect()
      const relativeY = bounds.height > 0 ? (event.clientY - bounds.top) / bounds.height : 0
      const child = relativeY >= .3 && relativeY <= .7
        && !targetNode.isLeaf && targetNode.canReplace(targetNode.childCount, targetNode.childCount, moving)
      const after = !child && relativeY > .5
      const insertIndex = resolvedTarget.index(resolvedTarget.depth) + (after ? 1 : 0)
      if (!child && !resolvedTarget.parent.canReplace(insertIndex, insertIndex, moving)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      clearDragTarget()
      element.classList.add(child ? 'note-block-drop-child' : after ? 'note-block-drop-after' : 'note-block-drop-before')
      dragTargetElementRef.current = element
    }
    const drop = (event: DragEvent): void => {
      const source = draggedBlockRef.current
      const element = dragTargetElementRef.current
      if (!source || !element) return
      event.preventDefault()
      const targetPos = editor.view.posAtDOM(element, 0)
      const targetNode = editor.state.doc.nodeAt(targetPos)
      if (!targetNode || source.blockIds.includes(String(targetNode.attrs.id || ''))) { clearDragTarget(); return }
      const after = element.classList.contains('note-block-drop-after')
      const child = element.classList.contains('note-block-drop-child')
      const targetParent = editor.state.doc.resolve(targetPos).parent
      const selected = new Set(source.blockIds)
      const moving: ProseMirrorNode[] = []
      const remaining: ProseMirrorNode[] = []
      source.parent.forEach((child) => (selected.has(String(child.attrs.id || '')) ? moving : remaining).push(child))
      if (!moving.length) { clearDragTarget(); return }
      if (targetParent === source.parent && !child) {
        const targetIndex = remaining.findIndex((child) => child === targetNode)
        if (targetIndex < 0) { clearDragTarget(); return }
        remaining.splice(targetIndex + (after ? 1 : 0), 0, ...moving)
        const resolved = editor.state.doc.resolve(source.blocks[0].pos)
        const contentStart = resolved.start(resolved.depth)
        editor.view.dispatch(editor.state.tr.replaceWith(contentStart, contentStart + source.parent.content.size, Fragment.fromArray(remaining)).scrollIntoView())
      } else {
        let transaction = editor.state.tr
        for (const block of [...source.blocks].reverse()) transaction = transaction.delete(block.pos, block.pos + block.node.nodeSize)
        let movedTarget: { pos: number; node: ProseMirrorNode } | null = null
        const targetId = String(targetNode.attrs.id || '')
        transaction.doc.descendants((node, pos) => {
          if (node.attrs.id === targetId) { movedTarget = { pos, node }; return false }
          return true
        })
        if (!movedTarget) { clearDragTarget(); return }
        const relocatedTarget = movedTarget as { pos: number; node: ProseMirrorNode }
        const relocated = transaction.doc.resolve(relocatedTarget.pos)
        const fragment = Fragment.fromArray(moving)
        const insertIndex = relocated.index(relocated.depth) + (after ? 1 : 0)
        if (child) {
          if (relocatedTarget.node.isLeaf || !relocatedTarget.node.canReplace(
            relocatedTarget.node.childCount, relocatedTarget.node.childCount, fragment)) { clearDragTarget(); return }
        } else if (!relocated.parent.canReplace(insertIndex, insertIndex, fragment)) { clearDragTarget(); return }
        const insertPos = child
          ? relocatedTarget.pos + 1 + relocatedTarget.node.content.size
          : relocatedTarget.pos + (after ? relocatedTarget.node.nodeSize : 0)
        transaction = transaction.insert(insertPos, fragment)
        editor.view.dispatch(transaction.scrollIntoView())
      }
      draggedBlockRef.current = null
      clearDragTarget()
      setBlockAction(null)
    }
    const dragEnd = (): void => {
      if (draggedBlockRef.current) {
        setDragValidationMessage(localize('这里不能放置所选内容块', 'The selected blocks cannot be placed here'))
        window.setTimeout(() => setDragValidationMessage(''), 2200)
      }
      draggedBlockRef.current = null
      clearDragTarget()
    }
    editorElement.addEventListener('pointermove', trackBlock)
    editorElement.addEventListener('pointerleave', clearBlock)
    editorElement.addEventListener('contextmenu', openBlockContextMenu)
    editorElement.addEventListener('dragover', dragOver)
    editorElement.addEventListener('drop', drop)
    window.addEventListener('dragend', dragEnd)
    return () => {
      editorElement.removeEventListener('pointermove', trackBlock)
      editorElement.removeEventListener('pointerleave', clearBlock)
      editorElement.removeEventListener('contextmenu', openBlockContextMenu)
      editorElement.removeEventListener('dragover', dragOver)
      editorElement.removeEventListener('drop', drop)
      window.removeEventListener('dragend', dragEnd)
      cancelBlockHover()
      clearDragTarget()
    }
  }, [blockAction?.open, editor])

  useEffect(() => {
    if (!blockAction?.open) return
    const close = (event: PointerEvent): void => {
      if ((event.target as Element).closest('.note-block-action-trigger, .note-block-action-menu')) return
      setBlockAction(null)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setBlockAction(null)
      editor?.commands.focus()
    }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [blockAction?.open, editor])

  const copyBlockReference = async (): Promise<void> => {
    if (!blockAction) return
    const label = (blockAction.label || localize('内容块', 'Block')).replaceAll(']', '\\]')
    try {
      await navigator.clipboard.writeText(`[${label}](yishankanban-ref://note_block/${encodeURIComponent(blockAction.blockId)})`)
      setBlockCopyState('copied')
      window.setTimeout(() => setBlockCopyState('idle'), 1200)
    } catch { setBlockCopyState('error') }
  }

  const duplicateBlock = (): void => {
    if (!editor || !blockAction) return
    const node = editor.state.doc.nodeAt(blockAction.pos)
    if (!node) return
    editor.chain().focus().insertContentAt(blockAction.pos + node.nodeSize, withoutBlockIds(node.toJSON())).run()
    setBlockAction(null)
  }

  const deleteBlock = (): void => {
    if (!editor || !blockAction) return
    editor.chain().focus().deleteRange({ from: blockAction.pos, to: blockAction.pos + blockAction.nodeSize }).run()
    setBlockAction(null)
  }

  const openLinkEditor = (): void => {
    if (!editor) return
    setLinkValue(editor.getAttributes('link').href || '')
    setLinkOpen((current) => !current)
  }

  const applyLink = (): void => {
    if (!editor) return
    const value = linkValue.trim()
    if (!value) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      setLinkOpen(false)
      return
    }
    const href = /^(https?:|mailto:|tel:)/i.test(value) ? value : `https://${value}`
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    setLinkOpen(false)
  }

  const slashCommands: Array<{ id: SlashCommandId; label: string; hint: string }> = [
    { id: 'paragraph', label: localize('正文', 'Paragraph'), hint: localize('普通文本块', 'Plain text block') },
    { id: 'heading1', label: localize('一级标题', 'Heading 1'), hint: '# ' },
    { id: 'heading2', label: localize('二级标题', 'Heading 2'), hint: '## ' },
    { id: 'heading3', label: localize('三级标题', 'Heading 3'), hint: '### ' },
    { id: 'heading4', label: localize('四级标题', 'Heading 4'), hint: '#### ' },
    { id: 'heading5', label: localize('五级标题', 'Heading 5'), hint: '##### ' },
    { id: 'heading6', label: localize('六级标题', 'Heading 6'), hint: '###### ' },
    { id: 'bulletList', label: localize('无序列表', 'Bullet list'), hint: '* / - / +' },
    { id: 'orderedList', label: localize('有序列表', 'Ordered list'), hint: '1. ' },
    { id: 'taskList', label: localize('待办列表', 'Task list'), hint: '[ ] ' },
    { id: 'blockquote', label: localize('引用块', 'Blockquote'), hint: '> ' },
    { id: 'codeBlock', label: localize('代码块', 'Code block'), hint: '```' },
    { id: 'horizontalRule', label: localize('分隔线', 'Divider'), hint: '---' }
    ,{ id: 'table', label: localize('表格', 'Table'), hint: localize('3 列 × 3 行', '3 × 3') }
    ,{ id: 'details', label: localize('折叠块', 'Toggle block'), hint: localize('可展开内容', 'Collapsible') }
    ,{ id: 'blockMath', label: localize('块公式', 'Block equation'), hint: '$$…$$' }
    ,{ id: 'image', label: localize('图片', 'Image'), hint: localize('选择或拖入图片', 'Choose or drop') }
    ,{ id: 'inlineMath', label: localize('行内公式', 'Inline equation'), hint: '$…$' }
    ,{ id: 'reference', label: localize('插入内容引用', 'Insert content reference'), hint: '@' }
  ]
  const filteredSlashCommands = slashCommands.filter((command) => !slashMenu?.query
    || `${command.label} ${command.id}`.toLocaleLowerCase().includes(slashMenu.query))

  const runSlashCommand = useCallback((id: SlashCommandId): void => {
    if (!editor || !slashMenu) return
    const chain = editor.chain().focus().deleteRange({ from: slashMenu.from, to: slashMenu.to })
    if (id === 'reference') {
      chain.run()
      setReferenceAnchor(slashMenu.anchor)
      setSlashMenu(null)
      return
    }
    if (id === 'blockMath' || id === 'inlineMath') {
      chain.run()
      setMathEditor({ kind: id === 'blockMath' ? 'block' : 'inline', value: '' })
      setSlashMenu(null)
      return
    }
    if (id === 'image') {
      chain.run()
      setSlashMenu(null)
      imageInputRef.current?.click()
      return
    }
    if (id === 'paragraph') chain.setParagraph().run()
    else if (id === 'heading1') chain.setHeading({ level: 1 }).run()
    else if (id === 'heading2') chain.setHeading({ level: 2 }).run()
    else if (id === 'heading3') chain.setHeading({ level: 3 }).run()
    else if (id === 'heading4') chain.setHeading({ level: 4 }).run()
    else if (id === 'heading5') chain.setHeading({ level: 5 }).run()
    else if (id === 'heading6') chain.setHeading({ level: 6 }).run()
    else if (id === 'bulletList' || id === 'orderedList' || id === 'taskList') {
      chain.run()
      toggleListKind(editor, id)
    }
    else if (id === 'blockquote') chain.toggleBlockquote().run()
    else if (id === 'codeBlock') chain.toggleCodeBlock().run()
    else if (id === 'horizontalRule') chain.setHorizontalRule().run()
    else if (id === 'table') chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    else chain.setDetails().run()
    setSlashMenu(null)
  }, [editor, slashMenu])

  useEffect(() => {
    if (slashMenu) editor?.view.dom.ownerDocument.querySelector('.note-block-slash-menu .selected')
      ?.scrollIntoView({ block: 'nearest' })
  }, [editor, slashMenu])

  const insertImageFile = async (file: File): Promise<void> => {
    if (!editor || !file.type.startsWith('image/')) return
    setImageUploading(true)
    setImageError(false)
    try {
      const [src, sizing] = await Promise.all([
        workspaceRepository.saveNoteImage(new Uint8Array(await file.arrayBuffer()), file.type),
        initialSizingForImageFile(file, editor.view)
      ])
      const image = editor.schema.nodes.image?.create({ src, alt: file.name, title: file.name, ...sizing })
      if (image) {
        insertNoteImageNode(editor.view, image)
        editor.view.focus()
      }
    } catch {
      setImageError(true)
    } finally {
      setImageUploading(false)
    }
  }

  const setImageWidth = (pos: number, percent: number): void => {
    if (!editor) return
    const node = editor.state.doc.nodeAt(pos)
    if (node?.type.name !== 'image') return
    editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ratio: percent / 100 }).scrollIntoView())
    editor.commands.focus()
    setBlockAction(null)
  }

  const setImageOriginalWidth = (pos: number): void => {
    if (!editor) return
    const node = editor.state.doc.nodeAt(pos)
    if (node?.type.name !== 'image') return
    const dom = editor.view.nodeDOM(pos)
    const imageElement = dom instanceof HTMLImageElement ? dom : dom instanceof HTMLElement ? dom.querySelector('img') : null
    const originalWidth = Number(node.attrs.originalWidth) || imageElement?.naturalWidth || 0
    const ratio = noteImageInitialRatio(originalWidth, noteEditorContentWidth(editor.view))
    editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, {
      ...node.attrs,
      ratio,
      ...(originalWidth > 0 ? { originalWidth } : {})
    }).scrollIntoView())
    editor.commands.focus()
    setBlockAction(null)
  }

  const applyMath = (): void => {
    if (!editor || !mathEditor) return
    const latex = mathEditor.value.trim()
    if (!latex) return
    if (mathEditor.kind === 'inline') {
      if (mathEditor.pos === undefined) editor.chain().focus().insertInlineMath({ latex }).run()
      else editor.chain().focus().updateInlineMath({ latex, pos: mathEditor.pos }).run()
    } else if (mathEditor.pos === undefined) editor.chain().focus().insertBlockMath({ latex }).run()
    else editor.chain().focus().updateBlockMath({ latex, pos: mathEditor.pos }).run()
    setMathEditor(null)
  }

  const replaceCurrentMatch = (): void => {
    if (!editor || !textMatches.length) return
    const match = textMatches[Math.min(findIndex, textMatches.length - 1)]
    editor.chain().focus().insertContentAt(match, replaceValue).run()
    setFindIndex((current) => Math.min(current, Math.max(0, textMatches.length - 2)))
  }

  const replaceAllMatches = (): void => {
    if (!editor || !textMatches.length) return
    let transaction = editor.state.tr
    for (const match of [...textMatches].reverse()) transaction = transaction.insertText(replaceValue, match.from, match.to)
    editor.view.dispatch(transaction.scrollIntoView())
    editor.commands.focus()
  }

  useEffect(() => {
    if (!editor || !slashMenu) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229 || !['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') { setSlashMenu(null); return }
      if (!filteredSlashCommands.length) return
      if (event.key === 'Enter') {
        const command = filteredSlashCommands[Math.min(slashMenu.selected, filteredSlashCommands.length - 1)]
        if (command) runSlashCommand(command.id)
        return
      }
      const step = event.key === 'ArrowDown' ? 1 : -1
      setSlashMenu((current) => current ? { ...current, selected: (current.selected + step + filteredSlashCommands.length) % filteredSlashCommands.length } : null)
    }
    editor.view.dom.addEventListener('keydown', onKeyDown, true)
    return () => editor.view.dom.removeEventListener('keydown', onKeyDown, true)
  }, [editor, filteredSlashCommands, runSlashCommand, slashMenu])

  const placeCaretAtDocumentEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!editor || event.button !== 0) return
    const target = event.target as Element | null
    if (!target || target.closest('button, a, input, textarea, select, [contenteditable="false"]')) return
    const proseMirror = editor.view.dom
    const block = target.closest('.note-block-prosemirror > *')
    const doc = editor.state.doc
    const realTopLevelElements: HTMLElement[] = []
    let ignoredTrailingElement: HTMLElement | null = null
    doc.forEach((node, offset, index) => {
      const nodeDom = editor.view.nodeDOM(offset)
      const element = nodeDom instanceof HTMLElement ? nodeDom : nodeDom?.parentElement || null
      if (!element) return
      const ignoredTrailingParagraph = doc.childCount > 1 && index === doc.childCount - 1
        && node.type.name === 'paragraph' && node.content.size === 0
      if (ignoredTrailingParagraph) ignoredTrailingElement = element
      else realTopLevelElements.push(element)
    })
    // Preserve ProseMirror's native coordinate-based selection inside real
    // content, including the whitespace to the right of a line. A root-level
    // event between blocks is also not the blank canvas below the document.
    if (block && proseMirror.contains(block) && block !== ignoredTrailingElement) return
    const lastRealBounds = realTopLevelElements.at(-1)?.getBoundingClientRect()
    if (lastRealBounds && event.clientY < lastRealBounds.bottom) return

    event.preventDefault()
    event.stopPropagation()
    focusEditorAtDocumentEnd(editor)
  }

  return <div className="note-block-editor-shell">
    <div className="note-block-toolbar" role="toolbar" aria-label={localize('块编辑工具', 'Block editing tools')}>
      <button type="button" aria-label={localize('撤销', 'Undo')} title={localize('撤销', 'Undo')} disabled={!editor?.can().undo()} onClick={() => editor?.chain().focus().undo().run()}><UndoOutlined /></button>
      <button type="button" aria-label={localize('重做', 'Redo')} title={localize('重做', 'Redo')} disabled={!editor?.can().redo()} onClick={() => editor?.chain().focus().redo().run()}><RedoOutlined /></button>
      <button type="button" aria-label={localize('文档大纲', 'Document outline')} className={outlineOpen ? 'active' : ''}
        onClick={() => setOutlineOpen((current) => !current)}>{localize('大纲', 'Outline')}</button>
      <button type="button" aria-label={localize('查找与替换', 'Find and replace')} className={findOpen ? 'active' : ''}
        onClick={() => { setFindOpen((current) => !current); window.setTimeout(() => findInputRef.current?.focus(), 0) }}>{localize('查找', 'Find')}</button>
      <span className={`note-block-save-state ${saveState}`} role="status">{saveState === 'saved'
        ? localize('已保存', 'Saved')
        : saveState === 'saving' ? localize('保存中…', 'Saving…')
          : saveState === 'conflict' ? localize('版本冲突', 'Version conflict') : localize('保存失败', 'Save failed')}</span>
      {onOpenVersionHistory && <button type="button" className="note-version-history-button"
        aria-label={localize('版本历史', 'Version history')} data-tooltip={localize('版本历史', 'Version history')}
        onClick={onOpenVersionHistory}><VersionHistoryIcon /></button>}
    </div>
    {saveState === 'conflict' && <div className="note-version-conflict" role="alert">
      <div><strong>{localize('检测到较新的笔记版本', 'A newer note version was detected')}</strong>
        <span>{localize('请选择加载数据库中的最新版本，或明确保留当前编辑内容。',
          'Load the latest database version or explicitly keep the content currently in this editor.')}</span></div>
      <button type="button" onClick={reloadConflictingDocument}>{localize('加载最新版本', 'Load latest')}</button>
      <button type="button" className="secondary-button" onClick={() => { void keepCurrentConflictingDocument() }}>
        {localize('保留当前内容', 'Keep current')}
      </button>
    </div>}
    {findOpen && <div className="note-block-find-bar" role="search">
      <input ref={findInputRef} value={findQuery} onChange={(event) => { setFindQuery(event.target.value); setFindIndex(0) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); focusTextMatch(findIndex + (event.shiftKey ? -1 : 1)) }
          else if (event.key === 'Escape') { event.preventDefault(); setFindOpen(false); editor?.commands.focus() }
        }} placeholder={localize('查找', 'Find')} aria-label={localize('查找内容', 'Find text')} />
      <span>{findQuery ? localize(`${textMatches.length ? findIndex + 1 : 0}/${textMatches.length}`, `${textMatches.length ? findIndex + 1 : 0}/${textMatches.length}`) : ''}</span>
      <button type="button" disabled={!textMatches.length} aria-label={localize('上一处', 'Previous match')} onClick={() => focusTextMatch(findIndex - 1)}>↑</button>
      <button type="button" disabled={!textMatches.length} aria-label={localize('下一处', 'Next match')} onClick={() => focusTextMatch(findIndex + 1)}>↓</button>
      <input value={replaceValue} onChange={(event) => setReplaceValue(event.target.value)} placeholder={localize('替换为', 'Replace with')}
        aria-label={localize('替换内容', 'Replacement text')} />
      <button type="button" disabled={!textMatches.length} onClick={replaceCurrentMatch}>{localize('替换', 'Replace')}</button>
      <button type="button" disabled={!textMatches.length} onClick={replaceAllMatches}>{localize('全部', 'All')}</button>
      <button type="button" aria-label={localize('关闭查找', 'Close find')} onClick={() => { setFindOpen(false); editor?.commands.focus() }}>×</button>
    </div>}
    <input ref={imageInputRef} className="note-image-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
      onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void insertImageFile(file)
      }} />
    {imageError && <div className="note-block-media-error" role="alert">{localize('图片保存失败，请检查图片格式或大小', 'Could not save the image. Check its format or size.')}</div>}
    {editor?.isActive('table') && <div className="note-block-context-toolbar" role="toolbar" aria-label={localize('表格操作', 'Table actions')}>
      <strong>{localize('表格', 'Table')}</strong>
      <button type="button" disabled={!editor.can().addRowBefore()} onClick={() => editor.chain().focus().addRowBefore().run()}>{localize('上方加行', 'Row above')}</button>
      <button type="button" disabled={!editor.can().addRowAfter()} onClick={() => editor.chain().focus().addRowAfter().run()}>{localize('下方加行', 'Row below')}</button>
      <button type="button" disabled={!editor.can().deleteRow()} onClick={() => editor.chain().focus().deleteRow().run()}>{localize('删除行', 'Delete row')}</button>
      <span className="note-block-toolbar-divider" aria-hidden="true" />
      <button type="button" disabled={!editor.can().addColumnBefore()} onClick={() => editor.chain().focus().addColumnBefore().run()}>{localize('左侧加列', 'Column left')}</button>
      <button type="button" disabled={!editor.can().addColumnAfter()} onClick={() => editor.chain().focus().addColumnAfter().run()}>{localize('右侧加列', 'Column right')}</button>
      <button type="button" disabled={!editor.can().deleteColumn()} onClick={() => editor.chain().focus().deleteColumn().run()}>{localize('删除列', 'Delete column')}</button>
      <span className="note-block-toolbar-divider" aria-hidden="true" />
      <button type="button" disabled={!editor.can().toggleHeaderRow()} onClick={() => editor.chain().focus().toggleHeaderRow().run()}>{localize('表头行', 'Header row')}</button>
      <button type="button" disabled={!editor.can().toggleHeaderColumn()} onClick={() => editor.chain().focus().toggleHeaderColumn().run()}>{localize('表头列', 'Header column')}</button>
      <button type="button" disabled={!editor.can().toggleHeaderCell()} onClick={() => editor.chain().focus().toggleHeaderCell().run()}>{localize('表头格', 'Header cell')}</button>
      <span className="note-block-toolbar-divider" aria-hidden="true" />
      <button type="button" disabled={!editor.can().mergeCells()} onClick={() => editor.chain().focus().mergeCells().run()}>{localize('合并单元格', 'Merge cells')}</button>
      <button type="button" disabled={!editor.can().splitCell()} onClick={() => editor.chain().focus().splitCell().run()}>{localize('拆分单元格', 'Split cell')}</button>
      <button type="button" className="danger" onClick={() => editor.chain().focus().deleteTable().run()}>{localize('删除表格', 'Delete table')}</button>
    </div>}
    {editor?.isActive('codeBlock') && <div className="note-block-context-toolbar" role="toolbar" aria-label={localize('代码块设置', 'Code block settings')}>
      <strong>{localize('代码语言', 'Code language')}</strong>
      <select aria-label={localize('代码语言', 'Code language')} value={String(editor.getAttributes('codeBlock').language || '')}
        onChange={(event) => editor.chain().focus().updateAttributes('codeBlock', { language: event.target.value || null }).run()}>
        <option value="">{localize('纯文本', 'Plain text')}</option>
        {CODE_LANGUAGES.map((language) => <option value={language} key={language}>{language}</option>)}
      </select>
    </div>}
    {linkOpen && <form className="note-block-link-editor" onSubmit={(event) => { event.preventDefault(); applyLink() }}>
      <input autoFocus value={linkValue} onChange={(event) => setLinkValue(event.target.value)}
        placeholder={localize('输入链接地址', 'Enter link URL')} aria-label={localize('链接地址', 'Link URL')} />
      {editor?.isActive('link') && <button type="button" onClick={() => { editor.chain().focus().extendMarkRange('link').unsetLink().run(); setLinkOpen(false) }}>
        {localize('移除', 'Remove')}</button>}
      <button type="button" onClick={() => setLinkOpen(false)}>{localize('取消', 'Cancel')}</button>
      <button type="submit">{localize('应用', 'Apply')}</button>
    </form>}
    {mathEditor && <form className="note-block-math-editor" onSubmit={(event) => { event.preventDefault(); applyMath() }}>
      <label>{mathEditor.kind === 'inline' ? localize('行内公式', 'Inline equation') : localize('块公式', 'Block equation')}</label>
      <input autoFocus value={mathEditor.value} onChange={(event) => setMathEditor((current) => current ? { ...current, value: event.target.value } : null)}
        placeholder={localize('输入 LaTeX，例如 E = mc^2', 'Enter LaTeX, for example E = mc^2')} aria-label={localize('LaTeX 公式', 'LaTeX equation')} />
      <button type="button" onClick={() => setMathEditor(null)}>{localize('取消', 'Cancel')}</button>
      <button type="submit" disabled={!mathEditor.value.trim()}>{localize('应用', 'Apply')}</button>
    </form>}
    {focusedBlock && <nav className="note-block-focus-breadcrumb" aria-label={localize('块路径', 'Block path')}>
      <button type="button" onClick={() => setFocusedBlock(null)}>{localize('完整笔记', 'Full note')}</button>
      {focusedBlock.path.map((item) => <span key={item.id}><b aria-hidden="true">›</b><button type="button"
        aria-current={item.id === focusedBlock.id ? 'location' : undefined}
        onClick={() => item.id === focusedBlock.id ? undefined : focusBlock(item.id)}>{item.label}</button></span>)}
    </nav>}
    {blockMetadataEditor && createPortal(<form className="note-block-metadata-editor app-floating-menu app-floating-menu-portal"
      style={{ left: Math.max(8, Math.min(blockMetadataEditor.anchor.left, window.innerWidth - 340)), top: Math.max(8, Math.min(blockMetadataEditor.anchor.bottom + 5, window.innerHeight - 300)) }}
      onSubmit={(event) => { event.preventDefault(); saveBlockMetadata() }}>
      <header><strong>{localize('块属性', 'Block properties')}</strong><button type="button" aria-label={localize('关闭', 'Close')}
        onClick={() => setBlockMetadataEditor(null)}>×</button></header>
      <label>{localize('名称', 'Name')}<input autoFocus maxLength={120} value={blockMetadataEditor.name}
        onChange={(event) => setBlockMetadataEditor((current) => current ? { ...current, name: event.target.value } : null)} /></label>
      <label>{localize('别名', 'Aliases')}<input value={blockMetadataEditor.aliases}
        placeholder={localize('用逗号分隔', 'Separate with commas')}
        onChange={(event) => setBlockMetadataEditor((current) => current ? { ...current, aliases: event.target.value } : null)} /></label>
      <label>{localize('备注', 'Memo')}<textarea maxLength={1000} value={blockMetadataEditor.memo}
        onChange={(event) => setBlockMetadataEditor((current) => current ? { ...current, memo: event.target.value } : null)} /></label>
      <footer><button type="button" onClick={() => setBlockMetadataEditor(null)}>{localize('取消', 'Cancel')}</button>
        <button type="submit" className="primary">{localize('保存', 'Save')}</button></footer>
    </form>, document.body)}
    <EditorContent editor={editor} className="note-block-editor" onMouseDownCapture={openTaskBindingAction}
      onPointerDownCapture={placeCaretAtDocumentEnd} />
    {outlineOpen && <aside className="note-block-document-outline" aria-label={localize('文档大纲', 'Document outline')}>
      <header><strong>{localize('文档大纲', 'Document outline')}</strong><button type="button" aria-label={localize('关闭大纲', 'Close outline')}
        onClick={() => setOutlineOpen(false)}>×</button></header>
      <div>{documentHeadings.length ? documentHeadings.map((heading) => <button type="button" key={heading.id}
        className={heading.id === activeHeadingId ? 'active' : ''} style={{ paddingLeft: 9 + (heading.level - 1) * 13 }}
        onClick={() => {
          if (!editor) return
          editor.chain().focus().setTextSelection(Math.min(editor.state.doc.content.size, heading.pos + 1)).run()
          const element = Array.from(editor.view.dom.querySelectorAll<HTMLElement>('[data-id]')).find((candidate) => candidate.dataset.id === heading.id)
          element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }}>{heading.text}</button>) : <p>{localize('添加标题后会在这里生成大纲', 'Add headings to build an outline')}</p>}</div>
    </aside>}
    {blockAction && createPortal(<>
      {!blockAction.context && <button type="button" draggable className="note-block-action-trigger" style={{ left: Math.max(8, blockAction.anchor.left - 62), top: blockAction.anchor.top + 1 }}
        onDragStart={(event) => {
          const blockIds = selectedBlockIds.includes(blockAction.blockId) ? selectedBlockIds : [blockAction.blockId]
          const blocks = locateBlocks(blockIds)
          if (!blocks.length || blocks.some((block) => block.parent !== blocks[0].parent)) {
            event.preventDefault()
            return
          }
          draggedBlockRef.current = { blockIds, blocks, parent: blocks[0].parent }
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/x-yishankanban-note-block', blockIds.join(','))
        }}
        aria-label={localize('块操作', 'Block actions')} onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) { toggleBlockSelection(blockAction.blockId); return }
          setBlockAction((current) => current ? { ...current, open: !current.open } : null)
        }}>⋮</button>}
      {blockAction.open && <div className="note-block-action-menu app-floating-menu app-floating-menu-portal"
        style={{ left: Math.max(8, Math.min(blockAction.anchor.left - 8, window.innerWidth - 190)), top: Math.max(8, Math.min(blockAction.anchor.bottom + 4, window.innerHeight - 150)) }}>
        {editor?.state.doc.nodeAt(blockAction.pos)?.type.name === 'image' && <div className="note-block-image-width-actions">
          <small>{localize('显示宽度', 'Display width')}</small>
          <div>{IMAGE_WIDTH_OPTIONS.map((percent) => <button type="button" key={percent}
            className={Math.abs(Number(editor.state.doc.nodeAt(blockAction.pos)?.attrs.ratio) - percent / 100) < .001 ? 'active' : ''}
            onClick={() => setImageWidth(blockAction.pos, percent)}>{percent}%</button>)}
            <button type="button" className="original" onClick={() => setImageOriginalWidth(blockAction.pos)}>
              {localize('原始大小', 'Original size')}
            </button></div>
        </div>}
        <button type="button" onClick={() => focusBlock(blockAction.blockId)}>{localize('聚焦此块', 'Focus block')}</button>
        <button type="button" onClick={openBlockMetadata}>{localize('块属性', 'Block properties')}</button>
        <button type="button" onClick={() => void copyBlockReference()}>{blockCopyState === 'copied' ? localize('已复制块引用', 'Block reference copied')
          : blockCopyState === 'error' ? localize('复制失败', 'Copy failed') : localize('复制块引用', 'Copy block reference')}</button>
        <button type="button" onClick={duplicateBlock}>{localize('复制块', 'Duplicate block')}</button>
        <button type="button" onClick={() => { toggleBlockSelection(blockAction.blockId); setBlockAction(null) }}>
          {selectedBlockIds.includes(blockAction.blockId) ? localize('取消选择此块', 'Deselect block') : localize('选择此块', 'Select block')}</button>
        <button type="button" className="danger" onClick={deleteBlock}>{localize('删除块', 'Delete block')}</button>
      </div>}
    </>, document.body)}
    {selectedBlockIds.length > 0 && createPortal(<div className="note-block-multi-toolbar app-floating-menu app-floating-menu-portal" role="toolbar"
      aria-label={localize('多块操作', 'Multiple block actions')}>
      <strong>{localize(`已选择 ${selectedBlockIds.length} 个块`, `${selectedBlockIds.length} blocks selected`)}</strong>
      <button type="button" onClick={() => void copySelectedBlocks()}>{multiBlockCopyState === 'copied' ? localize('已复制', 'Copied')
        : multiBlockCopyState === 'error' ? localize('复制失败', 'Copy failed') : localize('复制块', 'Copy blocks')}</button>
      <button type="button" onClick={duplicateSelectedBlocks}>{localize('复制块', 'Duplicate')}</button>
      <button type="button" onClick={() => moveSelectedBlocks('up')}>{localize('上移', 'Move up')}</button>
      <button type="button" onClick={() => moveSelectedBlocks('down')}>{localize('下移', 'Move down')}</button>
      <select aria-label={localize('转换所选块类型', 'Convert selected block type')} defaultValue=""
        onChange={(event) => {
          const value = event.target.value as TextBlockConversion | ''
          if (value) convertSelectedTextBlocks(value)
          event.currentTarget.value = ''
        }}>
        <option value="" disabled>{localize('转换类型', 'Convert type')}</option>
        <option value="paragraph">{localize('正文', 'Paragraph')}</option>
        <option value="heading1">{localize('一级标题', 'Heading 1')}</option>
        <option value="heading2">{localize('二级标题', 'Heading 2')}</option>
        <option value="heading3">{localize('三级标题', 'Heading 3')}</option>
        <option value="heading4">{localize('四级标题', 'Heading 4')}</option>
        <option value="heading5">{localize('五级标题', 'Heading 5')}</option>
        <option value="heading6">{localize('六级标题', 'Heading 6')}</option>
      </select>
      <button type="button" className="danger" onClick={deleteSelectedBlocks}>{localize('删除', 'Delete')}</button>
      <button type="button" onClick={() => setSelectedBlockIds([])}>{localize('取消', 'Cancel')}</button>
    </div>, document.body)}
    {relatedTasks.length > 0 && <aside className={`note-backlinks note-related-tasks${relatedTasksOpen ? ' open' : ''}`}>
      <button type="button" onClick={() => setRelatedTasksOpen((current) => !current)} aria-expanded={relatedTasksOpen}>
        {localize(`关联任务 ${relatedTasks.length}`, `Related tasks ${relatedTasks.length}`)}
      </button>
      {relatedTasksOpen && <div>{relatedTasks.map((backlink) => <button type="button"
        key={`${backlink.sourceType}:${backlink.sourceId}:${backlink.targetId}:${backlink.kind}`}
        onClick={() => navigateToReference({ targetType: 'card', targetId: backlink.sourceId })}>
        <strong>{backlink.sourceTitle || localize('未命名', 'Untitled')}</strong>
        {backlink.sourcePath && <small>{backlink.sourcePath}</small>}
        {backlink.sourcePreview && <p>{backlink.sourcePreview}</p>}
      </button>)}</div>}
    </aside>}
    {ordinaryBacklinks.length > 0 && <aside className={`note-backlinks${backlinksOpen ? ' open' : ''}`}>
      <button type="button" onClick={() => setBacklinksOpen((current) => !current)} aria-expanded={backlinksOpen}>
        {localize(`反向链接 ${ordinaryBacklinks.length}`, `Backlinks ${ordinaryBacklinks.length}`)}
      </button>
      {backlinksOpen && <div>{ordinaryBacklinks.map((backlink) => <button type="button" key={`${backlink.sourceType}:${backlink.sourceId}:${backlink.targetId}:${backlink.kind}`}
        onClick={() => navigateToReference({ targetType: backlink.sourceType, targetId: backlink.sourceId })}>
        <strong>{backlink.sourceTitle || localize('未命名', 'Untitled')}</strong>
        {backlink.sourcePath && <small>{backlink.sourcePath}</small>}
        {backlink.sourcePreview && <p>{backlink.sourcePreview}</p>}
      </button>)}</div>}
    </aside>}
    {editor && referenceAnchor && <NoteReferencePicker editor={editor} anchor={referenceAnchor} onClose={() => setReferenceAnchor(null)}
      onCreate={onCreateReferencedNote} createLabel={localize('新建笔记并引用', 'Create note and reference')} />}
    {editor && taskBindingPicker && <NoteReferencePicker anchor={taskBindingPicker.anchor}
      targetTypes={TASK_REFERENCE_TARGET_TYPES} createLabel={localize('创建并绑定任务', 'Create and bind task')}
      onCreate={onCreateBoundTask ? async () => {
        const fields = taskFieldsFromTodoText(taskBindingPicker.text)
        let blockPos = -1
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === 'taskItem' && node.attrs.id === taskBindingPicker.blockId) {
            blockPos = pos
            return false
          }
          return true
        })
        const created = await onCreateBoundTask(fields.title, fields.content, taskBindingPicker.blockId,
          blockPos >= 0 ? parentBoundTaskIdAt(editor.state.doc, blockPos) : null)
        if (created) {
          pendingCreatedBoundTasksRef.current.set(created.id, created)
          boundTaskCardsRef.current.set(created.id, created)
          updateBoundTaskNode(taskBindingPicker.blockId, {
            boundTaskId: created.id,
            boundTaskTitle: created.title,
            reopenStatus: created.status === 'done' ? 'staged' : created.status,
            checked: created.status === 'done',
            bindingState: 'active'
          })
        }
        setTaskBindingPicker(null)
        return null
      } : undefined}
      onClose={() => setTaskBindingPicker(null)} onSelect={bindTask} />}
    {taskBindingMenu && createPortal(<section className="note-task-binding-menu app-floating-menu app-floating-menu-portal"
      style={{ left: Math.max(8, Math.min(taskBindingMenu.anchor.right - 210, window.innerWidth - 218)), top: Math.min(taskBindingMenu.anchor.bottom + 5, window.innerHeight - 150) }}>
      {taskBindingMenu.taskId ? <>
        <button type="button" onClick={() => { navigateToReference({ targetType: 'card', targetId: taskBindingMenu.taskId! }); setTaskBindingMenu(null) }}>
          {localize('打开任务', 'Open task')}
        </button>
        <button type="button" className="danger" onClick={() => {
          updateBoundTaskNode(taskBindingMenu.blockId, { boundTaskId: null, boundTaskTitle: null, reopenStatus: 'staged' })
          setTaskBindingMenu(null)
        }}>{localize('解除绑定', 'Unbind')}</button>
      </> : <button type="button" disabled>{taskBindingMenu.text
        ? localize('正在自动创建任务…', 'Creating task automatically…')
        : localize('输入内容后自动创建任务', 'Enter text to create a task automatically')}</button>}
    </section>, document.body)}
    {editor && selectionMenu && createPortal(<div className="note-block-selection-menu app-floating-menu app-floating-menu-portal" role="toolbar"
      aria-label={localize('所选文字格式', 'Selected text formatting')}
      style={{ left: Math.max(8, Math.min(selectionMenu.anchor.left, window.innerWidth - 360)), top: Math.max(8, selectionMenu.anchor.top - (moreFormats ? 118 : 42)) }}
      onPointerDown={(event) => { if (!(event.target instanceof HTMLSelectElement)) event.preventDefault() }}>
      <button type="button" className={editor.isActive('bold') ? 'active' : ''} aria-label={localize('粗体', 'Bold')}
        onClick={() => editor.chain().focus().toggleBold().run()}><BoldIcon /></button>
      <button type="button" className={editor.isActive('italic') ? 'active' : ''} aria-label={localize('斜体', 'Italic')}
        onClick={() => editor.chain().focus().toggleItalic().run()}><ItalicIcon /></button>
      <button type="button" className={editor.isActive('strike') ? 'active' : ''} aria-label={localize('删除线', 'Strike')}
        onClick={() => editor.chain().focus().toggleStrike().run()}><StrikeIcon /></button>
      <button type="button" className={editor.isActive('highlight') ? 'active' : ''} aria-label={localize('高亮', 'Highlight')}
        onClick={() => editor.chain().focus().toggleHighlight().run()}><HighlightIcon /></button>
      <button type="button" className={editor.isActive('code') ? 'active' : ''} aria-label={localize('行内代码', 'Inline code')}
        onClick={() => editor.chain().focus().toggleCode().run()}>{'</>'}</button>
      <button type="button" className={editor.isActive('link') ? 'active' : ''} aria-label={localize('链接', 'Link')}
        onClick={openLinkEditor}>↗</button>
      <button type="button" aria-label={localize('更多格式', 'More formats')} aria-expanded={moreFormats}
        onClick={() => setMoreFormats(value => !value)}>…</button>
      {moreFormats && <div className="note-extra-formats">
        <select aria-label={localize('段落样式', 'Text style')} value={editor?.isActive('heading', { level: 1 }) ? 'h1'
          : editor?.isActive('heading', { level: 2 }) ? 'h2'
            : editor?.isActive('heading', { level: 3 }) ? 'h3'
              : editor?.isActive('heading', { level: 4 }) ? 'h4'
                : editor?.isActive('heading', { level: 5 }) ? 'h5'
                  : editor?.isActive('heading', { level: 6 }) ? 'h6' : 'p'}
          onChange={(event) => {
            const value = event.target.value
            if (value === 'p') editor?.chain().focus().setParagraph().run()
            else editor?.chain().focus().setHeading({ level: Number(value.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6 }).run()
          }}>
          <option value="p">{localize('正文', 'Paragraph')}</option>
          <option value="h1">{localize('一级标题', 'Heading 1')}</option>
          <option value="h2">{localize('二级标题', 'Heading 2')}</option>
          <option value="h3">{localize('三级标题', 'Heading 3')}</option>
          <option value="h4">{localize('四级标题', 'Heading 4')}</option>
          <option value="h5">{localize('五级标题', 'Heading 5')}</option>
          <option value="h6">{localize('六级标题', 'Heading 6')}</option>
        </select>
        <button type="button" aria-label={localize('无序列表', 'Bullet list')} title={localize('无序列表', 'Bullet list')} className={editor?.isActive('bulletList') ? 'active' : ''} onClick={() => toggleListKind(editor, 'bulletList')}><UnorderedListOutlined /></button>
        <button type="button" aria-label={localize('有序列表', 'Ordered list')} title={localize('有序列表', 'Ordered list')} className={editor?.isActive('orderedList') ? 'active' : ''} onClick={() => toggleListKind(editor, 'orderedList')}><OrderedListOutlined /></button>
        <button type="button" aria-label={localize('任务列表', 'Task list')} title={localize('任务列表', 'Task list')} className={editor?.isActive('taskList') ? 'active' : ''} onClick={() => toggleListKind(editor, 'taskList')}><CheckSquareOutlined /></button>
          <button type="button" aria-label={localize('下标', 'Subscript')} title={localize('下标', 'Subscript')} className={editor?.isActive('subscript') ? 'active' : ''} onClick={() => editor?.chain().focus().toggleSubscript().run()}>{localize('X₂', 'X₂')}</button>
          <button type="button" aria-label={localize('上标', 'Superscript')} title={localize('上标', 'Superscript')} className={editor?.isActive('superscript') ? 'active' : ''} onClick={() => editor?.chain().focus().toggleSuperscript().run()}>{localize('X²', 'X²')}</button>
          <button type="button" aria-label={localize('行内公式', 'Inline equation')} title={localize('行内公式', 'Inline equation')} onClick={() => setMathEditor({ kind: 'inline', value: '' })}>∑</button>
          <button type="button" aria-label={localize('引用', 'Blockquote')} title={localize('引用', 'Blockquote')} className={editor?.isActive('blockquote') ? 'active' : ''} onClick={() => editor?.chain().focus().toggleBlockquote().run()}><QuoteIcon /></button>
          <button type="button" aria-label={localize('代码块', 'Code block')} title={localize('代码块', 'Code block')} className={editor?.isActive('codeBlock') ? 'active' : ''} onClick={() => editor?.chain().focus().toggleCodeBlock().run()}>{'{ }'}</button>
          <button type="button" aria-label={localize('清除格式', 'Clear formatting')} title={localize('清除格式', 'Clear formatting')} onClick={() => editor?.chain().focus().unsetAllMarks().clearNodes().run()}>{localize('Tx', 'Tx')}</button>
      </div>}
    </div>, document.body)}
    {slashMenu && createPortal(<div className="note-block-slash-menu app-floating-menu app-floating-menu-portal" role="listbox"
      aria-label={localize('插入内容块', 'Insert block')}
      style={{ left: Math.max(8, Math.min(slashMenu.anchor.left, window.innerWidth - 292)), top: Math.max(8, Math.min(slashMenu.anchor.top + 5, window.innerHeight - 360)) }}>
      <header>{localize('插入内容块', 'Insert block')}<small>{localize('输入关键词筛选', 'Type to filter')}</small></header>
      {filteredSlashCommands.length ? filteredSlashCommands.map((command, index) => <button type="button" role="option"
        disabled={command.id === 'image' && imageUploading}
        aria-selected={index === slashMenu.selected} className={index === slashMenu.selected ? 'selected' : ''} key={command.id}
        onPointerDown={(event) => event.preventDefault()} onClick={() => runSlashCommand(command.id)}>
        <strong>{command.label}</strong><span>{command.hint}</span>
      </button>) : <p>{localize('没有匹配的内容块', 'No matching blocks')}</p>}
    </div>, document.body)}
    {referencePreview && createPortal(<aside className="note-reference-preview app-floating-menu app-floating-menu-portal"
      style={{ left: Math.max(8, Math.min(referencePreview.anchor.left, window.innerWidth - 370)), top: Math.max(8, Math.min(referencePreview.anchor.bottom + 6, window.innerHeight - 190)) }}>
      <small>{referencePreview.location?.targetType === 'note_block' ? localize('笔记内容块', 'Note block')
        : referencePreview.location?.targetType === 'note' ? localize('笔记', 'Note') : localize('任务卡片', 'Task card')}</small>
      <strong>{referencePreview.location?.title || localize('引用目标不可用', 'Reference unavailable')}</strong>
      {referencePreview.location?.path && <small className="note-reference-preview-path">{referencePreview.location.path}</small>}
      {referencePreview.location?.content && <p>{referencePreview.location.content}</p>}
    </aside>, document.body)}
    {editor && referenceRepair && !referenceRepair.choosing && createPortal(<section className="note-reference-repair app-floating-menu app-floating-menu-portal"
      role="dialog" aria-label={localize('修复缺失引用', 'Repair missing reference')}
      style={{ left: Math.max(8, Math.min(referenceRepair.anchor.left, window.innerWidth - 260)), top: Math.max(8, Math.min(referenceRepair.anchor.bottom + 5, window.innerHeight - 150)) }}>
      <strong>{localize('引用目标已不存在', 'Reference target is unavailable')}</strong>
      <button type="button" onClick={() => setReferenceRepair((current) => current ? { ...current, choosing: true } : null)}>{localize('重新绑定…', 'Rebind…')}</button>
      <button type="button" className="danger" onClick={() => {
        const node = editor.state.doc.nodeAt(referenceRepair.pos)
        if (node?.type.name === 'entityReference') editor.view.dispatch(editor.state.tr.delete(referenceRepair.pos, referenceRepair.pos + node.nodeSize))
        setReferenceRepair(null)
      }}>{localize('移除引用', 'Remove reference')}</button>
      <button type="button" onClick={() => setReferenceRepair(null)}>{localize('取消', 'Cancel')}</button>
    </section>, document.body)}
    {editor && referenceRepair?.choosing && <NoteReferencePicker anchor={referenceRepair.anchor} onClose={() => setReferenceRepair(null)}
      onSelect={(target) => {
        const node = editor.state.doc.nodeAt(referenceRepair.pos)
        if (node?.type.name === 'entityReference') editor.view.dispatch(editor.state.tr.setNodeMarkup(referenceRepair.pos, undefined, {
          ...node.attrs, targetType: target.targetType, targetId: target.targetId, noteId: target.noteId,
          label: target.preview || target.title || node.attrs.label
        }))
        setReferenceRepair(null)
      }} />}
    {dragValidationMessage && <div className="history-notice important" role="alert">{dragValidationMessage}</div>}
  </div>
}
