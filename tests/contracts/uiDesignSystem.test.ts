import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.cwd()
const readStyle = (name: string) => readFileSync(join(root, 'src/renderer/src/styles', name), 'utf8')
const readRenderer = (path: string) => readFileSync(join(root, 'src/renderer/src', path), 'utf8')

test('UI foundations load before features and the final alignment layer loads after themes', () => {
  const imports = readStyle('index.css')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('@import'))

  const tokens = imports.indexOf("@import './tokens.css';")
  const base = imports.indexOf("@import './base.css';")
  const theme = imports.indexOf("@import './theme.css';")
  const refresh = imports.indexOf("@import './ui-refresh.css';")

  assert.ok(tokens >= 0 && tokens < base)
  assert.ok(theme >= 0 && theme < refresh)
})

test('shared UI tokens include semantic surfaces, states, focus, motion, and geometry', () => {
  const tokens = readStyle('tokens.css')
  for (const token of [
    '--surface-panel',
    '--text-primary',
    '--border-control',
    '--warning-soft',
    '--danger-soft',
    '--focus-ring',
    '--motion-fast',
    '--radius-control',
    '--control-height-md',
    '--font-level-1',
    '--font-level-2',
    '--font-level-3'
  ]) {
    assert.match(tokens, new RegExp(`${token}\\s*:`))
  }
})

test('each display preset preserves five typography roles', () => {
  const tokens = readStyle('tokens.css')
  const settings = readStyle('settings.css')
  for (const [preset, expected] of Object.entries({
    small: [12, 12, 11.5, 10.5, 10],
    medium: [13, 13, 12.5, 11.5, 10.5],
    large: [14, 14, 14, 13, 11.5],
    'extra-large': [16, 15.5, 16, 14.5, 12.5]
  })) {
    const selector = preset === 'medium' ? ':root {' : `[data-font-size="${preset}"]`
    const block = tokens.split(selector)[1].split('}')[0]
    const levels = [...block.matchAll(/--font-level-\d:\s*([\d.]+)px/g)].map(match => Number(match[1]))
    assert.deepEqual(levels, expected)
  }
  assert.match(settings, /\.settings-view \.settings-tabs button \{ font-size: var\(--font-level-1\); \}/)
  assert.match(settings, /\.settings-view \.settings-section-label \{ font-size: var\(--font-level-2\); \}/)
})

test('shared controls derive their palette from the active theme instead of a fixed brand colour', () => {
  const theme = readStyle('theme.css')
  assert.match(theme, /--control-primary:\s*var\(--primary\)/)
  assert.match(theme, /--control-primary-hover:\s*var\(--primary-hover,\s*var\(--primary\)\)/)
  assert.doesNotMatch(theme, /--control-primary:\s*#168f83/)
})

test('single-value selects use the shared inset chevron', () => {
  const controls = readStyle('controls.css')
  assert.match(readStyle('index.css'), /@import '.\/controls.css';/)
  assert.match(controls, /select:not\(\[multiple\]\)\s*\{[\s\S]*?appearance:\s*none;/)
  assert.match(controls, /padding-right:\s*var\(--select-reserve, 30px\)/)
  assert.match(controls, /background-position:\s*right var\(--select-inset, 10px\) center/)
  assert.match(controls, /background-size:\s*var\(--select-arrow-size, 12px\) auto/)
})

test('appearance rules are loaded after shared controls and scoped to opted-in themes', () => {
  const styles = readStyle('index.css')
  assert.ok(styles.indexOf("import './appearance.css'") > styles.indexOf("import './controls.css'"))
  assert.match(readStyle('appearance.css'), /:root\[data-appearance\]/)
  assert.match(readRenderer('features/themes/ThemeEditorModal.tsx'), /themeRegions.map/)
})

test('calendar and schedule contracts retain compact and flat specializations', () => {
  const refresh = readStyle('ui-refresh.css')
  assert.match(refresh, /\.schedule-agenda-card \.card-item,[\s\S]*?border-radius:\s*0\s*!important/)
  assert.match(refresh, /\.calendar-view:is\(\.view-month, \.view-week\) \.calendar-event[\s\S]*?border-radius:\s*var\(--radius-xs\)/)
})

test('kanbans stay rounded and add-card controls match task-card geometry', () => {
  const refresh = readStyle('ui-refresh.css')
  assert.match(refresh, /\.board-column \{[\s\S]*?border-radius:\s*var\(--radius-lg\)\s*!important/)
  assert.match(refresh, /\.add-card \{[\s\S]*?border-radius:\s*var\(--task-radius\)\s*!important/)
  assert.match(refresh, /\.card-item:not\(\.embedded-child\) \{[\s\S]*?border-radius:\s*var\(--task-radius\)\s*!important/)
})

test('the visual system respects reduced-motion preferences', () => {
  assert.match(readStyle('ui-refresh.css'), /@media \(prefers-reduced-motion: reduce\)/)
})

test('top tabs, kanban headings, and task titles use the shared three-level hierarchy', () => {
  const refresh = readStyle('ui-refresh.css')
  assert.match(refresh, /\.topbar h1,[\s\S]*?\.project-tab,[\s\S]*?\.settings-tabs button[\s\S]*?font-size:\s*var\(--font-level-1\)/)
  assert.match(refresh, /\.board-title,[\s\S]*?\.notes-board-heading strong[\s\S]*?font-size:\s*var\(--font-level-2\)/)
  assert.match(refresh, /\.card-inline-display\.title,[\s\S]*?\.habit-name strong[\s\S]*?font-size:\s*var\(--font-level-3\)/)
})
