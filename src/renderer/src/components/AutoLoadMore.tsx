import { useEffect, useRef } from 'react'
import { OverflowIcon } from './icons/AppIcons'

export function AutoLoadMore({ onLoad, resetKey, className, label }: {
  onLoad: () => void
  resetKey: string | number
  className: string
  label: string
}): React.JSX.Element {
  const markerRef = useRef<HTMLSpanElement | null>(null)
  const requestedRef = useRef(false)

  useEffect(() => {
    requestedRef.current = false
  }, [resetKey])
  useEffect(() => {
    const marker = markerRef.current
    if (!marker) return
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting) || requestedRef.current) return
      requestedRef.current = true
      onLoad()
    }, { rootMargin: '240px' })
    observer.observe(marker)
    return () => observer.disconnect()
  }, [onLoad, resetKey])

  return <span ref={markerRef} className={className} role="status" aria-label={label}>
    <OverflowIcon direction="down" />
  </span>
}
