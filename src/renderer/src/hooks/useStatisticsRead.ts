import { useEffect, useLayoutEffect, useRef, useState } from 'react'

// One small cache per panel, only for the current visible statistics session.
// A hidden Activity stops receiving workspace changes, so discard even pending
// reads on hide. Each request key includes its filters and explicit retry.
export function useStatisticsRead<T>(active: boolean, key: string, revision: string, read: () => Promise<T>) {
  const cache = useRef(new Map<string, Promise<T>>())
  const [result, setResult] = useState<{ key: string; data: T | null }>()
  const lastStart = useRef(0)
  const loader = useRef(read)
  useLayoutEffect(() => { loader.current = read })
  useLayoutEffect(() => {
    const entries = cache.current
    return () => entries.clear()
  }, [revision])
  useEffect(() => {
    if (!active) return
    let cancelled = false
    const entries = cache.current
    const run = () => {
      let request = entries.get(key)
      if (!request) {
        if (entries.size >= 4) entries.delete(entries.keys().next().value!)
        lastStart.current = Date.now()
        request = loader.current()
        entries.set(key, request)
      }
      void request.then(data => {
        if (!cancelled) setResult({ key, data })
      }).catch(() => {
        if (entries.get(key) === request) entries.delete(key)
        if (!cancelled) setResult({ key, data: null })
      })
    }
    // Start the first read immediately. Only delay another uncached read
    // during a burst, so panels do not each add a fixed wait on navigation.
    const burst = Date.now() - lastStart.current < 150
    const timer = burst && !entries.has(key) ? window.setTimeout(run, 90) : undefined
    if (timer === undefined) run()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [active, key, revision])
  return active && result?.key === key ? result.data : undefined
}
