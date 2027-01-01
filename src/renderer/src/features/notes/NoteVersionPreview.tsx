import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { UniqueID } from '@tiptap/extension-unique-id'
import TaskList from '@tiptap/extension-task-list'
import { TableKit } from '@tiptap/extension-table'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import Mathematics from '@tiptap/extension-mathematics'
import Highlight from '@tiptap/extension-highlight'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import type { NoteVersion } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { blockDocumentToEditorJson } from './noteBlockDocument'
import { EntityReferenceExtension } from './EntityReferenceExtension'
import { EntityReferenceEmbedExtension } from './EntityReferenceEmbedExtension'
import { BoundTaskItem, NoteImage, noteBlockLowlight } from './NoteBlockEditor'

export default function NoteVersionPreview({ version }: { version: NoteVersion }): React.JSX.Element {
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      CodeBlockLowlight.configure({ lowlight: noteBlockLowlight, defaultLanguage: null }),
      NoteImage.configure({ allowBase64: false, inline: true }),
      TaskList,
      BoundTaskItem.configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } }),
      TableKit.configure({ table: { resizable: false } }),
      Details.configure({ persist: true }),
      DetailsSummary,
      DetailsContent,
      Highlight,
      Subscript,
      Superscript,
      Mathematics.configure({ katexOptions: { throwOnError: false } }),
      EntityReferenceExtension,
      EntityReferenceEmbedExtension,
      Markdown,
      UniqueID.configure({ types: 'all', attributeName: 'id' })
    ],
    content: blockDocumentToEditorJson(version.document),
    contentType: 'json',
    editorProps: {
      attributes: {
        class: 'note-block-prosemirror note-version-prosemirror',
        'aria-label': localize('历史版本内容', 'Version content')
      }
    }
  }, [version.id])

  return <EditorContent editor={editor} className="note-version-block-preview" />
}
