import { useEffect, useRef } from 'react'
import { OverflowIcon } from './icons/AppIcons'

export function AutoLoadMore({ onLoad, resetKey, className, label, loading = false, observe = true, waitForViewport = false }: {
  onLoad: () => void
  resetKey: string | number
  className: string
  label: string
  loading?: boolean
  observe?: boolean
  waitForViewport?: boolean
}): React.JSX.Element {
  const markerRef = useRef<HTMLSpanElement | null>(null)
  const requestedRef = useRef(false)

  useEffect(() => {
    requestedRef.current = false
  }, [resetKey])
  useEffect(() => {
    const marker = markerRef.current
    if (!marker || loading || !observe) return
    const viewport = waitForViewport ? marker.closest('.boards-viewport') : null
    let timer = 0
    const cancel = (): void => {
      window.clearTimeout(timer)
      viewport?.removeEventListener('scroll', schedule)
      viewport?.removeEventListener('input', schedule)
    }
    const request = (): void => {
      cancel()
      if (requestedRef.current) return
      requestedRef.current = true
      onLoad()
    }
    function schedule(): void {
      window.clearTimeout(timer)
      timer = window.setTimeout(request, 120)
    }
    const observer = new IntersectionObserver((entries) => {
      cancel()
      if (!entries.at(-1)?.isIntersecting || requestedRef.current) return
      if (!viewport) return request()
      // Skip kanbans crossed in transit. Only intersecting markers listen.
      viewport.addEventListener('scroll', schedule, { passive: true })
      viewport.addEventListener('input', schedule)
      // Start a stationary visible kanban promptly. Scroll/input events
      // still debounce in-transit kanbans and the prefetch margin.
      const bounds = viewport.getBoundingClientRect()
      const rect = entries.at(-1)!.boundingClientRect
      const visible = rect.bottom >= bounds.top && rect.top <= bounds.bottom
        && rect.right >= bounds.left && rect.left <= bounds.right
      timer = window.setTimeout(request, visible ? 24 : 120)
    }, { rootMargin: '240px' })
    observer.observe(marker)
    return () => {
      observer.disconnect()
      cancel()
    }
  }, [loading, observe, onLoad, resetKey, waitForViewport])

  // Keep the compact overflow marker visually stable while a page is in
  // flight. Swapping it for a spinner on every automatic page made the marker
  // flash even though its geometry did not change.
  return <span ref={markerRef} className={className} role="status" aria-label={label}>
    <OverflowIcon direction="down" />
  </span>
}
