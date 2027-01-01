import { app } from 'electron'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// This switch belongs to the installation, independent of workspace sync.
function marker(): string { return join(app.getPath('userData'), 'notifications-muted') }
export function remindersMuted(): boolean { return existsSync(marker()) }
export function persistReminderMute(value: boolean): void {
  if (value) writeFileSync(marker(), '', { mode: 0o600 })
  else rmSync(marker(), { force: true })
}
