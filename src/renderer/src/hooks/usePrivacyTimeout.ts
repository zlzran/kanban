import { useEffect, useState } from 'react'

const key = 'privacy.idleMinutes'
export const idleOptions = [1, 3, 5, 10, 15, 30, 60, 0]

export function usePrivacyTimeout(unlocked: boolean, lock: () => void) {
  const [minutes, setMinutes] = useState(() => {
    const saved = localStorage.getItem(key)
    return saved !== null && idleOptions.includes(Number(saved)) ? Number(saved) : 5
  })
  useEffect(() => {
    if (!unlocked || !minutes) return
    const duration = minutes * 60000
    let deadline = Date.now() + duration
    let timer: number
    let expired = false
    function check(): void {
      if (expired) return
      window.clearTimeout(timer)
      const remaining = deadline - Date.now()
      if (remaining > 0) timer = window.setTimeout(check, remaining)
      else {
        expired = true
        lock()
      }
    }
    function activity(event: Event): void {
      if (!event.isTrusted) return
      const now = Date.now()
      if (now >= deadline) check()
      else deadline = now + duration
    }
    const events = ['pointerdown', 'keydown', 'wheel']
    for (const event of events) window.addEventListener(event, activity, { capture: true, passive: true })
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    check()
    return () => {
      window.clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, activity, true)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [minutes, unlocked, lock])
  return { minutes, changeMinutes(value: number) {
    localStorage.setItem(key, String(value))
    setMinutes(value)
  } }
}
