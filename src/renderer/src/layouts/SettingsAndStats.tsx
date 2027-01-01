import { desktopShortcuts } from '../utils/desktopShortcuts'
import { SettingsPage, type SettingsLocation } from '../features/settings/SettingsPage'
export { StatisticsPage as StatisticsView } from '../pages/StatisticsPage'
import type { ActiveWorkspaceCounts, BoardState, DataManagementLocateTarget, DataManagementRecord } from '../../../shared/types'

export interface SettingsViewProps {
  state: BoardState
  workspaceSummary: ActiveWorkspaceCounts | null
  privacyHidesProjects: boolean
  workspaceSummaryError: boolean
  switching: boolean
  purchaseStatus: PurchaseStatus
  dataManagementLocateTarget: DataManagementLocateTarget | null
  hiddenProjectIds: Set<string>
  requestedLocation?: SettingsLocation
  onLocationChange?: (location: SettingsLocation) => void
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>
  setBoardHeightMode: (mode: BoardState['displaySettings']['boardHeight']) => void
  // 以调用签名方式声明：同时接受返回 Promise / void 的处理器，便于与 ops.selectDatabase 对齐。
  onCreate(name: string, parentDirectory?: string): unknown
  onChoose(): unknown
  onUseDefault(id?: string): unknown
  onDeleteWorkspace(id: string): unknown
  onOpenBoardLayoutTuner: () => void
  onCreateTheme: (copyId?: string) => void
  onEditTheme: (themeId: string) => void
  onDeleteTheme: (themeId: string) => void
  onPermanentlyDelete: (record: DataManagementRecord) => Promise<void>
  onShowNotice: (message: string) => void
  onImportantNotice: (message: string) => void
}

export function SettingsView(p: SettingsViewProps): React.JSX.Element {
  const { state } = p
  return <SettingsPage workspaceSummary={p.workspaceSummary} privacyHidesProjects={p.privacyHidesProjects}
    workspaceSummaryError={p.workspaceSummaryError}
    hiddenProjectIds={p.hiddenProjectIds}
    switching={p.switching} purchaseStatus={p.purchaseStatus} onCreate={p.onCreate as (name: string, parentDirectory?: string) => Promise<DatabaseInfo | null>} onChoose={p.onChoose as () => Promise<DatabaseInfo | null>}
    onUseDefault={p.onUseDefault as (id?: string) => Promise<DatabaseInfo | null>} language={state.displaySettings.language}
    onDeleteWorkspace={p.onDeleteWorkspace as (id: string) => Promise<DatabaseInfo | null>}
    onOpenBoardLayoutTuner={p.onOpenBoardLayoutTuner}
    boardColumns={state.displaySettings.boardColumns} boardWidth={state.displaySettings.boardWidth}
    customBoardLayoutEnabled={state.displaySettings.customBoardLayoutEnabled}
    boardHeight={state.displaySettings.boardHeight} fontSize={state.displaySettings.fontSize} themeSettings={state.themeSettings}
    dockTimerEnabled={state.displaySettings.dockTimerEnabled} statusBarTimerEnabled={state.displaySettings.statusBarTimerEnabled}
    focusDurationMinutes={state.focusSettings.durationMinutes}
    notifications={state.displaySettings.notificationPreferences}
    onNotificationsChange={(notificationPreferences) => p.setState((current) => current ? {
      ...current, displaySettings: { ...current.displaySettings, notificationPreferences }
    } : current)}
    defaultStartReminderMinutes={state.scheduleSettings.defaultStartReminderMinutes}
    defaultDueReminderMinutes={state.scheduleSettings.defaultDueReminderMinutes}
    onReminderDefaultChange={(key, minutes) => p.setState((current) => current ? {
      ...current, scheduleSettings: { ...current.scheduleSettings, [key]: minutes }
    } : current)}
    defaultStartTime={state.scheduleSettings.defaultStartTime} defaultDueTime={state.scheduleSettings.defaultDueTime}
    repeatDefaultStartTime={state.scheduleSettings.repeatDefaultStartTime}
    repeatHourlyStartMinute={state.scheduleSettings.repeatHourlyStartMinute}
    repeatHourlyDurationMinutes={state.scheduleSettings.repeatHourlyDurationMinutes}
    repeatLongDurationHours={state.scheduleSettings.repeatLongDurationHours}
    allowFutureHabitCheckins={state.scheduleSettings.allowFutureHabitCheckins}
    onFutureHabitCheckinsChange={allowFutureHabitCheckins => p.setState(current => current ? {
      ...current, scheduleSettings: { ...current.scheduleSettings, allowFutureHabitCheckins }
    } : current)}
    repeatEarlyCompletionLimit={state.scheduleSettings.repeatEarlyCompletionLimit}
    inboxShortcut={state.shortcuts.inbox} appShortcuts={desktopShortcuts(state.shortcuts)}
    onLanguageChange={(language) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, language } } : current)}
    onBoardColumnsChange={(boardColumns) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, boardColumns } } : current)}
    onBoardWidthChange={(boardWidth) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, boardWidth } } : current)}
    onCustomBoardLayoutEnabledChange={(customBoardLayoutEnabled) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, customBoardLayoutEnabled } } : current)}
    onBoardHeightChange={p.setBoardHeightMode}
    onFontSizeChange={(fontSize) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, fontSize } } : current)}
    onThemeSettingsChange={(themeSettings) => p.setState((current) => current ? { ...current, themeSettings } : current)}
    onCreateTheme={p.onCreateTheme} onEditTheme={p.onEditTheme} onDeleteTheme={p.onDeleteTheme}
    onDockTimerChange={(dockTimerEnabled) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, dockTimerEnabled } } : current)}
    onStatusBarTimerChange={(statusBarTimerEnabled) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, statusBarTimerEnabled } } : current)}
    onFocusDurationChange={(durationMinutes) => p.setState((current) => current ? { ...current, focusSettings: { durationMinutes } } : current)}
    onDefaultStartTimeChange={(defaultStartTime) => p.setState((current) => current ? { ...current, scheduleSettings: { ...current.scheduleSettings, defaultStartTime } } : current)}
    onDefaultDueTimeChange={(defaultDueTime) => p.setState((current) => current ? { ...current, scheduleSettings: { ...current.scheduleSettings, defaultDueTime } } : current)}
    onRepeatDefaultStartTimeChange={(repeatDefaultStartTime) => p.setState((current) => current ? { ...current, scheduleSettings: { ...current.scheduleSettings, repeatDefaultStartTime } } : current)}
    onRepeatHourlyStartMinuteChange={(repeatHourlyStartMinute) => p.setState((current) => current ? { ...current, scheduleSettings: { ...current.scheduleSettings, repeatHourlyStartMinute } } : current)}
    onRepeatHourlyDurationMinutesChange={(repeatHourlyDurationMinutes) => p.setState((current) => current ? { ...current, scheduleSettings: { ...current.scheduleSettings, repeatHourlyDurationMinutes } } : current)}
    onRepeatLongDurationHoursChange={(repeatLongDurationHours) => p.setState((current) => current ? { ...current, scheduleSettings: { ...current.scheduleSettings, repeatLongDurationHours } } : current)}
    onRepeatEarlyCompletionLimitChange={(repeatEarlyCompletionLimit) => p.setState((current) => current ? { ...current, scheduleSettings: { ...current.scheduleSettings, repeatEarlyCompletionLimit } } : current)}
    onInboxShortcutChange={(inbox) => p.setState((current) => current ? { ...current, shortcuts: { ...current.shortcuts, inbox } } : current)}
    onAppShortcutChange={(key, value) => p.setState((current) => current ? { ...current, shortcuts: { ...current.shortcuts, [key]: value } } : current)}
    locateTarget={p.dataManagementLocateTarget} requestedLocation={p.requestedLocation} onLocationChange={p.onLocationChange}
    onPermanentlyDelete={p.onPermanentlyDelete} onShowNotice={p.onShowNotice} onImportantNotice={p.onImportantNotice} />
}

export default SettingsView
