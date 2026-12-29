import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { TaskTrendCursor, TaskTrendRequest, TaskTrendRow } from '../../../shared/types'
import { localize as t, localizeGeneratedName } from '../contexts/LanguageContext'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import { History } from '../features/focus/FocusHistory'

export type LocateTask = (id: string, visible: () => boolean) => Promise<boolean>
export interface DetailSelection {
  query?: Pick<TaskTrendRequest, 'taskScope' | 'bucket' | 'groupId' | 'dimension'>
  metric: NonNullable<TaskTrendRequest['metric']> | 'sessions' | 'minutes'
  heading: string
  range?: { start: string; end: string }
  count: number
}

export function StatisticsDetails({ selection, ids, now, bounds, close, onLocate }: {
  selection: DetailSelection; ids: string; now: string; bounds: [string, string, string, string]
  close: () => void; onLocate: LocateTask
}) {
  const { metric, heading, range, count } = selection
  if (metric === 'sessions' || metric === 'minutes') {
    return <History selection={{ heading, statistics: { projectIds: JSON.parse(ids), metric, range } }} close={close} />
  }
  return <TaskDetails query={selection.query} {...{ metric, heading, count, range, ids, now, bounds, close, onLocate }} />
}

function TaskDetails({ query, metric, heading, count, range, ids, now, bounds, close, onLocate }: {
  query?: DetailSelection['query']
  metric: NonNullable<TaskTrendRequest['metric']>; heading: string; count: number; range?: DetailSelection['range']
  ids: string; now: string; bounds: [string, string, string, string]; close: () => void; onLocate: LocateTask
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [rows, setRows] = useState<TaskTrendRow[]>([])
  const [next, setNext] = useState<TaskTrendCursor>()
  const [request, setRequest] = useState<{ before?: TaskTrendCursor }>({})
  const [status, setStatus] = useState<'busy' | 'ready' | 'failed'>('busy')
  const [failed, setFailed] = useState(false)
  const pending = useRef(false)
  const restore = useRef<{ id: string; top: number } | null>(null)
  const [queryBounds] = useState(bounds)
  const lastRead = useRef<{ request: typeof request; now: string; pages: number } | null>(null)
  const overdue = metric === 'overdue' || metric === 'importantOverdue' ||
    (metric === 'backlog' && ['today', 'd1', 'd4', 'd8', 'd16', 'd31', 'project', 'board', 'rule'].includes(query?.bucket ?? ''))
  const instance = metric === 'review' && query?.bucket?.startsWith('instance')
  const dateLabel = instance ? t('触发', 'Triggered') : overdue ? t('截止', 'Due')
    : metric === 'review' || metric === 'completed' || metric === 'totalCompletedCards' ? t('完成', 'Completed') : t('创建', 'Created')
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useLayoutEffect(() => {
    if (!restore.current || !list.current) return
    const { id, top } = restore.current
    list.current.scrollTop = top
    Array.from(list.current.querySelectorAll('button')).find(button => button.dataset.id === id)?.focus({ preventScroll: true })
    restore.current = null
  }, [rows])
  useEffect(() => {
    let cancelled = false
    setStatus('busy')
    const previous = lastRead.current
    // On return from a location, reload the visible pages. Only a deliberate
    // "load more" can append to an existing set of rows.
    const append = request.before && previous && previous.request !== request && previous.now === now
    async function read() {
      let before = append ? request.before : undefined
      const items: TaskTrendRow[] = []
      const target = append ? 1 : previous?.pages ?? 1
      let pages = 0
      do {
        const { trend } = await workspaceRepository.loadTaskStatistics(JSON.parse(ids), now, ...queryBounds, {
          bounds: range ? [range.start, range.end] : [], ...query, metric, before
        })
        if (cancelled) return
        if (!trend) throw new Error()
        items.push(...(trend.items ?? []))
        before = trend.next
        pages++
      } while (before && pages < target)
      lastRead.current = { request, now, pages: append ? previous.pages + 1 : pages }
      setRows(old => append ? [...old, ...items] : items)
      setNext(before)
      setStatus('ready')
    }
    void read().catch(() => { if (!cancelled) setStatus('failed') })
    return () => { cancelled = true }
  }, [request, ids, queryBounds, now, range, metric, query])
  async function locate(id: string) {
    if (pending.current) return
    pending.current = true
    setFailed(false)
    restore.current = { id, top: list.current?.scrollTop ?? 0 }
    try {
      if (await onLocate(id, () => !!dialog.current?.open)) return
    } catch { /* Offer an in-panel retry without losing the list. */ }
    finally { pending.current = false }
    restore.current = null
    setFailed(true)
  }
  return <dialog ref={dialog} className="trend-details statistics-drawer" aria-labelledby="trend-heading"
    onCancel={close} onKeyDown={event => event.stopPropagation()}>
    <header><strong id="trend-heading">{heading} · {count}</strong>
      <button onClick={close}>{t('关闭', 'Close')}</button></header>
    {failed && <p role="alert">{t('暂时无法定位，请重新点击任务。', 'Could not locate this task. Select it to retry.')}</p>}
    <div className="trend-items" ref={list}>
      {rows.map(item => <button type="button" className="statistics-task" key={item.id} data-id={item.id} onClick={() => void locate(item.id)}>
        <b>{item.title || t('无标题', 'Untitled')}</b>
        <small>{[item.project, localizeGeneratedName(item.board, false), item.generated && t('自动生成', 'Generated'),
          metric === 'review' && !instance && item.createdAt && t('创建 ', 'Created ') + new Date(item.createdAt).toLocaleString(),
          metric === 'review' && item.dueAt && t('截止 ', 'Due ') + new Date(item.dueAt).toLocaleString(),
          dateLabel + ' ' + new Date(item.at).toLocaleString()].filter(Boolean).join(' · ')}</small>
        <span>{t('定位', 'Locate')}</span>
      </button>)}
      {status === 'busy' ? <p role="status">{t('加载中…', 'Loading…')}</p>
        : status === 'failed' ? <button onClick={() => setRequest({ ...request })}>{t('加载失败，重试', 'Load failed. Retry')}</button>
        : next ? <button onClick={() => setRequest({ before: next })}>{t('加载更多', 'Load more')}</button>
        : !rows.length && <p>{t('暂无任务', 'No tasks')}</p>}
    </div>
  </dialog>
}
