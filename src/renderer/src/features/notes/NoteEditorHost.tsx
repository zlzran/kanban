import { subscribeEntities } from '../../platform/entitySubscriptions'
import { memo, useEffect, useState } from 'react'
import type { BoardCard, StoredNoteDocument } from '../../../../shared/types'
import { takeDetachedDraft, waitForDetachedDraft, type DetachedDraft } from './noteDraftRecovery'
import { localize } from '../../contexts/LanguageContext'
import { hasPendingNoteDraft, workspaceRepository } from '../../platform/electronWorkspaceRepository'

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

export function useNoteTitleEnter(noteId: string | undefined) {
  const [pending, setPending] = useState<string>()
  useEffect(() => {
    if (pending && pending !== noteId) setPending(undefined)
  }, [pending, noteId])
  function onTitleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.blur()
    setPending(noteId)
  }
  return { onTitleKeyDown, onTitleEnter: pending && pending === noteId ? () => setPending(undefined) : undefined }
}

export const NoteEditorHost = memo(function NoteEditorHost(props: {
  noteId: string
  onTitleEnter?: () => void
  autoFocusAtEnd?: boolean
  onBodyFocused?: () => void
  boundTaskRootParentId?: string | null
  onCreateBoundTask?: (title: string, content: string, blockId: string, parentTaskId: string | null) => BoardCard
  onMoveBoundTask?: (taskId: string, parentTaskId: string | null) => Promise<boolean>
  onCreateReferencedNote?: (title: string) => Promise<import('../../../../shared/types').NoteReferenceTarget | null>
  outlineSlot?: HTMLDivElement | null
  saveSlot?: HTMLSpanElement | null
  onOpenVersionHistory?: () => void
}): React.JSX.Element {
  const [journalScope, setJournalScope] = useState<string>()
  const [recovery, setRecovery] = useState<DetachedDraft>()
  const [reloadId, setReloadId] = useState(0)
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
    const load = (refresh = false): void => {
      const request = ++generation
      void waitForDetachedDraft(props.noteId).then(async () => {
        if (!active || request !== generation) return
        const loaded = await workspaceRepository.loadNoteDocument(props.noteId)
        // Recheck at completion: the user can start typing during a remote read.
        if (!active || request !== generation || (refresh && hasPendingNoteDraft(props.noteId))) return
        let detached = takeDetachedDraft(props.noteId)
        if (!refresh) {
          const journal = await workspaceRepository.readNoteJournal(props.noteId).catch(() => null)
          if (!active || request !== generation) return
          if (journal?.data && !detached) {
            const cached = JSON.parse(journal.data) as Omit<DetachedDraft, 'session'>
            if (cached.input.document.documentId !== props.noteId || cached.base.documentId !== props.noteId)
              throw new Error('Invalid recovery document')
            if (JSON.stringify(cached.input.document) === JSON.stringify(loaded.document)) {
              void workspaceRepository.writeNoteJournal(props.noteId, journal.scope, null).catch(() => undefined)
            } else detached = { ...cached, session: {}, fromJournal: true }
          }
          setJournalScope(journal?.scope)
        }
        setRecovery(detached)
        setDocument(loaded)
        setLoadingFailed(false)
      }).catch(() => {
        if (active && request === generation) setLoadingFailed(true)
      })
    }
    load()
    const refreshRemoteDocument = (changes: import('../../../../shared/types').RemoteEntityChange[]): void => {
      if (changes.some((change) => change.entityType === 'note_document' && change.entityId === props.noteId
        || change.entityType === 'note_block' && change.noteId === props.noteId)) load(true)
    }
    const refreshMode = (event: Event): void => {
      if ((event as CustomEvent<{ noteId: string }>).detail?.noteId === props.noteId) load(true)
    }
    const clearForWorkspaceSwitch = (): void => {
      active = false
      generation++
      setDocument(null)
      setLoadingFailed(true)
    }
    const stopRefreshRemoteDocument = subscribeEntities(['note_document', 'note_block'], refreshRemoteDocument)
    window.addEventListener('yishankanban:note-editor-mode-changed', refreshMode)
    window.addEventListener('yishankanban:workspace-switched', clearForWorkspaceSwitch)
    return () => {
      active = false
      stopRefreshRemoteDocument()
      window.removeEventListener('yishankanban:note-editor-mode-changed', refreshMode)
      window.removeEventListener('yishankanban:workspace-switched', clearForWorkspaceSwitch)
    }
  }, [props.noteId])

  if ((!document || !Editor) && !loadingFailed) return <div className="note-editor-loading" role="status">
    {document
      ? localize('正在加载块编辑器…', 'Loading block editor…')
      : localize('正在加载笔记…', 'Loading note…')}
  </div>

  if (document && Editor) return <div className="note-editor-host"><Editor key={`${props.noteId}:blocks:${document.revision}:${reloadId}`} noteId={props.noteId}
    journalScope={journalScope} recovery={recovery} onReload={latest => { setRecovery(undefined); setDocument(latest); setReloadId(id => id + 1) }}
    onTitleEnter={props.onTitleEnter}
    autoFocusAtEnd={props.autoFocusAtEnd} onBodyFocused={props.onBodyFocused} boundTaskRootParentId={props.boundTaskRootParentId} onCreateBoundTask={props.onCreateBoundTask}
    onMoveBoundTask={props.onMoveBoundTask} onCreateReferencedNote={props.onCreateReferencedNote}
    outlineSlot={props.outlineSlot} saveSlot={props.saveSlot} onOpenVersionHistory={props.onOpenVersionHistory} source={document} /></div>

  return <div className="note-editor-host"><span className="note-block-load-error">
    {localize('无法加载块笔记，请重试', 'Could not load the block note. Please try again.')}
  </span></div>
})
