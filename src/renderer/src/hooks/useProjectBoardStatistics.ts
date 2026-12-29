import { useEffect, useMemo, useRef, useState } from 'react'
import type { BoardStatistics } from '../../../shared/types'
import { subscribeEntities } from '../platform/entitySubscriptions'
import { scheduleIdleWork } from '../platform/idleWork'
import { changedStatisticsIds } from '../domain/aggregateInvalidation'
import { createScopedQueryCache } from '../domain/scopedQueryCache'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'

type Statistics = Record<string, BoardStatistics>

export function useProjectBoardStatistics(ids: string[], privacyScope: string): Statistics | null {
  const key = JSON.stringify(ids)
  const [epoch, setEpoch] = useState(0)
  const cache = useMemo(() => createScopedQueryCache<BoardStatistics>(500,
    (batch, idle) => workspaceRepository.loadBoardStatistics(batch, idle)), [epoch, privacyScope])
  const [snapshot, setSnapshot] = useState<{ key: string; owner: typeof cache; data: Statistics } | null>(null)
  const foreground = useRef<{ scope: Set<string>; busy: boolean; refresh: () => void } | null>(null)
  const idle = useRef<ReturnType<typeof scheduleIdleWork> | null>(null)

  useEffect(() => {
    const active = captureWorkspaceGuard()
    const reset = () => {
      cache.clear()
      setSnapshot(null)
      setEpoch(value => value + 1)
    }
    const worker = scheduleIdleWork(async () => {
      if (!active()) return false
      if (foreground.current?.busy) return true
      const batch = cache.warmCandidates(16)
      if (batch.length) await cache.read(batch, true)
      return active() && cache.warmCandidates(1).length > 0
    })
    idle.current = worker
    const stop = subscribeEntities(['board', 'card', 'focus_record'], (changes, local) => {
      if (!active()) return
      const known = cache.ids()
      const dirty = changedStatisticsIds(known, changes, local)
      if (!dirty.size) return
      cache.invalidate(dirty)
      const current = foreground.current
      if (current && [...dirty].some(id => current.scope.has(id))) current.refresh()
      if (cache.warmCandidates(1).length) worker.request()
    })
    window.addEventListener('yishankanban:workspace-switched', reset)
    return () => {
      window.removeEventListener('yishankanban:workspace-switched', reset)
      stop()
      worker.stop()
      idle.current = null
      cache.clear()
    }
  }, [cache])

  useEffect(() => {
    const scope = new Set<string>(JSON.parse(key))
    const selected = [...scope]
    cache.select(selected)
    if (cache.warmCandidates(1).length) idle.current?.request()
    if (!selected.length) { setSnapshot(null); return }
    const active = captureWorkspaceGuard()
    let disposed = false
    let timer = 0
    let retries = 0
    let changed = false
    function schedule(delay: number) {
      if (disposed || !active() || timer) return
      current.busy = true
      timer = window.setTimeout(() => { timer = 0; void refresh() }, delay)
    }
    let running = false
    const current = { scope, busy: false, refresh: () => {
      changed = true
      retries = 0
      if (!running) schedule(60)
    } }
    foreground.current = current
    async function refresh() {
      running = true
      changed = false
      try {
        for (let start = 0; start < selected.length; start += 500) {
          await cache.read(selected.slice(start, start + 500))
          if (disposed || !active()) return
        }
        const data = cache.snapshot(selected)
        if (data) setSnapshot({ key, owner: cache, data })
        retries = 0
      } catch (error) {
        if (disposed || !active()) return
        console.error('加载项目卡片统计失败', error)
        retries++
      } finally {
        running = current.busy = false
        if (changed || (retries && retries <= 2)) schedule(retries ? 250 * retries : 60)
      }
    }
    const hit = cache.snapshot(selected)
    if (hit) setSnapshot({ key, owner: cache, data: hit })
    else schedule(0)
    return () => {
      disposed = true
      foreground.current = null
      window.clearTimeout(timer)
    }
  }, [key, cache])
  if (!ids.length) return null
  return snapshot?.key === key && snapshot.owner === cache ? snapshot.data : cache.snapshot(ids)
}
