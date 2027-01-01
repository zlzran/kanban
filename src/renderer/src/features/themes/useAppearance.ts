import { useLayoutEffect } from 'react'
import { resolveAppearance } from '../../domain/appearance'

export function useAppearance(palette: ThemePalette | undefined): void {
  useLayoutEffect(() => {
    if (!palette?.appearance) return
    const root = document.documentElement
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const appearance = palette.appearance
    const previous = new Map<string, string>()
    const apply = () => {
      const { vars, dark } = resolveAppearance(palette, query.matches)
      root.dataset.appearance = dark ? 'dark' : 'light'
      root.dataset.kanbanMark = appearance.kanbanMark
      root.dataset.buttonStyle = appearance.buttonStyle
      for (const [key, value] of Object.entries(vars)) {
        if (!previous.has(key)) previous.set(key, root.style.getPropertyValue(key))
        root.style.setProperty(key, value)
      }
    }
    apply()
    query.addEventListener('change', apply)
    return () => {
      query.removeEventListener('change', apply)
      delete root.dataset.appearance
      delete root.dataset.kanbanMark
      delete root.dataset.buttonStyle
      previous.forEach((value, key) => root.style.setProperty(key, value))
    }
  }, [palette])
}
