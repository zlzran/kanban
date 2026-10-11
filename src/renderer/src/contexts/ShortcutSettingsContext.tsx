import { createContext, useContext } from 'react'
import { DEFAULT_SHORTCUTS } from '../../../shared/constants'
import type { ShortcutSettings } from '../../../shared/types'

const ShortcutSettingsContext = createContext<ShortcutSettings>({ ...DEFAULT_SHORTCUTS })

export const ShortcutSettingsProvider = ShortcutSettingsContext.Provider

export function useShortcutSettings(): ShortcutSettings {
  return useContext(ShortcutSettingsContext)
}
