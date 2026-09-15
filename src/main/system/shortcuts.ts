// Global inbox-shortcut registration. Thin wrapper around electron's
// globalShortcut — the actual capture UI lives in the renderer.
import { globalShortcut } from 'electron'
import { currentInboxShortcut, setCurrentInboxShortcut } from './appState'
import { mainLocalize } from './localize'

export function registerInboxShortcut(
  accelerator: string,
  openInboxCallback: () => void
): { success: boolean; error?: string } {
  if (accelerator === currentInboxShortcut && globalShortcut.isRegistered(accelerator)) {
    return { success: true }
  }
  const previous = currentInboxShortcut
  if (previous) globalShortcut.unregister(previous)
  const ok = globalShortcut.register(accelerator, openInboxCallback)
  if (ok) {
    setCurrentInboxShortcut(accelerator)
    return { success: true }
  }
  if (previous) globalShortcut.register(previous, openInboxCallback)
  return { success: false, error: mainLocalize('该快捷键已被其他应用占用，请换一个组合', 'This shortcut is used by another application. Choose a different combination.') }
}

export function unregisterInboxShortcutForCapture(): void {
  if (currentInboxShortcut) globalShortcut.unregister(currentInboxShortcut)
}

export function restoreInboxShortcutAfterCapture(openInboxCallback: () => void): boolean {
  const accelerator = currentInboxShortcut
  if (!accelerator) return true
  if (globalShortcut.isRegistered(accelerator)) return true
  return globalShortcut.register(accelerator, openInboxCallback)
}

export function disposeGlobalShortcuts(): void {
  globalShortcut.unregisterAll()
}
