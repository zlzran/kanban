import { lazy, memo, Suspense, useEffect, useState } from 'react'
import type { BoardCard, StoredNoteDocument } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

let noteBlockEditorModule: Promise<typeof import('./NoteBlockEditor')> | null = null
const loadNoteBlockEditor = (): Promise<typeof import('./NoteBlockEditor')> => {
  noteBlockEditorModule ||= import('./NoteBlockEditor')
  return noteBlockEditorModule
}

/** Starts the editor chunk while the note document is being read from SQLite. */
export function preloadNoteBlockEditor(): Promise<void> {
  return loadNoteBlockEditor().then(() => undefined)
}

const NoteBlockEditor = lazy(async () => {
  const module = await loadNoteBlockEditor()
  return { default: module.NoteBlockEditor }
})

export const NoteEditorHost = memo(function NoteEditorHost(props: {
  noteId: string
  boundTaskRootParentId?: string | null
  onCreateBoundTask?: (title: string, content: string, blockId: string, parentTaskId: string | null) => BoardCard | null
  onMoveBoundTask?: (taskId: string, parentTaskId: string | null) => void
  onOpenVersionHistory?: () => void
}): React.JSX.Element {
  const [document, setDocument] = useState<StoredNoteDocument | null>(null)
  const [loadingFailed, setLoadingFailed] = useState(false)

  useEffect(() => {
    let active = true
    // Load the editor chunk and document in parallel. The old modal path
    // started importing the editor only after SQLite returned the document.
    void preloadNoteBlockEditor().catch(() => { if (active) setLoadingFailed(true) })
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

  if (!document && !loadingFailed) return <div className="note-editor-loading" role="status">
    {localize('正在加载笔记…', 'Loading note…')}
  </div>

  if (document) return <div className="note-editor-host"><Suspense fallback={<div className="note-editor-loading" role="status">
    {localize('正在加载块编辑器…', 'Loading block editor…')}
  </div>}><NoteBlockEditor key={`${props.noteId}:blocks`} noteId={props.noteId}
    boundTaskRootParentId={props.boundTaskRootParentId} onCreateBoundTask={props.onCreateBoundTask}
    onMoveBoundTask={props.onMoveBoundTask} onOpenVersionHistory={props.onOpenVersionHistory} source={document} /></Suspense></div>

  return <div className="note-editor-host"><span className="note-block-load-error">
    {localize('无法加载块笔记，请重试', 'Could not load the block note. Please try again.')}
  </span></div>
})
