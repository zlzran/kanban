import { themeGroups } from '../../src/renderer/src/domain/themePresets'
import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeThemePalette, normalizeThemeSettings } from '../../src/shared/normalizers/theme'
import { resolveAppearance, upgradePalette, ratio } from '../../src/renderer/src/domain/appearance'
import { themeRegions } from '../../src/shared/types/theme'

test('legacy palettes retain their original fields until edited', () => {
  const old = { color: '#224466', boardBrightness: 66, projectBrightness: 82, cardBrightness: 92, cornerRadius: 2 }
  assert.deepEqual(normalizeThemePalette(old), old)
  assert.equal(upgradePalette(old).appearance?.overrides.kanban, '#b4bfcb')
})

test('appearance overrides are validated, saved and resolved per area', () => {
  const input = { id: 'one', title: 'A', appearance: { mode: 'system', radius: 50, cardOpacity: 0, overrides: {
    sidebar: '#0f1222', panel: '#fffdf1', navigation: '#453772', floating: 'url(bad)', invalid: '#000000'
  } } }
  const settings = normalizeThemeSettings({ activeThemeId: 'one', themes: [input] })
  const palette = settings.themes[0]
  assert.deepEqual(palette.appearance?.overrides, { sidebar: '#0f1222', kanban: '#fffdf1', navigation: '#453772' })
  assert.equal(palette.appearance?.radius, 12)
  assert.deepEqual(normalizeThemeSettings(JSON.parse(JSON.stringify(settings))), settings)
  for (const dark of [false, true]) {
    const { colors, vars, dark: resolved } = resolveAppearance(palette, dark)
    assert.equal(resolved, dark)
    assert.equal(colors.topbar, colors.navigation)
    assert.equal(colors.kanban, '#fffdf1')
    assert.equal(vars['--area-card'], colors.kanban)
    for (const key of themeRegions) {
      for (const role of ['ink', 'muted', 'accent']) assert.ok(ratio(vars['--area-' + key], vars['--' + role + '-' + key]) >= 4.5)
    }
  }
})

test('light cards retain the accent hue and stay distinct from the kanban', () => {
  const preview = (color: string, appearance = {}) =>
    resolveAppearance(normalizeThemePalette({ color, appearance: { mode: 'light', ...appearance } }), false)
  for (const color of ['#00769b', '#ac4938', '#7552b3', '#168f83']) {
    const { vars, colors } = preview(color)
    const card = vars['--area-card']
    const brighter = preview(color, { cardOpacity: 78 }).vars['--area-card']
    assert.ok(ratio(card, colors.kanban) < ratio(brighter, colors.kanban))
    assert.ok(ratio(colors.workspace, colors.kanban) < 1.11)
    const lift = (ratio(card, colors.kanban) - 1) / (ratio('#ffffff', colors.kanban) - 1)
    assert.ok(lift > .23 && lift < .36)
    assert.ok(ratio(card, '#ffffff') < ratio(colors.kanban, '#ffffff'))
    const channels = card.slice(1).match(/../g)!.map(x => parseInt(x, 16))
    assert.ok(Math.max(...channels) - Math.min(...channels) >= 3)
    for (const role of ['ink', 'muted', 'accent']) assert.ok(ratio(card, vars['--' + role + '-card']) >= 4.5)
  }
  const warm = preview('#00769b', { overrides: { kanban: '#e6c8aa' } })
  assert.equal(warm.vars['--area-card'], '#eed9c4')
  const custom = preview('#00769b', { overrides: { card: '#fff1cd' }, cardOpacity: 100 })
  assert.equal(custom.vars['--area-card'], '#fff1cd')
  const list = preview('#00769b', { cardStyle: 'list' })
  assert.equal(list.vars['--area-card'], list.colors.kanban)
})

test('kanban opacity blends only the surface and preserves the chosen color', () => {
  for (const [kanbanOpacity, expected] of [[undefined, '#000000'], [-5, '#ffffff'], [50, '#808080'], [110, '#000000']] as const) {
    const palette = normalizeThemePalette({ appearance: {
      kanbanOpacity, cardOpacity: 0, overrides: { workspace: '#ffffff', kanban: '#000000' }
    } })
    const { colors, vars } = resolveAppearance(palette, false)
    assert.equal(colors.kanban, '#000000')
    assert.equal(vars['--area-kanban'], expected)
    assert.equal(vars['--board-surface'], expected)
    assert.equal(vars['--area-card'], expected)
    assert.ok(ratio(expected, vars['--ink-kanban']) >= 4.5)
  }
})

test('regional adjustments start at the legacy surface and do not recolor siblings', () => {
  const appearance = { cardOpacity: 50, overrides: { card: '#ff0000', kanban: '#ffffff' } }
  const before = resolveAppearance(normalizeThemePalette({ appearance }), false)
  const adjusted = normalizeThemePalette({ appearance: { ...appearance, adjustments: {
    card: { saturation: -140, contrast: 80 }, sidebar: { lightness: 100 }, invalid: { contrast: 2 }
  } } })
  const after = resolveAppearance(adjusted, false)
  assert.equal(after.sources.card, before.vars['--area-card'])
  assert.equal(after.vars['--area-card'], '#c0c0c0')
  assert.equal(after.vars['--area-sidebar'], '#ffffff')
  assert.equal(after.vars['--area-kanban'], before.vars['--area-kanban'])
  assert.equal(adjusted.appearance?.adjustments.card?.saturation, -100)
  assert.deepEqual(Object.keys(adjusted.appearance!.adjustments).sort(), ['card', 'sidebar'])
  assert.deepEqual(normalizeThemePalette(JSON.parse(JSON.stringify(adjusted))), adjusted)
})


test('all thirty palettes have unique names and readable surfaces', () => {
  const themes = themeGroups.flatMap(group => group.items)
  assert.equal(themes.length, 30)
  for (const key of ['zh', 'en'] as const) assert.equal(new Set(themes.map(theme => theme[key])).size, 30)
  for (const { palette, zh } of themes) {
    assert.deepEqual(palette.appearance.overrides, {})
    const { vars } = resolveAppearance(normalizeThemePalette(palette), false)
    for (const key of themeRegions) {
      for (const role of ['ink', 'muted', 'accent']) assert.ok(ratio(vars['--area-' + key], vars['--' + role + '-' + key]) >= 4.5, zh)
    }
  }
})

test('hue is independent per region and survives zero saturation and serialization', () => {
  for (const [hue, expected] of [[0, '#ff0000'], [120, '#00ff00'], [240, '#0000ff']] as const) {
    const appearance = { overrides: { kanban: '#ffff00' }, adjustments: { kanban: { hue } } }
    const palette = normalizeThemePalette({ appearance })
    const restored = normalizeThemePalette(JSON.parse(JSON.stringify(palette)))
    const { vars } = resolveAppearance(restored, false)
    assert.equal(vars['--area-kanban'], expected)
    const gray = normalizeThemePalette({ appearance: { ...appearance, adjustments: { kanban: { hue, saturation: -100 } } } })
    assert.equal(gray.appearance?.adjustments.kanban?.hue, hue)
    const faded = resolveAppearance(gray, false).vars
    assert.equal(faded['--area-kanban'], '#808080')
    assert.equal(faded['--area-card'], vars['--area-card'])
  }
})
