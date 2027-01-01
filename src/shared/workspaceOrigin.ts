// The sync ID remains opaque. Short codes are presentation only.
export function workspaceCode(id: string, ids: readonly string[]): string {
  const compact = (value: string) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
    ? value.replaceAll('-', '') : value
  const value = compact(id)
  const others = ids.filter(other => other !== id).map(compact)
  if (others.includes(value)) return id
  let length = 6
  while (length < value.length && others.some(other => other.startsWith(value.slice(0, length)))) length++
  return value.slice(0, length)
}

export function sourceDevice(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.trim().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 64) || undefined
}

export function onlyCloudDefault<T extends {workspaceId: string; defaultWorkspace?: boolean}>(rows: T[], localId: string) {
  const defaults = rows.filter(row => row.defaultWorkspace === true)
  return defaults.length === 1 && defaults[0].workspaceId !== localId ? defaults[0] : undefined
}

export function workspaceLabel(id: string, name: string, device: string | undefined, rows: readonly { id: string; name: string }[]): string {
  const key = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  const current = key(name)
  const ids = rows.filter(row => key(row.name) === current).map(row => row.id)
  if (!ids.some(other => other !== id)) return name
  const code = workspaceCode(id, ids)
  const source = sourceDevice(device)
  return name + ' — ' + (source ? source + ' · ' : '') + code
}

// For generated path components only. Keep the display name and existing paths intact.
export function portableWorkspaceComponent(name: string): string {
  const value = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || 'Workspace'
  const stem = value.split('.', 1)[0].trimEnd()
  return /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])$/i.test(stem) ? '_' + value : value
}

export function backupFilename(name: string, id: string, now = new Date()): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid backup identity')
  const two = (n: number) => String(n).padStart(2, '0')
  const stamp = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate()), two(now.getHours()), two(now.getMinutes())].join('')
  const limit = 240 - id.length - stamp.length - 6
  function label(raw: string, fallback: string): string {
    let value = ''
    for (const char of raw.normalize().trim().replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '-').replace(/^\.+/, '')) {
      if (new TextEncoder().encode(value + char).length > limit) break
      value += char
    }
    return value.trim() || fallback
  }
  return portableWorkspaceComponent([label(name, 'Workspace'), id, stamp].join('_') + '.zip')
}
