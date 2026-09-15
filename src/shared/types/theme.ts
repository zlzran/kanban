export interface ThemePalette {
  color: string
  projectBrightness: number
  boardBrightness: number
  cardBrightness: number
  cornerRadius: number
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
