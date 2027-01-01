import { isWindows } from '../../utils/desktopShortcuts'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FocusHistoryPage, FocusHistoryQuery } from '../../../../shared/types'
import { formatFocusTime } from '../../../../shared/utils'
import { localize as t, localizeGeneratedName } from '../../contexts/LanguageContext'
import { workspaceRepository, captureWorkspaceGuard } from '../../platform/electronWorkspaceRepository'
import { subscribeEntities } from '../../platform/entitySubscriptions'
import './focusHistory.css'

type Selection = { statistics?: FocusHistoryQuery['statistics']; distribution?: FocusHistoryQuery['distribution']; heading?: string; projectId?: string; boardId?: string; cardId?: string; cardTitle?: string }
const Context = createContext<(selection: Selection) => void>(() => {})
export const useFocusHistory = () => useContext(Context)
const all: FocusHistoryQuery = { projectId: '', boardId: '', kind: '', days: 0 }

export function FocusHistoryProvider({ children, switching, privacyScope }: {
  children: React.ReactNode; switching: boolean; privacyScope: string
}) {
  const [selection, open] = useState<Selection | null>(null)
  useLayoutEffect(() => { open(null) }, [switching, privacyScope])
  return <Context.Provider value={open}>
    {children}
    {selection && !switching && <History selection={selection} close={() => open(null)} />}
  </Context.Provider>
}

export function History({ selection, close }: { selection: Selection; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState<FocusHistoryQuery>({ ...all, statistics: selection.statistics, distribution: selection.distribution, cardId: selection.cardId, projectId: selection.projectId || '', boardId: selection.boardId || '' })
  const [page, setPage] = useState<FocusHistoryPage>()
  const [busy, setBusy] = useState(true)
  const [failure, setFailure] = useState<'restart' | 'retry' | null>(null)
  const [revision, refresh] = useState(0)
  const requestedPages = useRef(1)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => subscribeEntities(['focus_record'], () => setQuery(q => ({ ...q, before: undefined }))), [])
  useEffect(() => {
    let cancelled = false
    const active = captureWorkspaceGuard()
    setBusy(true)
    setFailure(null)
    // A delayed record notification can arrive after Load more. Refresh
    // through the requested page instead of collapsing the list to page one.
    async function read() {
      const result = await workspaceRepository.loadFocusHistory(query)
      if (!result || (query.cardId && result.cardId !== query.cardId)) return null
      if (!query.before) {
        for (let i = 1; i < requestedPages.current && result.more; i++) {
          if (cancelled || !active()) return null
          const { id, completedAt } = result.rows[result.rows.length - 1]
          const next = await workspaceRepository.loadFocusHistory({ ...query, before: { id, completedAt } })
          if (!next || (query.cardId && next.cardId !== query.cardId)) return null
          result.rows.push(...next.rows)
          result.more = next.more
        }
      }
      return result
    }
    void read().then(result => {
      if (cancelled || !active()) return
      if (!result) {
        setFailure('restart')
        setBusy(false)
        return
      }
      if (!query.before) list.current?.scrollTo(0, 0)
      setPage(old => query.before && old ? { ...result, rows: [...old.rows, ...result.rows] } : result)
      setBusy(false)
    }).catch(() => {
      if (cancelled || !active()) return
      setFailure('retry')
      setBusy(false)
    })
    return () => { cancelled = true }
  }, [query, revision])
  function change(fields: Partial<FocusHistoryQuery>) {
    setBusy(true)
    requestedPages.current = 1
    setQuery({ ...query, ...fields, before: undefined })
  }
  const kinds = { global: t('快速推进', 'Quick focus'), card: t('卡片推进', 'Task focus'),
    project: t('项目推进', 'Project focus'), board: t('看板推进', 'Kanban focus') }
  const boardName = localizeGeneratedName
  const projectNames = useMemo(() => new Map(page?.projects.map(p => [p.id, p.title])), [page?.projects])
  const summary = page?.summary
  const title = t('推进记录', 'Focus history')
  const visible = page && summary && (query.before || (!busy && !failure))
  return createPortal(<dialog className={selection.statistics || selection.distribution ? 'focus-history statistics-drawer' : 'focus-history'} aria-label={title} ref={dialog}
    onCancel={close} onKeyDown={event => event.stopPropagation()}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const box = event.currentTarget.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close()
    }}>
    <header><strong>{title}{selection.heading && ` · ${selection.heading}`}{selection.cardTitle && ` · ${selection.cardTitle}`}</strong>
      {!selection.cardId && !selection.distribution && !selection.statistics && <button type="button" onClick={() => change(all)}>{t('重置筛选', 'Reset filters')}</button>}
      <button type="button" aria-label={t('关闭', 'Close')} onClick={close}>×</button>
    </header>
    {!selection.cardId && !selection.distribution && !selection.statistics && <div className="history-filters">
      <select aria-label={t('项目', 'Project')} value={query.projectId} onChange={e => change({ projectId: e.target.value, boardId: '', kind: query.kind === 'global' ? '' : query.kind })}>
        <option value="">{t('全部项目', 'All projects')}</option>
        {page?.projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
      </select>
      <select aria-label={t('看板', 'Kanban')} value={query.boardId} onChange={e => {
        const boardId = e.target.value
        change({ boardId, projectId: page?.boards.find(b => b.id === boardId)?.projectId || query.projectId,
          kind: query.kind === 'global' || query.kind === 'project' ? '' : query.kind })
      }}>
        <option value="">{t('全部看板', 'All kanbans')}</option>
        {page?.boards.filter(b => !query.projectId || query.projectId === b.projectId).map(b =>
          <option key={b.id} value={b.id}>{!query.projectId && b.projectId ? (projectNames.get(b.projectId) || '') + ' / ' : ''}{boardName(b.title)}</option>)}
      </select>
      <select aria-label={t('推进类型', 'Focus type')} value={query.kind} onChange={e => {
        const kind = e.target.value as FocusHistoryQuery['kind']
        change({ kind, projectId: kind === 'global' ? '' : query.projectId, boardId: kind === 'global' || kind === 'project' ? '' : query.boardId })
      }}>
        <option value="">{t('全部类型', 'All types')}</option>
        {Object.entries(kinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <select aria-label={t('时间范围', 'Period')} value={query.days} onChange={e => change({ days: Number(e.target.value) as FocusHistoryQuery['days'] })}>
        <option value="0">{t('全部时间', 'All time')}</option><option value="1">{t('今天', 'Today')}</option>
        <option value="7">{t('近 7 天', 'Last 7 days')}</option><option value="30">{t('近 30 天', 'Last 30 days')}</option>
      </select>
    </div>}
    {visible && summary && <>
      <div className="history-metrics">
        {[[t('总时长', 'Total'), formatFocusTime(summary.minutes)],
          [t('推进次数', 'Sessions'), summary.sessions],
          [t('推进天数', 'Active days'), summary.activeDays],
          [t('单次平均', 'Per session'), formatFocusTime(summary.sessions ? (summary.minutes - summary.legacyMinutes) / summary.sessions : 0)]
        ].map(([label, value]) => <div key={label}><small>{label}</small><strong>{value}</strong></div>)}
      </div>
      {summary.legacyMinutes > 0 && <small>{t('历史汇总仅计入总时长。', 'Imported totals count only toward total time.')} {formatFocusTime(summary.legacyMinutes)}</small>}
    </>}
    <div className="history-rows" ref={list} aria-busy={busy}>
      {visible && page?.rows.map(row => {
        const kind = row.kind ? kinds[row.kind] : ''
        const name = row.title || (row.kind === 'board' ? boardName(row.boardTitle) : row.kind === 'project' ? row.projectTitle : '') || kind
        const date = new Date(row.completedAt)
        return <article key={row.id}>
          <div><strong>{name}</strong><small>{[row.legacy ? t('历史汇总', 'Imported total') : '', kind !== name && kind,
            row.kind !== 'project' && row.projectTitle, row.kind === 'card' && boardName(row.boardTitle)].filter(Boolean).join(' · ')}</small>
            {row.journal && <p>{row.journal}</p>}</div>
          <div><strong>{row.minutes === 0 ? t('不计时', 'Untimed') : formatFocusTime(row.minutes)}</strong><small>{date.toLocaleDateString()} {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></div>
        </article>
      })}
      {busy ? <p>{t('正在加载…', 'Loading…')}</p> : failure === 'restart'
        ? <p role="alert">{isWindows() ? t('请右键点击系统托盘中的移山看板图标，选择退出后重新打开应用。', 'Right-click Yishan Kanban in the system tray, choose Quit, then reopen the app.') : t('请按 ⌘Q 完全退出移山看板，再重新启动，即可查看推进记录。', 'Quit Yishan Kanban with ⌘Q and reopen it to view focus history.')}</p>
        : failure === 'retry' ? <button onClick={() => refresh(n => n + 1)}>{t('读取失败，点击重试', 'Could not load. Retry')}</button>
        : !page?.rows.length ? <p>{selection.cardId ? t('本卡片暂无推进记录', 'No focus sessions for this task yet.') : t('当前筛选范围内暂无推进记录', 'No focus sessions match these filters.')}</p>
        : page.more && <button onClick={() => {
          const { id, completedAt } = page.rows[page.rows.length - 1]
          requestedPages.current += 1
          setQuery({ ...query, before: { id, completedAt } })
        }}>{t('加载更多', 'Load more')}</button>}
    </div>
  </dialog>, document.body)
}
