import { createPortal } from 'react-dom'
import { useManagementMenu } from '../../components/ManagementMenu'
import { MoreOutlined } from '../../components/icons/Glyph'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { localize as t } from '../../contexts/LanguageContext'
import {
  flushNoteDraft as flushDraft,
  workspaceRepository as repo
} from '../../platform/electronWorkspaceRepository'
import { NoteSplitPreview } from './NoteSplitPreview'
import './workbench.css'

const Library = lazy(() => import('./NoteLibraryPanel'))
export type Panel = 'fields' | 'links' | 'files'
type Props = {
  projectId: string
  id: string
  title: string
  boardId: string
  parentId: string | null
  open: (id: string) => void
  titleOf: (id: string) => string | undefined
  children: (trigger: React.ReactNode) => React.ReactNode
  onHistory: (id: string) => void
  renderManagement?: (close: () => void) => React.ReactNode
}
export function NoteWorkbench({
  projectId,
  id,
  title,
  boardId,
  parentId,
  open,
  titleOf,
  onHistory,
  renderManagement,
  children
}: Props) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const closeMenu = () => setAnchor(null)
  useEffect(() => {
    setAnchor(null)
  }, [id])
  const [panel, setPanel] = useState<Panel | null>(null)
  const [split, setSplit] = useState('')
  const [preview, setPreview] = useState('')
  const [labels, setLabels] = useState(new Map<string, string>())
  const previous = useRef('')
  const prior = useRef('')
  useEffect(() => {
    if (!id || previous.current === id) return
    prior.current = previous.current
    previous.current = id
    setPanel(null)
    if (split === id) setSplit(prior.current)
  }, [id, split])
  useEffect(() => {
    if (!split || titleOf(split) || labels.has(split)) return
    let alive = true
    void repo.noteLibrary({ projectId, mode: 'index' }).then(items => {
      if (alive) setLabels(new Map(items.map(x => [x.id, x.title])))
    }).catch(() => undefined)
    return () => { alive = false }
  }, [split, projectId])
  useEffect(() => {
    if (!split) return
    let alive = true
    setPreview('')
    void flushDraft(split)
      .then(() => repo.loadNoteDocument(split))
      .then((doc) => {
        if (alive) setPreview(doc.markdownProjection || t('暂无内容', 'Empty note'))
      })
      .catch(() => {
        if (alive) setPreview(t('无法读取笔记', 'Note unavailable'))
      })
    return () => {
      alive = false
    }
  }, [split, id])
  useEffect(() => {
    const splitNote = (event: Event) => {
      setSplit((event as CustomEvent<string>).detail)
      setPanel(null)
    }
    window.addEventListener('notes:split', splitNote)
    const keydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && panel) setPanel(null)
    }
    window.addEventListener('keydown', keydown, true)
    return () => {
      window.removeEventListener('notes:split', splitNote)
      window.removeEventListener('keydown', keydown, true)
    }
  }, [panel])
  function toggleSplit() {
    setSplit(split ? '' : prior.current || id)
  }

  const label = (value: string) =>
    value === id ? title : titleOf(value) || labels.get(value) || t('笔记', 'Note')
  const actions = {
    fields: t('属性', 'Properties'),
    links: t('反链', 'Backlinks'),
    files: t('文件', 'Files')
  }
  const trigger = (
    <button
      type="button"
      data-card-editor-trigger
      aria-expanded={!!anchor}
      aria-label={t('笔记管理', 'Note actions')}
      onClick={(event) => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}
    >
      <MoreOutlined />
    </button>
  )
  return (
    <div className="nw">
      {anchor && (
        <EditorMenu anchor={anchor} close={closeMenu}>
          <button
            className="card-management-menu-item"
            aria-pressed={!!split}
            onClick={() => {
              closeMenu()
              toggleSplit()
            }}
          >
            {split ? t('关闭分屏', 'Close split') : t('分屏', 'Split')}
          </button>
          {(Object.keys(actions) as Panel[]).map((p) => (
            <button
              key={p}
              className="card-management-menu-item"
              aria-pressed={panel === p}
              onClick={() => {
                closeMenu()
                setPanel(panel === p ? null : p)
              }}
            >
              {actions[p]}
            </button>
          ))}
          <button
            className="card-management-menu-item"
            onClick={() => {
              closeMenu()
              onHistory(id)
            }}
          >
            {t('版本历史', 'Version history')}
          </button>
          {renderManagement?.(closeMenu)}
        </EditorMenu>
      )}
      <div className="nw-content">
        <div className="nw-primary">{children(trigger)}</div>
        {split && (
          <aside className="nw-side nw-preview">
            <div className="nw-row">
              <b>
                {label(split)} · {t('只读', 'Read only')}
              </b>
              <button onClick={() => open(split)}>{t('切换', 'Switch')}</button>
              <button onClick={() => setSplit('')}>×</button>
            </div>
            <NoteSplitPreview markdown={preview} />
          </aside>
        )}
        {panel && (
          <aside className="nw-side nw-panel">
            <div className="nw-row">
              <b>{actions[panel]}</b>
              <button onClick={() => setPanel(null)}>×</button>
            </div>
            <Suspense fallback="…">
              <Library
                key={panel + id}
                {...{ projectId, id, title, boardId, parentId, panel }}
                open={(target) => {
                  setPanel(null)
                  open(target)
                }}
              />
            </Suspense>
          </aside>
        )}
      </div>
    </div>
  )
}

function EditorMenu({
  anchor,
  close,
  children
}: {
  anchor: DOMRect
  close: () => void
  children: React.ReactNode
}) {
  const { popoverRef, position } = useManagementMenu(anchor, close)
  return createPortal(
    <section
      ref={popoverRef}
      className="card-management-popover app-floating-menu nw-menu"
      role="menu"
      aria-label={t('笔记管理', 'Note actions')}
      style={position}
    >
      {children}
    </section>,
    document.body
  )
}
