import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FlagIcon, OverflowIcon, SearchIcon } from '../../components/icons/AppIcons'
import { MergeRepeatsButton } from '../filters/MergeRepeatsButton'
import type { SearchFilterSettings, SearchPageCursor, SearchResult as SharedSearchResult } from '../../../../shared/types'
import { FileTextOutlined } from '../../components/icons/Glyph'
import { navigateToReference } from '../notes/referenceNavigation'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { AutoLoadMore } from '../../components/AutoLoadMore'
import { ProjectName } from '../projects/ProjectComponents'

const SEARCH_RESULT_PAGE_SIZE = 150

type SearchLifecycle = 'active' | 'archived' | 'deleted'
export type SearchResultType = 'project' | 'board' | 'card'

export type SearchResult = SharedSearchResult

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

function SearchDialogComponent({ state, privateProjectIds, filterSettings, projectScopeIds, initialQuery, initialResultScrollTop, onSessionChange, onFilterSettingsChange, onClose, onOpenResult }: {
  state: BoardState
  privateProjectIds: ReadonlySet<string>
  filterSettings: SearchFilterSettings
  projectScopeIds?: string[]
  initialQuery: string
  initialResultScrollTop: number
  onSessionChange: (patch: { query?: string; resultScrollTop?: number }) => void
  onFilterSettingsChange: (settings: SearchFilterSettings) => void
  onClose: () => void
  onOpenResult: (result: SearchResult) => void
}): React.JSX.Element {
  const resultsRef = useRef<HTMLDivElement | null>(null)
  const [query, setQuery] = useState(initialQuery)
  const resultTypes = useMemo(() => new Set<SearchResultType>(filterSettings.resultTypes), [filterSettings.resultTypes])
  const lifecycles = useMemo(() => new Set<SearchLifecycle>(filterSettings.lifecycles), [filterSettings.lifecycles])
  const cardStatuses = useMemo(() => new Set<keyof BoardFilter>(filterSettings.cardStatuses), [filterSettings.cardStatuses])
  const flaggedOnly = filterSettings.flaggedOnly
  const mergeRepeats = filterSettings.mergeRepeats
  const [openFilter, setOpenFilter] = useState<'type' | 'status' | 'card' | 'project' | null>(null)
  const [contentPopover, setContentPopover] = useState<{ id: string; content: string; left: number; top: number; width: number } | null>(null)
  const [results, setResults] = useState<SearchResult[]>([])
  const [resultTotal, setResultTotal] = useState(0)
  const [nextCursor, setNextCursor] = useState<SearchPageCursor | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [entityVersion, setEntityVersion] = useState(0)
  const requestGenerationRef = useRef(0)

  useEffect(() => {
    const refresh = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../../../shared/types').RemoteEntityChange[]>).detail || []
      if (changes.some((change) => change.entityType === 'card' || change.entityType === 'board'
        || change.entityType === 'project' || change.entityType === 'tag'
        || change.entityType === 'note_document' || change.entityType === 'note_block')) {
        setEntityVersion((version) => version + 1)
      }
    }
    window.addEventListener('yishankanban:entities-changed', refresh)
    return () => window.removeEventListener('yishankanban:entities-changed', refresh)
  }, [])

  useLayoutEffect(() => {
    if (resultsRef.current) resultsRef.current.scrollTop = initialResultScrollTop
  }, [])

  const projectLifecycle = (project: Project): SearchLifecycle => project.deletedAt ? 'deleted' : project.archivedAt ? 'archived' : 'active'
  const projectMap = useMemo(() => new Map(state.projects.map((project) => [project.id, project])), [state.projects])
  const projectScope = useMemo(() => projectScopeIds ? new Set(projectScopeIds) : null, [projectScopeIds])
  const availableProjects = useMemo(() => state.projects
    .filter((project) => !projectScope || projectScope.has(project.id))
    .filter((project) => lifecycles.size === 0 || lifecycles.has(projectLifecycle(project)))
    .sort((left, right) => left.sort - right.sort), [lifecycles, projectScope, state.projects])

  // A stored single-project choice must never override a narrower focus scope.
  const projectId = availableProjects.some(project => project.id === filterSettings.projectId)
    ? filterSettings.projectId : null

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  const searchFilters = useMemo<SearchFilterSettings>(() => ({
    resultTypes: [...resultTypes], lifecycles: [...lifecycles],
    cardStatuses: [...cardStatuses].filter((status): status is SearchFilterSettings['cardStatuses'][number] => status !== 'deleted'),
    flaggedOnly, mergeRepeats, projectId, projectIds: projectScopeIds
  }), [cardStatuses, flaggedOnly, lifecycles, mergeRepeats, projectId, projectScopeIds, resultTypes])

  const localizeResults = useCallback((pageResults: SearchResult[]): SearchResult[] => pageResults.map((result) => ({
    ...result,
    title: localizeGeneratedName(result.title || '无标题', result.titleAutoGenerated === true || !result.title)
  })), [])

  useEffect(() => {
    const hasCriteria = query.trim() || resultTypes.size > 0 || lifecycles.size > 0 || cardStatuses.size > 0 || flaggedOnly || projectId
    const requestGeneration = requestGenerationRef.current + 1
    requestGenerationRef.current = requestGeneration
    setLoadingMore(false)
    if (!hasCriteria || (state.pageFilterSettings.projectFocusEnabled && projectScopeIds?.length === 0)) {
      setResults([]); setResultTotal(0); setNextCursor(null); return
    }
    const timer = window.setTimeout(() => {
      void workspaceRepository.search(query, searchFilters, null, SEARCH_RESULT_PAGE_SIZE).then((page) => {
        if (requestGenerationRef.current !== requestGeneration) return
        setResults(localizeResults(page.results))
        setResultTotal(page.total)
        setNextCursor(page.nextCursor)
      }).catch((error) => {
        if (requestGenerationRef.current === requestGeneration) console.error('搜索失败', error)
      })
    }, 180)
    return () => window.clearTimeout(timer)
  }, [cardStatuses.size, entityVersion, flaggedOnly, lifecycles.size, localizeResults, projectId, projectScopeIds, query, resultTypes.size, searchFilters, state.pageFilterSettings.projectFocusEnabled])

  const loadMoreResults = useCallback((): void => {
    if (!nextCursor || loadingMore) return
    const requestGeneration = requestGenerationRef.current
    const requestedCursor = nextCursor
    setLoadingMore(true)
    void workspaceRepository.search(query, searchFilters, requestedCursor, SEARCH_RESULT_PAGE_SIZE).then((page) => {
      if (requestGenerationRef.current !== requestGeneration) return
      const appended = localizeResults(page.results)
      setResults((current) => {
        const existing = new Set(current.map((result) => `${result.type}:${result.id}`))
        return [...current, ...appended.filter((result) => !existing.has(`${result.type}:${result.id}`))]
      })
      setNextCursor(page.nextCursor)
    }).catch((error) => {
      if (requestGenerationRef.current === requestGeneration) console.error('加载更多搜索结果失败', error)
    }).finally(() => {
      if (requestGenerationRef.current === requestGeneration) setLoadingMore(false)
    })
  }, [loadingMore, localizeResults, nextCursor, query, searchFilters])

  const visibleResults = results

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
    staged: localize('将来某时', 'Someday'), abandoned: localize('已暂停', 'Paused'), deleted: localize('已删除', 'Deleted')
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
        <input autoFocus value={query} onChange={(event) => { setQuery(event.target.value); onSessionChange({ query: event.target.value }) }} onFocus={() => setOpenFilter(null)}
          placeholder={localize("搜索项目、看板和卡片", "Search projects, boards, and cards")} aria-label={localize("搜索关键词", "Search terms")} />
        {query && <button onClick={() => { setQuery(''); onSessionChange({ query: '' }) }} aria-label={localize("清空搜索", "Clear search")}>×</button>}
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
            <small>{localize("未选择时不包含“已暂停”", "Paused cards are excluded when nothing is selected")}</small>
          </div>}
        </div>
        <div className="search-filter-control">
          <button className={projectId ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'project' ? null : 'project')}>
            {projectId && projectMap.get(projectId)
              ? <ProjectName project={projectMap.get(projectId)!} privateProjectIds={privateProjectIds} />
              : localize('项目', 'Project')}<span>⌄</span>
          </button>
          {openFilter === 'project' && <div className={`search-filter-popover project-options app-floating-menu${navigator.platform.toLowerCase().includes('mac') && availableProjects.length > 8 ? ' two-columns' : ''}`}>
            <button className={!projectId ? 'active' : ''} onClick={() => { onFilterSettingsChange({ ...filterSettings, projectId: null }); setOpenFilter(null) }}>{localize("全部项目", "All projects")}</button>
            {availableProjects.map((project) => <button key={project.id} className={projectId === project.id ? 'active' : ''}
              title={localizeGeneratedName(project.title, project.titleAutoGenerated)}
              onClick={() => { onFilterSettingsChange({ ...filterSettings, projectId: project.id }); setOpenFilter(null) }}>
              <span className="project-option-color" style={{ background: project.color }} />
              <ProjectName project={project} privateProjectIds={privateProjectIds} className="project-option-title" />
              <small>{lifecycleLabels[projectLifecycle(project)]}</small>
            </button>)}
            {!availableProjects.length && <p>{localize("当前状态下没有项目", "No projects in the current state")}</p>}
          </div>}
        </div>
        <span className="search-result-count">{hasCriteria ? formatLocalized('{count} 条结果', '{count} results', { count: resultTotal }) : localize('可组合筛选', 'Combine filters')}</span>
      </div>
      <div ref={resultsRef} className="search-results" onScroll={(event) => { setContentPopover(null); onSessionChange({ resultScrollTop: event.currentTarget.scrollTop }) }}>
        <div className="search-results-header"><span>{localize("类型", "Type")}</span><span>{localize("卡片状态", "Card status")}</span><span>{localize("标题", "Title")}</span><span>{localize("内容", "Details")}</span><span>{localize("更新时间", "Updated")}</span><span>{localize("操作", "Actions")}</span></div>
        {hasCriteria ? resultTotal ? visibleResults.map((result) => <div className="search-result-row" key={`${result.type}-${result.id}`}>
          <span><i className={`search-type ${result.type}`}>{typeLabels[result.type]}</i><small>{lifecycleLabels[result.lifecycle]}</small></span>
          {result.type === 'card' && result.cardKind === 'note'
            ? <i className="search-card-status note">{localize('笔记', 'Note')}</i>
            : result.type === 'card' && result.cardStatus
            ? <i className={`search-card-status ${result.cardStatus}`}>{cardStatusLabels[result.cardStatus]}</i>
            : <p className="search-card-status-empty">—</p>}
          <strong className="search-result-title" title={result.title}><HighlightedText text={result.title} query={query} />
            {result.type === 'card' && result.sourceNoteBlockId && <button type="button"
              className={`search-note-source${result.sourceNoteMissing ? ' missing' : ''}`}
              title={result.sourceNoteMissing
                ? localize('来源待办已不存在', 'Source task no longer exists')
                : `${localize('该任务由笔记待办生成', 'This task was created from a note task')}\n${result.sourceNoteTitle || localize('未命名笔记', 'Untitled note')} > ${result.sourceNotePreview || localize('空待办', 'Empty task')}`}
              onClick={(event) => {
                event.stopPropagation()
                if (!result.sourceNoteMissing && result.sourceNoteBlockId) navigateToReference({ targetType: 'note_block', targetId: result.sourceNoteBlockId })
              }}><FileTextOutlined /></button>}
          </strong>
          {result.type === 'card' && result.content
            ? <button className="search-content-preview" title={localize("点击展开内容", "Click to expand details")} onClick={(event) => showCardContent(event, result)}>
              <span><HighlightedText text={result.content} query={query} /></span>
            </button>
            : <p>—</p>}
          <time className="search-updated-at" dateTime={result.updatedAt || undefined}>{formatUpdatedAt(result.updatedAt)}</time>
          <button className="search-locate-button" onClick={() => onOpenResult(result)}>{localize("定位", "Locate")}</button>
        </div>) : <div className="search-empty">{localize("没有找到符合条件的内容", "No matching results")}</div>
          : <div className="search-empty">{localize("输入关键词，或选择条件开始搜索", "Enter keywords or choose filters to start searching")}</div>}
        {nextCursor && <AutoLoadMore className="cards-load-more project-level" resetKey={`${visibleResults.length}:${loadingMore}`}
          label={localize('正在加载更多搜索结果', 'Loading more search results')}
          onLoad={loadMoreResults} />}
      </div>
    </section>
    {contentPopover && <SearchContentPopover content={contentPopover.content} query={query} position={contentPopover}
      onClose={() => setContentPopover(null)} />}
  </div>, document.body)
}

export const SearchDialog = memo(SearchDialogComponent)
