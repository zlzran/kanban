import { writeFile } from 'node:fs/promises'
import { arch, release } from 'node:os'
import { app, dialog } from 'electron'
import { currentDatabase } from '../storage/connection'
import type { SyncStatusSummary } from '../../shared/types'
import { mainLocalize } from './localize'

type DiagnosticCode = 'sync_cycle_failed' | 'diagnostic_export_failed'
const recentErrors: Array<{ time: string; code: DiagnosticCode }> = []
let exporting = false

export function recordDiagnosticError(code: DiagnosticCode): void {
  recentErrors.push({ time: new Date().toISOString(), code })
  if (recentErrors.length > 12) recentErrors.shift()
}

type LoadStatus = () => Promise<SyncStatusSummary>

async function workspaceSnapshot(loadSyncStatus: LoadStatus): Promise<object> {
  try {
    const db = currentDatabase()
    const schemaVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    const provider = db.prepare("SELECT value FROM metadata WHERE key='sync_provider'").get()?.value
    if (provider !== 's3') return { schemaVersion, s3: { configured: false } }
    const status = await loadSyncStatus()
    if (currentDatabase() !== db) return { workspaceStatus: 'unavailable' }
    const checked = typeof status.lastCheckedAt === 'string' ? Date.parse(status.lastCheckedAt) : NaN
    return { schemaVersion, s3: {
      configured: true,
      pendingUploadCount: status.pendingUploadCount,
      downloadedPendingCount: status.downloadedPendingCount,
      unresolvedConflictCount: status.unresolvedConflictCount,
      retryingCount: status.retryingCount,
      lastCheckedAt: Number.isFinite(checked) ? new Date(checked).toISOString() : null,
      lastErrorCode: status.lastError ? 'sync_cycle_failed' : null
    } }
  } catch {
    return { workspaceStatus: 'unavailable' }
  }
}

export async function previewDiagnosticReport(loadSyncStatus: LoadStatus): Promise<void> {
  if (exporting) return
  exporting = true
  try {
    const report = JSON.stringify({
      reportVersion: 1,
      generatedAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      systemVersion: process.getSystemVersion(),
      architecture: arch(),
      kernelRelease: release(),
      ...await workspaceSnapshot(loadSyncStatus),
      recentErrors
    }, null, 2) + '\n'
    const preview = await dialog.showMessageBox({
      type: 'info',
      title: mainLocalize('诊断报告预览', 'Diagnostic Report Preview'),
      message: mainLocalize('请预览即将导出的报告', 'Review the report before exporting'),
      detail: report,
      buttons: [mainLocalize('取消', 'Cancel'), mainLocalize('导出…', 'Export…')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (preview.response !== 1) return
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: 'Yishan-Kanban-diagnostics.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (!canceled && filePath) await writeFile(filePath, report, { encoding: 'utf8', mode: 0o600 })
  } catch {
    recordDiagnosticError('diagnostic_export_failed')
    dialog.showErrorBox(mainLocalize('无法导出诊断报告', 'Could not export diagnostic report'),
      mainLocalize('请检查保存位置后重试。', 'Check the save location and try again.'))
  } finally {
    exporting = false
  }
}
