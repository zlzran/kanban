const BRAND_COLOR = '#25ae9f'

interface Rgb { r: number; g: number; b: number }
interface Oklch { l: number; c: number; h: number }

function parseHex(value: string): Rgb | null {
  const match = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!match) return null
  const hex = match[1].length === 3 ? [...match[1]].map((part) => part + part).join('') : match[1]
  return {
    r: Number.parseInt(hex.slice(0, 2), 16) / 255,
    g: Number.parseInt(hex.slice(2, 4), 16) / 255,
    b: Number.parseInt(hex.slice(4, 6), 16) / 255
  }
}

function linear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function gamma(value: number): number {
  const clamped = Math.max(0, Math.min(1, value))
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055
}

function rgbToOklch(rgb: Rgb): Oklch {
  const r = linear(rgb.r); const g = linear(rgb.g); const b = linear(rgb.b)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const yellowBlue = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { l: lightness, c: Math.hypot(a, yellowBlue), h: Math.atan2(yellowBlue, a) }
}

function oklchToRgb(color: Oklch): Rgb {
  const a = color.c * Math.cos(color.h)
  const b = color.c * Math.sin(color.h)
  const l = (color.l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (color.l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (color.l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return {
    r: gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  }
}

function toHex(rgb: Rgb): string {
  const part = (value: number): string => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')
  return `#${part(rgb.r)}${part(rgb.g)}${part(rgb.b)}`
}

function contrastWithWhite(rgb: Rgb): number {
  const luminance = 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b)
  return 1.05 / (luminance + 0.05)
}

export interface ControlPalette {
  accent: string
  hover: string
  soft: string
  softHover: string
  quiet: string
  border: string
}

export function createControlPalette(themeColor: string): ControlPalette {
  const brand = rgbToOklch(parseHex(BRAND_COLOR) as Rgb)
  const parsed = parseHex(themeColor)
  const source = parsed ? rgbToOklch(parsed) : brand
  // Near-neutral colors have no dependable hue, so keep controls recognizable
  // by falling back to the app brand. Otherwise retain the user's hue while
  // normalizing lightness and chroma for an accessible interactive accent.
  const base = source.c < 0.025 ? brand : source
  const normalized: Oklch = {
    l: Math.max(0.44, Math.min(0.58, base.l)),
    c: Math.max(0.105, Math.min(0.19, base.c)),
    h: base.h
  }
  let accentRgb = oklchToRgb(normalized)
  while (contrastWithWhite(accentRgb) < 4.5 && normalized.l > 0.38) {
    normalized.l -= 0.015
    accentRgb = oklchToRgb(normalized)
  }
  const accent = toHex(accentRgb)
  const hover = toHex(oklchToRgb({ ...normalized, l: Math.max(0.32, normalized.l - 0.065) }))
  return {
    accent,
    hover,
    soft: `color-mix(in srgb, ${accent} 11%, white)`,
    softHover: `color-mix(in srgb, ${accent} 18%, white)`,
    quiet: `color-mix(in srgb, ${accent} 72%, #52615e)`,
    border: `color-mix(in srgb, ${accent} 30%, var(--border))`
  }
}
