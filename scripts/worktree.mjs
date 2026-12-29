import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'

const [action, name] = process.argv.slice(2)
const root = process.cwd()
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const run = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, stdio: 'inherit' })
const requireClean = cwd => {
  if (git(cwd, 'status', '--porcelain', '--untracked-files=all')) throw Error('还有未提交修改，请先检查 ' + cwd)
}
function verify(cwd) {
  for (const task of ['check:architecture', 'check:i18n', 'typecheck', 'test:contracts', 'check:kernel-contracts']) {
    run(cwd, 'npm', 'run', task)
  }
  run(cwd, 'npm', 'run', 'build:kernel')
  run(cwd, './node_modules/.bin/electron-vite', 'build')
  run(cwd, 'git', 'diff', '--check')
}
function prepare(cwd) {
  // Independent copy, including Electron.app which the dev launcher edits.
  if (process.platform === 'darwin' && existsSync('node_modules/.bin/electron-vite')
    && !git(root, 'diff', 'HEAD', git(cwd, 'rev-parse', 'HEAD'), '--', 'package.json', 'package-lock.json')) {
    run(root, 'cp', '-Rc', 'node_modules', join(cwd, 'node_modules'))
  } else run(cwd, 'npm', 'ci')
}
function manage() {
  if (action === 'list') return run(root, 'git', 'worktree', 'list')
  if (action === 'check') return verify(root)
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(name ?? '')) throw Error('请指定英文小写任务名，例如 undo')
  if (git(root, 'branch', '--show-current') !== 'main' || realpathSync('.git') !== realpathSync(git(root, 'rev-parse', '--git-common-dir'))) {
    throw Error('请在主工作区 main 执行')
  }
  if (action !== 'create' || process.argv[4] !== '--from-head') requireClean(root)
  const base = git(root, 'rev-parse', 'HEAD')
  const parent = resolve(root, '../Cardex-worktrees')
  const path = join(parent, name)
  const branch = 'codex/' + name
  if (action === 'create') {
    run(root, 'git', 'worktree', 'add', '-b', branch, path, base)
    console.log(path)
    return prepare(path)
  }
  if (realpathSync(path) !== path || git(path, 'branch', '--show-current') !== branch ||
    realpathSync(git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir')) !== realpathSync('.git')) throw Error('工作区与分支不匹配')
  requireClean(path)
  const tip = git(path, 'rev-parse', 'HEAD')
  if (action === 'clean') {
    run(root, 'git', 'merge-base', '--is-ancestor', tip, base)
    if (git(path, 'ls-files', '--others', '--ignored', '--exclude-standard', '--', '.', ':(exclude)node_modules', ':(exclude)out', ':(exclude).cache', ':(exclude)*.tsbuildinfo')) {
      throw Error('存在额外忽略文件，请先检查')
    }
    return run(root, 'git', 'worktree', 'remove', path)
  }
  if (action !== 'merge') throw Error('未知操作')
  const integration = join(parent, 'integration-' + randomUUID())
  console.log('集成验证目录，失败时保留', integration)
  run(root, 'git', 'worktree', 'add', '--detach', integration, base)
  run(integration, 'git', 'merge', '--no-ff', '--no-edit', tip)
  run(integration, 'git', 'diff', '--check', base, 'HEAD')
  prepare(integration)
  verify(integration)
  for (const dir of [root, path, integration]) requireClean(dir)
  if (git(root, 'branch', '--show-current') !== 'main' || git(root, 'rev-parse', 'HEAD') !== base ||
    git(path, 'rev-parse', 'HEAD') !== tip) throw Error('验证期间分支发生变化，请重新集成')
  run(root, 'git', 'merge', '--ff-only', git(integration, 'rev-parse', 'HEAD'))
  run(root, 'git', 'worktree', 'remove', integration)
}
manage()
