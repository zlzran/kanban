import { useEffect, useMemo, useState } from 'react'
import { STATUS_VIEW_STATUSES } from '../../../shared/constants/filterOptions'
import { readStatusColumns, saveStatusColumns, statusColumnScope, type StatusColumn } from '../platform/statusColumns'

export function useStatusColumns(projectId: string | null) {
  const [scope, setScope] = useState<string | null>(null)
  const [overrides, setOverrides] = useState<Record<string, StatusColumn[]>>({})
  useEffect(() => {
    let generation = 0
    function reset(): void {
      const ticket = ++generation
      setScope(null)
      setOverrides({})
      void statusColumnScope().then(key => {
        if (ticket === generation) setScope(key)
      }).catch(() => {
        if (ticket === generation) setScope('')
      })
    }
    reset()
    window.addEventListener('yishankanban:workspace-switched', reset)
    return () => {
      generation++
      window.removeEventListener('yishankanban:workspace-switched', reset)
    }
  }, [])
  const key = scope && projectId ? scope + ':' + projectId : null
  const saved = useMemo(() => readStatusColumns(key), [key])
  const columns = (projectId && overrides[projectId]) || saved
  function toggle(status: StatusColumn): void {
    if (!projectId || scope === null) return
    const next = STATUS_VIEW_STATUSES.filter(id => id === status ? !columns.includes(id) : columns.includes(id))
    if (!next.length) return
    setOverrides(current => ({ ...current, [projectId]: next }))
    if (key) {
      try { saveStatusColumns(key, next) } catch { /* Keep the selection for this session. */ }
    }
  }
  return { columns, toggle, ready: scope !== null }
}
