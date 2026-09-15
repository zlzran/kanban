import { SettingsPage } from '../features/settings/SettingsPage'
import { StatisticsPage, type StatisticPeriod } from '../pages/StatisticsPage'
import type { BoardState, Project } from '../../../shared/types'
import { INBOX_BOARD_ID } from '../../../shared/constants'

export type DataManagementType = '项目' | '看板' | '卡片' | 'Tag'

export interface StatisticsViewProps {
  statistics: {
    current: {
      started: number
      important: number
      overdue: number
      importantOverdue: number
      totalCompletedCards: number
      totalPomodoros: number
      totalHours: number
    }
    today: StatisticPeriod
    week: StatisticPeriod
    month: StatisticPeriod
  }
  projects: Project[]
  selectedProjectIds: Set<string>
  onProjectIdsChange: (value: Set<string>) => void
}

export function StatisticsView({ statistics, projects, selectedProjectIds, onProjectIdsChange }: StatisticsViewProps): React.JSX.Element {
  return <StatisticsPage statistics={statistics} projects={projects} selectedProjectIds={selectedProjectIds} onProjectIdsChange={onProjectIdsChange} />
}

export interface SettingsViewProps {
  state: BoardState
  activeProjectIds: Set<string>
  allCards: BoardCard[]
  switching: boolean
  setState: React.Dispatch<React.SetStateAction<BoardState | null>>
  setBoardHeightMode: (mode: BoardState['displaySettings']['boardHeight']) => void
  // 以调用签名方式声明：同时接受返回 Promise / void 的处理器，便于与 ops.selectDatabase 对齐。
  onCreate(name: string): unknown
  onChoose(name: string): unknown
  onUseDefault(id?: string): unknown
  onCreateTheme: () => void
  onEditTheme: (themeId: string) => void
  onDeleteTheme: (themeId: string) => void
  onRestoreProject: (projectId: string) => void
  onRestoreBoard: (boardId: string) => void
  onRestoreCard: (cardId: string) => void
  onRestoreTag: (tagId: string) => void
  onPermanentlyDelete: (type: DataManagementType, id: string) => void
  onShowNotice: (message: string) => void
}

export function SettingsView(p: SettingsViewProps): React.JSX.Element {
  const { state } = p
  const projectCount = state.projects.filter((project) => !project.deletedAt && !project.archivedAt).length
  const boardCount = state.boards.filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'active' && p.activeProjectIds.has(board.projectId)).length
  return <SettingsPage projectCount={projectCount} boardCount={boardCount} cardCount={p.allCards.length}
    projects={state.projects} boards={state.boards} tags={state.tags}
    switching={p.switching} onCreate={p.onCreate as (name: string) => Promise<DatabaseInfo | null>} onChoose={p.onChoose as (name: string) => Promise<DatabaseInfo | null>}
    onUseDefault={p.onUseDefault as (id?: string) => Promise<DatabaseInfo | null>} language={state.displaySettings.language}
    boardColumns={state.displaySettings.boardColumns} boardWidth={state.displaySettings.boardWidth}
    boardHeight={state.displaySettings.boardHeight} fontSize={state.displaySettings.fontSize} themeSettings={state.themeSettings}
    dockTimerEnabled={state.displaySettings.dockTimerEnabled} statusBarTimerEnabled={state.displaySettings.statusBarTimerEnabled}
    inAppFocusBannerEnabled={state.displaySettings.inAppFocusBannerEnabled} focusDurationMinutes={state.focusSettings.durationMinutes}
    defaultStartTime={state.scheduleSettings.defaultStartTime} defaultDueTime={state.scheduleSettings.defaultDueTime}
    repeatDefaultStartTime={state.scheduleSettings.repeatDefaultStartTime}
    repeatHourlyStartMinute={state.scheduleSettings.repeatHourlyStartMinute}
    repeatHourlyDurationMinutes={state.scheduleSettings.repeatHourlyDurationMinutes}
    repeatLongDurationHours={state.scheduleSettings.repeatLongDurationHours}
    repeatEarlyCompletionLimit={state.scheduleSettings.repeatEarlyCompletionLimit}
    inboxShortcut={state.shortcuts.inbox} appShortcuts={state.shortcuts}
    onLanguageChange={(language) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, language } } : current)}
    onBoardColumnsChange={(boardColumns) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, boardColumns } } : current)}
    onBoardWidthChange={(boardWidth) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, boardWidth } } : current)}
    onBoardHeightChange={p.setBoardHeightMode}
    onFontSizeChange={(fontSize) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, fontSize } } : current)}
    onThemeSettingsChange={(themeSettings) => p.setState((current) => current ? { ...current, themeSettings } : current)}
    onCreateTheme={p.onCreateTheme} onEditTheme={p.onEditTheme} onDeleteTheme={p.onDeleteTheme}
    onDockTimerChange={(dockTimerEnabled) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, dockTimerEnabled } } : current)}
    onStatusBarTimerChange={(statusBarTimerEnabled) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, statusBarTimerEnabled } } : current)}
    onInAppFocusBannerChange={(inAppFocusBannerEnabled) => p.setState((current) => current ? { ...current, displaySettings: { ...current.displaySettings, inAppFocusBannerEnabled } } : current)}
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
    onRestoreProject={p.onRestoreProject} onRestoreBoard={p.onRestoreBoard} onRestoreCard={p.onRestoreCard} onRestoreTag={p.onRestoreTag}
    onPermanentlyDelete={p.onPermanentlyDelete} onShowNotice={p.onShowNotice} />
}

export default SettingsView
