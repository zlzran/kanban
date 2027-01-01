import type { Note } from '../../../../shared/types/note'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { localize } from '../../contexts/LanguageContext'
import { NoteEditorHost, useNoteTitleEnter } from './NoteEditorHost'
import { navigateToReference } from './referenceNavigation'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

export interface NoteCardEditModalProps {
  note: Note
  onCreateBoundTask: React.ComponentProps<typeof NoteEditorHost>['onCreateBoundTask']
  boundTaskRootParentId: string | null
  onRename: (title: string) => Promise<boolean>
  onClose: () => void
}

export function NoteCardEditModal({ note, onRename, onClose, onCreateBoundTask, boundTaskRootParentId }: NoteCardEditModalProps): React.JSX.Element {
  const { onTitleKeyDown, onTitleEnter } = useNoteTitleEnter(note.id)
  const [title, setTitle] = useState(note.title)
  const [opening, setOpening] = useState(false)
  const [navigationFailed, setNavigationFailed] = useState(false)
  const titleRef = useRef(note.title)
  const savedTitleRef = useRef(note.title)
  const pendingTitle = useRef<{ title: string; saved: Promise<boolean> } | null>(null)
  const titleTimer = useRef<number | undefined>(undefined)
  const onRenameRef = useRef(onRename)
  const onCloseRef = useRef(onClose)

  useEffect(() => { onRenameRef.current = onRename }, [onRename])
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  const saveTitle = (): Promise<boolean> => {
    window.clearTimeout(titleTimer.current)
    const value = titleRef.current
    const pending = pendingTitle.current
    if (!pending && value === savedTitleRef.current) return Promise.resolve(true)
    const next = value.trim() || localize('未命名', 'Untitled')
    if (pending?.title === next) return pending.saved
    titleRef.current = next
    setTitle(next)
    const saved = onRenameRef.current(next).then(ok => {
      if (ok) savedTitleRef.current = next
      return ok
    }).catch(() => false).finally(() => {
      if (pendingTitle.current?.saved === saved) pendingTitle.current = null
    })
    pendingTitle.current = { title: next, saved }
    return saved
  }

  useEffect(() => () => window.clearTimeout(titleTimer.current), [])

  const close = async (): Promise<void> => {
    const saved = saveTitle()
    const submitted = titleRef.current
    if (!await saved) {
      setNavigationFailed(true)
      return
    }
    if (submitted === titleRef.current && !pendingTitle.current) onCloseRef.current()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        void close()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const flushTitle = (): void => { void saveTitle() }
    window.addEventListener('yishankanban:flush-before-close', flushTitle)
    return () => window.removeEventListener('yishankanban:flush-before-close', flushTitle)
  }, [])

  useEffect(() => {
    const closeBeforeOpeningTask = (event: Event): void => {
      const target = (event as CustomEvent<{ targetType?: string }>).detail
      if (target?.targetType !== 'card') return
      void close()
    }
    window.addEventListener('yishankanban:navigate-reference', closeBeforeOpeningTask)
    return () => window.removeEventListener('yishankanban:navigate-reference', closeBeforeOpeningTask)
  }, [])

  const openInNotes = async (): Promise<void> => {
    if (opening) return
    setOpening(true)
    setNavigationFailed(false)
    // Persist the title before navigating. Merely flushing the repository was
    // insufficient because the old fire-and-forget callback had not necessarily
    // submitted its write yet.
    if (!await saveTitle()) {
      setNavigationFailed(true)
      setOpening(false)
      return
    }
    // Submit editor drafts before resolving the destination's persisted document.
    window.dispatchEvent(new Event('yishankanban:flush-before-close'))
    try {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
      await workspaceRepository.flushPendingWrites()
      navigateToReference({ targetType: 'note', targetId: note.id })
    } catch {
      setNavigationFailed(true)
    } finally {
      setOpening(false)
    }
  }

  return createPortal(<div className="modal-backdrop note-card-edit-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
    <section className="note-card-edit-modal" role="dialog" aria-modal="true" aria-label={localize('编辑笔记', 'Edit note')}>
      <article className="note-editor note-card-edit-editor">
        <header>
          <input value={title} maxLength={100} onChange={(event) => {
              setNavigationFailed(false)
              setTitle(event.target.value)
              titleRef.current = event.target.value
              window.clearTimeout(titleTimer.current)
              titleTimer.current = window.setTimeout(() => { void saveTitle() }, 500)
            }}
            onKeyDown={onTitleKeyDown} onBlur={saveTitle} aria-label={localize('笔记标题', 'Note title')} placeholder={localize('未命名', 'Untitled')} />
          <button type="button" className="note-open-in-view" disabled={opening} onClick={() => { void openInNotes() }}>
            {localize('跳转到笔记视图', 'Open in Notes view')}
          </button>
        </header>
        {navigationFailed && <div role="alert">{localize('笔记尚未保存，请保留当前窗口并重试。', 'Keep this window open and retry saving the note.')}</div>}
        <NoteEditorHost onTitleEnter={onTitleEnter} key={note.id} noteId={note.id} autoFocusAtEnd
          onCreateBoundTask={onCreateBoundTask} boundTaskRootParentId={boundTaskRootParentId} />
      </article>
    </section>
  </div>, document.body)
}

export default NoteCardEditModal
