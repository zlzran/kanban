import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const sourceRoot = path.resolve('src')
const failures = []

function sourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(target)
    return /\.(ts|tsx)$/.test(entry.name) ? [target] : []
  })
}

for (const filename of sourceFiles(sourceRoot)) {
  const text = fs.readFileSync(filename, 'utf8')
  const relative = path.relative(process.cwd(), filename)
  for (const risky of ['MutationObserver', 'data-i18n-ignore', 'ENGLISH_TEXT', 'location.reload']) {
    // Card-list geometry is observed only to recompute overflow after rows change.
    let checked = risky === 'MutationObserver' && relative === 'src/renderer/src/features/boards/BoardColumn.tsx'
      ? text.replace('new MutationObserver(observeRows)', '') : text
    // The timing probe only records detachment. Match its entire read-only callback.
    if (risky === 'MutationObserver' && relative === 'src/preload/interactionTiming.ts') {
      checked = checked.replace(`new MutationObserver(() => {
      if (row.isConnected) return
      timings.record('feedback', 'row-detached', start)
      observer.disconnect()
      clearTimeout(timeout)
    })`, '')
    }
    if (checked.includes(risky)) failures.push(`${relative}: contains retired localization mechanism “${risky}”`)
  }
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true,
    filename.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (node) => {
    if (ts.isJsxText(node) && /[一-龥A-Za-z]/.test(node.text)) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
      failures.push(`${relative}:${line + 1}:${character + 1}: fixed JSX text must use localize()`)
    }
    const visibleAttribute = ts.isJsxAttribute(node) && ['title', 'placeholder', 'aria-label', 'alt'].includes(node.name.getText(source))
    if (visibleAttribute && node.initializer && ts.isStringLiteral(node.initializer) && /[一-龥A-Za-z]/.test(node.initializer.text)) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
      failures.push(`${relative}:${line + 1}:${character + 1}: fixed JSX attribute text must use localize()`)
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const expected = node.expression.text === 'localize' || node.expression.text === 'mainLocalize' || node.expression.text === 'localizeGeneratedName'
        ? 2
        : node.expression.text === 'formatLocalized' ? 3 : 0
      if (expected && node.arguments.length !== expected) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
        failures.push(`${relative}:${line + 1}:${character + 1}: ${node.expression.text} requires ${expected} arguments`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('Localization architecture checks passed.')
