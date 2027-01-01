import { editorText } from './iosEditorText'
import { noteDeleteKeys } from './noteDeleteKeys'
export { noteSplitHtml } from './noteSplitHtml'
import { withFields } from './noteDocumentFields'
import { Markdown } from '@tiptap/markdown'
import { renderNoteMarkdownPreview } from '../../../../shared/utils/noteMarkdown'
import { blockSelection, duplicateNode } from './iosBlockSelection'
import { slashBar } from './iosNoteSlash'
import { noteImageInitialRatio } from './noteImageSizing'
import { editMath, mathExtensions } from './iosNoteMath'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import { editNoteLink } from './iosNoteLink'
import { tableTools } from './iosNoteTable'
import { blockFocus } from './iosBlockFocus'
import { editBlockProperties } from './iosBlockProperties'
import { noteFindPanel } from './iosNoteFind'
import { noteIcons } from './iosNoteIcons.generated'
import { Editor, Node, Extension, type JSONContent } from '@tiptap/core'
import { Fragment, type Node as PMNode } from '@tiptap/pm/model'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { NodeSelection, Plugin, Selection, TextSelection } from '@tiptap/pm/state'
import TaskItem from '@tiptap/extension-task-item'
import CodeBlock from '@tiptap/extension-code-block'
import { TableKit } from '@tiptap/extension-table'
import { EntityReferenceExtension } from './EntityReferenceExtension'
import { clearNoteFormatting, CODE_LANGUAGES, noteBaseExtensions, noteMarks, noteIds, BlockMetadataAttributes, taskBindingAttributes } from './noteEditorCore'
import { blockDocumentToEditorJson, editorJsonToBlockDocument, restoreMarkdownReferences } from './noteBlockDocument'
import type { NoteBlockDocument, NoteBlock } from '../../../../shared/types'

const task = TaskItem.extend({
  content: '(paragraph|heading) block*',
  addAttributes() { return { ...this.parent?.(), ...taskBindingAttributes() } }
}).configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } })

const embed = Node.create({
  name: 'entityReferenceEmbed', group: 'block', atom: true,
  addAttributes: () => ({ targetType: { default: 'note_block' }, targetId: { default: '' }, label: { default: '' } }),
  renderHTML: ({ node }) => ['button', { type: 'button', class: 'embed', 'data-target-id': node.attrs.targetId,
    'data-target-type': node.attrs.targetType }, node.attrs.label || editorText('引用', 'Reference')]
})

// A keyboard deletion, selection replacement or undo can remove an entire bound subtree.
const protectTodos = Extension.create({
  name: 'protectTodos',
  addProseMirrorPlugins: () => [new Plugin({
    filterTransaction(tr, state) {
      if (!tr.docChanged) return true
      const ids = new Set<string>()
      tr.doc.descendants(n => { if (n.type.name === 'taskItem') ids.add(n.attrs.id) })
      let removed = false
      state.doc.descendants(n => { if (n.type.name === 'taskItem' && n.attrs.id && !ids.has(n.attrs.id)) removed = true })
      return !removed || window.confirm(editorText('删除待办？', 'Delete to-do?'))
    }
  })]
})

// Empty inline arrays are omitted by ProseMirror. Accept only known schema
// defaults on the way in, leaving extensions and explicit values untouched.
function comparableBlock(block: NoteBlock): NoteBlock {
  const normalized = { ...block }
  if (Array.isArray(block.content) && !block.content.length) delete normalized.content
  if (block.children) normalized.children = block.children.map(comparableBlock)
  if (block.type === 'task_list_item' && (block.props === undefined ||
    (block.props && typeof block.props === 'object' && !Array.isArray(block.props)))) {
    normalized.props = { checked: false, bindingState: 'active', reopenStatus: 'staged', ...block.props }
  }
  return normalized
}

function canonical(value: unknown) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
}

const css = `
.mobile-note .ProseMirror .outside-focus{display:none!important}
.ProseMirror li.focus-ancestor{list-style:none}
.ProseMirror li.focus-ancestor>label{display:none}
#block-path>button{border-radius:0;border-right:1px solid color-mix(in srgb,CanvasText 16%,transparent)}
#block-path:not([hidden]){display:flex;align-items:center;flex:none;padding:3px 8px;
  border-bottom:1px solid color-mix(in srgb,CanvasText 12%,transparent)}
#block-path div{display:flex;overflow-x:auto;scrollbar-width:none;align-items:center}
#block-path button{background:transparent;color:LinkText;max-width:145px;flex:none;height:38px;
  overflow:hidden;text-overflow:ellipsis;font-size:14px;padding:0 6px}
#block-path div button:before{content:'›';margin-right:8px;color:GrayText}
#block-path button[aria-current]{color:CanvasText;font-weight:600}

#note-math .math-preview,.ProseMirror .block-math-inner{overflow-x:auto;padding:10px 0;font-size:1.15em}
.ProseMirror .tiptap-mathematics-render{cursor:pointer;user-select:none;-webkit-user-select:none}
.ProseMirror [data-type=inline-math]{display:inline-block;max-width:100%;overflow-x:auto;vertical-align:middle}
#note-link footer{display:flex;justify-content:space-between}
:is(#block-properties,#note-link,#note-math){box-sizing:border-box;width:min(94vw,440px);max-height:94dvh;padding:0 16px 16px;border:0;
  border-radius:16px;background:Canvas;color:CanvasText;overflow:auto}
:is(#block-properties,#note-link,#note-math)::backdrop{background:rgba(0,0,0,.3)}
:is(#block-properties,#note-link,#note-math) header{display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;background:Canvas}
:is(#block-properties,#note-link,#note-math) button{background:transparent;color:LinkText;min-height:44px;padding:0 4px;font-size:16px}
:is(#block-properties,#note-link,#note-math) label{display:block;margin:8px 0;font-size:14px}
:is(#block-properties,#note-link,#note-math) input,:is(#block-properties,#note-link,#note-math) textarea{width:100%;margin-top:4px;display:block;font:inherit;font-size:16px;
  padding:9px;border:0;border-radius:8px;color:CanvasText;background:color-mix(in srgb,CanvasText 7%,Canvas)}
:is(#block-properties,#note-link,#note-math) [role=alert]{font-size:14px;color:#d33}

#note-find{flex:none;padding:5px 10px;border-bottom:1px solid color-mix(in srgb,CanvasText 15%,transparent)}
#note-find div{display:flex;align-items:center;gap:4px}
#note-find div+div{margin-top:4px}
#note-find input{min-width:0;flex:1;width:0;font:inherit;font-size:16px;padding:6px 8px;border:0;border-radius:7px;
  color:CanvasText;background:color-mix(in srgb,CanvasText 7%,Canvas)}
#note-find button{min-height:36px;background:transparent;color:LinkText;font-size:14px;padding:4px}
#note-find button:disabled{color:GrayText}
#note-find output{font-size:12px;color:GrayText;font-variant-numeric:tabular-nums}
.ProseMirror .find-hit{background:rgba(255,200,10,.32);border-radius:3px}
.ProseMirror .find-current{background:#ffca52;color:#171400;outline:1px solid #bb8200}
.ProseMirror .fold-hidden:has(.find-current){display:block!important}

.ProseMirror [data-type=details]{margin:.7em 0;padding:6px 9px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 18%,Canvas)}
.ProseMirror [data-type=details] summary{display:block;font-weight:600;list-style:none}
.ProseMirror summary button.fold-toggle{width:36px;height:38px}
.ProseMirror summary::-webkit-details-marker{display:none}
.ProseMirror [data-type=detailsContent]{padding-left:18px}
.ProseMirror .fold-hidden{display:none!important}
.mobile-note .block-grip{position:fixed;z-index:4;right:0;width:32px;height:36px;border:0;padding:0;
  color:GrayText;background:Canvas;border-radius:9px;touch-action:none;user-select:none;-webkit-user-select:none;
  -webkit-touch-callout:none;cursor:grab;font-size:21px}
.mobile-note .block-grip:active{color:LinkText;cursor:grabbing}
.mobile-note .drop-line{position:fixed;pointer-events:none;background:LinkText;height:3px;border-radius:2px;z-index:5}
.mobile-note .moving-note-block{opacity:.5}
.ProseMirror button.fold-toggle{display:inline-flex;justify-content:center;align-items:center;vertical-align:middle;
 width:30px;height:28px;padding:0;margin-right:4px;border:0;border-radius:6px;background:transparent;color:LinkText}

body.mobile-note{display:flex;flex-direction:column;margin:0;padding:0;height:100vh;height:100dvh;overflow:hidden}
.note-writing-area{flex:1;overflow:auto;min-height:0;scroll-padding:16px 0 36px}
.mobile-note #toolbar,#block-selection:not([hidden]),#slash-options:not([hidden]),:is(#heading-options,#code-options):not([hidden]),#image-options:not([hidden]),#table-options:not([hidden]){display:flex;flex:none;align-items:center;gap:4px;
  padding:5px 10px;overflow-x:auto;background:Canvas;border-top:1px solid color-mix(in srgb,CanvasText 14%,transparent);
  scrollbar-width:none;overscroll-behavior-x:contain}
.mobile-note #toolbar{overflow:hidden}
#toolbar-formats,#toolbar #slash-options:not([hidden]){display:flex;align-items:center;gap:4px;flex:1;min-width:0;overflow-x:auto;
  padding:0;border:0;scrollbar-width:none;overscroll-behavior-x:contain}
#slash-options:not([hidden]) ~ #toolbar-formats{display:none}
@media(max-width:350px){
  .mobile-note #toolbar{padding-inline:4px;gap:2px}
  #toolbar-formats{gap:2px}
  #toolbar #toolbar-formats button{padding-inline:4px}
}
#block-selection span{white-space:nowrap;font-size:13px;color:GrayText}
#block-selection button:disabled{color:GrayText;opacity:.55}
#block-selection button.remove{color:#dc3636}
#block-selection button[aria-pressed=true],.ProseMirror .batch-selected{background:color-mix(in srgb,LinkText 14%,Canvas);color:LinkText}
.ProseMirror .batch-selected{outline:1px solid LinkText;border-radius:5px}
.selecting-blocks .ProseMirror{user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.selecting-blocks .batch-target{cursor:pointer}
.selecting-blocks .batch-target *{pointer-events:none}
.selecting-blocks .block-grip{display:none}
/* Reading, scrolling and revealing a reference should leave the full height for content. */
.mobile-note:not(.editing-note) > :is(#toolbar,#heading-options,#code-options,#image-options,#table-options){display:none}
.mobile-note button{color:CanvasText;touch-action:manipulation}
#block-selection button,#toolbar button,#slash-options button,:is(#heading-options,#code-options) button,#image-options button,#table-options button{flex:none;min-width:40px;min-height:40px;font-size:15px;white-space:nowrap;
  background:transparent;border:0;border-radius:8px;padding:0 8px}
#toolbar button svg{width:18px;height:18px;vertical-align:middle;pointer-events:none}
#slash-options button[aria-pressed=true],#toolbar button[aria-pressed=true],#toolbar button[aria-expanded=true],:is(#heading-options,#code-options) button[aria-pressed=true],#image-options button[aria-pressed=true]{
  background:color-mix(in srgb,LinkText 13%,Canvas);color:LinkText}
.ProseMirror{box-sizing:border-box;outline:none;min-height:100%;line-height:1.55;font-size:17px;
  overflow-wrap:anywhere;padding:6px 34px 72px 18px}
.ProseMirror h1,.ProseMirror h2,.ProseMirror h3{line-height:1.3;margin:.6em 0}
.ProseMirror .located{outline:2px solid Highlight;scroll-margin-top:60px}
.ProseMirror p{margin:.4em 0}.ProseMirror blockquote{border-left:3px solid GrayText;margin:0;padding-left:12px}
.ProseMirror :not(pre)>code{background:color-mix(in srgb,CanvasText 8%,Canvas);padding:1px 4px;border-radius:4px}
.ProseMirror pre{white-space:pre-wrap;background:color-mix(in srgb,CanvasText 8%,Canvas);padding:10px;border-radius:8px}
.ProseMirror img.ProseMirror-selectednode{outline:2px solid LinkText;outline-offset:1px}
.ProseMirror img{max-width:100%;height:auto}.ProseMirror ul,.ProseMirror ol{padding-left:24px}
.ProseMirror ul[data-type=taskList]{padding:0;list-style:none}
.ProseMirror li[data-type=taskItem]{display:flex;gap:8px}
.ProseMirror li[data-type=taskItem]>label{padding-top:.4em}
.ProseMirror li[data-type=taskItem]>div{flex:1;min-width:0}
.ProseMirror .note-task-binding-action{float:right;display:grid;place-items:center;width:34px;height:30px;
  border:0;background:transparent;color:inherit;opacity:.72;padding:0;touch-action:manipulation}
.ProseMirror .note-task-binding-action svg{width:19px;height:19px;stroke:currentColor;stroke-linecap:round;stroke-width:2.5}
.ProseMirror .note-task-binding-action.missing{color:#d44}
#table-options button:disabled{color:GrayText;opacity:.55}
#table-options button.remove{color:#dc3636}
#table-options button[aria-pressed=true]{color:LinkText;background:color-mix(in srgb,LinkText 12%,Canvas)}
:is(#heading-options,#code-options):not([hidden]) ~ #table-options,#image-options:not([hidden]) ~ #table-options{display:none}
.ProseMirror .tableWrapper{overflow-x:auto;margin:10px 0;max-width:100%}
.ProseMirror th{background:color-mix(in srgb,CanvasText 6%,Canvas)}
.ProseMirror :is(td,th).selectedCell{background:color-mix(in srgb,LinkText 20%,Canvas)}
.ProseMirror :is(td,th)>p{margin:0;min-height:30px}
.ProseMirror table{border-collapse:collapse;width:100%;table-layout:fixed}
.ProseMirror td,.ProseMirror th{border:1px solid GrayText;padding:4px}
.note-entity-reference{color:#2686e8}
`

type Post = (name: string, body: unknown) => void
type ReadingPosition = { blockId: string; offset: number; top: number }

// Only navigation state crosses this bridge. Never add positions to the block document.
export function trackReadingPosition(saved: ReadingPosition | null, save: (position: ReadingPosition) => void) {
  const host = document.querySelector<HTMLElement>('.note-writing-area')
  const root = document.querySelector<HTMLElement>(host ? '.ProseMirror' : '#root')
  const pane = host ?? document.scrollingElement
  if (!root || !pane) return
  const viewportTop = () => host?.getBoundingClientRect().top ?? 0
  let interacted = false
  let pending = false
  let timer = 0
  const flush = () => {
    clearTimeout(timer)
    timer = 0
    if (!pending || !interacted || !pane.clientHeight || root.classList.contains('focused-block')) return
    pending = false
    const top = Math.max(0, Math.min(pane.scrollTop, pane.scrollHeight - pane.clientHeight))
    const edge = viewportTop()
    // Find the first visible top-level block without measuring the whole note.
    let low = 0, high = root.children.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (root.children[mid].getBoundingClientRect().bottom <= edge) low = mid + 1
      else high = mid
    }
    const block = root.children[low] as HTMLElement | undefined
    const offset = block ? block.getBoundingClientRect().top - edge : 0
    save({ blockId: top > 0 ? block?.dataset.id ?? '' : '', offset, top })
  }
  const anchor = saved?.blockId
    ? root.querySelector<HTMLElement>('[data-id="' + CSS.escape(saved.blockId) + '"]') : null
  const restore = () => {
    if (interacted || !saved || !pane.clientHeight) return
    const top = anchor?.isConnected && anchor.getClientRects().length
      ? pane.scrollTop + anchor.getBoundingClientRect().top - viewportTop() - saved.offset
      : saved.top
    if (Math.abs(pane.scrollTop - top) > 0.5) pane.scrollTop = Math.max(0, top)
  }
  const observer = new ResizeObserver(restore)
  const stopRestoring = () => {
    observer.disconnect()
    root.removeEventListener('load', restore, true)
  }
  if (saved && saved.top > 0) {
    observer.observe(root)
    observer.observe(pane)
    root.addEventListener('load', restore, true)
    restore()
  }
  function takeControl() {
    stopRestoring()
    interacted = true
  }
  for (const event of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
    window.addEventListener(event, takeControl, { capture: true, passive: true })
  }
  const scrollTarget = host ?? document
  scrollTarget.addEventListener('scroll', () => {
    if (!interacted) return
    pending = true
    if (!timer) timer = window.setTimeout(flush, 120)
  }, { passive: true })
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush() })
  return {
    flush,
    beforeReveal() {
      flush()
      stopRestoring()
      interacted = false
    }
  }
}

export function mount(source: NoteBlockDocument, update: (next: NoteBlockDocument) => void, post: Post, initialFolds: string[] = []) {
  const host = document.createElement('div')
  const toolbar = document.createElement('div')
  toolbar.id = 'toolbar'
  const formats = document.createElement('div')
  formats.id = 'toolbar-formats'
  const folds = new Set(initialFolds)
  const saveFolds = () => post('yishankanbanFolds', [...folds].slice(0, 500).sort())
  const isList = (node: PMNode) => ['bulletList', 'orderedList', 'taskList'].includes(node.type.name)
  // Keep the shared open attribute intact. A local entry reverses the document default.
  const isClosed = (node: PMNode) => node.type.name === 'details'
    ? Boolean(node.attrs.open) === folds.has(node.attrs.id) : folds.has(node.attrs.id)
  const localDetails = Details.extend({
    addNodeView: () => null,
    renderHTML: ({ HTMLAttributes }) => ['div', { ...HTMLAttributes, 'data-type': 'details' }, 0]
  }).configure({ persist: true })
  const localContent = DetailsContent.extend({ addNodeView: () => null })
  function foldDecorations(doc: PMNode) {
    const result: Decoration[] = []
    doc.descendants((node, pos) => {
      const id = node.attrs.id
      const details = node.type.name === 'details'
      if (!id || (!details && !['taskItem', 'listItem'].includes(node.type.name)) || !node.firstChild?.isTextblock) return
      if (node.type.name === 'taskItem' && (node.attrs.boundTaskId || ['detached', 'deleted'].includes(node.attrs.bindingState))) {
        const missing = node.attrs.bindingState === 'deleted'
        result.push(Decoration.widget(pos + 2, () => {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'note-task-binding-action' + (missing ? ' missing' : '')
          button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8h.01M8 8h.01M12.8 8h.01"/></svg>'
          button.setAttribute('aria-label', editorText('待办菜单', 'To-do menu'))
          button.onmousedown = event => event.preventDefault()
          button.onclick = event => {
            event.preventDefault()
            event.stopPropagation()
            post('yishankanbanReference', { type: 'bound_task', id })
          }
          return button
        }, { side: -1, key: 'bound-task:' + id + ':' + missing, stopEvent: () => true }))
      }
      let nested = false
      const collapsed = isClosed(node)
      node.forEach((child, offset) => {
        if (details ? child.type.name !== 'detailsContent' : !isList(child)) return
        nested = true
        const start = pos + 1 + offset
        if (collapsed) result.push(Decoration.node(start, start + child.nodeSize, { class: 'fold-hidden' }))
      })
      if (!nested) return
      result.push(Decoration.widget(pos + 2, view => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'fold-toggle'
        button.setAttribute('aria-expanded', String(!collapsed))
        button.setAttribute('aria-label', details ? (collapsed ? editorText('展开内容', 'Expand content') : editorText('收起内容', 'Collapse content'))
          : (collapsed ? editorText('展开子列表', 'Expand sublist') : editorText('折叠子列表', 'Collapse sublist')))
        button.textContent = collapsed ? '▸' : '▾'
        button.onmousedown = event => event.preventDefault()
        button.onclick = () => {
          if (!folds.delete(id)) folds.add(id)
          const tr = view.state.tr.setMeta('noteFolds', true)
          const { from, to } = view.state.selection
          if (!collapsed && to >= pos + 1 + node.firstChild!.nodeSize && from < pos + node.nodeSize) {
            tr.setSelection(Selection.near(tr.doc.resolve(pos + 2)))
          }
          view.dispatch(tr)
          saveFolds()
        }
        return button
      }, { key: JSON.stringify([id, pos, node.nodeSize, collapsed]), side: -1, stopEvent: () => true }))
    })
    return DecorationSet.create(doc, result)
  }
  const folding = Extension.create({
    name: 'localNoteFolds',
    addProseMirrorPlugins() {
      const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
        state: {
          init: (_, state) => foldDecorations(state.doc),
          apply: (tr, current) => tr.docChanged || tr.getMeta('noteFolds') ? foldDecorations(tr.doc) : current
        },
        props: { decorations: state => plugin.getState(state) }
      })
      return [plugin]
    }
  })
  const openLink = (href: string) => post('yishankanbanOpenLink', href)
  const editor: Editor = new Editor({
    element: host,
    extensions: [...noteBaseExtensions(false, false), CodeBlock, task, TableKit.configure({ table: { resizable: false, renderWrapper: true, cellMinWidth: 94 } }),
      ...noteMarks, ...mathExtensions(() => editor), localDetails, DetailsSummary, localContent, EntityReferenceExtension, embed, BlockMetadataAttributes, noteIds, protectTodos, folding],
    content: blockDocumentToEditorJson(source) as JSONContent, enableContentCheck: true,
    editorProps: {
      handleDOMEvents: {
        ...noteDeleteKeys,
        click(_, event) {
          const anchor = (event.target as HTMLElement).closest('a')
          if (anchor) {
            event.preventDefault()
            const pos = editor.view.posAtDOM(anchor, 0)
            editor.commands.setTextSelection(pos)
            editor.commands.extendMarkRange('link')
            editNoteLink(editor, openLink)
            return true
          }
          const el = (event.target as HTMLElement).closest<HTMLElement>('[data-target-id]')
          if (el) post('yishankanbanReference', { type: el.dataset.targetType, id: el.dataset.targetId })
          return !!el
        }
      },
      // Never import someone else's block IDs, task bindings or external image URLs via HTML.
      handlePaste(view, event) {
        const text = event.clipboardData?.getData('text/plain')
        if (!text) return true
        const match = /^\[((?:\\\]|[^\]])+)\]\(yishankanban-ref:\/\/(note|note_block|card)\/([^\s)]+)\)$/.exec(text.trim())
        if (match && view.state.selection.$from.parent.type.spec.code !== true) {
          let targetId = ''
          try { targetId = decodeURIComponent(match[3]) } catch { /* Keep malformed references as literal text. */ }
          if (targetId && !/[\u0000-\u001f]/.test(targetId)) {
            const reference = view.state.schema.nodes.entityReference.create({
              targetType: match[2], targetId, label: match[1].replaceAll('\\]', ']')
            })
            view.dispatch(view.state.tr.replaceSelectionWith(reference, false).insertText(' ').scrollIntoView())
            return true
          }
        }
        view.dispatch(view.state.tr.insertText(text))
        return true
      },
      handleDrop: () => true
    }
  })
  const fields = source.blocks[0]?.props?.noteFields
  const read = () => withFields(editorJsonToBlockDocument(source.documentId, editor.getJSON()), fields)
  // Reject silent schema coercion (including unknown metadata, marks and invalid list shapes).
  try {
    editor.state.doc.check()
    if (canonical(read()) !== canonical({ ...source, blocks: source.blocks.map(comparableBlock) })) { editor.destroy(); return false }
  } catch { editor.destroy(); return false }

  const focus = blockFocus(editor)
  const batch = blockSelection(editor, text => post('yishankanbanCopyBlocks', text))
  const embeds = () => Array.from(host.querySelectorAll<HTMLElement>('.embed'))
  const refresh = () => embeds().forEach(el => post('yishankanbanEmbed',
    { type: el.dataset.targetType, id: el.dataset.targetId }))
  const chain = () => editor.chain().focus()
  function activeBlock() {
    const { $from } = editor.state.selection
    let depth = $from.depth
    if (!depth) return null
    for (let d = depth; d > 0; d--) {
      if (['taskItem', 'listItem'].includes($from.node(d).type.name)) { depth = d; break }
    }
    return { parent: $from.node(depth - 1), index: $from.index(depth - 1), start: $from.before(depth) }
  }

  function copyBlockReference() {
    const selected = editor.state.selection
    const block = activeBlock()
    const node = selected instanceof NodeSelection && selected.node.isBlock
      ? selected.node : block?.parent.child(block.index)
    const id = node?.attrs.id
    if (typeof id !== 'string' || !id) return false
    // Mac reads Markdown links with a closing bracket delimiter.
    const text = node?.textContent.replace(/\s+/g, ' ').trim().replaceAll(']', '］') || editorText('内容块', 'Block')
    post('yishankanbanCopyReference', { id, label: Array.from(text).slice(0, 36).join('') })
    return true
  }

  function moveSibling(source: NonNullable<ReturnType<typeof activeBlock>>, target: number) {
    const { parent, index, start } = source
    if (index === target || target < 0 || target >= parent.childCount) return false
    const first = Math.min(index, target), last = Math.max(index, target)
    let from = start
    for (let i = first; i < index; i++) from -= parent.child(i).nodeSize
    const nodes = Array.from({ length: last - first + 1 }, (_, i) => parent.child(first + i))
    const [moving] = nodes.splice(index - first, 1)
    nodes.splice(target - first, 0, moving)
    const fragment = Fragment.fromArray(nodes)
    if (!parent.canReplace(first, last + 1, fragment)) return false
    const tr = editor.state.tr.replaceWith(from, from + fragment.size, fragment)
    const next = from + (target > index ? fragment.size - moving.nodeSize : 0)
    tr.setSelection(Selection.near(tr.doc.resolve(next + 1)))
    editor.view.dispatch(tr.scrollIntoView())
    return true
  }

  function changeBlock(action: 'up' | 'down' | 'duplicate' | 'delete') {
    const { state, view } = editor
    const source = activeBlock()
    if (!source) return false
    const { parent, index, start } = source
    const block = parent.child(index)
    const end = start + block.nodeSize
    const tr = state.tr
    if (action === 'delete') {
      tr.deleteRange(start, end)
    } else if (action === 'duplicate') {
      if (!parent.canReplaceWith(index + 1, index + 1, block.type)) return false
      tr.insert(end, duplicateNode(block))
    } else {
      return moveSibling(source, index + (action === 'up' ? -1 : 1))
    }
    view.dispatch(tr.scrollIntoView())
    return true
  }
  const grip = document.createElement('button')
  grip.className = 'block-grip'
  grip.setAttribute('aria-label', editorText('点按多选，拖动调整同级块顺序', 'Tap to select blocks or drag to reorder siblings'))
  grip.textContent = '⋮'
  grip.hidden = true
  const line = document.createElement('div')
  line.className = 'drop-line'
  line.hidden = true

  type Drag = {
    pointer: number
    doc: PMNode
    source: NonNullable<ReturnType<typeof activeBlock>>
    element: HTMLElement
    siblings: HTMLElement[]
    target: number
    x: number
    y: number
  }
  let drag: Drag | null = null
  let frame = 0
  function positionGrip() {
    if (drag) return
    const source = activeBlock()
    const node = source && editor.view.nodeDOM(source.start)
    grip.hidden = true
    if (focus.current() || !editor.view.hasFocus() || !editor.state.selection.empty || !source ||
      source.parent.childCount < 2 || !(node instanceof HTMLElement)) return
    const rect = node.getBoundingClientRect()
    const viewport = host.getBoundingClientRect()
    if (rect.top < viewport.top || rect.top + 36 > viewport.bottom) return
    grip.style.top = rect.top + 'px'
    grip.hidden = false
  }
  function updateDrop() {
    if (!drag) return
    const { source, siblings, x, y } = drag
    const bounds = host.getBoundingClientRect()
    drag.target = source.index
    line.hidden = true
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return
    const first = siblings[0].getBoundingClientRect()
    const last = siblings[siblings.length - 1].getBoundingClientRect()
    if (y < first.top - 12 || y > last.bottom + 12) return
    let lo = 0, hi = siblings.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const rect = siblings[mid].getBoundingClientRect()
      if (y < rect.top + rect.height / 2) hi = mid
      else lo = mid + 1
    }
    const target = lo > source.index ? lo - 1 : lo
    if (target === source.index) return
    const rect = siblings[target].getBoundingClientRect()
    const edge = target > source.index ? rect.bottom : rect.top
    if (edge < bounds.top || edge > bounds.bottom) return
    drag.target = target
    line.style.left = rect.left + 'px'
    line.style.width = rect.width + 'px'
    line.style.top = (edge - 1) + 'px'
    line.hidden = false
  }
  function scrollDrag() {
    if (!drag) return
    const rect = host.getBoundingClientRect()
    const step = drag.y < rect.top + 36 ? -7 : drag.y > rect.bottom - 36 ? 7 : 0
    if (step && drag.y >= rect.top && drag.y <= rect.bottom) {
      host.scrollTop += step
      updateDrop()
    }
    frame = requestAnimationFrame(scrollDrag)
  }
  function endDrag(commit: boolean) {
    const current = drag
    if (!current) return
    drag = null
    cancelAnimationFrame(frame)
    current.element.classList.remove('moving-note-block')
    line.hidden = true
    if (commit && current.doc === editor.state.doc) moveSibling(current.source, current.target)
    positionGrip()
  }
  let press: { x: number; y: number } | null = null
  grip.onpointerdown = event => {
    event.preventDefault()
    const source = activeBlock()
    if (!event.isPrimary || event.button !== 0 || !source || drag || editor.view.composing) return
    let pos = source.start
    for (let i = 0; i < source.index; i++) pos -= source.parent.child(i).nodeSize
    const siblings: HTMLElement[] = []
    source.parent.forEach((_, offset) => {
      const node = editor.view.nodeDOM(pos + offset)
      if (node instanceof HTMLElement) siblings.push(node)
    })
    if (siblings.length !== source.parent.childCount) return
    press = { x: event.clientX, y: event.clientY }
    grip.setPointerCapture(event.pointerId)
    const element = siblings[source.index]
    drag = { source, siblings, element, doc: editor.state.doc, target: source.index,
      pointer: event.pointerId, x: event.clientX, y: event.clientY }
    element.classList.add('moving-note-block')
    frame = requestAnimationFrame(scrollDrag)
  }
  grip.onpointermove = event => {
    if (!drag || event.pointerId !== drag.pointer) return
    if (press && Math.hypot(press.x - event.clientX, press.y - event.clientY) > 6) press = null
    drag.x = event.clientX
    drag.y = event.clientY
    updateDrop()
  }
  grip.onpointerup = event => {
    if (event.pointerId !== drag?.pointer) return
    const tap = press && Math.hypot(press.x - event.clientX, press.y - event.clientY) <= 6
    const source = drag.source
    endDrag(!tap)
    if (tap) batch.enter(source)
  }
  grip.onclick = event => {
    if (event.detail === 0) batch.enter(activeBlock())
  }
  grip.onpointercancel = grip.onlostpointercapture = () => endDrag(false)
  editor.on('transaction', () => {
    if (drag && drag.doc !== editor.state.doc) endDrag(false)
    positionGrip()
  })
  editor.view.dom.addEventListener('focus', () => requestAnimationFrame(positionGrip))
  editor.view.dom.addEventListener('blur', () => { endDrag(false); grip.hidden = true })
  host.addEventListener('scroll', positionGrip)
  new ResizeObserver(positionGrip).observe(host)

  const headings = document.createElement('div')
  headings.id = 'heading-options'
  headings.hidden = true
  const imageOptions = document.createElement('div')
  imageOptions.id = 'image-options'
  imageOptions.hidden = true
  imageOptions.setAttribute('role', 'group')
  imageOptions.setAttribute('aria-label', editorText('图片宽度', 'Image width'))
  const selectedImage = () => {
    const selection = editor.state.selection
    return selection instanceof NodeSelection && selection.node.type.name === 'image' ? selection : null
  }
  function imageRatio(width: number) {
    const root = editor.view.dom
    const style = getComputedStyle(root)
    return noteImageInitialRatio(width, root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
  }
  const sizes = [25, 50, 75, 100, 0].map(percent => {
    const button = document.createElement('button')
    button.textContent = percent ? percent + '%' : editorText('原始大小', 'Original size')
    button.onmousedown = event => event.preventDefault()
    button.onclick = () => {
      const image = selectedImage()
      if (!image) return
      const dom = editor.view.nodeDOM(image.from)
      const width = image.node.attrs.originalWidth || (dom instanceof HTMLImageElement && dom.naturalWidth)
      if (!percent && !width) return
      const ratio = percent ? percent / 100 : imageRatio(width)
      if (image.node.attrs.ratio === ratio) return
      const tr = editor.state.tr.setNodeMarkup(image.from, undefined, { ...image.node.attrs, ratio })
      editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, image.from)))
    }
    imageOptions.append(button)
    return { button, percent }
  })
  editor.on('transaction', () => {
    const selection = selectedImage()
    imageOptions.hidden = !selection
    if (!selection) return
    showHeadings(false)
    for (const { button, percent } of sizes) {
      button.setAttribute('aria-pressed', String(selection.node.attrs.ratio === percent / 100))
    }
  })
  const convert = document.createElement('button')
  convert.type = 'button'
  convert.textContent = editorText('转为任务卡片', 'Convert to task')
  convert.hidden = true
  convert.onmousedown = event => event.preventDefault()
  function selectionText() {
    const { doc, selection } = editor.state
    if (!(selection instanceof TextSelection) || selection.empty) return ''
    return doc.textBetween(selection.from, selection.to, '\n', node => {
      if (node.type.name === 'hardBreak') return '\n'
      if (node.type.name === 'entityReference') return String(node.attrs.label || '')
      return ''
    }).trim()
  }
  convert.onclick = () => {
    const text = selectionText()
    if (text) post('yishankanbanConvert', text)
  }
  editor.on('selectionUpdate', () => {
    const wasHidden = convert.hidden
    convert.hidden = !selectionText()
    if (wasHidden && !convert.hidden) formats.scrollLeft = 0
  })
  formats.append(convert)
  const heading = document.createElement('button')
  heading.textContent = editorText('标题', 'Heading')
  heading.setAttribute('aria-controls', headings.id)
  const languages = document.createElement('div')
  languages.id = 'code-options'
  languages.hidden = true
  languages.setAttribute('role', 'toolbar')
  languages.setAttribute('aria-label', editorText('代码语言', 'Code language'))
  for (const language of ['', ...CODE_LANGUAGES]) {
    const option = document.createElement('button')
    option.textContent = language || editorText('纯文本', 'Plain text')
    option.dataset.language = language
    option.onmousedown = event => event.preventDefault()
    option.onclick = () => {
      if (editor.isActive('codeBlock')) chain().updateAttributes('codeBlock', { language: language || null }).run()
    }
    languages.append(option)
  }
  function syncLanguages() {
    const visible = editor.isActive('codeBlock') && headings.hidden
    const opening = visible && languages.hidden
    languages.hidden = !visible
    if (!visible) return
    const value = editor.getAttributes('codeBlock').language || ''
    if (!opening && languages.dataset.value === value) return
    languages.dataset.value = value
    for (const option of Array.from(languages.children)) {
      const selected = option.getAttribute('data-language') === value
      option.setAttribute('aria-pressed', String(selected))
      if (selected && opening) option.scrollIntoView({ block: 'nearest', inline: 'center' })
    }
  }
  editor.on('transaction', syncLanguages)
  function showHeadings(visible: boolean) {
    headings.hidden = !visible
    syncLanguages()
    heading.setAttribute('aria-expanded', String(visible))
  }
  heading.onmousedown = e => e.preventDefault()
  heading.onclick = () => showHeadings(headings.hidden)
  formats.append(heading)
  const tableBar = tableTools(editor, formats, () => showHeadings(false))
  function syncHeading() {
    heading.setAttribute('aria-pressed', String(editor.isActive('heading')))
    for (const item of Array.from(headings.children)) {
      const level = Number(item.getAttribute('data-level'))
      item.setAttribute('aria-pressed', String(level ? editor.isActive('heading', { level }) : editor.isActive('paragraph')))
    }
  }
  for (const level of [0, 1, 2, 3, 4, 5, 6] as const) {
    const button = document.createElement('button')
    button.dataset.level = String(level)
    button.textContent = level ? 'H' + level : editorText('正文', 'Paragraph')
    button.setAttribute('aria-label', level ? editorText(level + ' 级标题', 'Heading ' + level) : editorText('正文', 'Paragraph'))
    button.onmousedown = e => e.preventDefault()
    button.onclick = () => {
      showHeadings(false)
      if (level) chain().setHeading({ level }).run()
      else chain().setParagraph().run()
    }
    headings.append(button)
  }
  syncHeading()
  editor.on('transaction', syncHeading)
  host.addEventListener('pointerdown', () => showHeadings(false))
  let hasCaret = false
  editor.view.dom.addEventListener('focus', () => {
    hasCaret = true
    document.body.classList.add('editing-note')
  })
  editor.view.dom.addEventListener('blur', () => {
    document.body.classList.remove('editing-note')
    showHeadings(false)
  })
  const listItem = () => editor.isActive('taskItem') ? 'taskItem' : 'listItem'
  const formatLabels: Record<string, string> = {
    '行内公式': '∑', '链接': '↗', '下标': 'X₂', '上标': 'X²', '清除格式': 'Tx', '行内代码': '</>', '代码块': '{ }'
  }
  const controls: [string, string, () => boolean][] = [
    ['撤销', '', () => chain().undo().run()],
    ['重做', '', () => chain().redo().run()],
    ['列表', 'bulletList', () => chain().toggleBulletList().run()],
    ['编号', 'orderedList', () => chain().toggleOrderedList().run()],
    ['待办', 'taskList', () => chain().toggleTaskList().run()],
    ['缩进', '', () => chain().sinkListItem(listItem()).run()],
    ['减少缩进', '', () => chain().liftListItem(listItem()).run()],
    ['粗体', 'bold', () => chain().toggleBold().run()],
    ['斜体', 'italic', () => chain().toggleItalic().run()],
    ['下划线', 'underline', () => chain().toggleUnderline().run()],
    ['高亮', 'highlight', () => chain().toggleHighlight().run()],
    ['删除线', 'strike', () => chain().toggleStrike().run()],
    ['下标', 'subscript', () => chain().toggleSubscript().run()],
    ['上标', 'superscript', () => chain().toggleSuperscript().run()],
    ['清除格式', '', () => clearNoteFormatting(editor)],
    ['引用', 'blockquote', () => chain().toggleBlockquote().run()],
    ['行内代码', 'code', () => chain().toggleCode().run()],
    ['链接', 'link', () => editNoteLink(editor, openLink)],
    ['行内公式', '', () => editMath(editor, 'inline')],
    ['块公式', '', () => editMath(editor, 'block')],
    ['折叠块', '', () => chain().setDetails().run()],
    ['分隔线', '', () => chain().setHorizontalRule().run()],
    ['代码块', 'codeBlock', () => chain().toggleCodeBlock().run()],
    ['多选', '', () => batch.enter(activeBlock())],
    ['上移', '', () => changeBlock('up')],
    ['下移', '', () => changeBlock('down')],
    ['聚焦此块', '', () => focus.enter(activeBlock()?.start)],
    ['块属性', '', () => editBlockProperties(editor, activeBlock()?.start)],
    ['插入 Markdown', '', () => insertMarkdownAfter(editor)],
    ['复制块引用', '', copyBlockReference],
    ['复制块', '', () => changeBlock('duplicate')],
    ['删除块', '', () => changeBlock('delete')]
  ]
  for (const [key, mark, run] of controls) {
    const label = editorText(key, controlNames[key])
    const button = document.createElement('button')
    button.setAttribute('aria-label', label)
    if (noteIcons[key]) {
      button.innerHTML = noteIcons[key]
      button.title = label
    } else {
      button.textContent = formatLabels[key] ?? label
      button.title = label
    }
    button.onmousedown = e => e.preventDefault()
    button.onclick = () => { showHeadings(false); run() }
    const container = key === '撤销' || key === '重做' ? toolbar : formats
    container.append(button)
    if (['上移', '下移', '复制块', '多选', '插入 Markdown'].includes(key)) {
      editor.on('transaction', () => { button.hidden = !!focus.current() })
    }
    if (mark) {
      const sync = () => button.setAttribute('aria-pressed', String(editor.isActive(mark)))
      editor.on('transaction', sync)
      sync()
    }
  }
  // Native pickers temporarily blur WebKit. The editor keeps its last selection.
  function insertFromPicker(content: JSONContent) {
    batch.exit()
    const { doc, selection, schema } = editor.state
    const node = schema.nodeFromJSON(content)
    const { $to } = selection
    const inline = node.isInline && hasCaret && $to.parent.canReplaceWith($to.index(), $to.index(), node.type)
    const block = node.isInline && !inline ? schema.nodes.paragraph.create(null, node) : node
    let pos = doc.content.size
    if (inline) pos = selection.to
    else if (hasCaret) {
      for (let depth = $to.depth; depth >= 0; depth--) {
        const index = $to.indexAfter(depth)
        if ($to.node(depth).canReplaceWith(index, index, block.type)) {
          pos = $to.posAtIndex(index, depth)
          break
        }
      }
    }
    const focused = focus.current()
    if (focused && (pos <= focused.pos || pos >= focused.end)) focus.exit()
    const tr = editor.state.tr.insert(pos, block)
    if (!tr.docChanged) throw Error('insert failed')
    tr.setSelection(Selection.near(tr.doc.resolve(pos + block.nodeSize), -1))
    editor.view.dispatch(tr.scrollIntoView())
    if (editor.state.doc === doc) throw Error('insert failed')
  }
  function mergeBindings(saved: NoteBlockDocument) {
    const bindings = new Map<string, NonNullable<NoteBlock['props']>>()
    function visit(blocks: NoteBlock[]) {
      for (const b of blocks) {
        if (b.type === 'task_list_item' && b.props?.boundTaskId) bindings.set(b.id, b.props)
        if (b.children) visit(b.children)
      }
    }
    visit(saved.blocks)
    const tr = editor.state.tr
    tr.doc.descendants((n, pos) => {
      const props = bindings.get(n.attrs.id)
      if (n.type.name !== 'taskItem' || !props || (n.attrs.boundTaskId && n.attrs.boundTaskId !== props.boundTaskId)) return
      const attrs = { ...n.attrs }
      for (const key of Object.keys(taskBindingAttributes())) if (key in props) attrs[key] = props[key]
      tr.setNodeMarkup(pos, undefined, attrs)
    })
    if (tr.docChanged) editor.view.dispatch(tr.setMeta('bindingRefresh', true).setMeta('addToHistory', false))
  }
  // Observe only while the document outline is visible. Navigation never
  // changes the text selection or focuses the keyboard.
  let watching = false
  let lastHeading: string | undefined
  let outlineFrame = 0
  function publishHeading(id: string) {
    if (!watching || id === lastHeading) return
    lastHeading = id
    post('yishankanbanHeading', id)
  }
  function cursorHeading() {
    if (!watching || !editor.isFocused) return
    const { $from } = editor.state.selection
    let id = ''
    editor.state.doc.nodesBetween(0, $from.pos, node => {
      if (node.type.name === 'heading') id = node.attrs.id
    })
    publishHeading(id)
  }
  function viewportHeading() {
    if (outlineFrame) return
    outlineFrame = requestAnimationFrame(() => {
      outlineFrame = 0
      const edge = host.getBoundingClientRect().top + 40
      let id = ''
      for (const heading of Array.from(host.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6'))) {
        if (!heading.getClientRects().length) continue
        if (heading.getBoundingClientRect().top > edge) break
        id = heading.dataset.id || ''
      }
      publishHeading(id)
    })
  }
  function watchNoteHeadings(enabled: boolean) {
    if (enabled === watching) return
    watching = enabled
    lastHeading = undefined
    if (enabled) {
      host.addEventListener('scroll', viewportHeading, { passive: true })
      editor.on('selectionUpdate', cursorHeading)
      if (editor.isFocused) cursorHeading()
      else viewportHeading()
    } else {
      host.removeEventListener('scroll', viewportHeading)
      editor.off('selectionUpdate', cursorHeading)
      cancelAnimationFrame(outlineFrame)
      outlineFrame = 0
    }
  }
  Object.assign(window, {
    mergeBindings, watchNoteHeadings,
    revealBlock(id: string) {
      batch.exit()
      focus.exit()
      let found = false
      editor.state.doc.descendants((n, pos) => {
        if (n.attrs.id !== id) return
        const path = editor.state.doc.resolve(pos)
        let expanded = false
        for (let depth = 1; depth <= path.depth; depth++) {
          const ancestor = path.node(depth)
          if (ancestor.type.name === 'details' && path.index(depth) === 1 && isClosed(ancestor)) {
            if (!folds.delete(ancestor.attrs.id)) folds.add(ancestor.attrs.id)
            expanded = true
          }
          if (isList(ancestor) && folds.delete(path.node(depth - 1).attrs.id)) expanded = true
        }
        if (expanded) {
          editor.view.dispatch(editor.state.tr.setMeta('noteFolds', true))
          saveFolds()
        }
        const el = editor.view.nodeDOM(pos)
        if (el instanceof HTMLElement) {
          el.scrollIntoView({ block: 'center' })
          el.classList.add('located')
          setTimeout(() => el.classList.remove('located'), 1600)
          found = true
        }
      })
      return found
    },
    insertImage(src: string, originalWidth?: number) {
      const ratio = originalWidth ? imageRatio(originalWidth) : 1
      insertFromPicker({ type: 'image', attrs: { src, ratio, originalWidth, alt: '' } })
    },
    insertReference(targetType: string, targetId: string, label: string, asEmbed: boolean) {
      insertFromPicker({ type: asEmbed ? 'entityReferenceEmbed' : 'entityReference', attrs: { targetType, targetId, label } })
      if (asEmbed) refresh()
    },
    showEmbed(type: string, id: string, title: string, preview: string) {
      for (const el of embeds()) if (el.dataset.targetId === id && el.dataset.targetType === type)
        el.textContent = [title, preview].filter(Boolean).join('\n')
    }
  })
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  host.className = 'note-writing-area'
  document.body.classList.remove('editing-note')
  document.body.classList.add('mobile-note')
  const slash = slashBar(editor, kind => post('yishankanbanPicker', kind))
  toolbar.append(slash, formats)
  document.body.replaceChildren(noteFindPanel(editor, () => { batch.exit(); focus.exit() }), focus.bar, host, headings, languages, imageOptions, tableBar, toolbar, batch.bar, grip, line)
  window.addEventListener('focus', refresh)
  refresh()
  editor.on('update', () => update(read()))
  return true
}

// Use the same Markdown parser and block converter as the desktop editor.
// File bytes stay in the native picker. Only explicitly selected paths are resolvable.
export function parseTransfer(id: string, text: string, path: string, images: Record<string, string>, loose: boolean) {
  const parser = new Editor({
    element: document.createElement('div'),
    extensions: [...noteBaseExtensions(false, false), CodeBlock, task, TableKit, ...noteMarks, Markdown],
    content: { type: 'doc', content: [{ type: 'paragraph' }] }
  })
  try {
    if (!parser.markdown) throw Error('Parser unavailable')
    const json = parser.markdown.parse(text)
    restoreMarkdownReferences(json)
    const base = new URL(path.split('/').map(encodeURIComponent).join('/'), 'https://local.invalid/')
    const visit = (node: JSONContent) => {
      if (node.attrs) {
        for (const key of ['id', 'taskId', 'boundTaskId', 'bindingState', 'reopenStatus']) delete node.attrs[key]
      }
      if (node.type === 'image' && node.attrs) {
        const raw = String(node.attrs.src)
        const url = new URL(raw, base)
        if (url.origin === base.origin) {
          const key = decodeURIComponent(url.pathname.slice(1))
          const asset = images[key] || (loose ? images[key.split('/').pop()!] : undefined)
          if (typeof asset !== 'string' || !asset.startsWith('yishankanban-attachment://image/')) throw Error('Missing asset')
          node.attrs.src = asset
        } else if (!/^https?:\/\//i.test(raw)) throw Error('Unsupported image source')
      }
      node.content?.forEach(visit)
    }
    visit(json)
    const doc = editorJsonToBlockDocument(id, json)
    if (!doc.blocks.length) doc.blocks.push({ type: 'paragraph', id: crypto.randomUUID() })
    return JSON.stringify(doc)
  } finally {
    parser.destroy()
  }
}

export function renderTransfer(markdown: string) {
  return renderNoteMarkdownPreview(markdown)
}

// Keep the system paste action literal. Explicit insertion writes a fresh set of
// sibling blocks in one editor transaction without replacing the current selection.
function insertMarkdownAfter(editor: Editor) {
  const { doc, selection } = editor.state
  const at = selection.$to.depth ? selection.$to.after(1) : selection.to
  const dialog = document.createElement('dialog')
  dialog.id = 'insert-markdown'
  dialog.setAttribute('aria-label', editorText('插入 Markdown', 'Insert Markdown'))
  dialog.style.cssText = 'width:min(85vw,460px);border:0;border-radius:14px;color:inherit;background:Canvas;padding:16px'
  dialog.innerHTML = `<form><label>${editorText('在当前顶层块后插入 Markdown', 'Insert Markdown after the current top-level block')}<textarea autofocus rows="7" style="display:block;width:100%;box-sizing:border-box;margin:12px 0;font:16px monospace"></textarea></label><p role="alert"></p><footer style="display:flex;justify-content:space-between"><button type="button">${editorText('取消', 'Cancel')}</button><button type="submit">${editorText('插入', 'Insert')}</button></footer></form>`
  const input = dialog.querySelector('textarea')!
  const message = dialog.querySelector('[role=alert]')!
  dialog.querySelector('button')!.onclick = () => dialog.close()
  dialog.onclose = () => { dialog.remove(); if (!editor.isDestroyed) editor.commands.focus() }
  dialog.querySelector('form')!.onsubmit = event => {
    event.preventDefault()
    if (editor.isDestroyed || !editor.state.doc.eq(doc)) {
      message.textContent = editorText('笔记已更新，请取消后重新选择位置。', 'This note changed. Cancel and choose the position again.')
      return
    }
    if (!input.value.trim()) { message.textContent = editorText('请输入 Markdown。', 'Enter Markdown.'); return }
    try {
      const parsed = JSON.parse(parseTransfer(crypto.randomUUID(), input.value, 'paste.md', {}, false))
      const json = blockDocumentToEditorJson(parsed)
      const draft = editor.schema.nodeFromJSON(json)
      draft.check()
      const transaction = editor.state.tr.insert(at, draft.content)
      transaction.doc.check()
      if (!transaction.docChanged) throw Error('No insertion')
      editor.view.dispatch(transaction.scrollIntoView())
      dialog.close()
    } catch {
      message.textContent = editorText('无法插入，请检查格式。带本地图片的文件请通过笔记导入。', 'Check the format. Use note import for files with local images.')
    }
  }
  document.body.append(dialog)
  dialog.showModal()
  return true
}

const controlNames: Record<string, string> = {
  '撤销': 'Undo',
  '重做': 'Redo',
  '列表': 'List',
  '编号': 'Numbered list',
  '待办': 'To-do',
  '缩进': 'Indent',
  '减少缩进': 'Outdent',
  '粗体': 'Bold',
  '斜体': 'Italic',
  '下划线': 'Underline',
  '高亮': 'Highlight',
  '删除线': 'Strikethrough',
  '下标': 'Subscript',
  '上标': 'Superscript',
  '清除格式': 'Clear formatting',
  '引用': 'Quote',
  '行内代码': 'Inline code',
  '链接': 'Link',
  '行内公式': 'Inline math',
  '块公式': 'Display math',
  '折叠块': 'Toggle block',
  '分隔线': 'Divider',
  '代码块': 'Code block',
  '多选': 'Select blocks',
  '上移': 'Move up',
  '下移': 'Move down',
  '聚焦此块': 'Focus on block',
  '块属性': 'Block properties',
  '插入 Markdown': 'Insert Markdown',
  '复制块引用': 'Copy block reference',
  '复制块': 'Duplicate block',
  '删除块': 'Delete block',
}
