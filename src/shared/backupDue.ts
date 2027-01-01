export function backupDue(lastExport: string | null, created?: string, now = Date.now()): boolean {
  const since = Date.parse(lastExport || created || '')
  return Number.isFinite(since) && now - since > 30 * 86400000
}
