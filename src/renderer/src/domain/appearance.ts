import { themeRegions, type ThemePalette, type ThemeRegion, type RegionAdjustment } from '../../../shared/types/theme'
import { normalizeThemeAppearance } from '../../../shared/normalizers/theme'
import { createControlPalette } from './controlPalette'

const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
function mix(a: string, b: string, t: number): string {
  const other = channels(b)
  return '#' + channels(a).map((v, i) => Math.round(v + (other[i] - v) * t).toString(16).padStart(2, '0')).join('')
}
const shift = (value: number, change: number, max = 100) =>
  value + (change > 0 ? max - value : value) * change / 100

function hueOf(hex: string): number | undefined {
  const [r, g, b] = channels(hex)
  const max = Math.max(r, g, b)
  const range = max - Math.min(r, g, b)
  if (!range) return undefined
  const sector = max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range
  return (sector * 60 + 360) % 360
}

export function regionLevels(hex: string, contrast: number, delta?: RegionAdjustment, accent = '#168f83') {
  const rgb = channels(hex)
  const high = Math.max(...rgb), low = Math.min(...rgb)
  const mid = (high + low) / 2
  const sat = high === low ? 0 : (high - low) * 50 / Math.min(mid, 255 - mid)
  return {
    hue: delta?.hue ?? hueOf(hex) ?? hueOf(accent) ?? 0,
    lightness: shift(mid * 100 / 255, delta?.lightness ?? 0),
    saturation: shift(sat, delta?.saturation ?? 0),
    contrast: shift(contrast, delta?.contrast ?? 0)
  }
}

export function regionOffset(base: number, target: number) {
  if (Math.round(base) === target) return 0
  return (target - base) * 100 / (target > base ? 100 - base : base)
}

// Move toward either end of the HSL range, retaining hue and fine control near white.
function adjustSurface(hex: string, delta?: RegionAdjustment, accent = '#168f83'): string {
  if (!delta || (delta.hue === undefined && !delta.lightness && !delta.saturation)) return hex
  const { hue, saturation, lightness } = regionLevels(hex, 0, delta, accent)
  const light = lightness / 100
  const amplitude = Math.min(light, 1 - light) * saturation / 100
  // HSL to sRGB. Round only at the final display boundary, never between slider edits.
  return '#' + [0, 8, 4].map(offset => {
    const k = (offset + hue / 30) % 12
    const component = light - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(component * 255).toString(16).padStart(2, '0')
  }).join('')
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
  return .2126 * r + .7152 * g + .0722 * b
}
export function ratio(a: string, b: string): number {
  const x = luminance(a) + .05, y = luminance(b) + .05
  return Math.max(x, y) / Math.min(x, y)
}
function readable(bg: string, preferred: string, minimum = 4.5): string {
  const end = luminance(bg) > .179 ? '#000000' : '#ffffff'
  for (let step = 0; step < 20; step++) {
    const color = mix(preferred, end, step / 20)
    if (ratio(bg, color) >= minimum) return color
  }
  return end
}
export function upgradePalette(palette: ThemePalette): ThemePalette {
  if (palette.appearance) return palette
  const tone = (brightness: number) => mix(palette.color, '#ffffff', brightness / 100)
  return { ...palette, appearance: normalizeThemeAppearance({
    base: tone(palette.projectBrightness), cardStyle: 'solid',
    overrides: { kanban: tone(palette.boardBrightness), card: tone(palette.cardBrightness) }
  }) }
}

export function resolveAppearance(palette: ThemePalette, systemDark: boolean) {
  const a = palette.appearance ?? normalizeThemeAppearance({})
  const dark = a.mode === 'system' ? systemDark : a.mode === 'dark'
  const controls = createControlPalette(palette.color)
  const accent = controls.accent
  const base = dark && luminance(a.base) > .18 ? mix('#080b10', a.base, .095)
    : !dark && luminance(a.base) < .18 ? mix('#ffffff', a.base, .07) : a.base
  const tint = mix(base, palette.color, a.tint / 500)
  const layer = (bg: string, strength: number) => mix(bg, dark ? '#ffffff' : '#000000', strength)
  const o = a.overrides
  const workspace = o.workspace ?? tint
  const navigation = o.navigation ?? workspace
  const nav = adjustSurface(navigation, a.adjustments?.navigation, palette.color)
  // Keep explicit surface colors intact. Automatic light kanbans carry the hue
  // so cards can stay bright without washing the whole stack out to white.
  const kanban = o.kanban ?? (dark ? layer(workspace, .015 + a.contrast * .0005) : mix(workspace, palette.color, .035 + a.contrast * .0005))
  const kanbanSurface = mix(workspace, kanban, a.kanbanOpacity / 100)
  const cardBase = kanbanSurface
  const card = o.card ?? (dark ? layer(cardBase, .08)
    : adjustSurface(cardBase, { lightness: 52, saturation: 0, contrast: 0 }))
  const cardOpacity = a.cardOpacity ?? { list: 0, soft: dark || o.card ? 48 : 58, solid: 100 }[a.cardStyle]
  const colors: Record<ThemeRegion, string> = {
    navigation, sidebar: o.sidebar ?? layer(nav, .05), topbar: o.topbar ?? nav,
    bottom: o.bottom ?? nav, workspace, kanban, card,
    document: o.document ?? (dark ? workspace : mix(workspace, '#ffffff', .84)),
    field: o.field ?? layer(workspace, .04), floating: o.floating ?? (dark ? layer(workspace, .07) : mix(workspace, '#ffffff', .9))
  }
  // Resolve legacy opacity into a starting color before applying independent adjustments.
  const sources = { ...colors, kanban: kanbanSurface, card: mix(cardBase, card, cardOpacity / 100) }
  const vars: Record<string, string> = {}
  const baseContrast = {} as Record<ThemeRegion, number>
  for (const key of themeRegions) {
    const delta = a.adjustments?.[key]
    const bg = adjustSurface(sources[key], delta, palette.color)
    const inheritsNav = !o[key] && (key === 'sidebar' || key === 'topbar' || key === 'bottom')
    baseContrast[key] = shift(a.contrast, inheritsNav ? a.adjustments?.navigation?.contrast ?? 0 : 0)
    const contrast = shift(baseContrast[key], delta?.contrast ?? 0)
    const ink = luminance(bg) > .179 ? '#11191f' : '#ffffff'
    vars['--area-' + key] = bg
    vars['--ink-' + key] = readable(bg, mix(bg, ink, .74 + contrast * .0025))
    vars['--muted-' + key] = readable(bg, mix(bg, ink, .48 + contrast * .0015))
    vars['--accent-' + key] = readable(bg, palette.color === '#b3b3b3' ? accent : palette.color)
  }
  const radius = (factor: number) => Math.round(a.radius * factor) + 'px'
  Object.assign(vars, {
    '--background': vars['--area-workspace'], '--surface': vars['--area-floating'], '--board-surface': vars['--area-kanban'],
    '--card-surface': vars['--area-card'], '--field-fill': vars['--area-field'],
    '--text': vars['--ink-workspace'], '--muted': vars['--muted-workspace'],
    '--text-muted': vars['--muted-workspace'], '--text-primary': vars['--ink-workspace'],
    '--text-secondary': vars['--muted-workspace'],
    '--border': 'color-mix(in srgb, ' + vars['--ink-workspace'] + ' ' + (a.divider / 3) + '%, transparent)',
    '--dialog-shade': 'rgb(10 15 20 / ' + a.shade / 100 + ')',
    '--field-edge': 'color-mix(in srgb, ' + vars['--ink-field'] + ' ' + a.fieldBorder + '%, transparent)',
    '--done-text': mix(vars['--ink-card'], vars['--area-card'], a.doneFade / 100),
    '--strike': a.strike ? 'line-through' : 'none',
    '--time-fill': a.dateStyle === 'badge' ? 'color-mix(in srgb, currentColor 11%, transparent)' : 'transparent',
    '--border-subtle': 'var(--border)', '--task-radius': radius(1),
    '--radius-control': radius(1.3), '--radius-menu': radius(2), '--radius-dialog': radius(2),
    '--radius-lg': radius(2), '--control-radius-compact': radius(1),
    '--shadow-menu': '0 6px 24px rgb(0 0 0 / ' + a.shadow / 200 + ')',
    '--shadow-dialog': '0 14px 42px rgb(0 0 0 / ' + a.shadow / 155 + ')',
    '--card-over': dark ? mix(vars['--area-card'], vars['--ink-card'], .055) : mix(vars['--area-card'], palette.color, .035),
    '--quick-window-bg': vars['--area-workspace'], '--quick-panel-bg': vars['--area-kanban'], '--quick-field-bg': vars['--area-field']
  })
  return { colors, sources, vars, dark, cardOpacity, baseContrast }
}
