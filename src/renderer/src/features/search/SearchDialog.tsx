import { useFloatingMenu } from '../../hooks/useContextMenuPosition'
import { tagPath } from '../../domain/tagTree'
import { isInboxBoardId } from '../../../../shared/constants/specialIds'
import { searchHistory } from '../../platform/searchHistory'
import { excerpt, HighlightedText } from './HighlightedText'
import { anchorMenu } from '../../components/anchorMenu'
import { subscribeEntities } from '../../platform/entitySubscriptions'
import { searchPresentation } from '../../domain/noteSearch'
import { formatLocalized, localize, localizeGeneratedName, localizeLocationPath } from '../../contexts/LanguageContext'
import { lazy, Suspense, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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

function SearchContentPopover({ content, query, position, onClose }: {
  content: string
  query: string
  position: { anchor: DOMRect; width: number }
  onClose: () => void
}): React.JSX.Element {
  const popoverRef = useFloatingMenu<HTMLDivElement>(position.anchor)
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

  return createPortal(<div ref={popoverRef} className="search-content-popover" style={{ width: position.width }} onPointerDown={(event) => event.stopPropagation()}>
    <div ref={contentRef} className="search-content-popover-body"><HighlightedText text={content} query={query} /></div>
    {hasMore && <button className="search-content-more" title={localize("显示更多内容", "Show more")} aria-label={localize("显示更多内容", "Show more")}
      onClick={() => contentRef.current?.scrollBy({ top: Math.max(90, contentRef.current.clientHeight * .72), behavior: 'smooth' })}>
      <OverflowIcon direction="down" />
    </button>}
  </div>, document.body)
}

const NoteResults = lazy(() => import('./NoteResults'))

export type SearchSession = {
  query:string
  resultScrollTop:number
  options?:{scope:number;sortBy:string;dateField:string;bounds:string[];tagIds:string[];notesView:boolean}
}

function SearchDialogComponent({ editing,initialOptions,visits,onVisit,allowHistory, onQuickAction, noteProjectId, isNotesViewActive, state, privateProjectIds, filterSettings, projectScopeIds, initialQuery, initialResultScrollTop, onSessionChange, onFilterSettingsChange, onClose, onOpenResult }: {
  editing:boolean
  initialOptions:SearchSession['options']
  visits:{key:string;label:string;detail?:string}[]
  onVisit:(key:string)=>void
  allowHistory: boolean
  onQuickAction: (id:string,action:'flag'|'today'|'edit',anchor:DOMRect) => Promise<void>
  noteProjectId: string
  isNotesViewActive: boolean
  state: BoardState
  privateProjectIds: ReadonlySet<string>
  filterSettings: SearchFilterSettings
  projectScopeIds?: string[]
  initialQuery: string
  initialResultScrollTop: number
  onSessionChange: (patch: Partial<SearchSession>) => void
  onFilterSettingsChange: (settings: SearchFilterSettings) => void
  onClose: () => void
  onOpenResult: (result: SearchResult) => void
}): React.JSX.Element {
  const resultsRef = useRef<HTMLDivElement | null>(null)
  const cached = initialOptions?.notesView===isNotesViewActive ? initialOptions : undefined
  const [scope,setScope] = useState(cached?.scope??(isNotesViewActive ? 2 : 0))
  const noteScope = scope === 2
  const [selected,setSelected] = useState(-1)
  const [pending,setPending] = useState(false)
  const [failed,setFailed] = useState(false)
  const [sortBy,setOrder] = useState(cached?.sortBy??'relevance')
  const [dateField,setDateField] = useState(cached?.dateField??'updated')
  const [bounds,setBounds] = useState(cached?.bounds??['',''])
  const tagPaths = new Map(state.tags.filter(t=>!t.deletedAt).map(t=>[t.id,t]))
  const [tagIds,setTags] = useState<string[]>(cached?.tagIds??[])
  const [history,setHistory] = useState<Awaited<ReturnType<typeof searchHistory>>>()
  const restore = useRef(initialResultScrollTop)
  const hover = useRef<number | undefined>(undefined)
  useEffect(() => {
    onSessionChange({options:{scope,sortBy,dateField,bounds,tagIds,notesView:isNotesViewActive}})
  },[scope,sortBy,dateField,bounds,tagIds,isNotesViewActive,onSessionChange])
  useEffect(()=>()=>window.clearTimeout(hover.current),[])
  function chooseScope(next:number) {
    if (next===scope) return
    restore.current=0
    setScope(next);setSelected(-1);setOpenFilter(null);setContentPopover(null)
    onSessionChange({resultScrollTop:0})
    if (filterSettings.resultTypes.length || (next>=3 && (flaggedOnly || cardStatuses.size))) {
      onFilterSettingsChange({...filterSettings,resultTypes:[],...(next>=3?{flaggedOnly:false,cardStatuses:[]}: {})})
    }
    if(next>=3)setTags([])
  }
  useEffect(() => {
    let live = true
    if (allowHistory) void searchHistory().then(value => { if (live) setHistory(value) }).catch(() => {})
    else setHistory(undefined)
    return () => { live=false }
  },[allowHistory])
  function visit(result:SearchResult) {
    if (allowHistory && query.trim()) history?.save(query.trim())
    onOpenResult(result)
  }
  function change(value:string) {
    restore.current=0
    setQuery(value)
    onSessionChange({query:value,resultScrollTop:0})
  }
  function dates(days:number) {
    const day=(delta:number) => {
      const d=new Date()
      d.setDate(d.getDate()+delta)
      return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)
    }
    setBounds(days===0 ? ['',''] : days===-1 ? [day(-1),day(-1)] : [day(1-days),day(0)])
  }
  function boundary(value:string,offset:number) {
    if (!value) return undefined
    const d=new Date(value+'T00:00:00')
    d.setDate(d.getDate()+offset)
    return d.toISOString()
  }
  const [query, setQuery] = useState(initialQuery)
  const [composing, setComposing] = useState(false)
  const resultTypes = useMemo(() => new Set<SearchResultType>(filterSettings.resultTypes), [filterSettings.resultTypes])
  const lifecycles = useMemo(() => new Set<SearchLifecycle>(filterSettings.lifecycles.length ? filterSettings.lifecycles : ['active']), [filterSettings.lifecycles])
  const customLifecycle = lifecycles.size !== 1 || !lifecycles.has('active')
  const cardStatuses = useMemo(() => new Set<keyof BoardFilter>(filterSettings.cardStatuses), [filterSettings.cardStatuses])
  const flaggedOnly = filterSettings.flaggedOnly
  const mergeRepeats = filterSettings.mergeRepeats
  const [openFilter, setOpenFilter] = useState<'type' | 'status' | 'card' | 'project' | 'extra' | null>(null)
  const [contentPopover, setContentPopover] = useState<{ id: string; content: string; anchor: DOMRect; width: number } | null>(null)
  const [results, setResults] = useState<SearchResult[]>([])
  const [resultTotal, setResultTotal] = useState(0)
  const [nextCursor, setNextCursor] = useState<SearchPageCursor | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [entityVersion, setEntityVersion] = useState(0)
  const requestGenerationRef = useRef(0)
  const lastCommittedQuery = useRef(query)

  useEffect(() => {
    const refresh = (changes: import('../../../../shared/types').RemoteEntityChange[]): void => {
      if (changes.some((change) => change.entityType === 'card' || change.entityType === 'board'
        || change.entityType === 'project' || change.entityType === 'tag'
        || change.entityType === 'note_document' || change.entityType === 'note_block')) {
        setEntityVersion((version) => version + 1)
      }
    }
    const stopRefresh = subscribeEntities(['card', 'board', 'project', 'tag', 'note_document', 'note_block'], refresh)
    return () => stopRefresh()
  }, [])

  const projectLifecycle = (project: Project): SearchLifecycle => project.deletedAt ? 'deleted' : project.archivedAt ? 'archived' : 'active'
  const projectMap = useMemo(() => new Map(state.projects.map((project) => [project.id, project])), [state.projects])
  const projectScope = useMemo(() => projectScopeIds ? new Set(projectScopeIds) : null, [projectScopeIds])
  const availableProjects = useMemo(() => state.projects
    .filter((project) => !projectScope || projectScope.has(project.id))
    .filter((project) => projectLifecycle(project) === 'active' || lifecycles.has(projectLifecycle(project)))
    .sort((left, right) => left.sort - right.sort), [lifecycles, projectScope, state.projects])

  // A stored single-project choice must never override a narrower focus scope.
  const projectId = availableProjects.some(project => project.id === filterSettings.projectId)
    ? filterSettings.projectId : null

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (editing || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (contentPopover) setContentPopover(null)
      else if (openFilter) setOpenFilter(null)
      else {
        const menu = resultsRef.current?.querySelector('details[open]')
        if (menu) menu.removeAttribute('open')
        else onClose()
      }
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose,contentPopover,openFilter,editing])

  const searchFilters = useMemo<SearchFilterSettings>(() => ({
    sortBy,dateField,dateFrom:boundary(bounds[0],0),dateUntil:boundary(bounds[1],1),tagIds,
    cardScope:scope===1?'task':undefined,
    resultTypes: scope===1?['card']:scope===3?['board']:scope===4?['project']:[...resultTypes], lifecycles: [...lifecycles],
    cardStatuses: [...cardStatuses].filter((status): status is SearchFilterSettings['cardStatuses'][number] => status !== 'deleted'),
    flaggedOnly, mergeRepeats, projectId, projectIds: projectScopeIds
  }), [scope,sortBy,dateField,bounds,tagIds,cardStatuses, flaggedOnly, lifecycles, mergeRepeats, projectId, projectScopeIds, resultTypes])

  const localizeResults = useCallback((pageResults: SearchResult[]): SearchResult[] => pageResults.map((result) => ({
    ...result,
    title: result.type === 'board' && isInboxBoardId(result.id.toLowerCase()) ? localize('收件箱', 'Inbox')
      : localizeGeneratedName(result.title || '无标题', result.titleAutoGenerated === true || !result.title)
  })), [])

  useLayoutEffect(() => {
    const hasCriteria = scope || tagIds.length || bounds.some(Boolean) || query.trim() || resultTypes.size > 0 || customLifecycle || cardStatuses.size > 0 || flaggedOnly || projectId
    const requestGeneration = requestGenerationRef.current + 1
    requestGenerationRef.current = requestGeneration
    setLoadingMore(false)
    setResults([]);setResultTotal(0);setNextCursor(null);setFailed(false);setSelected(-1);setContentPopover(null)
    setPending(false)
    // A paste or multi-character IME commit already supplies a whole term.
    // Keep the longer delay for incremental typing and filter revalidation.
    const bulkInput = query.length - lastCommittedQuery.current.length > 1
    if (!composing) lastCommittedQuery.current = query
    if (composing || noteScope || !hasCriteria || (state.pageFilterSettings.projectFocusEnabled && projectScopeIds?.length === 0)) {
      setResults([]); setResultTotal(0); setNextCursor(null); return
    }
    setPending(true)
    const timer = window.setTimeout(() => {
      void workspaceRepository.search(query, searchFilters, null, SEARCH_RESULT_PAGE_SIZE).then((page) => {
        if (requestGenerationRef.current !== requestGeneration) return
        setPending(false)
        setResults(localizeResults(page.results))
        setResultTotal(page.total)
        setNextCursor(page.nextCursor)
      }).catch(() => {
        if (requestGenerationRef.current === requestGeneration) {setPending(false);setFailed(true)}
      })
    }, bulkInput ? 16 : 80)
    return () => { window.clearTimeout(timer);requestGenerationRef.current++ }
  }, [composing, noteScope, cardStatuses.size, entityVersion, flaggedOnly, lifecycles.size, localizeResults, projectId, projectScopeIds, query, resultTypes.size, searchFilters, state.pageFilterSettings.projectFocusEnabled])

  const loadMoreResults = useCallback((): void => {
    if (!nextCursor || loadingMore) return
    const requestGeneration = requestGenerationRef.current
    const requestedCursor = nextCursor
    setFailed(false)
    setLoadingMore(true)
    void workspaceRepository.search(query, searchFilters, requestedCursor, SEARCH_RESULT_PAGE_SIZE).then((page) => {
      if (requestGenerationRef.current !== requestGeneration) return
      const appended = localizeResults(page.results)
      setResults((current) => {
        const existing = new Set(current.map((result) => `${result.type}:${result.id}`))
        return [...current, ...appended.filter((result) => !existing.has(`${result.type}:${result.id}`))]
      })
      setNextCursor(page.nextCursor)
    }).catch(() => {
      if (requestGenerationRef.current === requestGeneration) setFailed(true)
    }).finally(() => {
      if (requestGenerationRef.current === requestGeneration) setLoadingMore(false)
    })
  }, [loadingMore, localizeResults, nextCursor, query, searchFilters])

  useLayoutEffect(() => {
    const node=resultsRef.current
    if (!node || !results.length || !restore.current || failed) return
    if (node.scrollHeight-node.clientHeight<restore.current && nextCursor) {loadMoreResults();return}
    node.scrollTop=restore.current
    restore.current=0
  },[results,nextCursor,failed,loadMoreResults])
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

  function showCardContent(anchor: HTMLButtonElement, result: SearchResult): void {
    if (contentPopover?.id === result.id) { setContentPopover(null); return }
    const rect = anchor.getBoundingClientRect()
    const width = Math.min(480, window.innerWidth - 32)
    setContentPopover({ id: result.id, content: result.content || excerpt(result.content,query,result.blockExcerpts), anchor: rect, width })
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
  const hasCriteria = scope || tagIds.length || bounds.some(Boolean) || query.trim() || resultTypes.size > 0 || customLifecycle || cardStatuses.size > 0 || flaggedOnly || projectId

  const statusFilter = (
        <div className="search-filter-control">
          <button className={customLifecycle ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'status' ? null : 'status')}>
            {localize("数据范围", "Data scope")}{customLifecycle ? ` · ${lifecycles.size}` : ''}<span>⌄</span>
          </button>
          {openFilter === 'status' && <div popover="manual" ref={anchorMenu} className="search-filter-popover app-floating-menu">
            {(['active', 'archived', 'deleted'] as SearchLifecycle[]).map((value) => <label key={value}>
              <input type="checkbox" checked={lifecycles.has(value)} onChange={() => toggleLifecycle(value)} />{lifecycleLabels[value]}
            </label>)}
            <small>{localize("默认只搜索正常数据", "Only active items by default")}</small>
          </div>}
          {customLifecycle && <button type="button" className="search-filter-clear" aria-label={localize("重置数据范围", "Reset data scope")}
            onClick={() => { setOpenFilter(null); onFilterSettingsChange({ ...filterSettings, lifecycles: ['active'] }) }}>×</button>}
        </div>
  )
  return createPortal(<div className="modal-backdrop search-backdrop" data-editing={editing} onPointerDown={(event) => {
    if (event.target === event.currentTarget) onClose()
  }}>
    <section className="search-modal" role="dialog" aria-modal="true" aria-label={localize("搜索", "Search")}
      onPointerDown={(event) => { if (!(event.target as HTMLElement).closest('.search-filter-control')) setOpenFilter(null) }}>
      <header className="search-input-row">
        <SearchIcon />
        <input autoFocus value={query}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode===229) return
            if ((event.metaKey || event.ctrlKey) && /^[1-5]$/.test(event.key)) {event.preventDefault();chooseScope(Number(event.key)-1);return}
            if (event.key==='Tab' && !event.shiftKey && !openFilter) {event.preventDefault();chooseScope((scope+1)%5);return}
            const items=event.currentTarget.closest('.search-modal')?.querySelectorAll<HTMLElement>(noteScope?'.nw-result':'.search-result-row')
            if (!items?.length) return
            if (event.key==='ArrowDown'||event.key==='ArrowUp') {
              event.preventDefault()
              const next=Math.min(items.length-1,Math.max(0,selected+(event.key==='ArrowDown'?1:-1)))
              setSelected(next)
              items[next].scrollIntoView({block:'nearest'})
            } else if (event.key==='Enter') {
              event.preventDefault()
              const item=items[selected]??items[0]
              const preview=item.querySelector<HTMLButtonElement>('.search-content-preview')
              if(event.shiftKey && preview) preview.click()
              else item.click()
            }
          }} onChange={(event) => { setSelected(-1);change(event.target.value) }} onFocus={() => setOpenFilter(null)}
          placeholder={noteScope ? localize('标题、拼音、正文、标签或属性','Title, pinyin, text, tags or properties') : localize("搜索项目、看板、笔记和卡片" , "Search projects, kanbans, notes, and cards")} aria-label={localize("搜索关键词", "Search terms")} />
        {query && <button onClick={() => { change('') }} aria-label={localize("清空搜索", "Clear search")}>×</button>}
        <div className="search-scopes">
          {[localize('全部','All'),localize('任务','Tasks'),localize('笔记','Notes'),localize('看板','Kanbans'),localize('项目','Projects')].map((name,index) => <button key={index} aria-pressed={scope===index}
            onClick={event => {
              setContentPopover(null)
              chooseScope(index)
              event.currentTarget.closest('header')?.querySelector('input')?.focus()
            }}>{name}</button>)}
        </div>
      </header>
      {noteScope ? <Suspense fallback={<div className="search-empty">…</div>}>
        <NoteResults scopeFilter={statusFilter} projects={availableProjects} lifecycles={searchFilters.lifecycles}
          projectId={noteProjectId} query={query} canSplit={isNotesViewActive} selectedIndex={selected} onOpenResult={visit} onClose={onClose} />
      </Suspense> : <>
      <div className="search-filter-row">
        {scope===0 && <div className="search-filter-control">
          <button className={resultTypes.size ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'type' ? null : 'type')}>
            {localize("类型", "Type")}{resultTypes.size ? ` · ${resultTypes.size}` : ''}<span>⌄</span>
          </button>
          {openFilter === 'type' && <div popover="manual" ref={anchorMenu} className="search-filter-popover app-floating-menu">
            {(['project', 'board', 'card'] as SearchResultType[]).map((value) => <label key={value}>
              <input type="checkbox" checked={resultTypes.has(value)} onChange={() => toggleResultType(value)} />{value === 'card' ? localize('卡片和笔记', 'Cards and notes') : typeLabels[value]}
            </label>)}
            <small>{localize("未选择代表全部", "No selection means all")}</small>
          </div>}
          {resultTypes.size > 0 && <button type="button" className="search-filter-clear" aria-label={localize("清除类型筛选", "Clear type filter")}
            onClick={() => { setOpenFilter(null); onFilterSettingsChange({ ...filterSettings, resultTypes: [] }) }}>×</button>}
        </div>}
        {statusFilter}
        {scope<3 && <><button className={flaggedOnly ? 'search-flag-filter selected' : 'search-flag-filter'} aria-pressed={flaggedOnly}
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
          {openFilter === 'card' && <div popover="manual" ref={anchorMenu} className="search-filter-popover app-floating-menu">
            {(['waiting', 'in_progress', 'done', 'staged', 'abandoned'] as const).map((value) => <label key={value}>
              <input type="checkbox" checked={cardStatuses.has(value)} onChange={() => toggleCardStatus(value)} />{cardStatusLabels[value]}
            </label>)}
            <small>{localize("未选择时不包含“已暂停”", "Paused cards are excluded when nothing is selected")}</small>
          </div>}
          {cardStatuses.size > 0 && <button type="button" className="search-filter-clear" aria-label={localize("清除卡片状态", "Clear card status")}
            onClick={() => { setOpenFilter(null); onFilterSettingsChange({ ...filterSettings, cardStatuses: [] }) }}>×</button>}
        </div></>}
        <div className="search-filter-control">
          <button className={projectId ? 'search-filter-button selected' : 'search-filter-button'} onClick={() => setOpenFilter(openFilter === 'project' ? null : 'project')}>
            {projectId && projectMap.get(projectId)
              ? <ProjectName project={projectMap.get(projectId)!} privateProjectIds={privateProjectIds} />
              : localize('项目', 'Project')}<span>⌄</span>
          </button>
          {openFilter === 'project' && <div popover="manual" ref={anchorMenu} className={`search-filter-popover project-options app-floating-menu${navigator.platform.toLowerCase().includes('mac') && availableProjects.length > 8 ? ' two-columns' : ''}`}>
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
          {projectId && <button type="button" className="search-filter-clear" aria-label={localize("清除项目筛选", "Clear project filter")}
            onClick={() => { setOpenFilter(null); onFilterSettingsChange({ ...filterSettings, projectId: null }) }}>×</button>}
        </div>
        <div className="search-filter-control">
          <button className="search-filter-button" onClick={()=>setOpenFilter(openFilter==='extra'?null:'extra')}>{localize('排序与筛选','Sort and filter')}</button>
          {openFilter==='extra' && <div popover="manual" ref={anchorMenu} className="search-filter-popover search-extra app-floating-menu">
            <select aria-label={localize('排序','Sort')} value={sortBy} onChange={e=>setOrder(e.target.value)}>
              <option value="relevance">{localize('相关性','Relevance')}</option>
              <option value="updated">{localize('最近更新','Updated')}</option>
              <option value="created">{localize('最近创建','Created')}</option>
              <option value="due">{localize('最早截止','Due first')}</option>
            </select>
            <select aria-label={localize('时间字段','Date field')} value={dateField} onChange={e=>setDateField(e.target.value)}>
              <option value="updated">{localize('更新时间','Updated')}</option><option value="created">{localize('创建时间','Created')}</option>
              <option value="start">{localize('开始时间','Start')}</option><option value="due">{localize('截止时间','Due')}</option>
              <option value="completed">{localize('完成时间','Completed')}</option>
            </select>
            <div>{[localize('今天','Today'),localize('昨天','Yesterday'),localize('近7天','7 days'),localize('近30天','30 days')].map((title,i)=><button key={title} onClick={()=>dates([1,-1,7,30][i])}>{title}</button>)}</div>
            {bounds.map((value,i)=><input key={i} type="date" value={value} aria-label={i?localize('至','Through'):localize('从','From')} onChange={e=>setBounds(bounds.map((v,n)=>n===i?e.target.value:v))}/>)}
            {scope<3 && state.tags.filter(tag=>!tag.deletedAt).map(tag=><label key={tag.id}><input type="checkbox" checked={tagIds.includes(tag.id)} onChange={()=>setTags(ids=>ids.includes(tag.id)?ids.filter(id=>id!==tag.id):[...ids,tag.id])}/>{tagPath(tag,tagPaths)}</label>)}
            <button onClick={()=>{dates(0);setTags([]);setOrder('relevance');setDateField('updated')}}>{localize('重置','Reset')}</button>
          </div>}
        </div>
        {(bounds.some(Boolean) || tagIds.length>0 || sortBy!=='relevance') && <button className="search-filter-button selected" onClick={()=>{dates(0);setTags([]);setOrder('relevance');setDateField('updated')}}>{localize('清除附加条件','Clear extra filters')} ×</button>}
        <span className="search-result-count">{hasCriteria ? formatLocalized('{count} 条结果', '{count} results', { count: resultTotal }) : localize('可组合筛选', 'Combine filters')}</span>
      </div>
      <div ref={resultsRef} className="search-results" onScroll={(event) => { setContentPopover(null); if(!restore.current) onSessionChange({ resultScrollTop: event.currentTarget.scrollTop }) }}>
        {pending ? <div className="search-empty" role="status">{localize('正在搜索…','Searching…')}</div> : failed && !results.length ? null : hasCriteria ? resultTotal ? visibleResults.map((source,index) => {
          const result = searchPresentation(source)
          const snippet = excerpt(result.content,query,source.blockExcerpts)
          return <div className="search-result-row" data-selected={selected===index} onClick={event=>{if(!(event.target as Element).closest('button,details'))visit(source)}} key={`${result.type}-${result.id}`}>
          <span><i className={`search-type ${result.type}`}>{result.type === 'note' ? localize('笔记', 'Note') : typeLabels[result.type]}</i><small>{lifecycleLabels[result.lifecycle]}</small></span>
          {result.type === 'card' && result.cardStatus
            ? <i className={`search-card-status ${result.cardStatus}`}>{cardStatusLabels[result.cardStatus]}</i>
            : <p className="search-card-status-empty">—</p>}
          <strong className="search-result-title" title={result.title}>
            {result.type === 'note' ? <button className="search-open-note" onClick={() => visit(source)}>
              <HighlightedText text={result.title} query={query} />
            </button> : <HighlightedText text={result.title} query={query} />}
            {result.type === 'card' && result.sourceNoteBlockId && <button type="button"
              className={`search-note-source${result.sourceNoteMissing ? ' missing' : ''}`}
              title={result.sourceNoteMissing
                ? localize('来源待办已不存在', 'Source task no longer exists')
                : `${localize('该任务由笔记待办生成', 'This task was created from a note task')}\n${localizeLocationPath(result.sourceNoteTitle || '') || localize('未命名笔记', 'Untitled note')} > ${result.sourceNotePreview || localize('空待办', 'Empty task')}`}
              onClick={(event) => {
                event.stopPropagation()
                if (result.sourceNoteBlockId) navigateToReference({ targetType: 'note_block', targetId: result.sourceNoteBlockId,
                  taskSource: { missing: result.sourceNoteMissing } })
              }}><FileTextOutlined /></button>}
            {source.locationPath && <small><HighlightedText text={localizeLocationPath(source.locationPath)} query={query} /></small>}
          </strong>
          {(result.type === 'card' || result.type === 'note') && snippet
            ? <button className="search-content-preview" title={localize("点击展开内容", "Click to expand details")} onMouseEnter={event=>{
                const anchor=event.currentTarget
                window.clearTimeout(hover.current)
                hover.current=window.setTimeout(()=>{if(anchor.isConnected && anchor.matches(':hover') && !contentPopover)showCardContent(anchor,source)},1200)
              }} onMouseLeave={()=>window.clearTimeout(hover.current)}
              onClick={(event) => {window.clearTimeout(hover.current);showCardContent(event.currentTarget, source)}}>
              <span><HighlightedText text={snippet} query={query} /></span>
            </button>
            : <p>—</p>}
          <time className="search-updated-at" dateTime={result.updatedAt || undefined}>{formatUpdatedAt(result.updatedAt)}</time>
          <div className="search-actions">
          {source.type==='card' && source.lifecycle==='active' && source.cardKind==='task' && <details>
            <summary aria-label={localize('更多操作','More actions')}>•••</summary>
            {(['edit','flag','today'] as const).map((action,i)=><button key={action} onClick={e=>{
              const rect=e.currentTarget.getBoundingClientRect()
              e.currentTarget.closest('details')?.removeAttribute('open')
              void onQuickAction(source.id,action,rect).catch(()=>setFailed(true))
            }}>{[localize('编辑','Edit'),localize('切换重要','Toggle important'),localize('加入今天','Add to Today')][i]}</button>)}
          </details>}
          <button className="search-locate-button" onClick={() => visit(source)}>{localize("定位", "Locate")}</button></div>
        </div> }) : <div className="search-empty">{localize("没有找到符合条件的内容", "No matching results")}</div>
          : <div className="search-empty">{localize("输入关键词，或选择条件开始搜索", "Enter keywords or choose filters to start searching")}</div>}
        {!hasCriteria && allowHistory && visits.length>0 && <section className="search-history">
          <strong>{localize('最近访问','Recently visited')}</strong>
          {visits.map(entry=><button key={entry.key} title={localizeLocationPath(entry.detail || '')} onClick={()=>onVisit(entry.key)}>{localizeLocationPath(entry.label)}</button>)}
        </section>}
        {!hasCriteria && allowHistory && history && history.recent.length>0 && <div className="search-history">{history.recent.map(term=><button key={term} onClick={()=>change(term)}>{term}</button>)}<button onClick={()=>{history.save('');setHistory({...history,recent:[]})}}>{localize('清空记录','Clear history')}</button></div>}
        {failed && <button className="search-retry" onClick={()=>nextCursor?loadMoreResults():setEntityVersion(n=>n+1)}>{localize('读取失败，重试','Could not load. Retry')}</button>}
        {!failed && nextCursor && <AutoLoadMore className="cards-load-more project-level" resetKey={`${visibleResults.length}:${loadingMore}`}
          label={localize('正在加载更多搜索结果', 'Loading more search results')}
          onLoad={loadMoreResults} />}
      </div>
      </>}
    </section>
    {contentPopover && <SearchContentPopover content={contentPopover.content} query={query} position={contentPopover}
      onClose={() => setContentPopover(null)} />}
  </div>, document.body)
}

export const SearchDialog = memo(SearchDialogComponent)
