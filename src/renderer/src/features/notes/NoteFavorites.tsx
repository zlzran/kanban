import { createPortal } from 'react-dom'
import { PushpinFilled, PushpinOutlined } from '../../components/icons/Glyph'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { homeOwner } from '../../../../shared/noteHome'
import { localize as t } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

function NoteStar({ filled = false }) {
  return <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"
    fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <path d="m12 2 3.1 6.4 7 1-5.1 5 1.2 7L12 18l-6.2 3.4 1.2-7-5.1-5 7-1Z" />
  </svg>
}

function readIds(key: string, projectId: string, favorites: boolean): string[] {
  try {
    const saved = localStorage.getItem(key)
    const ids = saved !== null ? JSON.parse(saved) :
      JSON.parse(localStorage.getItem('note-tabs-v1:' + projectId) || '[]')
        .filter((tab: { pinned?: boolean }) => !!tab?.pinned === favorites)
        .map((tab: { id: string }) => tab.id)
    return [...new Set<string>(ids.filter((id: unknown) => typeof id === 'string' && id && (favorites || !homeOwner(id))))]
  } catch {
    return []
  }
}

type Panel = 'outline' | 'recent' | 'history'
function readLayout(projectId: string): { panel: Panel; pinned: boolean; width?: number } {
  try {
    const saved = JSON.parse(localStorage.getItem('note-favorites-layout:' + projectId) || '{}')
    return { panel: saved.panel === 'outline' || saved.panel === 'history' ? saved.panel : 'recent', pinned: saved.pinned === true, width: Number.isFinite(saved.width) ? saved.width as number : undefined }
  } catch {
    return { panel: 'recent', pinned: false, width: undefined }
  }
}

export function useFavoritesLayout(projectId: string) {
  const [layout, setLayout] = useState(() => readLayout(projectId))
  const [visible, setVisible] = useState(layout.pinned && layout.panel !== 'history')
  useLayoutEffect(() => {
    const saved = readLayout(projectId)
    setLayout(saved)
    setVisible(saved.pinned && saved.panel !== 'history')
  }, [projectId])
  function update(change: Partial<typeof layout>, persist = true) {
    const next = { ...layout, ...change }
    setLayout(next)
    if (persist) {
      try { localStorage.setItem('note-favorites-layout:' + projectId, JSON.stringify(next)) } catch { /* Session only. */ }
    }
  }
  function togglePanel(panel: Panel) {
    setVisible(!visible || layout.panel !== panel)
    if (layout.panel !== panel) update({ panel })
  }
  return { ...layout, visible, setVisible, update, togglePanel }
}

export function NoteFavorites({ projectId, current, layout, titleOf, open, quickActions, setOutlineSlot, historyContent }: {
  historyContent: React.ReactNode
  setOutlineSlot: (element: HTMLDivElement | null) => void
  quickActions: HTMLDivElement | null
  projectId: string
  current?: string
  layout: ReturnType<typeof useFavoritesLayout>
  titleOf: (id: string) => string | undefined
  open: (id: string) => void
}) {
  const { visible, pinned, setVisible, update } = layout
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const outline = layout.panel === 'outline'
  const history = layout.panel === 'history'
  const pinLabel = history
    ? (pinned ? t('取消固定版本历史', 'Unpin history') : t('固定版本历史', 'Pin history'))
    : outline
    ? (pinned ? t('取消固定大纲', 'Unpin outline') : t('固定大纲', 'Pin outline'))
    : pinned ? t('取消固定收藏栏', 'Unpin favorites sidebar') : t('固定收藏栏', 'Pin favorites sidebar')
  const favoriteKey = 'note-favorites-v1:' + projectId
  const recentKey = 'note-recents-v1:' + projectId
  const [favorites, setFavorites] = useState(() => readIds(favoriteKey, projectId, true))
  const [recent, setRecent] = useState(() => readIds(recentKey, projectId, false).reverse().slice(0, 30))
  const [titles, setTitles] = useState(new Map<string, string>())
  useEffect(() => {
    if (current && !homeOwner(current)) setRecent(old => [current, ...old.filter(id => id !== current)].slice(0, 30))
  }, [current])
  useEffect(() => { localStorage.setItem(favoriteKey, JSON.stringify(favorites)) }, [favoriteKey, favorites])
  useEffect(() => { localStorage.setItem(recentKey, JSON.stringify([...recent].reverse())) }, [recentKey, recent])
  useEffect(() => {
    if (!visible || outline || history || [...favorites, ...recent].every(id => titleOf(id) !== undefined)) return
    let alive = true
    setTitles(new Map())
    void workspaceRepository.noteLibrary({ projectId, mode: 'index' }).then(rows => {
      if (alive) setTitles(new Map(rows.filter(row => row.kind === 'note').map(row => [row.id, row.title])))
    }).catch(() => undefined)
    return () => { alive = false }
  }, [visible, outline, history, projectId, titleOf, favorites, recent])
  useEffect(() => {
    if (!visible || pinned) return
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setVisible(false) }
    const outside = (e: MouseEvent) => {
      if (e.target instanceof Element && !panel.current?.contains(e.target) && !e.target.closest('.note-quick-actions, .nw-history-preview')) {
        setVisible(false)
      }
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('click', outside, true)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('click', outside, true)
    }
  }, [visible, pinned, setVisible])
  function toggle(id: string) {
    setFavorites(old => old.includes(id) ? old.filter(x => x !== id) : [id, ...old])
  }
  const starred = !!current && favorites.includes(current)
  const label = starred ? t('取消收藏当前笔记', 'Remove current note from favorites') : t('收藏当前笔记', 'Favorite current note')
  const star = quickActions ? createPortal(
    <button type="button" className="note-current-star" aria-pressed={starred} aria-label={label}
      disabled={!current} data-tooltip={label} onClick={() => current && toggle(current)}><NoteStar filled={starred} /></button>, quickActions
  ) : null
  if (!visible) return star

  function resize(width: number, persist: boolean) {
    const pane = panel.current?.parentElement
    if (!pane) return
    const max = pane.clientWidth > 740 ? pane.clientWidth - 404 : pane.clientWidth - 48
    update({ width: Math.max(190, Math.min(600, max, Math.round(width))) }, persist)
  }

  function section(name: string, ids: string[], empty: string) {
    const rows = ids.flatMap(id => {
      const title = titleOf(id) ?? titles.get(id)
      if (title === undefined) return []
      const saved = favorites.includes(id)
      const action = saved ? t('取消收藏', 'Remove from favorites') : t('收藏笔记', 'Add to favorites')
      return <div key={id} className="nf-row" data-current={current === id}>
        <button type="button" onClick={() => open(id)}>{title || t('未命名', 'Untitled')}</button>
        <button type="button" aria-pressed={saved} aria-label={action} data-tooltip={action}
          onClick={() => toggle(id)}>
          <NoteStar filled={saved} />
        </button>
      </div>
    })
    return <section aria-label={name}><h3>{name}</h3><div>{rows.length ? rows : <p>{empty}</p>}</div></section>
  }
  return <>{star}<div className="note-favorites" data-panel={layout.panel} data-pinned={pinned} ref={panel}>
    <div className="nf-resizer" role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={history ? t('调整版本历史宽度', 'Resize history') : outline ? t('调整大纲宽度', 'Resize outline') : t('调整收藏栏宽度', 'Resize favorites sidebar')}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || !panel.current) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width: panel.current.offsetWidth }
      }}
      onPointerMove={event => {
        if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId))
          resize(drag.current.width + drag.current.x - event.clientX, false)
      }}
      onLostPointerCapture={() => {
        if (drag.current && panel.current) resize(panel.current.offsetWidth, true)
        drag.current = null
      }}
      onKeyDown={event => {
        if (!panel.current || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
        event.preventDefault()
        resize(panel.current.offsetWidth + (event.key === 'ArrowLeft' ? 12 : -12), true)
      }} />
    <button type="button" className="nf-pin" aria-label={pinLabel} data-tooltip={pinLabel}
      aria-pressed={pinned} onClick={() => update({ pinned: !pinned })}>
      {pinned ? <PushpinFilled /> : <PushpinOutlined />}
    </button>
    {history ? <section aria-label={t('版本历史', 'Version history')}>
      <h3>{t('版本历史', 'Version history')}</h3>
      <button className="nf-close" type="button" aria-label={t('关闭版本历史', 'Close history')}
        onClick={() => setVisible(false)}>×</button>
      {historyContent}
    </section> : outline ? <section>
      <h3>{t('文档大纲', 'Document outline')}</h3>
      <button className="nf-close" type="button" aria-label={t('关闭大纲', 'Close outline')}
        onClick={() => setVisible(false)}>×</button>
      <div ref={setOutlineSlot} />
    </section> : <>
    {section(t('收藏的笔记', 'Favorite notes'), favorites, t('点击下方星号收藏笔记', 'Star a recent note below'))}
    {section(t('最近的笔记', 'Recent notes'), recent, t('暂无最近笔记', 'No recent notes'))}
    </>}
  </div></>
}
