import { themeRegions, type ThemeAppearance } from '../types/theme'
import type { ShortcutSettings, ThemePalette, ThemeSettings } from '../types'
import { DEFAULT_SHORTCUTS, DEFAULT_THEME_PALETTE } from '../constants'

export function normalizeThemeAppearance(value: unknown): ThemeAppearance {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<ThemeAppearance>
  const number = (n: unknown, fallback: number, max = 100): number =>
    typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.min(max, Math.max(0, n))) : fallback
  const valid = (color: unknown): color is string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
  // Older local themes stored general panels separately. Prefer explicit kanban values.
  const old = raw as { overrides?: { panel?: string }; adjustments?: { panel?: NonNullable<ThemeAppearance['adjustments']['kanban']> } }
  const overrides: ThemeAppearance['overrides'] = {}
  const adjustments: ThemeAppearance['adjustments'] = {}
  const offset = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
    ? Math.max(-100, Math.min(100, v)) : 0
  for (const key of themeRegions) {
    const entry = raw.adjustments?.[key] ?? (key === 'kanban' ? old.adjustments?.panel : undefined)
    if (entry) {
      const lightness = offset(entry.lightness)
      const saturation = offset(entry.saturation)
      const contrast = offset(entry.contrast)
      const hue = typeof entry.hue === 'number' && Number.isFinite(entry.hue) ? number(entry.hue, 0, 359) : undefined
      if (hue !== undefined || lightness || saturation || contrast) {
        adjustments[key] = { lightness, saturation, contrast, ...(hue !== undefined ? { hue } : {}) }
      }
    }
    const color = raw.overrides?.[key] ?? (key === 'kanban' ? old.overrides?.panel : undefined)
    if (valid(color)) overrides[key] = color.toLowerCase()
  }
  return {
    base: valid(raw.base) ? raw.base : '#f8f9fa',
    mode: raw.mode === 'dark' || raw.mode === 'system' ? raw.mode : 'light',
    tint: number(raw.tint, 0), contrast: number(raw.contrast, 50),
    radius: number(raw.radius, 6, 12), shadow: number(raw.shadow, 30),
    divider: number(raw.divider, 35), shade: number(raw.shade, 19, 50),
    fieldBorder: number(raw.fieldBorder, 14), doneFade: number(raw.doneFade, 50, 80),
    dateStyle: raw.dateStyle === 'badge' ? 'badge' : 'text', strike: raw.strike !== false,
    cardStyle: raw.cardStyle === 'list' || raw.cardStyle === 'solid' ? raw.cardStyle : 'soft',
    kanbanOpacity: number(raw.kanbanOpacity, 100),
    ...(typeof raw.cardOpacity === 'number' ? { cardOpacity: number(raw.cardOpacity, 48) } : {}),
    kanbanMark: raw.kanbanMark === 'line' || raw.kanbanMark === 'title' ? raw.kanbanMark : 'dot',
    buttonStyle: raw.buttonStyle === 'outline' || raw.buttonStyle === 'solid' ? raw.buttonStyle : 'soft',
    overrides, adjustments
  }
}

export function normalizeThemePalette(value: unknown): ThemePalette {
  const candidate = value && typeof value === 'object' ? (value as Partial<ThemePalette>) : {}
  const brightness = (raw: unknown, fallback: number): number =>
    Math.min(100, Math.max(60, Number(raw) || fallback))
  return {
    ...(candidate.appearance ? { appearance: normalizeThemeAppearance(candidate.appearance) } : {}),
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
          theme.id === 'apple-glass' ||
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
