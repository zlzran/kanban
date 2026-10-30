import { useEffect, useRef } from 'react'
import { OverflowIcon } from './icons/AppIcons'

export function AutoLoadMore({ onLoad, resetKey, className, label, loading = false, observe = true }: {
  onLoad: () => void
  resetKey: string | number
  className: string
  label: string
  loading?: boolean
  observe?: boolean
}): React.JSX.Element {
  const markerRef = useRef<HTMLSpanElement | null>(null)
  const requestedRef = useRef(false)

  useEffect(() => {
    requestedRef.current = false
  }, [resetKey])
  useEffect(() => {
    const marker = markerRef.current
    if (!marker || loading || !observe) return
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting) || requestedRef.current) return
      requestedRef.current = true
      onLoad()
    }, { rootMargin: '240px' })
    observer.observe(marker)
    return () => observer.disconnect()
  }, [loading, observe, onLoad, resetKey])

  // Keep the compact overflow marker visually stable while a page is in
  // flight. Swapping it for a spinner on every automatic page made the marker
  // flash even though its geometry did not change.
  return <span ref={markerRef} className={className} role="status" aria-label={label}>
    <OverflowIcon direction="down" />
  </span>
}
