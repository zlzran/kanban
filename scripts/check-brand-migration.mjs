import { readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'

const root = process.cwd()
const roots = ['.trae/specs', 'build', 'contracts', 'kernel', 'native', 'scripts', 'src', 'tests']
const rootFiles = ['README.md', 'TESTING.md', 'package.json']
const ignoredDirectories = new Set(['.git', 'node_modules', 'out', 'release', '.contract-test-dist'])
const textExtensions = new Set(['.c', '.cc', '.css', '.go', '.h', '.html', '.json', '.md', '.mjs', '.pbxproj', '.plist', '.sh', '.swift', '.toml', '.ts', '.tsx', '.xcconfig', '.xcscheme'])
const legacyPattern = /\bVistask\b|(?<![a-z])cardex(?![a-z])/gi
const compatibilityFiles = new Set([
  'scripts/recover-missing-note-documents.mjs',
  'src/main/storage/databaseManager.ts',
  'src/main/storage/schema.ts',
  'tests/contracts/brandInboxMigration.test.ts'
])

function filesBelow(directory) {
  const absolute = join(root, directory)
  try {
    return readdirSync(absolute).flatMap((name) => {
      const child = join(directory, name)
      if (ignoredDirectories.has(name)) return []
      const childAbsolute = join(root, child)
      return statSync(childAbsolute).isDirectory() ? filesBelow(child) : [child]
    })
  } catch { return [] }
}

const violations = []
const files = [...rootFiles, ...roots.flatMap(filesBelow)]
for (const file of files) {
  if (!textExtensions.has(extname(file)) || file === 'scripts/check-brand-migration.mjs') continue
  const content = readFileSync(join(root, file), 'utf8')
  for (const match of content.matchAll(legacyPattern)) {
    if (compatibilityFiles.has(file)) continue
    // Preserve existing local checkout and development profile paths.
    if (file === 'scripts/worktree.mjs' && content.startsWith("'../Cardex-worktrees'", match.index - 4)) continue
    if (file === 'src/main/index.ts' && content.startsWith("'Cardex-Worktrees'", match.index - 1)) continue
    if (file === 'scripts/test-worktree-isolation.mjs' && content.startsWith("'/Cardex-Worktrees/'", match.index - 2)) continue
    const line = content.slice(0, match.index).split('\n').length
    violations.push(`${relative(root, join(root, file))}:${line}: ${match[0]}`)
  }
}

if (violations.length) {
  console.error('Legacy product branding escaped the compatibility boundary:')
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}

console.log('Brand migration boundary checks passed.')
