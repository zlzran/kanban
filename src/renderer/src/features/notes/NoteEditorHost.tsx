import { memo, useEffect, useState } from 'react'
import type { BoardCard, StoredNoteDocument } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

let noteBlockEditorModule: Promise<typeof import('./NoteBlockEditor')> | null = null
let loadedNoteBlockEditorModule: typeof import('./NoteBlockEditor') | null = null
const loadNoteBlockEditor = (): Promise<typeof import('./NoteBlockEditor')> => {
  noteBlockEditorModule ||= import('./NoteBlockEditor').then((module) => {
    loadedNoteBlockEditorModule = module
    return module
  })
  return noteBlockEditorModule
}

/** Starts the editor chunk while the note document is being read from SQLite. */
export function preloadNoteBlockEditor(): Promise<void> {
  return loadNoteBlockEditor().then(() => undefined)
}

export const NoteEditorHost = memo(function NoteEditorHost(props: {
  noteId: string
  autoFocusAtEnd?: boolean
  boundTaskRootParentId?: string | null
  onCreateBoundTask?: (title: string, content: string, blockId: string, parentTaskId: string | null) => Promise<BoardCard | null>
  onMoveBoundTask?: (taskId: string, parentTaskId: string | null) => Promise<boolean>
  onCreateReferencedNote?: (title: string) => Promise<import('../../../../shared/types').NoteReferenceTarget | null>
  onOpenVersionHistory?: () => void
}): React.JSX.Element {
  const [document, setDocument] = useState<StoredNoteDocument | null>(null)
  const [Editor, setEditor] = useState(() => loadedNoteBlockEditorModule?.NoteBlockEditor || null)
  const [loadingFailed, setLoadingFailed] = useState(false)

  useEffect(() => {
    let active = true
    // Load the editor chunk and document in parallel. The old modal path
    // started importing the editor only after SQLite returned the document.
    void loadNoteBlockEditor().then((module) => {
      if (active) setEditor(() => module.NoteBlockEditor)
    }).catch(() => { if (active) setLoadingFailed(true) })
    let generation = 0
    const load = (): void => {
      const request = ++generation
      void workspaceRepository.loadNoteDocument(props.noteId).then((loaded) => {
      if (active && request === generation) {
        setDocument(loaded)
        setLoadingFailed(false)
      }
    }).catch(() => {
      if (active && request === generation) setLoadingFailed(true)
    }) }
    load()
    const refreshRemoteDocument = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../../../shared/types').RemoteEntityChange[]>).detail || []
      if (changes.some((change) => change.entityType === 'note_document' && change.entityId === props.noteId
        || change.entityType === 'note_block' && change.noteId === props.noteId)) load()
    }
    const refreshMode = (event: Event): void => {
      if ((event as CustomEvent<{ noteId: string }>).detail?.noteId === props.noteId) load()
    }
    const clearForWorkspaceSwitch = (): void => {
      active = false
      generation++
      setDocument(null)
      setLoadingFailed(true)
    }
    window.addEventListener('yishankanban:entities-changed', refreshRemoteDocument)
    window.addEventListener('yishankanban:note-editor-mode-changed', refreshMode)
    window.addEventListener('yishankanban:workspace-switched', clearForWorkspaceSwitch)
    return () => {
      active = false
      window.removeEventListener('yishankanban:entities-changed', refreshRemoteDocument)
      window.removeEventListener('yishankanban:note-editor-mode-changed', refreshMode)
      window.removeEventListener('yishankanban:workspace-switched', clearForWorkspaceSwitch)
    }
  }, [props.noteId])

  if ((!document || !Editor) && !loadingFailed) return <div className="note-editor-loading" role="status">
    {document
      ? localize('正在加载块编辑器…', 'Loading block editor…')
      : localize('正在加载笔记…', 'Loading note…')}
  </div>

  if (document && Editor) return <div className="note-editor-host"><Editor key={`${props.noteId}:blocks:${document.revision}`} noteId={props.noteId}
    autoFocusAtEnd={props.autoFocusAtEnd} boundTaskRootParentId={props.boundTaskRootParentId} onCreateBoundTask={props.onCreateBoundTask}
    onMoveBoundTask={props.onMoveBoundTask} onCreateReferencedNote={props.onCreateReferencedNote}
    onOpenVersionHistory={props.onOpenVersionHistory} source={document} /></div>

  return <div className="note-editor-host"><span className="note-block-load-error">
    {localize('无法加载块笔记，请重试', 'Could not load the block note. Please try again.')}
  </span></div>
})
