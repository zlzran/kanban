// LaunchServices starts the bundle without the project argument supplied by
// electron-vite. Keep Electron's own loader for CLI flags and dev app semantics.
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { app, dialog } from 'electron/main'

const args = process.argv.slice(1)
const explicitLaunch = args.some((arg, index) => {
  if (['-r', '--require'].includes(args[index - 1])) return false
  return !arg.startsWith('-') || arg.startsWith('--app=') ||
    ['--version', '-v', '--abi', '-a', '--interactive', '-i', '-repl'].includes(arg)
})
if (!explicitLaunch) {
  // Contents/Resources → Electron.app → dist → electron → node_modules → checkout
  const root = resolve(process.resourcesPath, '../../../../../..')
  if (!existsSync(join(root, 'out/main/index.js'))) {
    dialog.showErrorBox('移山看板（测试版）', '测试版还没有构建完成，请先从开发环境启动移山看板。')
    app.exit(1)
  }
  process.argv.push(root)
}
await import('../default_app.asar/main.js')
