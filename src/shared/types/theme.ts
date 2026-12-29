export interface ThemePalette {
  color: string
  projectBrightness: number
  boardBrightness: number
  cardBrightness: number
  cornerRadius: number
  appearance?: ThemeAppearance
}

export interface SavedTheme extends ThemePalette {
  id: string
  title: string
}

export interface ThemeSettings {
  activeThemeId: string
  customDraft: ThemePalette
  themes: SavedTheme[]
}

// Device-local appearance. Absence preserves the original brightness-based theme.
export const themeRegions = ['workspace', 'kanban', 'card', 'navigation', 'sidebar', 'topbar', 'bottom', 'document', 'field', 'floating'] as const
export type ThemeRegion = typeof themeRegions[number]
export type RegionAdjustment = { hue?: number; lightness: number; saturation: number; contrast: number }
export interface ThemeAppearance {
  adjustments: Partial<Record<ThemeRegion, RegionAdjustment>>
  mode: 'light' | 'dark' | 'system'
  base: string
  tint: number
  contrast: number
  radius: number
  shadow: number
  shade: number
  fieldBorder: number
  doneFade: number
  dateStyle: 'text' | 'badge'
  strike: boolean
  cardStyle: 'list' | 'soft' | 'solid'
  kanbanOpacity: number
  cardOpacity?: number
  divider: number
  kanbanMark: 'dot' | 'line' | 'title'
  buttonStyle: 'soft' | 'outline' | 'solid'
  overrides: Partial<Record<ThemeRegion, string>>
}
