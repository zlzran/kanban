import { createContext, useContext } from 'react'
import { DEFAULT_SCHEDULE_SETTINGS } from '../../../shared/constants'
import type { ScheduleSettings } from '../../../shared/types'

const ScheduleSettingsContext = createContext<ScheduleSettings>({ ...DEFAULT_SCHEDULE_SETTINGS })

export const ScheduleSettingsProvider = ScheduleSettingsContext.Provider

export function useScheduleSettings(): ScheduleSettings {
  return useContext(ScheduleSettingsContext)
}
