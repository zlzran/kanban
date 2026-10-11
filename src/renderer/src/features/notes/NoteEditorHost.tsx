import { lazy, Suspense, useEffect, useState } from 'react'
import type { BoardCard, StoredNoteDocument } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

const NoteBlockEditor = lazy(async () => {
  const module = await import('./NoteBlockEditor')
  return { default: module.NoteBlockEditor }
})

export function NoteEditorHost(props: {
  noteId: string
  onConvertSelection?: (text: string) => void
  boundTaskRootParentId?: string | null
  onCreateBoundTask?: (title: string, content: string, blockId: string, parentTaskId: string | null) => BoardCard | null
  onMoveBoundTask?: (taskId: string, parentTaskId: string | null) => void
  onOpenVersionHistory?: () => void
}): React.JSX.Element {
  const [document, setDocument] = useState<StoredNoteDocument | null>(null)
  const [loadingFailed, setLoadingFailed] = useState(false)

  useEffect(() => {
    let active = true
    const load = (): void => { void workspaceRepository.loadNoteDocument(props.noteId).then((loaded) => {
      if (active) {
        setDocument(loaded)
        setLoadingFailed(false)
      }
    }).catch(() => {
      if (active) setLoadingFailed(true)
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
    window.addEventListener('cardex:entities-changed', refreshRemoteDocument)
    window.addEventListener('cardex:note-editor-mode-changed', refreshMode)
    return () => {
      active = false
      window.removeEventListener('cardex:entities-changed', refreshRemoteDocument)
      window.removeEventListener('cardex:note-editor-mode-changed', refreshMode)
    }
  }, [props.noteId])

  if (!document && !loadingFailed) return <div className="note-editor-loading" role="status">
    {localize('正在加载笔记…', 'Loading note…')}
  </div>

  if (document) return <div className="note-editor-host"><Suspense fallback={<div className="note-editor-loading" role="status">
    {localize('正在加载块编辑器…', 'Loading block editor…')}
  </div>}><NoteBlockEditor key={`${props.noteId}:blocks`} noteId={props.noteId} onConvertSelection={props.onConvertSelection}
    boundTaskRootParentId={props.boundTaskRootParentId} onCreateBoundTask={props.onCreateBoundTask}
    onMoveBoundTask={props.onMoveBoundTask} onOpenVersionHistory={props.onOpenVersionHistory} source={document} /></Suspense></div>

  return <div className="note-editor-host"><span className="note-block-load-error">
    {localize('无法加载块笔记，请重试', 'Could not load the block note. Please try again.')}
  </span></div>
}
