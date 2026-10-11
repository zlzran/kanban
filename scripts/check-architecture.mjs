import fs from 'node:fs'
import path from 'node:path'

const platformForbidden = [
  { pattern: /from\s+['"]electron['"]|require\(['"]electron['"]\)/, label: 'Electron import' },
  { pattern: /\bwindow\.api\b/, label: 'window.api access' },
  { pattern: /(?:^|\/)main(?:\/|$)/, label: 'main-process dependency' },
  { pattern: /(?:^|\/)renderer(?:\/|$)/, label: 'renderer dependency' }
]
const applicationForbidden = [
  ...platformForbidden,
  { pattern: /\b(?:document|localStorage|sessionStorage)\s*(?:\.|\[)/, label: 'DOM/browser storage access' },
  { pattern: /from\s+['"]react(?:\/[^'"]*)?['"]/, label: 'React import' }
]

function sourceFiles(directory) {
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(target)
    return /\.(ts|tsx)$/.test(entry.name) ? [target] : []
  })
}

const checks = [
  { root: 'src/application', rules: applicationForbidden },
  // These folders contain a few older UI helpers. Keep them free from new
  // Electron coupling while they are migrated gradually.
  { root: 'src/shared', rules: platformForbidden },
  { root: 'src/renderer/src/domain', rules: platformForbidden }
]
const failures = []
for (const { root, rules } of checks) for (const filename of sourceFiles(root)) {
  if (filename.includes(`${path.sep}generated${path.sep}`)) continue
  const source = fs.readFileSync(filename, 'utf8')
  for (const rule of rules) {
    if (rule.pattern.test(source)) failures.push(`${filename}: ${rule.label} is not allowed in platform-neutral code`)
  }
}

// Database-backed pages own bounded query rows. Falling back to the task-view
// residency index makes rendering and behavior depend on whether the user has
// happened to visit/materialize the card elsewhere.
const databaseSurfaceFiles = [
  'src/renderer/src/features/important/ImportantView.tsx',
  'src/renderer/src/features/tags/TagsView.tsx',
  'src/renderer/src/features/overdue/ScheduleView.tsx'
]
const residencyFallbackPatterns = [
  /cardsById\.get\([^)]*\.id\)\s*\|\|/,
  /\.map\(\s*\([^)]*card[^)]*\)\s*=>\s*cardsById\.get/,
  /onMaterializeCard|materializeTarget/
]
for (const filename of databaseSurfaceFiles) {
  const source = fs.readFileSync(filename, 'utf8')
  for (const pattern of residencyFallbackPatterns) {
    if (pattern.test(source)) failures.push(`${filename}: SQLite-backed surface must not overlay rows from the task-view residency index`)
  }
}

if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('Architecture boundary checks passed.')
