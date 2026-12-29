import { useLayoutEffect, useEffect, useMemo, useRef } from 'react'
import type { BoardShell } from '../../../shared/types'
import { createScopedQueryCache } from '../domain/scopedQueryCache'
import { captureWorkspaceGuard, workspaceRepository } from '../platform/electronWorkspaceRepository'
import { subscribeEntities } from '../platform/entitySubscriptions'
import { boardRefreshScope } from '../domain/boardRefresh'
import { scheduleIdleWork } from '../platform/idleWork'

// Preload only empty project shells. A completed background read never sets
// React state or hydrates card lists. Selection consumes the latest revision.
export function useProjectShellQuery(privacyScope: string, candidates: readonly string[], boards: readonly Board[] | undefined) {
  const resident = useRef(boards)
  useLayoutEffect(() => { resident.current = boards }, [boards])
  const targetKey = JSON.stringify(candidates)
  const query = useMemo(() => {
    const cache = createScopedQueryCache<BoardShell[]>(4, async ([id], idle) => ({
      [id]: await workspaceRepository.loadProjectBoardShells(id, idle)
    }))
    let generation = 0
    function reset() { generation++; cache.clear() }
    async function read(id: string) {
      const session = generation
      const active = captureWorkspaceGuard()
      cache.remember(id)
      for (let attempt = 0; attempt < 3; attempt++) {
        await cache.read([id])
        if (!active() || session !== generation) throw new Error('Workspace changed')
        const data = cache.snapshot([id])
        if (data) return data[id]
        cache.remember(id)
      }
      throw new Error('Project changed during discovery')
    }
    return { cache, reset, read }
  }, [privacyScope])
  const targets = useRef<string[]>([])
  const idle = useRef<ReturnType<typeof scheduleIdleWork> | null>(null)
  useEffect(() => {
    const active = captureWorkspaceGuard()
    const { cache, reset } = query
    const next = () => targets.current.find(id => cache.snapshot([id]) === null)
    const worker = scheduleIdleWork(async () => {
      if (!active()) return false
      const id = next()
      if (!id) return false
      cache.remember(id)
      await cache.read([id], true)
      return active() && Boolean(next())
    }, 'navigation')
    idle.current = worker
    const stop = subscribeEntities(['project', 'board', 'card', 'focus_record'], (changes, local) => {
      const known = cache.ids()
      if (!known.size) return
      const ids = boardRefreshScope(changes, local)
      const projects = new Set<string>()
      let unknown = !ids
      for (const change of changes) {
        if (change.entityType === 'project') projects.add(change.entityId)
        if (change.entityType === 'focus_record' || change.entityType === 'board') unknown = true
      }
      if (ids && !unknown) {
        for (const id of ids) {
          const owner = resident.current?.find(board => board.id === id)?.projectId
          if (!owner) { unknown = true; break }
          projects.add(owner)
        }
      }
      cache.invalidate(unknown ? known : projects)
      if (next()) worker.request()
    })
    window.addEventListener('yishankanban:workspace-switched', reset)
    return () => {
      window.removeEventListener('yishankanban:workspace-switched', reset)
      stop()
      worker.stop()
      idle.current = null
      reset()
    }
  }, [query])
  useEffect(() => {
    targets.current = JSON.parse(targetKey)
    if (targets.current.length) idle.current?.request()
  }, [targetKey, query])
  return query.read
}
