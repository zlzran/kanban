import { localize } from '../contexts/LanguageContext'

export function syncCompatibilityMessage(error: unknown): string | undefined {
  const code = String(error)
  if (code.includes('SYNC_CLIENT_UPDATE_REQUIRED')) {
    return localize('云端空间使用了更新的格式。请更新这台 Mac 上的移山看板后再同步。',
      'Update Yishan Kanban on this Mac to sync the newer cloud format.')
  }
  if (code.includes('SYNC_PEER_UPDATE_REQUIRED')) {
    return localize('云端空间仍使用旧格式，请先在原同步设备上更新移山看板并完成空间升级。',
      'Update the app and upgrade the workspace on the original device first.')
  }
  if (/SYNC_FORMAT_INVALID|SYNC_PROTOCOL_UPGRADE_REQUIRED|SYNC_V2_INVALID/.test(code)) {
    return localize('无法确认云端空间与本机版本兼容，已暂停同步。请检查其他设备的版本和云端空间。',
      'Sync paused. Check the cloud workspace and app versions on your other devices.')
  }
  return undefined
}
