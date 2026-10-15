import type { ShortcutSettings, ThemePalette, ThemeSettings } from '../types'
import { APPLE_GLASS_THEME_ID, DEFAULT_SHORTCUTS, DEFAULT_THEME_PALETTE } from '../constants'

export function normalizeThemePalette(value: unknown): ThemePalette {
  const candidate = value && typeof value === 'object' ? (value as Partial<ThemePalette>) : {}
  const brightness = (raw: unknown, fallback: number): number =>
    Math.min(100, Math.max(60, Number(raw) || fallback))
  return {
    color:
      typeof candidate.color === 'string' && /^#[0-9a-f]{6}$/i.test(candidate.color)
        ? candidate.color.toLowerCase()
        : DEFAULT_THEME_PALETTE.color,
    projectBrightness: brightness(candidate.projectBrightness, DEFAULT_THEME_PALETTE.projectBrightness),
    boardBrightness: brightness(candidate.boardBrightness, DEFAULT_THEME_PALETTE.boardBrightness),
    cardBrightness: brightness(candidate.cardBrightness, DEFAULT_THEME_PALETTE.cardBrightness),
    cornerRadius: Math.min(
      20,
      Math.max(0, Number(candidate.cornerRadius) || DEFAULT_THEME_PALETTE.cornerRadius)
    )
  }
}

export function normalizeThemeSettings(value: unknown): ThemeSettings {
  const candidate = value && typeof value === 'object' ? (value as Partial<ThemeSettings>) : {}
  const themes = Array.isArray(candidate.themes)
    ? candidate.themes.flatMap((raw) => {
        if (!raw || typeof raw !== 'object') return []
        const theme = raw as Partial<ThemeSettings['themes'][number]>
        if (
          typeof theme.id !== 'string' ||
          !theme.id ||
          theme.id === APPLE_GLASS_THEME_ID ||
          typeof theme.title !== 'string' ||
          !theme.title.trim()
        ) {
          return []
        }
        return [
          {
            id: theme.id,
            title: theme.title.trim().slice(0, 30),
            ...normalizeThemePalette(theme)
          }
        ]
      })
    : []
  const requested = typeof candidate.activeThemeId === 'string' ? candidate.activeThemeId : 'default'
  const activeThemeId =
    requested === 'default' ||
    requested === APPLE_GLASS_THEME_ID ||
    requested === 'custom' ||
    themes.some((theme) => theme.id === requested)
      ? requested
      : 'default'
  return {
    activeThemeId,
    customDraft: normalizeThemePalette(candidate.customDraft),
    themes
  }
}

export function normalizeShortcuts(value: unknown): ShortcutSettings {
  const candidate =
    value && typeof value === 'object' ? (value as Partial<ShortcutSettings>) : {}
  let migratedCandidate = candidate.projectViews === 'Command+Shift+1' || candidate.projectViews === 'Command+Option+1'
    ? { ...candidate, projectViews: DEFAULT_SHORTCUTS.projectViews }
    : candidate
  // Cmd/Ctrl+Shift+I used to be the default global quick-inbox shortcut. It is
  // now reserved for the in-app Important view, so migrate that old default.
  if (migratedCandidate.inbox === 'CommandOrControl+Shift+I') {
    migratedCandidate = { ...migratedCandidate, inbox: DEFAULT_SHORTCUTS.inbox }
  }
  // Control+Shift+H used to open visit history. It now belongs to Habits;
  // migrate only records created before the Habits shortcut field existed.
  if (!candidate.habits && migratedCandidate.visitHistory === 'Control+Shift+H') {
    migratedCandidate = { ...migratedCandidate, visitHistory: DEFAULT_SHORTCUTS.visitHistory }
  }
  return Object.fromEntries(
    Object.entries(DEFAULT_SHORTCUTS).map(([key, fallback]) => [
      key,
      typeof migratedCandidate[key as keyof ShortcutSettings] === 'string' &&
      migratedCandidate[key as keyof ShortcutSettings]
        ? (migratedCandidate[key as keyof ShortcutSettings] as string)
        : fallback
    ])
  ) as unknown as ShortcutSettings
}
