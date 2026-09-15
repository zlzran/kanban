import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FlagIcon, OverflowIcon, SearchIcon } from '../../components/icons/AppIcons'
import { cardFilterStatus, isCardEffectivelyDeleted } from '../../domain/cardLifecycle'
import { MergeRepeatsButton } from '../filters/MergeRepeatsButton'
import type { SearchFilterSettings } from '../../../../shared/types'

const INBOX_BOARD_ID = '__cardex_inbox__'

type SearchLifecycle = 'active' | 'archived' | 'deleted'
export type SearchResultType = 'project' | 'board' | 'card'

export interface SearchResult {
  id: string
  type: SearchResultType
  title: string
  content: string
  lifecycle: SearchLifecycle
  projectId: string | null
  boardId: string | null
  cardStatus: keyof BoardFilter | null
  updatedAt: string | null
  navigable: boolean
}

function HighlightedText({ text, query }: { text: string; query: string }): React.JSX.Element {
  const needle = query.trim().toLocaleLowerCase('zh-CN')
  if (!needle) return <>{text}</>
  const source = text.toLocaleLowerCase('zh-CN')
  const parts: React.ReactNode[] = []
  let cursor = 0
  let match = source.indexOf(needle)
  while (match >= 0) {
    if (match > cursor) parts.push(text.slice(cursor, match))
    parts.push(<mark className="search-match" key={`${match}-${parts.length}`}>{text.slice(match, match + needle.length)}</mark>)
    cursor = match + needle.length
    match = source.indexOf(needle, cursor)
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}

function SearchContentPopover({ content, query, position, onClose }: {
  content: string
  query: string
  position: { left: number; top: number; width: number }
  onClose: () => void
}): React.JSX.Element {
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const [hasMore, setHasMore] = useState(false)

  useEffect(() => {
    const close = (event: PointerEvent): void => {
      if (!popoverRef.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [onClose])

  useLayoutEffect(() => {
    const element = contentRef.current
    if (!element) return
    const update = (): void => setHasMore(element.scrollHeight - element.scrollTop - element.clientHeight > 2)
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => { element.removeEventListener('scroll', update); observer.disconnect() }
  }, [content])

  return createPortal(<div ref={popoverRef} className="search-content-popover" style={position} onPointerDown={(event) => event.stopPropagation()}>
    <div ref={contentRef} className="search-content-popover-body"><HighlightedText text={content} query={query} /></div>
    {hasMore && <button className="search-content-more" title={localize("显示更多内容", "Show more")} aria-label={localize("显示更多内容", "Show more")}
      onClick={() => contentRef.current?.scrollBy({ top: Math.max(90, contentRef.current.clientHeight * .72), behavior: 'smooth' })}>
      <OverflowIcon direction="down" />
    </button>}
  </div>, document.body)
}

export function SearchDialog({ state, filterSettings, onFilterSettingsChange, onClose, onOpenResult }: {
  state: BoardState
  filterSettings: SearchFilterSettings
  onFilterSettingsChange: (settings: SearchFilterSettings) => void
  onClose: () => void
  onOpenResult: (result: SearchResult) => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const resultTypes = new Set<SearchResultType>(filterSettings.resultTypes)
  const lifecycles = new Set<SearchLifecycle>(filterSettings.lifecycles)
  const cardStatuses = new Set<keyof BoardFilter>(filterSettings.cardStatuses)
  const flaggedOnly = filterSettings.flaggedOnly
  const mergeRepeats = filterSettings.mergeRepeats
  const projectId = filterSettings.projectId
  const [openFilter, setOpenFilter] = useState<'type' | 'status' | 'card' | 'project' | null>(null)
  const [contentPopover, setContentPopover] = useState<{ id: string; content: string; left: number; top: number; width: number } | null>(null)

  const projectLifecycle = (project: Project): SearchLifecycle => project.deletedAt ? 'deleted' : project.archivedAt ? 'archived' : 'active'
  const projectMap = useMemo(() => new Map(state.projects.map((project) => [project.id, project])), [state.projects])
  const availableProjects = useMemo(() => state.projects
    .filter((project) => lifecycles.size === 0 || lifecycles.has(projectLifecycle(project)))
    .sort((left, right) => left.sort - right.sort), [lifecycles, state.projects])

  useEffect(() => {
    if (projectId && !availableProjects.some((project) => project.id === projectId)) {
      onFilterSettingsChange({ ...filterSettings, projectId: null })
    }
  }, [availableProjects, filterSettings, onFilterSettingsChange, projectId])

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  const results = useMemo<SearchResult[]>(() => {
    const locale = document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN'
    const normalizedQuery = query.trim().toLocaleLowerCase(locale)
    const hasCriteria = normalizedQuery || resultTypes.size > 0 || lifecycles.size > 0 || cardStatuses.size > 0 || flaggedOnly || projectId
    if (!hasCriteria) return []
    const matchesText = (title: string, content: string): boolean => !normalizedQuery
      || title.toLocaleLowerCase(locale).includes(normalizedQuery)
      || content.toLocaleLowerCase(locale).includes(normalizedQuery)
    const matchesLifecycle = (lifecycle: SearchLifecycle): boolean => lifecycles.size === 0 || lifecycles.has(lifecycle)
    const matchesType = (type: SearchResultType): boolean => resultTypes.size === 0 || resultTypes.has(type)
    const matchesCardStatus = (card: BoardCard): boolean => {
      const status = cardFilterStatus(state, card)
      return cardStatuses.size > 0 ? cardStatuses.has(status) : status !== 'abandoned'
    }
    const latestUpdate = (...values: Array<string | null | undefined>): string | null => values
      .filter((value): value is string => typeof value === 'string' && Number.isFinite(new Date(value).getTime()))
      .sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] || null
    const entries: SearchResult[] = []

    for (const project of state.projects) {
      const lifecycle = projectLifecycle(project)
      const displayedProjectTitle = localizeGeneratedName(project.title, project.titleAutoGenerated)
      if (matchesType('project') && !flaggedOnly && (!projectId || project.id === projectId) && matchesLifecycle(lifecycle) && matchesText(displayedProjectTitle, '')) {
        entries.push({ id: project.id, type: 'project', title: displayedProjectTitle, content: '', lifecycle,
          projectId: project.id, boardId: null, cardStatus: null, updatedAt: project.updatedAt, navigable: lifecycle === 'active' })
      }
    }
    for (const board of state.boards) {
      if (board.id === INBOX_BOARD_ID) {
        if (!matchesType('card')) continue
        for (const card of board.cards) {
          const lifecycle: SearchLifecycle = isCardEffectivelyDeleted(state, card) ? 'deleted' : 'active'
          const displayedCardTitle = localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated || !card.title)
          if (projectId || !matchesLifecycle(lifecycle) || !matchesCardStatus(card)
            || (flaggedOnly && !card.flagged) || !matchesText(displayedCardTitle, card.content)) continue
          entries.push({ id: card.id, type: 'card', title: displayedCardTitle, content: card.content, lifecycle,
            projectId: null, boardId: board.id, cardStatus: cardFilterStatus(state, card), updatedAt: card.updatedAt, navigable: lifecycle === 'active' })
        }
        continue
      }
      const project = projectMap.get(board.projectId)
      const parentLifecycle = project ? projectLifecycle(project) : 'active'
      const lifecycle: SearchLifecycle = parentLifecycle === 'deleted' || board.status === 'deleted' ? 'deleted'
        : parentLifecycle === 'archived' || board.status === 'archived' ? 'archived' : 'active'
      const displayedBoardTitle = localizeGeneratedName(board.title, board.titleAutoGenerated)
      if (matchesType('board') && !flaggedOnly && (!projectId || board.projectId === projectId) && matchesLifecycle(lifecycle) && matchesText(displayedBoardTitle, '')) {
        const updatedAt = latestUpdate(board.statusChangedAt, ...board.cards.map((card) => card.updatedAt))
        entries.push({ id: board.id, type: 'board', title: displayedBoardTitle, content: '', lifecycle,
          projectId: board.projectId, boardId: board.id, cardStatus: null, updatedAt, navigable: lifecycle === 'active' })
      }
      for (const card of board.cards) {
        const cardLifecycle: SearchLifecycle = lifecycle === 'deleted' || isCardEffectivelyDeleted(state, card) ? 'deleted'
          : lifecycle === 'archived' ? 'archived' : 'active'
        const displayedCardTitle = localizeGeneratedName(card.title || '无标题', card.titleAutoGenerated || !card.title)
        if (matchesType('card') && (!projectId || board.projectId === projectId) && matchesLifecycle(cardLifecycle)
          && matchesCardStatus(card) && (!flaggedOnly || card.flagged) && matchesText(displayedCardTitle, card.content)) {
          entries.push({ id: card.id, type: 'card', title: displayedCardTitle, content: card.content, lifecycle: cardLifecycle,
            projectId: board.projectId, boardId: board.id, cardStatus: cardFilterStatus(state, card), updatedAt: card.updatedAt, navigable: cardLifecycle === 'active' })
        }
      }
    }
    const sortedEntries = entries.sort((left, right) => {
      const leftTime = left.updatedAt ? new Date(left.updatedAt).getTime() : 0
      const rightTime = right.updatedAt ? new Date(right.updatedAt).getTime() : 0
      return rightTime - leftTime
    })
    if (!mergeRepeats) return sortedEntries
    const allCards = state.boards.flatMap((board) => board.cards)
    const cardsById = new Map(allCards.map((card) => [card.id, card]))
    const seenRepeatRootIds = new Set<string>()
    return sortedEntries.filter((result) => {
      if (result.type !== 'card') return true
      const card = cardsById.get(result.id)
      if (!card?.repeatInstance || !card.parentId) return true
      if (seenRepeatRootIds.has(card.parentId)) return false
      seenRepeatRootIds.add(card.parentId)
      return true
    })
  }, [cardStatuses, flaggedOnly, lifecycles, mergeRepeats, projectId, projectMap, query, resultTypes, state.boards, state.projects])

  function toggleResultType(value: SearchResultType): void {
    const next = new Set(resultTypes)
    if (next.has(value)) next.delete(value); else next.add(value)
    onFilterSettingsChange({ ...filterSettings, resultTypes: [...next] })
  }

  function toggleLifecycle(value: SearchLifecycle): void {
    const next = new Set(lifecycles)
    if (next.has(value)) next.delete(value); else next.add(value)
    onFilterSettingsChange({ ...filterSettings, lifecycles: [...next] })
  }

  function toggleCardStatus(value: keyof BoardFilter): void {
    const next = new Set(cardStatuses)
    if (next.has(value)) next.delete(value); else next.add(value)
    onFilterSettingsChange({
      ...filterSettings,
      cardStatuses: [...next].filter((status): status is SearchFilterSettings['cardStatuses'][number] => status !== 'deleted')
    })
  }

  function showCardContent(event: React.MouseEvent<HTMLButtonElement>, result: SearchResult): void {
    if (contentPopover?.id === result.id) { setContentPopover(null); return }
    const rect = event.currentTarget.getBoundingClientRect()
    const width = Math.min(480, window.innerWidth - 32)
    const left = Math.min(window.innerWidth - width - 16, Math.max(16, rect.left))
    const estimatedHeight = 250
    const below = rect.bottom + 7
    const top = below + estimatedHeight <= window.innerHeight - 16 ? below : Math.max(16, rect.top - estimatedHeight - 7)
    setContentPopover({ id: result.id, content: result.content, left, top, width })
  }

  const lifecycleLabels: Record<SearchLifecycle, string> = { active: localize('正常', 'Active'), archived: localize('已归档', 'Archived'), deleted: localize('已删除', 'Deleted') }
  const typeLabels: Record<SearchResultType, string> = { project: localize('项目', 'Project'), board: localize('看板', 'Board'), card: localize('卡片', 'Card') }
  const cardStatusLabels: Record<keyof BoardFilter, string> = {
    waiting: localize('等待中', 'Waiting'), in_progress: localize('进行中', 'In progress'), done: localize('已完成', 'Completed'),
    staged: localize('将来某时', 'Someday'), abandoned: localize('已放弃', 'Abandoned'), deleted: localize('已删除', 'Deleted')
  }
  const formatUpdatedAt = (value: string | null): string => value
    ? new Date(value).toLocaleString(document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    : '—'
  const hasCriteria = query.trim() || resultTypes.size > 0 || lifecycles.size > 0 || cardStatuses.size > 0 || flaggedOnly || projectId

  return createPortal(<div className="modal-backdrop search-backdrop" onPointerDown={(event) => {
    if (event.target === event.currentTarget) onClose()
  }}>
    <section className="search-modal" role="dialog" aria-modal="true" aria-label={localize("搜索", "Search")}
      onPointerDown={(event) => { if (!(event.target as HTMLElement).closest('.search-filter-control')) setOpenFilter(null) }}>
      <header className="search-input-row">
        <SearchIcon />
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} onFocus={() => setOpenFilter(null)}
          placeholder={localize("搜索项目、看板和卡片", "Search projects, boards, and cards")} aria-label={localize("搜索关键词", "Search terms")} />
        {query && <button onClick={() => setQuery('')} aria-label={localize("清空搜索", "Clear search")}>×</button>}
      </header>
      <div className="search-filter-row">
        <div className="search-filter-control">
          <button className={resultTypes.size ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'type' ? null : 'type')}>
            {localize("类型", "Type")}{resultTypes.size ? ` · ${resultTypes.size}` : ''}<span>⌄</span>
          </button>
          {openFilter === 'type' && <div className="search-filter-popover app-floating-menu">
            {(['project', 'board', 'card'] as SearchResultType[]).map((value) => <label key={value}>
              <input type="checkbox" checked={resultTypes.has(value)} onChange={() => toggleResultType(value)} />{typeLabels[value]}
            </label>)}
            <small>{localize("未选择代表全部", "No selection means all")}</small>
          </div>}
        </div>
        <div className="search-filter-control">
          <button className={lifecycles.size ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'status' ? null : 'status')}>
            {localize("状态", "Status")}{lifecycles.size ? ` · ${lifecycles.size}` : ''}<span>⌄</span>
          </button>
          {openFilter === 'status' && <div className="search-filter-popover app-floating-menu">
            {(['active', 'archived', 'deleted'] as SearchLifecycle[]).map((value) => <label key={value}>
              <input type="checkbox" checked={lifecycles.has(value)} onChange={() => toggleLifecycle(value)} />{lifecycleLabels[value]}
            </label>)}
            <small>{localize("未选择代表全部", "No selection means all")}</small>
          </div>}
        </div>
        <button className={flaggedOnly ? 'search-flag-filter selected' : 'search-flag-filter'} aria-pressed={flaggedOnly}
          title={flaggedOnly ? localize('仅搜索重要卡片', 'Searching important cards only') : localize('只搜索重要卡片', 'Search important cards only')} aria-label={localize("只搜索重要卡片", "Important cards only")}
          onClick={() => onFilterSettingsChange({ ...filterSettings, flaggedOnly: !flaggedOnly })}>
          <FlagIcon filled={flaggedOnly} />
        </button>
        <MergeRepeatsButton mode="merge" value={mergeRepeats}
          onChange={(value) => onFilterSettingsChange({ ...filterSettings, mergeRepeats: value })} />
        <div className="search-filter-control">
          <button className={cardStatuses.size ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'card' ? null : 'card')}>
            {localize("卡片状态", "Card status")}{cardStatuses.size ? ` · ${cardStatuses.size}` : ''}<span>⌄</span>
          </button>
          {openFilter === 'card' && <div className="search-filter-popover app-floating-menu">
            {(['waiting', 'in_progress', 'done', 'staged', 'abandoned'] as const).map((value) => <label key={value}>
              <input type="checkbox" checked={cardStatuses.has(value)} onChange={() => toggleCardStatus(value)} />{cardStatusLabels[value]}
            </label>)}
            <small>{localize("未选择时不包含“已放弃”", "Abandoned cards are excluded when nothing is selected")}</small>
          </div>}
        </div>
        <div className="search-filter-control">
          <button className={projectId ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'project' ? null : 'project')}>
            {projectId && projectMap.get(projectId)
              ? <span>{localizeGeneratedName(projectMap.get(projectId)!.title, projectMap.get(projectId)!.titleAutoGenerated)}</span>
              : localize('项目', 'Project')}<span>⌄</span>
          </button>
          {openFilter === 'project' && <div className="search-filter-popover project-options app-floating-menu">
            <button className={!projectId ? 'active' : ''} onClick={() => { onFilterSettingsChange({ ...filterSettings, projectId: null }); setOpenFilter(null) }}>{localize("全部项目", "All projects")}</button>
            {availableProjects.map((project) => <button key={project.id} className={projectId === project.id ? 'active' : ''}
              onClick={() => { onFilterSettingsChange({ ...filterSettings, projectId: project.id }); setOpenFilter(null) }}>
              <span style={{ background: project.color }} /><span>{localizeGeneratedName(project.title, project.titleAutoGenerated)}</span><small>{lifecycleLabels[projectLifecycle(project)]}</small>
            </button>)}
            {!availableProjects.length && <p>{localize("当前状态下没有项目", "No projects in the current state")}</p>}
          </div>}
        </div>
        <span className="search-result-count">{hasCriteria ? formatLocalized('{count} 条结果', '{count} results', { count: results.length }) : localize('可组合筛选', 'Combine filters')}</span>
      </div>
      <div className="search-results" onScroll={() => setContentPopover(null)}>
        <div className="search-results-header"><span>{localize("类型", "Type")}</span><span>{localize("卡片状态", "Card status")}</span><span>{localize("标题", "Title")}</span><span>{localize("内容", "Details")}</span><span>{localize("更新时间", "Updated")}</span><span>{localize("操作", "Actions")}</span></div>
        {hasCriteria ? results.length ? results.map((result) => <div className="search-result-row" key={`${result.type}-${result.id}`}>
          <span><i className={`search-type ${result.type}`}>{typeLabels[result.type]}</i><small>{lifecycleLabels[result.lifecycle]}</small></span>
          {result.type === 'card' && result.cardStatus
            ? <i className={`search-card-status ${result.cardStatus}`}>{cardStatusLabels[result.cardStatus]}</i>
            : <p className="search-card-status-empty">—</p>}
          <strong title={result.title}><HighlightedText text={result.title} query={query} /></strong>
          {result.type === 'card' && result.content
            ? <button className="search-content-preview" title={localize("点击展开内容", "Click to expand details")} onClick={(event) => showCardContent(event, result)}>
              <span><HighlightedText text={result.content} query={query} /></span>
            </button>
            : <p>—</p>}
          <time className="search-updated-at" dateTime={result.updatedAt || undefined}>{formatUpdatedAt(result.updatedAt)}</time>
          <button className="search-locate-button" onClick={() => onOpenResult(result)}>{localize("定位", "Locate")}</button>
        </div>) : <div className="search-empty">{localize("没有找到符合条件的内容", "No matching results")}</div>
          : <div className="search-empty">{localize("输入关键词，或选择条件开始搜索", "Enter keywords or choose filters to start searching")}</div>}
      </div>
    </section>
    {contentPopover && <SearchContentPopover content={contentPopover.content} query={query} position={contentPopover}
      onClose={() => setContentPopover(null)} />}
  </div>, document.body)
}
