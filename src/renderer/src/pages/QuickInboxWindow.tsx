import { activateLanguage, localize } from '../contexts/LanguageContext'
import { useEffect, useState } from 'react'
import { LanguageProvider, type AppLanguage } from '../contexts/LanguageContext'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import { APPLE_GLASS_THEME_ID, APPLE_GLASS_THEME_PALETTE, DEFAULT_THEME_PALETTE } from '../../../shared/constants'
import { createControlPalette } from '../domain/controlPalette'

function isBoardState(value: unknown): value is BoardState {
  return Boolean(value && typeof value === 'object' && (value as Partial<BoardState>).version === 1
    && Array.isArray((value as Partial<BoardState>).boards))
}

export function QuickInboxWindow(): React.JSX.Element {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fontSize, setFontSize] = useState<'small' | 'medium' | 'large' | 'extra-large'>('medium')
  const [language, setLanguage] = useState<AppLanguage>('zh-CN')
  const [theme, setTheme] = useState<ThemePalette>(DEFAULT_THEME_PALETTE)
  const [appleGlass, setAppleGlass] = useState(false)

  useEffect(() => {
    void workspaceRepository.load().then((stored) => {
      if (!isBoardState(stored)) return
      const size = stored.displaySettings?.fontSize
      if (size === 'small' || size === 'medium' || size === 'large' || size === 'extra-large') setFontSize(size)
      setLanguage(stored.displaySettings?.language === 'en' ? 'en' : 'zh-CN')
      const themeId = stored.themeSettings?.activeThemeId
      const savedTheme = stored.themeSettings?.themes.find((candidate) => candidate.id === themeId)
      setAppleGlass(themeId === APPLE_GLASS_THEME_ID)
      setTheme(themeId === APPLE_GLASS_THEME_ID
        ? APPLE_GLASS_THEME_PALETTE
        : themeId === 'custom' ? stored.themeSettings.customDraft
          : savedTheme || DEFAULT_THEME_PALETTE)
    }).catch(() => undefined)
  }, [])

  async function submit(): Promise<void> {
    if (!title.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      await window.api.quickAddInbox(title, content)
    } catch (reason) {
      setSaving(false)
      setError(reason instanceof Error ? reason.message : localize('添加失败', 'Could not add'))
    }
  }

  activateLanguage(language)
  const controls = createControlPalette(theme.color)
  const themeStyle = {
    '--theme-color': theme.color,
    '--primary': controls.accent,
    '--primary-hover': controls.hover,
    '--primary-soft': controls.soft,
    '--control-primary': controls.accent,
    '--control-primary-hover': controls.hover,
    '--control-soft': controls.soft,
    '--control-soft-hover': controls.softHover,
    '--control-quiet': controls.quiet,
    '--control-border': controls.border,
    '--control-focus-ring': `color-mix(in srgb, ${controls.accent} 17%, transparent)`,
    '--surface-radius': `${theme.cornerRadius}px`,
    '--quick-theme-color': theme.color,
    '--quick-window-bg': appleGlass ? 'rgba(232, 239, 239, .82)' : `color-mix(in srgb, ${theme.color} ${100 - theme.projectBrightness}%, white)`,
    '--quick-panel-bg': appleGlass ? 'rgba(255, 255, 255, .58)' : `color-mix(in srgb, ${theme.color} ${100 - theme.boardBrightness}%, white)`,
    '--quick-field-bg': appleGlass ? 'rgba(255, 255, 255, .52)' : `color-mix(in srgb, ${theme.color} ${100 - theme.cardBrightness}%, white)`
  } as React.CSSProperties
  return <LanguageProvider language={language}><div className={`modal-backdrop quick-inbox-backdrop font-${fontSize}${appleGlass ? ' quick-inbox-apple-glass' : ''}`} style={themeStyle}>
    <section className="quick-inbox-modal" onKeyDown={(event) => {
      if (event.key === 'Escape') void window.api.closeQuickInbox()
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && title.trim()) void submit()
    }}>
      <div className="modal-body">
        <label className="quick-inbox-title-field"><span>{localize("标题", "Title")}</span><input autoFocus maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label><span>{localize("内容", "Details")}</span><textarea rows={4} value={content} onChange={(event) => setContent(event.target.value)} /></label>
        {error && <span className="quick-inbox-error">{error}</span>}
      </div>
      <footer><button className="secondary-button" onClick={() => void window.api.closeQuickInbox()}>{localize("取消", "Cancel")}</button><button className="primary-button" disabled={!title.trim() || saving} onClick={() => void submit()}>{saving ? localize('添加中…', 'Adding…') : localize('添加到收件箱', 'Add to Inbox')}</button></footer>
    </section>
  </div></LanguageProvider>
}
