import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.cwd()
const projectComponents = readFileSync(join(root, 'src/renderer/src/features/projects/ProjectComponents.tsx'), 'utf8')
const layoutStyles = readFileSync(join(root, 'src/renderer/src/styles/layout.css'), 'utf8')

test('project tabs stay on one line and expose an overflow project picker', () => {
  assert.match(layoutStyles, /\.project-tabs \{[^}]*flex-wrap: nowrap;/)
  assert.match(layoutStyles, /\.project-overflow-button/)
  assert.match(layoutStyles, /\.project-overflow-popover/)
  assert.match(projectComponents, /ref=\{overflowButtonRef\}[\s\S]*?aria-expanded=\{overflowOpen\} aria-haspopup="menu"[\s\S]*?<MoreIcon \/>\s*<\/button>/)
  assert.match(projectComponents, /className="project-overflow-search"/)
})

test('the active or editing project is promoted into the visible project tabs', () => {
  assert.match(projectComponents, /const priorityId = editingProjectId \?\? activeProjectId/)
  assert.match(projectComponents, /!nextIds\.includes\(priorityId\)/)
  assert.match(projectComponents, /ResizeObserver\(calculateVisibleProjects\)/)
})
