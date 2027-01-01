import { app, BrowserWindow, Menu } from 'electron'
import { previewDiagnosticReport } from '../system/diagnostics'
import type { SyncStatusSummary } from '../../shared/types'
import { mainLocalize } from '../system/localize'
import { onAppLanguageChange } from '../system/appState'

const guide = [
  ['快速上手', 'Quick start',
    '新建项目来组织任务，在项目中添加看板，再点「添加卡片」。暂时不想分类的任务可以先记在「收件箱」。遇到「等待中」的卡片，点击状态按钮查看原因，例如开始时间还没到或前置任务尚未完成。',
    'Create a project, add a kanban, then select Add card. Use Inbox to capture tasks you want to organize later. If a card is Waiting, click its status button to see what is blocking it, such as a future start time or an unfinished dependency.'],
  ['备份工作空间', 'Back up a workspace',
    '打开「设置 → 数据」，选中要备份的工作空间，点击「导出备份」。将备份存到另一个安全位置。需要打开备份时，使用同一页的「从本地导入」，并先保留原工作空间和备份。',
    'Open Settings → Data, select the workspace, and choose Export backup. Save the backup in a separate, safe location. To open it later, use Import from local storage on the same page and keep the original workspace and backup.'],
  ['S3 同步失败', 'Troubleshoot S3 sync',
    '先检查网络，再核对 S3 端点、区域、存储桶、路径前缀和访问权限，并确认当前工作空间已勾选「和云端同步」。如果提示需要新版应用，请更新后重试。排查期间保留本地工作空间，先导出备份，再考虑重新配置连接。',
    'Check your network, then verify the S3 endpoint, region, bucket, prefix, and access permissions. Make sure Sync with cloud is enabled for the current workspace. If the app says an update is required, update before retrying. Keep the local workspace and export a backup before reconfiguring the connection.'],
  ['反馈问题', 'Report a problem',
    '通过你获取应用的页面联系开发者，并附上应用版本、macOS 版本、复现步骤、预期结果及实际结果。如果有报错，可附上脱敏后的截图。请勿发送 S3 密钥、访问令牌或完整工作空间数据库。',
    'Contact the developer through the page where you got the app. Include the app version, macOS version, steps to reproduce, and what you expected and observed. A screenshot with sensitive details removed can help. Leave out S3 credentials, access tokens, and the full workspace database.']
] as const

let helpWindow: BrowserWindow | null = null

function showHelp(): void {
  if (helpWindow && !helpWindow.isDestroyed()) {
    helpWindow.show()
    helpWindow.focus()
    return
  }
  const window = new BrowserWindow({ width: 720, height: 660, minWidth: 360, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  helpWindow = window
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.once('closed', () => { helpWindow = null })
  renderHelp(window, true)
}

function renderHelp(window: BrowserWindow, show: boolean): void {
  const title = mainLocalize('使用帮助', 'User Guide')
  const language = mainLocalize('zh-CN', 'en')
  const body = guide.map(([zh, en, textZh, textEn]) =>
    `<section><h2>${mainLocalize(zh, en)}</h2><p>${mainLocalize(textZh, textEn)}</p></section>`).join('')
  const html = `<!doctype html><html lang="${language}"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>${title}</title>
    <style>
      :root { color-scheme: light dark; }
      body { font: 15px/1.65 -apple-system, sans-serif; margin: 0; color: CanvasText; background: Canvas; }
      main { max-width: 640px; margin: auto; padding: 32px; }
      h1 { font-size: 27px; margin: 0 0 20px; }
      h2 { font-size: 17px; margin-bottom: 4px; }
      p { margin: 0; }
      section + section { margin-top: 20px; }
    </style>
    <main><h1>${mainLocalize('移山看板', 'Yishan Kanban')} · ${title}</h1>${body}</main></html>`
  window.setTitle(title)
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(() => {
    if (show && !window.isDestroyed()) window.show()
  }).catch((error) => {
    if (error.code === 'ERR_ABORTED') return
    console.error('Could not open the user guide', error)
    if (!window.isDestroyed()) window.close()
  })
}

export function installMacHelpMenu(loadStatus: () => Promise<SyncStatusSummary>): void {
  if (process.platform !== 'darwin') return
  refreshMenu(loadStatus)
  const unsubscribe = onAppLanguageChange(() => {
    refreshMenu(loadStatus)
    if (helpWindow && !helpWindow.isDestroyed()) renderHelp(helpWindow, !helpWindow.isVisible())
  })
  app.once('will-quit', unsubscribe)
}

function refreshMenu(loadStatus: () => Promise<SyncStatusSummary>): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu', label: app.name },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    { role: 'help', label: mainLocalize('帮助', 'Help'), submenu: [
      { label: mainLocalize('使用帮助', 'User Guide'), click: showHelp },
      { label: mainLocalize('导出诊断报告…', 'Export Diagnostic Report…'), click: () => void previewDiagnosticReport(loadStatus) }
    ] }
  ]))
}
