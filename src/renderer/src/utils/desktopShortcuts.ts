import { DEFAULT_SHORTCUTS } from '../../../shared/constants'
import type { ShortcutSettings } from '../../../shared/types'

export function desktopShortcuts(saved?: Partial<ShortcutSettings>, windows = isWindows()): ShortcutSettings {
  const result = { ...DEFAULT_SHORTCUTS, ...saved }
  if (!windows) return result
  for (const key of Object.keys(DEFAULT_SHORTCUTS) as (keyof ShortcutSettings)[]) {
    if (result[key] !== DEFAULT_SHORTCUTS[key]) continue
    if (key === 'projectFocus' || key === 'syncWorkspace' || key === 'globalFocus') {
      result[key] = result[key].replace('Control+Shift+', 'Control+Alt+Shift+')
    } else {
      result[key] = result[key].replace(/^Command\+/, 'Control+')
    }
  }
  return result
}

export function isWindows(): boolean {
  return typeof navigator !== 'undefined' && /^Win/i.test(navigator.platform)
}

export function primaryModifier(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>): boolean {
  return isWindows() ? event.ctrlKey && !event.metaKey : event.metaKey && !event.ctrlKey
}
