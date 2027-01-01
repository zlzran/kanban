import { desktopShortcuts, isWindows } from '../../utils/desktopShortcuts'
import { syncCompatibilityMessage } from '../../utils/syncCompatibility'
import { DeviceAbout } from './DeviceAbout'
import { useFloatingMenu } from '../../hooks/useContextMenuPosition'
import { workspaceLabel, workspaceCode, sourceDevice } from '../../../../shared/workspaceOrigin'
import { focusDurationOptions } from '../../utils/focusDurations'
import { subscribeEntities } from '../../platform/entitySubscriptions'
import { ConflictList } from './SyncConflicts'
import { notificationPreferences, type NotificationPreferences } from '../../../../shared/types'
import { DEFAULT_REMINDER_CHOICES } from '../../../../shared/types'
import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SupportDeveloper } from './SupportDeveloper'
import { LegalDocuments } from '../../pages/LegalWelcome'
import { backupDue } from '../../../../shared/backupDue'
import { createPortal } from 'react-dom'
import { acceleratorFromEvent, canonicalShortcut, formatIndexedShortcut, formatShortcut, indexedShortcutMatches, normalizeIndexedShortcut } from '../../utils/shortcuts'
import type { ActiveWorkspaceCounts, CloudImportProgress, DataManagementItem, DataManagementLocateTarget, DataManagementRecord, PermanentDeletionImpact, ReminderSystemStatus, RemoteSyncWorkspace, SyncConflictItem, SyncConnectionInfo, SyncProviderType, SyncRuntimeState, SyncStatusSummary, WorkspaceSyncSetting } from '../../../../shared/types'
import { DEFAULT_THEME_PALETTE, FREE_WORKSPACE_LIMIT } from '../../../../shared/constants'
import { ThemeSummary } from '../themes/ThemeEditorModal'
import { captureWorkspaceGuard, manageNote, workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { syncService } from '../../platform/electronSyncService'
import { AutoLoadMore } from '../../components/AutoLoadMore'
import { deletionImpactBoardName } from '../../domain/deletionImpact'
import { workspaceSyncControlState, type WorkspaceSyncControlReason } from './workspaceSyncControl'

type AppShortcutKey = Exclude<keyof ShortcutSettings, 'inbox'>
const DATA_MANAGEMENT_PAGE_SIZE = 120

function SyncProviderMenu({ value, disabled, onChange }: {
  value: SyncProviderType
  disabled: boolean
  onChange: (value: SyncProviderType) => void
}): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const menuRef = useFloatingMenu<HTMLDivElement>(open ? triggerRef : null, 'start', 'below')
  const [width, setWidth] = useState(180)
  const options: Array<{ value: SyncProviderType; label: string }> = [
    { value: 's3', label: localize('S3 兼容对象存储', 'S3-compatible object storage') }
  ]
  const selectedLabel = options.find((option) => option.value === value)?.label || options[0].label

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false) }
    const closeOnViewportChange = (event: Event): void => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [open])

  const toggle = (): void => {
    if (disabled) return
    if (open) { setOpen(false); return }
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setWidth(rect.width)
    setOpen(true)
  }

  return <span className="sync-provider-menu">
    <button ref={triggerRef} type="button" className={`sync-provider-trigger${open ? ' open' : ''}`}
      disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
      <span>{selectedLabel}</span><i aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={menuRef} className="sync-provider-popover app-floating-menu app-floating-menu-portal"
      style={{ width }} role="menu" aria-label={localize('服务类型', 'Service type')} onPointerDown={(event) => event.stopPropagation()}>
      {options.map((option) => <button type="button" role="menuitemradio" aria-checked={option.value === value}
        className={option.value === value ? 'selected' : ''} key={option.value}
        onClick={() => { onChange(option.value); setOpen(false) }}>{option.label}</button>)}
    </div>, document.body)}
  </span>
}

const dataTypeLabel = (type: DataManagementItem['type']): string => ({
  项目: localize('项目', 'Project'), 看板: localize('看板', 'Kanban'), 卡片: localize('卡片', 'Card'), 笔记: localize('笔记', 'Note'), 习惯: localize('习惯', 'Habit'), Tag: 'Tag'
})[type]
const dataStatusLabel = (status: DataManagementItem['projectStatus']): string => ({
  '': '', 正常: localize('正常', 'Active'), 已归档: localize('已归档', 'Archived'), 已删除: localize('已删除', 'Deleted')
})[status]

function DataRestoreAction({ item }: { item: DataManagementItem }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? buttonRef : null, 'end', 'below')

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (event: Event): void => {
      if (!popoverRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); return }
    setOpen(true)
  }

  return <div className="data-restore-action" ref={containerRef}>
    <button ref={buttonRef} className="data-restore-button" onClick={toggle}>{localize("恢复", "Restore")}</button>
    {open && createPortal(<div ref={popoverRef} className="data-restore-popover" role="alertdialog"
      aria-label={item.restoreBlockedMessage ? localize('无法恢复', 'Cannot restore') : formatLocalized('确认恢复{type}', 'Confirm restoring {type}', { type: dataTypeLabel(item.type) })} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{item.restoreBlockedMessage ? localize('暂时无法恢复', 'Cannot restore yet') : formatLocalized('确认恢复{type}', 'Confirm restoring {type}', { type: dataTypeLabel(item.type) })}</strong>
      <p>{item.restoreBlockedMessage || formatLocalized('确认恢复“{title}”？', 'Restore “{title}”?', { title: item.title })}</p>
      <div className="data-restore-popover-actions">
        <button onClick={() => setOpen(false)}>{item.restoreBlockedMessage ? localize('知道了', 'OK') : localize('取消', 'Cancel')}</button>
        {!item.restoreBlockedMessage && <button className="confirm" onClick={() => { item.restore(); setOpen(false) }}>{localize("确认恢复", "Restore")}</button>}
      </div>
    </div>, document.body)}
  </div>
}

function DataPermanentDeleteAction({ item }: { item: DataManagementItem }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [verificationValue, setVerificationValue] = useState('')
  const [impact, setImpact] = useState<PermanentDeletionImpact | null>(null)
  const [impactError, setImpactError] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? buttonRef : null, 'end', 'below')
  const displayedItemTitle = localizeGeneratedName(item.title, item.titleAutoGenerated)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (event: Event): void => {
      if (!popoverRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); setVerificationValue(''); return }
    setOpen(true)
    setImpact(null)
    setImpactError(false)
    void workspaceRepository.loadPermanentDeletionImpact(item.entityType, item.id).then(setImpact).catch(() => setImpactError(true))
  }

  const consequence = item.type === '项目' ? localize('该项目及其所有看板、卡片都会被永久删除。', 'This project and all of its kanbans and cards will be permanently deleted.')
    : item.type === '看板' ? localize('该看板及其中的所有卡片都会被永久删除。', 'This kanban and all of its cards will be permanently deleted.')
      : item.type === '习惯' ? localize('该习惯及其全部打卡记录都会被永久删除。', 'This habit and all of its check-in records will be permanently deleted.')
        : item.type === 'Tag' ? localize('该 Tag 会被永久删除，并从所有卡片中移除关联。', 'This tag will be permanently deleted and removed from all cards.')
        : item.type === '笔记' ? localize('该笔记、历史版本及下级内容都会被永久删除。', 'This note, its version history and all nested items will be permanently deleted.')
        : localize('该卡片及其所有子卡片都会被永久删除。', 'This card and all of its child cards will be permanently deleted.')
  const requiresVerification = (impact?.totalCardCount || 0) > 10
  const boardNames = impact?.boardNames.map((name) => `“${deletionImpactBoardName(name)}”`).join(localize('、', ', ')) || ''
  const omittedBoardCount = impact ? Math.max(0, impact.boardCount - impact.boardNames.length) : 0
  const impactDescription = impact ? item.type === '习惯' ? '' : item.type === '笔记'
    ? formatLocalized('共 {count} 项，包含当前笔记。', '{count} items including this note.', { count: impact.totalCardCount }) : `${item.type === '项目' || item.type === 'Tag'
    ? `${formatLocalized('涉及看板：{count} 个', 'Kanbans affected: {count}', { count: impact.boardCount })}${boardNames ? `\n${boardNames}${omittedBoardCount ? formatLocalized('等 {count} 个', ' and {count} more', { count: omittedBoardCount }) : ''}` : ''}\n`
    : ''}${formatLocalized(
      '卡片总数：{total} 张\n去重后卡片数：{unique} 张（重复任务按 1 张计算）',
      'Total cards: {total}\nUnique cards: {unique} (recurring tasks count as one)',
      { total: impact.totalCardCount, unique: impact.uniqueCardCount }
    )}` : ''

  return <div className="data-delete-action" ref={containerRef}>
    <button ref={buttonRef} className="data-delete-button" onClick={toggle}>{localize("彻底删除", "Delete permanently")}</button>
    {open && createPortal(<div ref={popoverRef} className="data-delete-popover" role="alertdialog"
      aria-label={formatLocalized('确认彻底删除{type}', 'Confirm permanently deleting {type}', { type: dataTypeLabel(item.type) })} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{formatLocalized('确认彻底删除{type}', 'Confirm permanently deleting {type}', { type: dataTypeLabel(item.type) })}</strong>
      <p>{consequence}{' '}{localize('请先确认已有独立备份。', 'Check your independent backup first.')}{'\n\n'}{impactError
        ? localize('无法读取删除影响，请关闭后重试。', 'Could not load deletion impact. Close this dialog and try again.')
        : impact ? impactDescription : localize('正在核对受影响的数据…', 'Checking affected data…')}<em>{localize("彻底删除后无法恢复。", "This cannot be undone.")}</em></p>
      {requiresVerification && <label className="data-delete-verification">
        <span>{formatLocalized('请输入“{title}”以确认', 'Enter “{title}” to confirm', { title: displayedItemTitle })}</span>
        <input autoFocus value={verificationValue} onChange={(event) => setVerificationValue(event.target.value)} />
      </label>}
      <div className="data-delete-popover-actions">
        <button onClick={() => { setOpen(false); setVerificationValue('') }}>{localize("取消", "Cancel")}</button>
        <button className="danger" disabled={!impact || impactError || (requiresVerification && verificationValue.trim() !== displayedItemTitle)}
          onClick={() => { item.permanentlyDelete?.(); setOpen(false); setVerificationValue('') }}>{localize("确认彻底删除", "Delete permanently")}</button>
      </div>
    </div>, document.body)}
  </div>
}

const SETTINGS_TABS = ['data', 'display', 'shortcuts', 'card', 'reminders', 'system'] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]
export type DataManagementTab = 'workspace' | 'cloud' | 'archived' | 'deleted'
export interface SettingsLocation { tab: SettingsTab; dataTab?: DataManagementTab }
const NATIVE_LANGUAGE_NAMES = { 'zh-CN': '简体中文', en: 'English' } as const
let lastSettingsTab: SettingsTab = 'data'

function workspaceErrorMessage(error: unknown): string {
  const fallback = localize('无法完成工作空间操作，请稍后重试。', 'Could not complete the workspace operation. Please try again.')
  if (!(error instanceof Error) || !error.message.trim()) return fallback
  const raw = error.message.trim()
  const inaccessible = /路径不可用|仍然存在|访问权限|ENOENT|EACCES|EPERM|SQLITE_CANTOPEN|unable to open database/i.test(raw)
  if (inaccessible) return localize(
    '无法打开这个工作空间。它的文件夹可能已被删除、移动，或者当前没有访问权限。请检查文件夹后重新从本地导入。',
    'This workspace could not be opened. Its folder may have been deleted or moved, or access may no longer be allowed. Check the folder and import it from local storage again.'
  )
  return raw
    .replace(/^Error:\s*/i, '')
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '')
    .replace(/^Error:\s*/i, '')
    || fallback
}

function RecurrenceNumberInput({ min, max, value, onChange }: {
  min: number
  max: number
  value: number
  onChange: (value: number) => void
}) {
  // Clearing the field is an editing step, not a request to save its minimum.
  const [empty, setEmpty] = useState(false)
  return <input className="settings-number-input" type="number" min={min} max={max} step="1"
    value={empty ? '' : value}
    onBlur={() => setEmpty(false)}
    onChange={({ currentTarget: input }) => {
      if (input.value === '') {
        setEmpty(true)
        return
      }
      setEmpty(false)
      const next = Math.min(max, Math.max(min, Math.floor(input.valueAsNumber)))
      if (input.value !== String(next)) input.value = String(next)
      if (next !== value) onChange(next)
    }} />
}

export function SettingsPage({ workspaceSummary, privacyHidesProjects, workspaceSummaryError, hiddenProjectIds, switching, purchaseStatus, locateTarget, requestedLocation, onLocationChange, onCreate, onChoose, onUseDefault, onDeleteWorkspace, onOpenBoardLayoutTuner, language, boardColumns, boardWidth, customBoardLayoutEnabled, boardHeight, fontSize, themeSettings, dockTimerEnabled, statusBarTimerEnabled, focusDurationMinutes, notifications = notificationPreferences(), onNotificationsChange, defaultStartReminderMinutes, defaultDueReminderMinutes, onReminderDefaultChange, defaultStartTime, defaultDueTime, repeatDefaultStartTime, repeatHourlyStartMinute, repeatHourlyDurationMinutes, repeatLongDurationHours, repeatEarlyCompletionLimit, allowFutureHabitCheckins, onFutureHabitCheckinsChange, inboxShortcut, appShortcuts, onLanguageChange, onBoardColumnsChange, onBoardWidthChange, onCustomBoardLayoutEnabledChange, onBoardHeightChange, onFontSizeChange, onThemeSettingsChange, onCreateTheme, onEditTheme, onDeleteTheme, onDockTimerChange, onStatusBarTimerChange, onFocusDurationChange, onDefaultStartTimeChange, onDefaultDueTimeChange, onRepeatDefaultStartTimeChange, onRepeatHourlyStartMinuteChange, onRepeatHourlyDurationMinutesChange, onRepeatLongDurationHoursChange, onRepeatEarlyCompletionLimitChange, onInboxShortcutChange, onAppShortcutChange, onPermanentlyDelete, onShowNotice, onImportantNotice }: {
  workspaceSummary: ActiveWorkspaceCounts | null
  privacyHidesProjects: boolean
  workspaceSummaryError: boolean
  hiddenProjectIds: Set<string>
  switching: boolean
  purchaseStatus: PurchaseStatus
  locateTarget: DataManagementLocateTarget | null
  requestedLocation?: SettingsLocation
  onLocationChange?: (location: SettingsLocation) => void
  onCreate: (name: string, parentDirectory?: string) => Promise<DatabaseInfo | null>
  onChoose: () => Promise<DatabaseInfo | null>
  onUseDefault: (id?: string) => Promise<DatabaseInfo | null>
  onDeleteWorkspace: (id: string) => Promise<DatabaseInfo | null>
  onOpenBoardLayoutTuner: () => void
  language: 'zh-CN' | 'en'
  boardColumns: number | 'auto'
  boardWidth: 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide'
  customBoardLayoutEnabled: boolean
  boardHeight: 'small' | 'medium' | 'large' | 'extra-large'
  fontSize: 'small' | 'medium' | 'large' | 'extra-large'
  themeSettings: ThemeSettings
  dockTimerEnabled: boolean
  statusBarTimerEnabled: boolean
  focusDurationMinutes: number
  notifications?: NotificationPreferences
  onNotificationsChange: (value: NotificationPreferences) => void
  defaultStartReminderMinutes: number
  defaultDueReminderMinutes: number
  onReminderDefaultChange: (key: 'defaultStartReminderMinutes' | 'defaultDueReminderMinutes', minutes: number) => void
  defaultStartTime: string
  defaultDueTime: string
  repeatDefaultStartTime: string
  repeatHourlyStartMinute: number
  repeatHourlyDurationMinutes: number
  repeatLongDurationHours: number
  repeatEarlyCompletionLimit: number
  allowFutureHabitCheckins: boolean
  onFutureHabitCheckinsChange: (enabled: boolean) => void
  inboxShortcut: string
  appShortcuts: ShortcutSettings
  onLanguageChange: (value: 'zh-CN' | 'en') => void
  onBoardColumnsChange: (value: number | 'auto') => void
  onBoardWidthChange: (value: 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide') => void
  onCustomBoardLayoutEnabledChange: (value: boolean) => void
  onBoardHeightChange: (value: 'small' | 'medium' | 'large' | 'extra-large') => void
  onFontSizeChange: (value: 'small' | 'medium' | 'large' | 'extra-large') => void
  onThemeSettingsChange: (value: ThemeSettings) => void
  onCreateTheme: (copyId?: string) => void
  onEditTheme: (themeId: string) => void
  onDeleteTheme: (themeId: string) => void
  onDockTimerChange: (value: boolean) => void
  onStatusBarTimerChange: (value: boolean) => void
  onFocusDurationChange: (value: number) => void
  onDefaultStartTimeChange: (value: string) => void
  onDefaultDueTimeChange: (value: string) => void
  onRepeatDefaultStartTimeChange: (value: string) => void
  onRepeatHourlyStartMinuteChange: (value: number) => void
  onRepeatHourlyDurationMinutesChange: (value: number) => void
  onRepeatLongDurationHoursChange: (value: number) => void
  onRepeatEarlyCompletionLimitChange: (value: number) => void
  onInboxShortcutChange: (value: string) => void
  onAppShortcutChange: (key: AppShortcutKey, value: string) => void
  onPermanentlyDelete: (record: DataManagementRecord) => Promise<void>
  onShowNotice: (message: string) => void
  onImportantNotice: (message: string) => void
}): React.JSX.Element {
  const [databaseInfo, setDatabaseInfo] = useState<DatabaseInfo | null>(null)
  const [databaseError, setDatabaseError] = useState('')
  const [backupExporting, setBackupExporting] = useState(false)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('')
  const [newWorkspaceName, setNewWorkspaceName] = useState('')
  const [newWorkspacePath, setNewWorkspacePath] = useState('')
  const [newWorkspaceAnchor, setNewWorkspaceAnchor] = useState<DOMRect | null>(null)
  const [workspaceDeleteAnchor, setWorkspaceDeleteAnchor] = useState<DOMRect | null>(null)
  const [remoteWorkspaceAnchor, setRemoteWorkspaceAnchor] = useState<DOMRect | null>(null)
  const [workspaceDialogMode, setWorkspaceDialogMode] = useState<'create' | 'rename'>('create')
  const [settingsQuery, setSettingsQuery] = useState('')
  const [activeTab, setActiveTab] = useState<SettingsTab>(requestedLocation?.tab || lastSettingsTab)
  const [dataManagementTab, setDataManagementTab] = useState<DataManagementTab>(requestedLocation?.dataTab || 'workspace')
  const loadManagementNext = useRef<(() => void) | null>(null)
  const [managementReadFailed, setManagementReadFailed] = useState(false)
  const [managementRowsRead, setManagementRowsRead] = useState(0)
  const [dataManagementRecords, setDataManagementRecords] = useState<DataManagementRecord[]>([])
  const [dataManagementHasMore, setDataManagementHasMore] = useState(false)
  const [dataManagementRefresh, setDataManagementRefresh] = useState(0)
  const [syncStatus, setSyncStatus] = useState<SyncStatusSummary | null>(null)
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictItem[]>([])
  useEffect(() => {
    const refresh = () => setSyncRefresh(value => value + 1)
    window.addEventListener('yishankanban:conflicts-changed', refresh)
    return () => window.removeEventListener('yishankanban:conflicts-changed', refresh)
  }, [])
  const [syncRefresh, setSyncRefresh] = useState(0)
  const [syncRuntime, setSyncRuntime] = useState<SyncRuntimeState>('idle')
  useEffect(() => {
    if (activeTab !== 'data') return
    let stale = false
    const unsubscribe = syncService.onState(state => {
      stale = true
      setSyncRuntime(state)
      if (state === 'success' || state === 'failed') setSyncRefresh(value => value + 1)
    })
    void syncService.runtimeState().then(state => { if (!stale) setSyncRuntime(state) }).catch(() => {})
    return () => { stale = true; unsubscribe() }
  }, [activeTab])
  const [syncConnection, setSyncConnection] = useState<SyncConnectionInfo | null>(null)
  const [syncConnectionLoaded, setSyncConnectionLoaded] = useState(false)
  const [syncConnectionBusy, setSyncConnectionBusy] = useState(false)
  const [syncConnectionError, setSyncConnectionError] = useState('')
  const [importing, setImporting] = useState<{ workspace: RemoteSyncWorkspace; progress: CloudImportProgress } | null>(null)
  const [remoteSyncWorkspaces, setRemoteSyncWorkspaces] = useState<RemoteSyncWorkspace[]>([])
  const remoteListRequest = useRef(0)
  const [remoteListFailed, setRemoteListFailed] = useState(false)
  const [remoteSyncWorkspacesLoading, setRemoteSyncWorkspacesLoading] = useState(false)
  const [remoteWorkspaceDeleteTarget, setRemoteWorkspaceDeleteTarget] = useState<RemoteSyncWorkspace | null>(null)
  const [workspaceSyncSettings, setWorkspaceSyncSettings] = useState<WorkspaceSyncSetting[]>([])
  const [syncProviderType, setSyncProviderType] = useState<SyncProviderType>('s3')
  const [syncConnectionMode, setSyncConnectionMode] = useState<'summary' | 'view' | 'edit'>('summary')
  const [s3Endpoint, setS3Endpoint] = useState('')
  const [s3Region, setS3Region] = useState('us-east-1')
  const [s3Bucket, setS3Bucket] = useState('')
  const [s3Prefix, setS3Prefix] = useState('yishankanban')
  const [s3PathStyle, setS3PathStyle] = useState(false)
  const [s3AccessKeyId, setS3AccessKeyId] = useState('')
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState('')
  const [s3SessionToken, setS3SessionToken] = useState('')
  const [highlightedLocateRequestId, setHighlightedLocateRequestId] = useState<number | null>(null)
  const [capturingShortcut, setCapturingShortcut] = useState(false)
  const [shortcutError, setShortcutError] = useState('')
  const [capturingAppShortcut, setCapturingAppShortcut] = useState<AppShortcutKey | null>(null)
  const [appShortcutError, setAppShortcutError] = useState('')
  const [displaySettingNotice, setDisplaySettingNotice] = useState('')
  const [reminderSystemStatus, setReminderSystemStatus] = useState<ReminderSystemStatus | null>(null)
  const [reminderPermissionBusy, setReminderPermissionBusy] = useState(false)
  const [purchaseBusy, setPurchaseBusy] = useState(false)
  const [purchaseError, setPurchaseError] = useState('')
  const shortcutButtonRef = useRef<HTMLButtonElement | null>(null)
  const remoteWorkspaceButtonRef = useRef<HTMLButtonElement | null>(null)
  const s3EndpointRef = useRef<HTMLInputElement | null>(null)
  const remoteWorkspacePopoverRef = useFloatingMenu<HTMLElement>(remoteWorkspaceAnchor, 'end', 'below')
  const createWorkspaceRef = useFloatingMenu<HTMLElement>(newWorkspaceAnchor, 'end')
  const deleteWorkspaceRef = useFloatingMenu<HTMLElement>(workspaceDeleteAnchor, 'end')
  const dataManagementRowRefs = useRef(new Map<string, HTMLDivElement>())
  const dataManagementActionsRef = useRef({ onPermanentlyDelete })
  const applyingRequestedLocationRef = useRef(false)
  dataManagementActionsRef.current = { onPermanentlyDelete }
  const selectedProviderConnection = syncConnection?.configured
    && syncConnection.provider === syncProviderType ? syncConnection : null
  const selectedProviderIsConfigured = Boolean(selectedProviderConnection)

  useEffect(() => { lastSettingsTab = activeTab }, [activeTab])

  useEffect(() => {
    if (activeTab !== 'reminders') return
    let sequence = 0
    const refresh = (): void => {
      const request = ++sequence
      void window.api.getReminderSystemStatus()
        .catch(() => ({ supported: false, authorization: 'unknown' as const, canDeliver: false }))
        .then((status) => { if (request === sequence) setReminderSystemStatus(status) })
    }
    refresh()
    window.addEventListener('focus', refresh)
    const unsubscribe = window.api.onReminderActivityChanged(refresh)
    return () => { sequence++; unsubscribe(); window.removeEventListener('focus', refresh) }
  }, [activeTab])

  async function enableReminderNotifications(): Promise<void> {
    setReminderPermissionBusy(true)
    try { setReminderSystemStatus(await window.api.requestReminderPermission()) }
    catch { setReminderSystemStatus({ supported: false, authorization: 'unknown', canDeliver: false }) }
    finally { setReminderPermissionBusy(false) }
  }

  useEffect(() => {
    if (!requestedLocation) return
    applyingRequestedLocationRef.current = true
    setActiveTab((current) => current === requestedLocation.tab ? current : requestedLocation.tab)
    if (requestedLocation.dataTab) {
      setDataManagementTab((current) => current === requestedLocation.dataTab ? current : requestedLocation.dataTab!)
    }
  }, [requestedLocation?.dataTab, requestedLocation?.tab])

  useEffect(() => {
    if (!onLocationChange) return
    if (applyingRequestedLocationRef.current) {
      applyingRequestedLocationRef.current = false
      return
    }
    const next = { tab: activeTab, ...(activeTab === 'data' ? { dataTab: dataManagementTab } : {}) }
    if (requestedLocation?.tab === next.tab
      && (next.tab !== 'data' || requestedLocation.dataTab === next.dataTab)) return
    onLocationChange(next)
  }, [activeTab, dataManagementTab, onLocationChange, requestedLocation?.dataTab, requestedLocation?.tab])

  useEffect(() => {
    if (!locateTarget) return
    setSettingsQuery('')
    setActiveTab((current) => current === 'data' ? current : 'data')
    setDataManagementTab((current) => current === locateTarget.lifecycle ? current : locateTarget.lifecycle)
  }, [locateTarget])
  useEffect(() => {
    if (!remoteWorkspaceAnchor) return
    const closeOutside = (event: PointerEvent): void => {
      const path = event.composedPath()
      if (!path.includes(remoteWorkspaceButtonRef.current as EventTarget)
        && !path.includes(remoteWorkspacePopoverRef.current as EventTarget)) closeRemoteList()
    }
    const closeOnEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') closeRemoteList() }
    window.addEventListener('pointerdown', closeOutside, true)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [remoteWorkspaceAnchor])
  useEffect(() => {
    let cancelled = false
    void syncService.connection().then((connection) => {
      if (cancelled) return
      setSyncConnection(connection)
      setSyncProviderType('s3')
      setSyncConnectionLoaded(true)
    }).catch(() => {
      if (!cancelled) setSyncConnectionLoaded(true)
    })
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    if (activeTab !== 'data') return
    let cancelled = false
    void Promise.all([workspaceRepository.loadSyncStatus(), privacyHidesProjects ? null : workspaceRepository.loadSyncConflicts(100), syncService.connection(), syncService.workspaceSettings()]).then(([status, conflicts, connection, workspaceSettings]) => {
      if (cancelled) return
      setSyncStatus(status)
      setSyncConflicts(conflicts?.items ?? [])
      setSyncConnection(connection)
      setSyncProviderType('s3')
      setSyncConnectionLoaded(true)
      setWorkspaceSyncSettings(workspaceSettings)
    }).catch((error) => {
      if (!cancelled) setSyncConnectionLoaded(true)
      console.error('加载同步状态失败', error)
    })
    return () => { cancelled = true }
  }, [activeTab, syncRefresh, privacyHidesProjects, databaseInfo?.workspaceId])

  async function connectS3Service(): Promise<void> {
    setSyncConnectionBusy(true)
    setSyncConnectionError('')
    try {
      const connection = await syncService.configureProvider({ provider: 's3', settings: {
        endpoint: s3Endpoint, region: s3Region, bucket: s3Bucket, prefix: s3Prefix,
        pathStyle: s3PathStyle, accessKeyId: s3AccessKeyId,
        secretAccessKey: s3SecretAccessKey, sessionToken: s3SessionToken
      } })
      setSyncConnection(connection)
      setSyncConnectionMode('summary')
      setS3SecretAccessKey('')
      setS3SessionToken('')
      if (connection.suggestedDefault && purchaseStatus.isPro) await importRemoteWorkspace(connection.suggestedDefault)
      setSyncRefresh((value) => value + 1)
    } catch (error) {
      setSyncConnectionError(syncCompatibilityMessage(error) ?? localize('无法连接对象存储，请核对地址、存储桶、区域、凭据和访问权限。',
        'Could not connect to object storage. Check the endpoint, bucket, region, credentials, and permissions.'))
    } finally { setSyncConnectionBusy(false) }
  }

  function beginEditingSyncConnection(): void {
    const details = syncConnection?.details
    if (details) {
      setS3Endpoint(details.endpoint)
      setS3Region(details.region)
      setS3Bucket(details.bucket)
      setS3Prefix(details.prefix)
      setS3PathStyle(details.pathStyle)
    }
    // Credentials are deliberately never returned from the main process.
    setS3AccessKeyId('')
    setS3SecretAccessKey('')
    setS3SessionToken('')
    setSyncConnectionError('')
    setSyncConnectionMode('edit')
  }
  function workspaceLimitReached(): boolean {
    if (purchaseStatus.isPro || (databaseInfo?.workspaces.length ?? 0) < FREE_WORKSPACE_LIMIT) return false
    onImportantNotice(isWindows()
      ? localize('免费版最多支持 2 个工作空间。可先移除一个工作空间的本机引用，原文件会保留。', 'The free edition supports two workspaces. Remove a local reference first. The original files will be kept.')
      : localize('免费版最多支持 2 个工作空间。升级 Mac 专业版可添加更多工作空间。', 'The free edition supports two workspaces. Upgrade to Pro for Mac to add more workspaces.'))
    return true
  }
  async function importRemoteWorkspace(workspace: RemoteSyncWorkspace): Promise<void> {
    if (workspaceLimitReached()) return
    setSyncConnectionBusy(true)
    setSyncConnectionError('')
    try {
      const update = (progress: CloudImportProgress): void => setImporting({ workspace, progress })
      update({ stage: 'preparing' })
      const localWorkspaceId = await syncService.importRemoteWorkspace(workspace.workspaceId, update)
      update({ stage: 'opening' })
      closeRemoteList()
      await switchDatabase(() => onUseDefault(localWorkspaceId))
    } catch (error) {
      setSyncConnectionError(syncCompatibilityMessage(error) ?? localize('无法下载远端工作空间，请检查同步连接和远端数据完整性后重试。',
        'Could not download the remote workspace. Check the sync connection and remote data integrity, then try again.'))
    } finally { setImporting(null); setSyncConnectionBusy(false) }
  }
  function closeRemoteList(): void {
    remoteListRequest.current++
    setRemoteWorkspaceAnchor(null)
  }
  async function loadRemoteWorkspaces(): Promise<void> {
    const request = ++remoteListRequest.current
    setRemoteSyncWorkspacesLoading(true)
    setRemoteListFailed(false)
    setSyncConnectionError('')
    try {
      const rows = await syncService.remoteWorkspaces()
      if (request === remoteListRequest.current) setRemoteSyncWorkspaces(rows)
    } catch {
      if (request !== remoteListRequest.current) return
      setRemoteListFailed(true)
      setSyncConnectionError(localize('无法读取云端空间，请检查同步连接后重试。', 'Could not load cloud workspaces. Check the sync connection and try again.'))
    } finally {
      if (request === remoteListRequest.current) setRemoteSyncWorkspacesLoading(false)
    }
  }
  async function deleteRemoteWorkspace(): Promise<void> {
    if (!remoteWorkspaceDeleteTarget || syncConnectionBusy) return
    const id = remoteWorkspaceDeleteTarget.workspaceId
    setSyncConnectionBusy(true)
    setSyncConnectionError('')
    try {
      await syncService.deleteRemoteWorkspace(id)
      setRemoteWorkspaceDeleteTarget(null)
      setRemoteSyncWorkspaces(rows => rows.filter(row => row.workspaceId !== id))
      setSyncRefresh(value => value + 1)
      onShowNotice(localize('云端副本已删除；本地工作空间和文件仍然保留。',
        'The cloud copy was deleted. Local workspaces and files were kept.'))
    } catch {
      setSyncConnectionError(localize('无法删除云端空间，请检查对象存储的列举和删除权限后重试。',
        'Could not delete the cloud workspace. Check object-store list and delete permissions, then try again.'))
    } finally { setSyncConnectionBusy(false) }
  }
  async function toggleWorkspaceSync(workspaceId: string, enabled: boolean): Promise<void> {
    if (enabled && !purchaseStatus.isPro) {
      onImportantNotice(localize('云同步需要专业版。', 'Cloud sync requires Pro.'))
      return
    }
    setSyncConnectionBusy(true)
    setSyncConnectionError('')
    try {
      await syncService.setWorkspaceEnabled(workspaceId, enabled)
      setWorkspaceSyncSettings((current) => current.map((item) => item.workspaceId === workspaceId
        ? { ...item, enabled } : item))
      setSyncRefresh((value) => value + 1)
    } catch (error) {
      setSyncConnectionError(syncCompatibilityMessage(error) ?? localize('无法修改这个工作空间的同步设置，请先确认 S3 已连接。',
        'Could not update sync for this workspace. Make sure S3 is connected first.'))
    } finally { setSyncConnectionBusy(false) }
  }
  useEffect(() => {
    const refresh = (changes: import('../../../../shared/types').RemoteEntityChange[]): void => {
      if (changes.some((change) => change.entityType === 'project' || change.entityType === 'board'
        || change.entityType === 'card' || change.entityType === 'habit' || change.entityType === 'tag')) {
        setSyncRefresh((value) => value + 1)
      }
    }
    const stopRefresh = subscribeEntities(['project', 'board', 'card', 'habit', 'tag'], refresh)
    return () => stopRefresh()
  }, [])
  useEffect(() => {
    if (activeTab !== 'data' || dataManagementTab === 'workspace' || dataManagementTab === 'cloud') return
    setDataManagementHasMore(false)
    setManagementReadFailed(false)
    setManagementRowsRead(0)
    if (switching) {
      setDataManagementRecords([])
      return
    }
    const active = captureWorkspaceGuard()
    let cancelled = false
    const locate = locateTarget && locateTarget.lifecycle === dataManagementTab
      ? { type: locateTarget.type, id: locateTarget.id } : null
    let after: import('../../../../shared/types').DataManagementCursor | undefined
    const records = new Map<string, DataManagementRecord>()
    let busy = false
    let read = 0
    const loadNext = async (): Promise<void> => {
      if (busy || cancelled || !active()) return
      busy = true
      setManagementReadFailed(false)
      try {
        const page = await workspaceRepository.loadDataManagementPage(dataManagementTab,
          DATA_MANAGEMENT_PAGE_SIZE, after ? null : locate, after)
        if (cancelled || !active()) return
        for (const row of page.located ? [page.located, ...page.records] : page.records) {
          const projectId = row.type === 'project' ? row.id : row.projectId
          if (!projectId || !hiddenProjectIds.has(projectId)) records.set(row.type + ':' + row.id, row)
        }
        setDataManagementRecords([...records.values()])
        // A hidden page still advances. An out-of-page locate result never advances the cursor.
        const last = page.records.at(-1)
        read += page.records.length
        setManagementRowsRead(read)
        setDataManagementHasMore(Boolean(last) && read < page.total)
        if (last) after = { type: last.type, id: last.id, changedAt: last.changedAt }
      } catch {
        if (!cancelled && active()) setManagementReadFailed(true)
      } finally {
        busy = false
      }
    }
    loadManagementNext.current = () => { void loadNext() }
    void loadNext()
    return () => { cancelled = true; loadManagementNext.current = null }
  }, [activeTab, dataManagementRefresh, dataManagementTab, hiddenProjectIds, locateTarget, switching])

  useEffect(() => {
    void window.api.getDatabaseInfo(true).then(setDatabaseInfo).catch(() => setDatabaseError(localize('无法读取数据库信息', 'Could not read database information')))
  }, [])

  useEffect(() => {
    if (databaseInfo?.workspaceId) setSelectedWorkspaceId(databaseInfo.workspaceId)
  }, [databaseInfo?.workspaceId])

  useEffect(() => {
    const switchSettingsTab = (event: KeyboardEvent): void => {
      const target = event.target
      const editingText = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
        || (target instanceof HTMLElement && target.isContentEditable)
      if (editingText || event.defaultPrevented || event.isComposing || target instanceof HTMLSelectElement) return
      const index = indexedShortcutMatches(event, appShortcuts.projectTabs, SETTINGS_TABS.length)
      const tab = index ? SETTINGS_TABS[index - 1] : undefined
      if (!tab) return
      event.preventDefault()
      setSettingsQuery('')
      setActiveTab(tab)
    }
    window.addEventListener('keydown', switchSettingsTab)
    return () => window.removeEventListener('keydown', switchSettingsTab)
  }, [appShortcuts.projectTabs])

  async function switchDatabase(action: () => Promise<DatabaseInfo | null>): Promise<DatabaseInfo | null> {
    setDatabaseError('')
    try {
      const info = await action()
      if (info) {
        setSyncStatus(null)
        setSyncConflicts([])
        setSyncRefresh(value => value + 1)
        setDatabaseInfo(await window.api.getDatabaseInfo(true).catch(() => info))
        setSelectedWorkspaceId(info.workspaceId)
        // Workspace removal/import changes which remote identities are already
        // represented locally. Refresh this mapping immediately so the cloud
        // import picker never filters against a stale pre-switch snapshot.
        try { setWorkspaceSyncSettings(await syncService.workspaceSettings()) } catch { /* connection UI will retry */ }
        closeRemoteList()
      }
      return info
    } catch (error) {
      setDatabaseError(workspaceErrorMessage(error))
      return null
    }
  }

  async function submitWorkspaceDialog(): Promise<void> {
    const name = newWorkspaceName.trim()
    if (!name) return
    if (workspaceDialogMode === 'rename') {
      const workspaceId = databaseInfo?.workspaceId
      if (!workspaceId) return
      const previousName = databaseInfo.workspaceName
      const workspace = databaseInfo.workspaces.find((space) => space.id === workspaceId)
      const displayedPreviousName = localizeGeneratedName(previousName, workspace?.nameAutoGenerated)
      if (name === displayedPreviousName) {
        setNewWorkspaceName('')
        setNewWorkspaceAnchor(null)
        return
      }
      const renamed = await switchDatabase(() => window.api.renameWorkspace(workspaceId, name))
      if (!renamed) return
      onShowNotice(formatLocalized('已将工作空间“{before}”重命名为“{after}”', 'Renamed workspace “{before}” to “{after}”', { before: displayedPreviousName, after: name }))
    } else await switchDatabase(() => onCreate(name, newWorkspacePath || databaseInfo?.defaultWorkspaceDirectory))
    setNewWorkspaceName('')
    setNewWorkspaceAnchor(null)
  }

  async function chooseNewWorkspacePath(): Promise<void> {
    setDatabaseError('')
    try {
      const path = await window.api.chooseWorkspaceLocation()
      if (path) setNewWorkspacePath(path)
    } catch (error) {
      setDatabaseError(workspaceErrorMessage(error))
    }
  }

  async function confirmWorkspaceDeletion(): Promise<void> {
    const workspaceId = selectedWorkspaceId || databaseInfo?.workspaceId
    if (!workspaceId) return
    const deleted = await switchDatabase(() => onDeleteWorkspace(workspaceId))
    if (deleted) setWorkspaceDeleteAnchor(null)
  }

  async function beginShortcutCapture(): Promise<void> {
    setShortcutError('')
    await window.api.startShortcutCapture()
    setCapturingShortcut(true)
    window.requestAnimationFrame(() => shortcutButtonRef.current?.focus())
  }

  async function cancelShortcutCapture(): Promise<void> {
    await window.api.cancelShortcutCapture()
    setCapturingShortcut(false)
  }

  async function captureShortcut(event: React.KeyboardEvent<HTMLButtonElement>): Promise<void> {
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      await cancelShortcutCapture()
      return
    }
    const accelerator = acceleratorFromEvent(event)
    if (!accelerator) {
      if (!['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) setShortcutError(localize('请使用至少一个修饰键', 'Use at least one modifier key'))
      return
    }
    const normalizedAccelerator = /^[1-9]$/.test(event.key) ? normalizeIndexedShortcut(canonicalShortcut(accelerator)) : canonicalShortcut(accelerator)
    const conflictsWithAppShortcut = (Object.entries(appShortcuts) as Array<[keyof ShortcutSettings, string]>).some(([key, value]) =>
      key !== 'inbox' && (key === 'projectTabs' || key === 'projectViews' || key === 'planTabs'
        ? canonicalShortcut(value) === normalizedAccelerator : canonicalShortcut(value) === canonicalShortcut(accelerator)))
    if (conflictsWithAppShortcut) {
      setShortcutError(localize('这个组合键已被应用内功能使用，请换一个', 'This shortcut is already used by an in-app action'))
      await window.api.startShortcutCapture()
      return
    }
    const result = await window.api.setInboxShortcut(accelerator)
    if (!result.success) {
      setShortcutError(result.error || localize('快捷键注册失败', 'Could not register shortcut'))
      await window.api.startShortcutCapture()
      return
    }
    onInboxShortcutChange(accelerator)
    setShortcutError('')
    setCapturingShortcut(false)
  }

  async function resetInboxShortcut(): Promise<void> {
    setShortcutError('')
    const result = await window.api.setInboxShortcut(desktopShortcuts().inbox)
    if (!result.success) {
      setShortcutError(result.error || localize('恢复默认快捷键失败', 'Could not restore the default shortcut'))
      return
    }
    onInboxShortcutChange(desktopShortcuts().inbox)
  }

  function captureAppShortcut(event: React.KeyboardEvent<HTMLButtonElement>, key: AppShortcutKey, indexedMaximum?: number): void {
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      setCapturingAppShortcut(null)
      setAppShortcutError('')
      return
    }
    if (indexedMaximum && (!/^[1-9]$/.test(event.key) || Number(event.key) > indexedMaximum)) {
      if (!['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) setAppShortcutError(formatLocalized('请按修饰键与 1…{maximum} 中的任意数字键', 'Press a modifier plus any number from 1 to {maximum}', { maximum: indexedMaximum }))
      return
    }
    const captured = acceleratorFromEvent(event)
    if (!captured) {
      if (!['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) setAppShortcutError(localize('请使用至少一个修饰键', 'Use at least one modifier key'))
      return
    }
    const accelerator = indexedMaximum ? normalizeIndexedShortcut(captured) : captured
    const duplicate = (Object.entries(appShortcuts) as Array<[keyof ShortcutSettings, string]>).find(([otherKey, value]) => {
      if (otherKey === key || otherKey === 'inbox') return false
      if ((key === 'projectTabs' && otherKey === 'planTabs') || (key === 'planTabs' && otherKey === 'projectTabs')) return false
      const otherIndexed = otherKey === 'projectTabs' || otherKey === 'projectViews' || otherKey === 'planTabs'
      if (indexedMaximum && otherIndexed) return value === accelerator
      if (indexedMaximum) return /^\d$/.test(value.split('+').at(-1) || '') && normalizeIndexedShortcut(value) === accelerator
      if (otherIndexed) return /^\d$/.test(captured.split('+').at(-1) || '') && normalizeIndexedShortcut(captured) === value
      return value === accelerator
    })
    const canonicalInboxShortcut = canonicalShortcut(inboxShortcut)
    const normalizedInboxShortcut = /^\d$/.test(canonicalInboxShortcut.split('+').at(-1) || '')
      ? normalizeIndexedShortcut(canonicalInboxShortcut) : canonicalInboxShortcut
    if (duplicate || canonicalInboxShortcut === canonicalShortcut(accelerator)
      || (indexedMaximum && normalizedInboxShortcut === canonicalShortcut(accelerator))) {
      setAppShortcutError(localize('这个组合键已被其他功能使用，请换一个', 'This shortcut is already used by another action'))
      return
    }
    onAppShortcutChange(key, accelerator)
    setAppShortcutError('')
    setCapturingAppShortcut(null)
  }

  function selectTheme(activeThemeId: string): void {
    if (activeThemeId === 'custom') {
      onCreateTheme()
      return
    }
    onThemeSettingsChange({ ...themeSettings, activeThemeId })
  }

  async function revealWorkspace(): Promise<void> {
    const revealed = await window.api.revealDatabase()
    if (revealed) {
      const workspace = databaseInfo?.workspaces.find((space) => space.id === databaseInfo.workspaceId)
      onShowNotice(formatLocalized('已在 Finder 中打开工作空间“{workspace}”所在的文件夹', 'Opened the folder containing workspace “{workspace}” in Finder', {
        workspace: localizeGeneratedName(databaseInfo?.workspaceName || '当前工作空间', workspace?.nameAutoGenerated)
      }))
    }
  }

  async function exportWorkspaceBackup(): Promise<void> {
    setBackupExporting(true)
    try {
      const exported = await window.api.exportWorkspaceBackup()
      if (!exported) return
      setDatabaseInfo(await window.api.getDatabaseInfo(true))
      onShowNotice(localize('工作空间备份已导出', 'Workspace backup exported'))
    } catch {
      onImportantNotice(localize(
        '无法导出工作空间备份，请检查保存位置后重试',
        'Could not export the workspace backup. Check the save location and try again.'
      ))
    } finally {
      setBackupExporting(false)
    }
  }

  async function runPurchase(action: 'buy' | 'restore'): Promise<void> {
    setPurchaseBusy(true)
    setPurchaseError('')
    try {
      const next = action === 'buy' ? await window.api.purchasePro() : await window.api.restorePurchases()
      if (next.isPro) onShowNotice(localize('专业版已经解锁', 'Pro is unlocked'))
      else if (action === 'buy') onShowNotice(localize('已打开 Apple 购买流程', 'The Apple purchase flow has opened'))
      else onShowNotice(localize('正在从 Apple 恢复购买', 'Restoring purchases from Apple'))
    } catch (error) {
      setPurchaseError(error instanceof Error ? error.message : localize('内购操作失败', 'The purchase operation failed'))
    } finally {
      setPurchaseBusy(false)
    }
  }

  const managedData = useMemo<DataManagementItem[]>(() => dataManagementRecords.filter(record => {
    const owner = record.type === 'project' ? record.id : record.projectId
    return !switching && record.lifecycle === dataManagementTab && (!owner || !hiddenProjectIds.has(owner))
  }).map((record) => {
    const projectStatus: DataManagementItem['projectStatus'] = record.projectLifecycle === 'deleted' ? '已删除'
      : record.projectLifecycle === 'archived' ? '已归档' : record.projectId ? '正常' : ''
    const boardStatus: DataManagementItem['boardStatus'] = record.boardLifecycle === 'deleted' ? '已删除'
      : record.boardLifecycle === 'archived' ? '已归档' : record.boardId ? '正常' : ''
    const blockers: string[] = []
    if (record.type === 'board' && record.projectLifecycle !== 'active') blockers.push(formatLocalized('所属项目“{name}”', 'project “{name}”', { name: localizeGeneratedName(record.projectName, record.projectNameAutoGenerated) }))
    if (record.type === 'card') {
      if (record.projectLifecycle === 'deleted' || (record.lifecycle === 'archived' && record.projectLifecycle === 'archived')) blockers.push(formatLocalized('所属项目“{name}”', 'project “{name}”', { name: localizeGeneratedName(record.projectName, record.projectNameAutoGenerated) }))
      if (record.lifecycle === 'deleted' && record.boardLifecycle === 'deleted') blockers.push(formatLocalized('所属看板“{name}”', 'kanban “{name}”', { name: localizeGeneratedName(record.boardName, record.boardNameAutoGenerated) }))
      if (record.lifecycle === 'deleted' && record.parentDeleted) blockers.push(record.noteTarget
        ? formatLocalized('上级“{name}”', 'parent “{name}”', { name: record.parentTitle || localize('无标题', 'Untitled') })
        : formatLocalized('父卡片“{name}”', 'parent card “{name}”', { name: record.parentTitle || localize('无标题', 'Untitled') }))
    }
    if (record.type === 'tag' && record.parentDeleted) blockers.push(formatLocalized('上级 Tag“{name}”', 'parent tag “{name}”', { name: record.parentTitle }))
    const type = record.type === 'project' ? '项目' : record.type === 'board' ? '看板' : record.type === 'card' ? record.noteTarget ? '笔记' : '卡片' : record.type === 'habit' ? '习惯' : 'Tag'
    const active = captureWorkspaceGuard()
    const refresh = (): void => {
      if (active()) setDataManagementRefresh(value => value + 1)
    }
    const restore = (): void => {
      if (!active()) return
      const pending = record.noteTarget ? manageNote('restore', record.noteTarget) : workspaceRepository.restoreEntity(record.type, record.id)
      void pending.then(applied => {
        if (!active()) return
        if (!applied) {
          onImportantNotice(localize('内容已变更，未执行恢复。请重新核对。', 'The item changed. Nothing was restored. Review it again.'))
          return
        }
        window.dispatchEvent(new CustomEvent('yishankanban:data-management-restored', { detail: record }))
      }).catch(() => {
        if (active()) onImportantNotice(localize('恢复失败，请重试。', 'Restore failed. Please try again.'))
      }).finally(refresh)
    }
    return {
      id: record.id, type, entityType: record.type, noteTarget: record.noteTarget, title: record.title || '无标题', titleAutoGenerated: record.titleAutoGenerated,
      context: record.type === 'tag' && record.parentTitle ? formatLocalized('上级 Tag：{tag}', 'Parent tag: {tag}', { tag: record.parentTitle }) : '',
      projectName: record.type === 'project' ? '' : record.projectName, projectNameAutoGenerated: record.projectNameAutoGenerated,
      projectStatus: record.type === 'project' ? '' : projectStatus,
      boardName: record.type === 'card' ? record.boardName : '', boardNameAutoGenerated: record.boardNameAutoGenerated,
      boardStatus: record.type === 'card' ? boardStatus : '',
      restoreBlockedMessage: blockers.length ? formatLocalized('{parents}当前不可用，请先恢复上级数据。', '{parents} are unavailable. Restore the parent data first.', { parents: blockers.join(localize('和', ' and ')) }) : null,
      changedAt: record.changedAt, restore,
      ...(record.lifecycle === 'deleted' ? { permanentlyDelete: () => {
        if (active()) void dataManagementActionsRef.current.onPermanentlyDelete(record).finally(refresh)
      } } : {})
    }
  }), [dataManagementRecords, dataManagementTab, hiddenProjectIds, switching, language, onImportantNotice])
  const locatedDataIndex = locateTarget ? managedData.findIndex((item) => {
    return item.entityType === locateTarget.type && item.id === locateTarget.id
  }) : -1
  const dataWindowStart = locatedDataIndex >= 0 ? Math.max(0, locatedDataIndex - Math.floor(DATA_MANAGEMENT_PAGE_SIZE / 3)) : 0
  const visibleManagedData = locatedDataIndex >= 0
    ? managedData.slice(dataWindowStart, dataWindowStart + DATA_MANAGEMENT_PAGE_SIZE)
    : managedData
  useLayoutEffect(() => {
    if (!locateTarget || activeTab !== 'data' || dataManagementTab !== locateTarget.lifecycle) return
    const key = `${locateTarget.type}-${locateTarget.id}`
    const row = dataManagementRowRefs.current.get(key)
    if (!row) return
    setHighlightedLocateRequestId(locateTarget.requestId)
    const frame = window.requestAnimationFrame(() => row.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    const timer = window.setTimeout(() => setHighlightedLocateRequestId((current) => current === locateTarget.requestId ? null : current), 2400)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [activeTab, dataManagementTab, locateTarget])

  const registeredWorkspaceIds = new Set(databaseInfo?.workspaces.map((workspace) => workspace.id) || [])
  const remoteWorkspaceRows = remoteSyncWorkspaces.map((workspace) => {
    const mapping = workspaceSyncSettings.find((item) => registeredWorkspaceIds.has(item.workspaceId)
      && item.remoteWorkspaceId === workspace.workspaceId)
    const localWorkspace = mapping ? databaseInfo?.workspaces.find((item) => item.id === mapping.workspaceId) : undefined
    return { workspace, mapping, localWorkspace }
  })
  const localRows = (databaseInfo?.workspaces ?? []).map(space => {
    const id = workspaceSyncSettings.find(item => item.workspaceId === space.id)?.remoteWorkspaceId || space.syncId || space.id
    const name = localizeGeneratedName(space.name, space.nameAutoGenerated)
    return { id, space, name }
  })
  const originRows = [...localRows, ...remoteSyncWorkspaces.map(row => ({ id: row.workspaceId, name: row.name }))]
  function workspaceDetails(id: string, device?: string, created?: string) {
    const missing = localize('未记录', 'Not recorded')
    const row = localRows.find(item => item.id === id)
    const version = row?.space.schemaVersion
    const source = sourceDevice(device) || sourceDevice(remoteSyncWorkspaces.find(row => row.workspaceId === id)?.originDevice)
    const date = created ? new Date(created) : null
    const time = date && Number.isFinite(date.getTime()) ? date.toLocaleString(language === 'en' ? 'en-US' : 'zh-CN') : missing
    return [
      ...(row ? [localize('数据库版本', 'Database version') + '  ' + (version === undefined ? missing : version ? 'V' + version : localize('早期版本', 'Legacy'))] : []),
      localize('创建来源', 'Created on') + '  ' + (source || missing),
      localize('创建时间', 'Created at') + '  ' + time,
      localize('空间编号', 'Workspace code') + '  ' + workspaceCode(id, originRows.map(row => row.id))
    ].join('\n')
  }
  const selectedRow = localRows.find(row => row.space.id === (selectedWorkspaceId || databaseInfo?.workspaceId))
  function localLabel(localId: string) {
    const row = localRows.find(item => item.space.id === localId)
    if (!row) return ''
    const device = sourceDevice(row.space.originDevice) || remoteSyncWorkspaces.find(item => item.workspaceId === row.id)?.originDevice
    return workspaceLabel(row.id, row.name, device, originRows)
  }
  function remoteLabel(row: (typeof remoteSyncWorkspaces)[number]) {
    return workspaceLabel(row.workspaceId, row.name, row.originDevice, originRows)
  }
  const inactiveSelection = Boolean(selectedWorkspaceId && selectedWorkspaceId !== databaseInfo?.workspaceId)
  const currentWorkspaceSyncEnabled = Boolean(databaseInfo?.workspaceId
    && workspaceSyncSettings.find((item) => item.workspaceId === databaseInfo.workspaceId)?.enabled)
  const workspaceSyncControl = databaseInfo ? workspaceSyncControlState({
    connectionLoaded: syncConnectionLoaded,
    connectionConfigured: Boolean(syncConnection?.configured),
    switching,
    busy: syncConnectionBusy,
    selectedWorkspaceId,
    activeWorkspaceId: databaseInfo.workspaceId
  }) : null
  const workspaceSyncGuidance = (reason: WorkspaceSyncControlReason): string => ({
    loading: localize('正在读取云同步配置…', 'Loading cloud sync configuration…'),
    configure: localize('请先在下方连接 S3 兼容对象存储', 'Connect S3-compatible storage below first'),
    switching: localize('工作空间切换或同步操作完成后即可更改', 'You can change this after the workspace or sync operation finishes'),
    'select-active': localize('请先切换到这个工作空间', 'Switch to this workspace first')
  } satisfies Record<Exclude<WorkspaceSyncControlReason, null>, string>)[reason as Exclude<WorkspaceSyncControlReason, null>] || ''

  const pausedSource = workspaceSyncSettings.find(w => w.workspaceId === databaseInfo?.workspaceId)?.restoreCloudId
  const syncToggle = pausedSource && databaseInfo ? <div className="sync-connection-actions">
    <span>{localize('备份已恢复，云同步已暂停。重新下载会保留本地恢复版。', 'Sync paused after restore. Downloading keeps this local copy.')}</span>
    <button disabled={!syncConnection?.configured || syncConnectionBusy || switching} onClick={() => {
      void syncService.remoteWorkspaces().then(rows => {
        const row = rows.find(w => w.workspaceId === pausedSource)
        if (!row) throw new Error()
        return importRemoteWorkspace(row)
      }).catch(() => setSyncConnectionError(localize('未找到原云端空间，请检查连接。', 'Original cloud workspace unavailable.')))
    }}>{localize('重新下载原云端空间', 'Download original from cloud')}</button>
    <button disabled={!syncConnection?.configured || syncConnectionBusy || switching}
      onClick={() => void toggleWorkspaceSync(databaseInfo.workspaceId, true)}>{localize('创建新云端空间', 'Create new cloud workspace')}</button>
  </div> : databaseInfo && workspaceSyncControl && <>
    <label className="workspace-sync-toggle"><input type="checkbox" aria-describedby={workspaceSyncControl.reason ? 'workspace-sync-guidance' : undefined}
      checked={currentWorkspaceSyncEnabled} disabled={workspaceSyncControl.disabled}
      onChange={(event) => void toggleWorkspaceSync(databaseInfo.workspaceId, event.target.checked)} />
      {currentWorkspaceSyncEnabled ? localize('关闭云同步', 'Turn off cloud sync') : localize('开启云同步', 'Turn on cloud sync')}</label>
    {workspaceSyncControl.reason && <span id="workspace-sync-guidance" className="workspace-sync-guidance">{workspaceSyncGuidance(workspaceSyncControl.reason)}</span>}
  </>
  const currentWorkspaceSyncManagement = syncConnection?.configured && currentWorkspaceSyncEnabled && <section className="workspace-sync-management">
    <div className="sync-summary-grid">
      <div><strong>{syncStatus?.pendingUploadCount ?? 0}</strong><span>{localize('待上传变更', 'Pending uploads')}</span></div>
      <div><strong>{syncStatus?.downloadedPendingCount ?? 0}</strong><span>{localize('待应用下载', 'Pending downloads')}</span></div>
      <div><strong>{syncStatus?.retryingCount ?? 0}</strong><span>{localize('等待重试', 'Waiting to retry')}</span></div>
      <div><strong>{syncStatus?.unresolvedConflictCount ?? 0}</strong><span>{localize('待处理冲突', 'Unresolved conflicts')}</span></div>
    </div>
    {syncStatus?.lastCheckedAt && <div className="sync-last-checked">{formatLocalized('上次成功检查：{time}', 'Last successful check: {time}', {
      time: new Date(syncStatus.lastCheckedAt).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN')
    })}</div>}
    {syncRuntime === 'syncing' && Boolean(syncStatus?.downloadedPendingCount) &&
      <div className="sync-last-checked">{localize('正在应用已下载的变更', 'Applying downloaded changes')}</div>}
    {syncRuntime !== 'syncing' && (syncRuntime === 'failed' || syncStatus?.lastError) && <div className="sync-last-error">{localize('最近一次同步未成功，将自动重试。', 'The latest sync did not finish and will retry automatically.')}</div>}
    <div className="settings-section-label">{localize('同步冲突', 'Sync conflicts')}</div>
    {privacyHidesProjects && syncStatus?.unresolvedConflictCount
      ? <p className="sync-conflict-list">{localize('解锁隐私空间后可查看和处理冲突。', 'Unlock private projects to review and resolve conflicts.')}</p>
      : <ConflictList syncConflicts={privacyHidesProjects ? [] : syncConflicts} language={language} />}
  </section>

  const shortcutEntries = ([
    ['projectTabs', localize('切换标签页', 'Switch tabs'), localize('在支持多标签的页面中切换到对应序号；可用数字由当前页面的标签数量决定', 'Switch to a numbered tab; available numbers depend on the current page'), 9],
    ['projectViews', localize('切换项目视图', 'Switch project views'), localize('按界面顺序切换已固定的任务、状态、笔记和标签视图', 'Switch among pinned task, status, notes, and tag views in interface order'), 9],
    ['planTabs', localize('切换日历标签', 'Switch Calendar tabs'), localize('在日历页面中切换日历、日程和过期标签', 'Switch among Calendar, Schedule, and Overdue tabs'), 3],
    ['boards', localize('进入项目主页', 'Open project home'), localize('无论当前在哪个页面，都返回项目主界面', 'Return to the main project view from any page')],
    ['inboxView', localize('进入收件箱', 'Open Inbox'), localize('打开侧边栏的系统收件箱', 'Open the system Inbox from the sidebar')],
    ['important', localize('进入重要页面', 'Open Important'), localize('打开所有标记为重要的卡片', 'Open all cards marked as important')],
    ['habits', localize('进入习惯页面', 'Open Habits'), localize('打开侧边栏的习惯页面', 'Open the Habits page from the sidebar')],
    ['tags', localize('进入 Tag 页面', 'Open Tags'), localize('打开 Tag 管理与相关卡片页面', 'Open tag management and related cards')],
    ['settings', localize('进入设置页面', 'Open Settings'), localize('打开应用设置页面', 'Open application settings')],
    ['plan', localize('进入日历页面', 'Open Calendar'), localize('打开日历、日程和过期任务页面', 'Open Calendar, Schedule, and Overdue tasks')],
    ['search', localize('打开搜索', 'Open Search'), localize('打开全局搜索对话框', 'Open global search')],
    ['visitHistory', localize('打开足迹', 'Open visit history'), localize('打开最近访问记录', 'Open recent visit history')],
    ['projectFocus', localize('打开聚焦', 'Open project focus'), localize('打开或关闭底栏的项目聚焦菜单', 'Open or close the project focus menu in the bottom bar')],
    ['syncWorkspace', localize('同步当前空间', 'Sync current workspace'), localize('立即同步当前工作空间', 'Sync the current workspace now')],
    ['globalFocus', localize('快速推进', 'Quick focus'), localize('开始不归属于项目、看板或卡片的快速推进', 'Start a quick focus timer without a project, kanban, or card')],
    ['newSiblingCard', localize('在上方新增同级卡片', 'Add sibling card above'), localize('在当前焦点卡片上方新增一张同级卡片', 'Add a sibling card above the focused card')],
    ['newChildCard', localize('新增子卡片', 'Add child card'), localize('为当前焦点卡片新增一张子卡片', 'Add a child card to the focused card')],
    ['editCardContent', localize('编辑卡片内容', 'Edit card content'), localize('进入当前选中卡片的内容编辑框', 'Focus the content editor of the selected card')],
    ['undo', localize('撤销', 'Undo'), localize('撤销最近一次数据操作', 'Undo the most recent data operation')],
    ['redo', localize('重做', 'Redo'), localize('重新执行刚才撤销的操作', 'Redo the operation that was just undone')]
  ] as Array<[AppShortcutKey, string, string, number?]>)
  const dataPages = [
    ['workspace', localize('工作空间', 'Workspace')],
    ['archived', localize('数据管理', 'Data management')]
  ] as const
  const dataPage = dataManagementTab === 'cloud' ? 'workspace' : dataManagementTab === 'deleted' ? 'archived' : dataManagementTab
  type Result = SettingsLocation & { title: string; target?: string; keywords?: string }
  const entries: Result[] = [
    { tab: 'data', dataTab: 'workspace', keywords: '新建空间 移除空间 重命名空间 从本地导入 从云端导入 导出备份 文件夹 目录 路径 finder zip', title: localize('工作空间 · 新建、切换、重命名、移除、导入与导出备份', 'Workspace · Create, switch, rename, remove, import and export backup') },
    { tab: 'data', dataTab: 'workspace', keywords: '云同步 服务地址 访问密钥 存储桶 区域 路径前缀 待上传 待下载 等待重试 bucket region endpoint access key token', title: localize('云端同步 · S3、对象存储、连接配置与同步冲突', 'Cloud sync · S3, object storage, connection and conflicts') },
    { tab: 'data', dataTab: 'archived', title: localize('数据管理 · 已归档与恢复', 'Data management · Archived and restore') },
    { tab: 'data', dataTab: 'deleted', keywords: '回收站 废纸篓 trash 永久删除', title: localize('数据管理 · 已删除、恢复与彻底删除', 'Data management · Deleted, restore and permanently delete') },
    { tab: 'display', keywords: '每行看板列数 看板宽度 看板最大高度 自适应 深色 浅色 字号 外观 dark light font', title: localize('显示 · 主题、配色、明暗模式、字体大小、看板列数、宽度与高度', 'Display · Theme, colors, appearance, text size, kanban columns, width and height') },
    { tab: 'shortcuts', title: localize('快捷键 · 键盘、收件箱、搜索、导航与编辑', 'Shortcuts · Keyboard, inbox, search, navigation and editing') },
    ...shortcutEntries.map(([key, label]) => ({
      tab: 'shortcuts' as const, target: 'shortcut-' + key,
      title: localize('快捷键', 'Shortcuts') + ' · ' + label
    })),
    { tab: 'system', keywords: '关于 设备名称 设备类型 本机编号 device about', title: localize('系统 · 关于本机', 'System · About this device') },
    { tab: 'system', target: 'privacy-policy', keywords: '隐私政策 privacy policy', title: localize('系统 · 隐私政策', 'System · Privacy policy') },
    { tab: 'system', target: 'terms', keywords: '用户服务协议 免责声明 法律 terms liability legal', title: localize('系统 · 用户服务协议', 'System · Terms of use') },
    { tab: 'system', target: 'backup', keywords: '数据安全与备份说明 data safety backups', title: localize('系统 · 数据安全与备份说明', 'System · Data safety and backups') },
    { tab: 'system', target: 'licenses', keywords: '开源许可 licenses', title: localize('系统 · 第三方开源许可', 'System · Open source licenses') },
    { tab: 'system', target: 'tips', keywords: '打赏 支持作者 支持开发者 tip tips support developer', title: localize('系统 · 支持作者与打赏', 'System · Support the developer and tips') },
    { tab: 'system', title: isWindows()
      ? localize('系统 · 语言与版本权益', 'System · Language and edition features')
      : localize('系统 · 语言、专业版、购买与恢复购买', 'System · Language, Pro, purchase and restore purchases') },
    { tab: 'card', keywords: '默认截止时间', title: localize('普通卡片 · 默认开始时间和截止时间', 'Regular cards · Default start time and due time') },
    { tab: 'card', target: 'repeat', keywords: '重复任务 小时任务 分钟 天 周 月 默认执行时长 周期 recurrence', title: localize('重复卡片 · 提前结束、默认开始时间与执行时长', 'Recurring cards · Early completion, default start time and duration') },
    { tab: 'card', target: 'focus', keywords: '番茄钟 计时器 菜单栏 任务栏 托盘 专注 focus pomodoro', title: isWindows() ? localize('推进 · 单次推进时长、任务栏和托盘提示', 'Focus · Timer duration, taskbar and tray indicators') : localize('推进 · 单次推进时长、Dock 和状态栏提示', 'Focus · Timer duration, Dock and menu bar indicators') },
    { tab: 'reminders', keywords: '默认提醒 默认截止提醒 Windows macOS 通知权限', title: localize('系统提醒 · 通知权限、默认开始提醒与截止提醒', 'Reminders · Notification permission, default start and due reminders') },
    { tab: 'reminders', target: 'notifications', keywords: '隐藏通知中的任务标题 合并同一时刻的提醒 隐私 静音', title: localize('本机通知 · 隐藏任务标题、合并提醒与勿扰时段', 'Notifications · Hide task titles, group reminders and quiet hours') }
  ]
  const words = settingsQuery.trim().toLowerCase().split(/\s+/)
  const matches = settingsQuery.trim() ? entries.filter(item => {
    if (isWindows() && item.target === 'tips') return false
    const text = (item.title + ' ' + (item.keywords || '')).toLowerCase()
    return words.every(word => text.includes(word))
  }) : []
  const openResult = (item: Result): void => {
    setSettingsQuery('')
    setActiveTab(item.tab)
    if (item.dataTab) setDataManagementTab(item.dataTab)
    if (item.target) requestAnimationFrame(() => document.getElementById('settings-' + item.target)?.scrollIntoView({ block: 'start' }))
  }
  const progress = importing?.progress
  const fraction = progress?.stage === 'downloading' ? progress.received / progress.total : undefined
  const importBar = progress && importing && <div className="cloud-import-progress">
    <div>{remoteLabel(importing.workspace)} · {({
      preparing: localize('正在准备导入…', 'Preparing import…'),
      downloading: localize('正在下载工作空间…', 'Downloading workspace…'),
      verifying: localize('正在校验数据…', 'Verifying data…'),
      attachments: localize('正在恢复附件…', 'Restoring attachments…'),
      opening: localize('正在打开工作空间…', 'Opening workspace…')
    })[progress.stage]} {fraction !== undefined && Math.floor(fraction * 100) + '%'}</div>
    <progress aria-label={localize('云端导入进度', 'Cloud import progress')} max={1} value={fraction} />
  </div>
  return <section className="settings-view">
    <nav onClick={() => setSettingsQuery('')} className="settings-tabs page-top-region" aria-label={localize("设置分类", "Settings category")}>
      <button className={activeTab === 'data' ? 'active' : ''} aria-pressed={activeTab === 'data'} onClick={() => setActiveTab('data')}>{localize('数据', 'Data')}</button>
      <button className={activeTab === 'display' ? 'active' : ''} aria-pressed={activeTab === 'display'} onClick={() => setActiveTab('display')}>{localize("显示", "Display")}</button>
      <button className={activeTab === 'shortcuts' ? 'active' : ''} aria-pressed={activeTab === 'shortcuts'} onClick={() => setActiveTab('shortcuts')}>{localize("快捷键", "Shortcuts")}</button>
      <button className={activeTab === 'card' ? 'active' : ''} aria-pressed={activeTab === 'card'} onClick={() => setActiveTab('card')}>{localize("卡片", "Cards")}</button>
      <button className={activeTab === 'reminders' ? 'active' : ''} aria-pressed={activeTab === 'reminders'} onClick={() => setActiveTab('reminders')}>{localize("提醒", "Reminders")}</button>
      <button className={activeTab === 'system' ? 'active' : ''} aria-pressed={activeTab === 'system'} onClick={() => setActiveTab('system')}>{localize("系统", "System")}</button>
    </nav>
    <section className="page-filter-region settings-filter-region" aria-label={localize("设置操作", "Settings actions")}>
      {activeTab === 'data' && <div className="settings-data-nav">
        {dataPages.map(([id, label]) => <button key={id} aria-pressed={id === dataPage}
          onClick={() => { setSettingsQuery(''); if (id !== dataPage) setDataManagementTab(id) }}>{label}</button>)}
      </div>}
      <input type="search" className="settings-search" aria-label={localize('搜索设置', 'Search settings')}
        placeholder={localize('搜索设置', 'Search settings')} value={settingsQuery}
        onChange={event => setSettingsQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') { event.stopPropagation(); setSettingsQuery('') }
          if (event.key === 'Enter' && matches.length && settingsQuery.trim()) openResult(matches[0])
        }} />
    </section>
    {settingsQuery.trim() ? <div className="settings-content-region settings-results">
      {!matches.length && <p role="status">{localize('没有匹配的设置', 'No matching settings')}</p>}
      {matches.map(item => <button key={item.title} onClick={() => openResult(item)}>{item.title}</button>)}
    </div> : <>
    {activeTab === 'data' ? <div key={dataManagementTab} className="settings-data-page settings-content-region">
      {dataPage === 'workspace' ? <>
      <div className="settings-panel">
        <div className="database-settings-row">
          <div className="workspace-loader">
            <label htmlFor="workspace-select">{localize("工作空间", "Workspace")}</label>
            <select id="workspace-select"
              data-tooltip={selectedRow && workspaceDetails(selectedRow.id, selectedRow.space.originDevice, selectedRow.space.createdAt)}
              className="settings-select workspace-select" value={selectedWorkspaceId || databaseInfo?.workspaceId || ''} disabled={backupExporting || switching || !databaseInfo}
              onChange={(event) => {
                const workspaceId = event.target.value
                setSelectedWorkspaceId(workspaceId)
                void switchDatabase(() => onUseDefault(workspaceId))
              }}>
              {databaseInfo?.workspaces.map((space) => <option value={space.id} key={space.id}>{localLabel(space.id)}</option>)}
            </select>
            {inactiveSelection ? <span className="settings-value" role="status">
              {switching ? localize('正在切换工作空间…', 'Switching workspace…') : formatLocalized(
                '所选空间未打开，当前仍在使用“{name}”。', 'The selected workspace is not open. Still using “{name}”.',
                { name: localizeGeneratedName(databaseInfo?.workspaceName || '', databaseInfo?.workspaces.find(item => item.id === databaseInfo.workspaceId)?.nameAutoGenerated) }
              )}
            </span> : workspaceSummaryError
              ? <span className="settings-value">{localize('暂时无法读取统计，请重新进入设置后重试', 'Workspace totals could not be loaded. Reopen Settings to try again.')}</span>
              : workspaceSummary
                ? <span className="settings-value">{workspaceSummary.projectCount} {localize("个项目 ·", "projects ·")}{workspaceSummary.boardCount} {localize("个看板 ·", "kanbans ·")}{workspaceSummary.cardCount} {localize("张卡片", " cards")}</span>
                : <span className="settings-value" aria-busy="true">{localize('正在统计…', 'Calculating totals…')}</span>}
          </div>
          <div className="database-actions">
            <div className="database-buttons">
              <button className="primary" onClick={(event) => {
                if (workspaceLimitReached()) return
                setWorkspaceDialogMode('create')
                setNewWorkspaceName('')
                setNewWorkspacePath(databaseInfo?.defaultWorkspaceDirectory || '')
                setNewWorkspaceAnchor(event.currentTarget.getBoundingClientRect())
              }} disabled={backupExporting || switching}>{localize("新建空间", "New workspace")}</button>
              <button onClick={() => void switchDatabase(onChoose)} disabled={backupExporting || switching}>{localize("从本地导入", "Import from local storage")}</button>
              <button onClick={() => void exportWorkspaceBackup()} disabled={backupExporting || switching || inactiveSelection || !databaseInfo}>
                {backupExporting ? localize('正在导出…', 'Exporting…') : localize('导出备份', 'Export backup')}
              </button>
              <button ref={remoteWorkspaceButtonRef} disabled={backupExporting || switching || syncConnectionBusy || !syncConnection?.configured}
                title={!syncConnection?.configured ? localize('请先连接云同步服务', 'Connect a cloud sync service first') : undefined}
                onClick={(event) => {
                  if (remoteWorkspaceAnchor) { closeRemoteList(); return }
                  setRemoteWorkspaceAnchor(event.currentTarget.getBoundingClientRect())
                  void loadRemoteWorkspaces()
                }}>{localize('从云端导入', 'Import from cloud')}</button>
              <button onClick={(event) => {
                const workspace = databaseInfo?.workspaces.find((space) => space.id === selectedWorkspaceId)
                setWorkspaceDialogMode('rename')
                setNewWorkspaceName(workspace ? localizeGeneratedName(workspace.name, workspace.nameAutoGenerated) : '')
                setNewWorkspaceAnchor(event.currentTarget.getBoundingClientRect())
              }} disabled={backupExporting || switching || !databaseInfo || selectedWorkspaceId !== databaseInfo.workspaceId}>{localize("重命名空间", "Rename workspace")}</button>
              <button className="danger" onClick={(event) => setWorkspaceDeleteAnchor(event.currentTarget.getBoundingClientRect())}
                disabled={backupExporting || switching || !databaseInfo || databaseInfo.workspaces.length <= 1}>{localize("移除空间", "Remove workspace")}</button>
              <button onClick={() => void revealWorkspace()} disabled={!databaseInfo || selectedWorkspaceId !== databaseInfo.workspaceId}>{localize("在 Finder 中显示", "Show in Finder")}</button>
            </div>
          </div>
          {databaseInfo && !inactiveSelection && <div className="workspace-backup-info">
            <strong>{localize('上次导出备份', 'Last backup export')}{' · '}{databaseInfo.lastBackupAt && Number.isFinite(Date.parse(databaseInfo.lastBackupAt))
              ? new Date(databaseInfo.lastBackupAt).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN')
              : localize('暂无记录', 'No record')}</strong>
            {backupDue(databaseInfo.lastBackupAt, selectedRow?.space.createdAt) &&
              <strong>{localize(' · 已超过 30 天，请及时备份。', ' · Over 30 days. Back up soon.')}</strong>}
            <br />{localize('请定期将 ZIP 备份另存到安全位置。备份可能包含未加密的隐私项目。', 'Keep regular ZIP backups in a separate safe location. Backups may contain unencrypted private projects.')}
            <br />{localize('同步会传播修改和删除，不能替代备份。首次开启同步、导入或恢复前请先备份。', 'Sync propagates edits and deletions. Keep a separate backup before first sync, import or restore.')}
          </div>}
          <div className="workspace-directory-info">
            <strong>{localize("工作空间目录", "Workspace folder")}</strong>
            <span className="database-path" title={databaseInfo?.workspaces.find((space) => space.id === selectedWorkspaceId)?.path || databaseInfo?.workspaceDirectory}>
              {databaseInfo?.workspaces.find((space) => space.id === selectedWorkspaceId)?.path || databaseInfo?.workspaceDirectory || localize('正在读取路径…', 'Reading path…')}
            </span>
            {databaseError && <span className="database-error">{databaseError}</span>}
          </div>
        </div>
        {newWorkspaceAnchor && createPortal(<aside className="workspace-create-popover app-floating-menu" ref={createWorkspaceRef}>
          <strong>{workspaceDialogMode === 'create' ? localize('新建工作空间', 'New workspace') : localize('重命名工作空间', 'Rename workspace')}</strong>
          <input autoFocus value={newWorkspaceName} maxLength={60} placeholder={localize("输入空间名称", "Enter workspace name")}
            onChange={(event) => setNewWorkspaceName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setNewWorkspaceAnchor(null)
              if (event.key === 'Enter' && newWorkspaceName.trim()) void submitWorkspaceDialog()
            }} />
          {workspaceDialogMode === 'create' && <div className="workspace-create-location">
            <div><small>{localize('保存位置', 'Save location')}</small><span title={newWorkspacePath}>{newWorkspacePath || databaseInfo?.defaultWorkspaceDirectory}</span></div>
            <button type="button" onClick={() => void chooseNewWorkspacePath()}>{localize('更换', 'Change')}</button>
          </div>}
          <footer><button onClick={() => setNewWorkspaceAnchor(null)}>{localize("取消", "Cancel")}</button><button className="confirm" disabled={!newWorkspaceName.trim()}
            onClick={() => void submitWorkspaceDialog()}>{workspaceDialogMode === 'create' ? localize('创建', 'Create') : localize('保存名称', 'Save name')}</button></footer>
        </aside>, document.body)}
        {remoteWorkspaceAnchor && createPortal(<aside ref={remoteWorkspacePopoverRef}
          className="workspace-create-popover remote-workspace-import-popover app-floating-menu" aria-label={localize('从云端导入工作空间', 'Import workspace from cloud')}>
          <strong>{localize('从云端导入工作空间', 'Import workspace from cloud')}</strong>
          <p>{localize('这是一次性下载。导入后，该空间通过底边栏同步按钮进行后续同步。', 'This is a one-time download. After import, use the bottom-bar sync button for that workspace.')}</p>
          {importBar}
          {remoteSyncWorkspacesLoading
            ? <div className="data-management-empty">{localize('正在读取云端空间…', 'Loading cloud workspaces…')}</div>
            : remoteListFailed ? <button onClick={() => void loadRemoteWorkspaces()}>{localize('重试', 'Retry')}</button>
            : <div className="remote-workspace-list">
              {remoteWorkspaceRows.length === 0
                ? <div className="data-management-empty">{localize('云端没有检测到任何工作空间', 'No workspaces were detected in cloud storage')}</div>
                : remoteWorkspaceRows.map(({ workspace, mapping, localWorkspace }) => <div className="remote-workspace-row" key={workspace.workspaceId}>
                    <div><strong data-tooltip={workspaceDetails(workspace.workspaceId, workspace.originDevice || localWorkspace?.originDevice, localWorkspace?.createdAt)}>{remoteLabel(workspace)}</strong>
                      <span>{mapping
                        ? formatLocalized('对应本地空间：{name}', 'Mapped to local workspace: {name}', {
                          name: localWorkspace ? localLabel(localWorkspace.id)
                            : localize('本地空间不可用', 'Local workspace unavailable')
                        })
                        : localize('未对应本地空间', 'Not mapped to a local workspace')}</span>
                    </div>
                    <div className="remote-workspace-actions">
                      {mapping && <button disabled={syncConnectionBusy || switching}
                        onClick={async () => {
                          closeRemoteList()
                          if (databaseInfo?.workspaceId !== mapping.workspaceId) await switchDatabase(() => onUseDefault(mapping.workspaceId))
                          if (!mapping.enabled) await toggleWorkspaceSync(mapping.workspaceId, true)
                        }}>{mapping.enabled ? localize('打开', 'Open') : localize('打开并开启同步', 'Open and enable sync')}</button>}
                      {!mapping && <button disabled={syncConnectionBusy}
                        onClick={() => void importRemoteWorkspace(workspace)}>{importing?.workspace.workspaceId === workspace.workspaceId
                        ? localize('正在导入…', 'Importing…') : localize('导入', 'Import')}</button>}
                      <button className="danger" disabled={syncConnectionBusy}
                        onClick={() => { closeRemoteList(); setSyncConnectionError(''); setRemoteWorkspaceDeleteTarget(workspace) }}>{localize('删除云端副本', 'Delete cloud copy')}</button>
                    </div>
                  </div>)}
            </div>}
          {syncConnectionError && <div className="sync-connection-error" role="alert">{syncConnectionError}</div>}
          <footer><button onClick={() => closeRemoteList()}>{localize('关闭', 'Close')}</button></footer>
        </aside>, document.body)}
        {remoteWorkspaceDeleteTarget && createPortal(<div className="modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !syncConnectionBusy) { setSyncConnectionError(''); setRemoteWorkspaceDeleteTarget(null) }
        }}><section className="remote-workspace-delete-dialog" role="alertdialog"
          aria-label={localize('确认删除云端副本', 'Confirm deleting cloud copy')}>
          <strong>{localize('确认删除云端副本', 'Confirm deleting cloud copy')}</strong>
          <p>{formatLocalized('将删除“{name}”在云端的全部同步数据，并停止本机对应空间的同步。本地工作空间和 SQLite 文件会保留。其他设备检测到删除记录后也会停止上传，避免旧数据重新创建该空间。',
            'This deletes all synced cloud data for “{name}” and stops syncing its mapped workspace on this device. Local workspaces and SQLite files are kept. Other devices will stop uploading after detecting the deletion marker, preventing stale data from recreating it.',
            { name: remoteLabel(remoteWorkspaceDeleteTarget) })}</p>
          <p className="remote-workspace-delete-warning">{localize('该操作无法通过 YishanKanban 撤销。请先确认已有独立备份。', 'This action cannot be undone in YishanKanban. Check your independent backup first.')}</p>
          {syncConnectionError && <div className="sync-connection-error" role="alert">{syncConnectionError}</div>}
          <footer><button disabled={syncConnectionBusy} onClick={() => { setSyncConnectionError(''); setRemoteWorkspaceDeleteTarget(null) }}>{localize('取消', 'Cancel')}</button>
            <button className="danger" disabled={syncConnectionBusy} onClick={() => void deleteRemoteWorkspace()}>{syncConnectionBusy
              ? localize('正在删除…', 'Deleting…') : localize('删除云端副本', 'Delete cloud copy')}</button></footer>
        </section></div>, document.body)}
        {workspaceDeleteAnchor && databaseInfo && createPortal(<aside className="workspace-create-popover workspace-delete-popover app-floating-menu" ref={deleteWorkspaceRef} role="alertdialog" aria-label={localize('确认移除工作空间', 'Confirm removing workspace')}>
          <strong>{localize('确认移除工作空间', 'Confirm removing workspace')}</strong>
          <p>{formatLocalized('只会从应用中移除“{name}”的登记信息，不会删除本地文件。之后仍可从原路径重新导入。', 'This only removes “{name}” from the app. Local files will not be deleted, and the workspace can be imported again from its original location.', { name: (() => { const workspace = databaseInfo.workspaces.find((space) => space.id === selectedWorkspaceId); return localLabel(workspace?.id || databaseInfo.workspaceId) })() })}</p>
          <footer><button onClick={() => setWorkspaceDeleteAnchor(null)}>{localize('取消', 'Cancel')}</button><button className="danger" disabled={switching}
            onClick={() => void confirmWorkspaceDeletion()}>{localize('移除', 'Remove')}</button></footer>
        </aside>, document.body)}
        {!remoteWorkspaceAnchor && importBar}
        {!remoteWorkspaceAnchor && !remoteWorkspaceDeleteTarget && syncConnectionError && <div className="sync-connection-error" role="alert">{syncConnectionError}</div>}
      </div>
      <div className="settings-panel sync-settings-page">
        <div className="settings-section-label workspace-sync-heading">
          <strong>{localize("云端同步", "Cloud sync")}</strong>
          <span>{!purchaseStatus.isPro ? localize('专业版', 'Pro')
            : !syncConnectionLoaded ? localize('正在读取', 'Loading')
            : !syncConnection?.configured ? localize('未连接', 'Not connected')
            : !currentWorkspaceSyncEnabled ? localize('仅保存在本机', 'Local only')
            : syncRuntime === 'syncing' ? localize('同步中', 'Syncing')
            : syncRuntime === 'failed' || syncStatus?.lastError ? localize('同步失败', 'Sync failed')
            : syncStatus?.unresolvedConflictCount ? localize('有待处理冲突', 'Conflicts pending')
            : syncStatus?.pendingUploadCount || syncStatus?.downloadedPendingCount || syncStatus?.retryingCount
              ? localize('有待同步变更', 'Changes pending') : localize('已开启', 'Enabled')}</span>
          {purchaseStatus.isPro && syncConnectionLoaded && syncConnectionMode !== 'edit' &&
            <div className="sync-inline-actions">
              <button type="button" disabled={syncConnectionBusy || switching} onClick={() => {
                if (selectedProviderIsConfigured) beginEditingSyncConnection()
                requestAnimationFrame(() => s3EndpointRef.current?.focus())
              }}>{selectedProviderIsConfigured ? localize('修改 S3 配置', 'Edit S3 settings') : localize('配置 S3', 'Configure S3')}</button>
            </div>}
          {syncToggle}
        </div>
        {!purchaseStatus.isPro ? <>
        <div className="settings-row purchase-settings-row">
          <div>
            <strong>{localize('云同步 · 专业版', 'Cloud sync · Pro')}</strong>
            <span>{isWindows()
              ? localize('云同步需要专业版。当前 Windows 测试版暂不支持购买或恢复专业版。', 'Cloud sync requires Pro. Pro purchases and restoration are unavailable in this Windows preview.')
              : localize('使用自备的 S3 存储同步数据。Mac 和 iPhone 需分别购买专业版，不含存储费用。',
              'Sync with your own S3 storage. Mac and iPhone require separate Pro purchases. Storage is not included.')}</span>
          </div>
          <div className="purchase-actions"><button className="secondary-button" onClick={() => setActiveTab('system')}>
            {localize('了解专业版', 'Explore Pro')}
          </button></div>
        </div>
        {syncConnection?.configured && <div className="settings-row">
          <span>{localize('同步已暂停，本地和远程文件均保留。', 'Sync is paused. Local and remote files are preserved.')}</span>
          <button className="secondary-button" onClick={() => void syncService.disconnect().then(setSyncConnection).catch(() =>
            onImportantNotice(localize('无法断开连接，请重试。', 'Could not disconnect. Please try again.')))}>
            {localize('断开连接', 'Disconnect')}
          </button>
        </div>}
        </> : <>
        {currentWorkspaceSyncManagement}
        {!syncConnectionLoaded ? <div className="data-management-empty">{localize('正在读取同步状态…', 'Loading sync status…')}</div> : <>
        <div className="settings-section-label">{localize('云端配置', 'Cloud configuration')}</div>
        <div className={`sync-connection-form${selectedProviderIsConfigured && syncConnectionMode !== 'edit' ? ' summary' : ''}`}>
          <div className="sync-service-type"><span>{localize('服务类型', 'Service type')}</span><SyncProviderMenu value={syncProviderType}
            disabled={syncConnectionBusy} onChange={(value) => {
              setSyncProviderType(value)
              setSyncConnectionMode('summary')
              setSyncConnectionError('')
            }} /></div>
          {selectedProviderConnection && syncConnectionMode !== 'edit' ? <>
            <div className="sync-folder-location"><strong title={selectedProviderConnection.location}>{selectedProviderConnection.location}</strong></div>
            <div className="sync-inline-actions">
              {selectedProviderConnection.details && <button className="secondary-button" disabled={syncConnectionBusy}
                onClick={() => setSyncConnectionMode((current) => current === 'view' ? 'summary' : 'view')}>{syncConnectionMode === 'view' ? localize('收起', 'Hide') : localize('查看', 'View')}</button>
              }
            </div>
            {syncConnectionMode === 'view' && selectedProviderConnection.details && <div className="sync-connection-details">
              <div><span>{localize('服务地址', 'Endpoint')}</span><strong>{selectedProviderConnection.details.endpoint || localize('AWS 默认地址', 'AWS default endpoint')}</strong></div>
              <div><span>{localize('区域', 'Region')}</span><strong>{selectedProviderConnection.details.region}</strong></div>
              <div><span>{localize('存储桶', 'Bucket')}</span><strong>{selectedProviderConnection.details.bucket}</strong></div>
              <div><span>{localize('路径前缀', 'Path prefix')}</span><strong>{selectedProviderConnection.details.prefix || localize('未设置', 'Not set')}</strong></div>
              <div><span>{localize('寻址方式', 'Addressing')}</span><strong>{selectedProviderConnection.details.pathStyle ? localize('路径样式', 'Path style') : localize('虚拟主机样式', 'Virtual-hosted style')}</strong></div>
              <div><span>{localize('访问密钥', 'Access key')}</span><strong>{selectedProviderConnection.details.accessKeyIdHint}</strong></div>
              <div><span>{localize('临时会话令牌', 'Session token')}</span><strong>{selectedProviderConnection.details.hasSessionToken ? localize('已设置', 'Configured') : localize('未设置', 'Not set')}</strong></div>
            </div>}
          </> : <>
              <label>{localize('服务地址（AWS 可留空）', 'Endpoint (empty for AWS)')}<input ref={s3EndpointRef} value={s3Endpoint} onChange={(event) => setS3Endpoint(event.target.value)} placeholder={localize('https://s3.example.com', 'https://s3.example.com')} /></label>
              <label>{localize('区域', 'Region')}<input value={s3Region} onChange={(event) => setS3Region(event.target.value)} /></label>
              <label>{localize('存储桶', 'Bucket')}<input value={s3Bucket} onChange={(event) => setS3Bucket(event.target.value)} /></label>
              <label>{localize('路径前缀', 'Path prefix')}<input value={s3Prefix} onChange={(event) => setS3Prefix(event.target.value)} /></label>
              <label>{localize('Access Key ID', 'Access Key ID')}<input value={s3AccessKeyId} autoComplete="off" onChange={(event) => setS3AccessKeyId(event.target.value)} /></label>
              <label>{localize('Secret Access Key', 'Secret Access Key')}<input type="password" value={s3SecretAccessKey} autoComplete="new-password" onChange={(event) => setS3SecretAccessKey(event.target.value)} /></label>
              <label>{localize('临时会话令牌（可选）', 'Session token (optional)')}<input type="password" value={s3SessionToken} autoComplete="new-password" onChange={(event) => setS3SessionToken(event.target.value)} /></label>
              <label className="sync-path-style"><input type="checkbox" checked={s3PathStyle} onChange={(event) => setS3PathStyle(event.target.checked)} />{localize('使用路径样式寻址', 'Use path-style addressing')}</label>
              {syncConnectionMode === 'edit' && <div className="sync-credential-edit-note">{localize('出于安全考虑，现有凭据不会显示。保存修改时请重新输入 Access Key 和 Secret Key。', 'For security, saved credentials are never displayed. Re-enter the Access Key and Secret Key to save changes.')}</div>}
              <div className="sync-connection-actions"><button disabled={syncConnectionBusy || !s3Region.trim() || !s3Bucket.trim() || !s3AccessKeyId.trim() || !s3SecretAccessKey.trim()}
                onClick={() => void connectS3Service()}>{syncConnectionMode === 'edit' ? localize('保存并验证', 'Save and verify') : localize('连接对象存储', 'Connect object storage')}</button>
                {syncConnectionMode === 'edit' && <button className="secondary-button" disabled={syncConnectionBusy}
                  onClick={() => { setSyncConnectionMode('summary'); setSyncConnectionError('') }}>{localize('取消', 'Cancel')}</button>}
                <span>{localize('凭据使用系统安全存储加密，只保存在此设备。', 'Credentials are encrypted by system secure storage and stay on this device.')}</span></div>
          </>}
        </div>
        </>}
        </>}
      </div>
      </>
      : <section className="data-management-section bottom-docked-surface">
        <nav className="data-management-tabs" aria-label={localize("数据管理分类", "Data management category")}>
          <button className={dataManagementTab === 'archived' ? 'active' : ''} onClick={() => setDataManagementTab('archived')}>{localize("已归档", "Archived")}</button>
          <button className={dataManagementTab === 'deleted' ? 'active' : ''} onClick={() => setDataManagementTab('deleted')}>{localize("已删除", "Deleted")}</button>
        </nav>
        <div className="data-management-list">
          {managedData.length > 0 && <div className={`data-management-header ${dataManagementTab === 'archived' ? 'with-project' : 'with-relations'}`}>
            <span>{localize("类型", "Type")}</span><span>{localize("名称", "Name")}</span><span>{localize("所属项目", "Project")}</span>{dataManagementTab === 'deleted' && <span>{localize("所属看板", "Kanban")}</span>}<span>{dataManagementTab === 'archived' ? localize('归档时间', 'Archived at') : localize('删除时间', 'Deleted at')}</span><span>{localize("操作", "Actions")}</span>
          </div>}
          {managedData.length === 0 && !managementReadFailed && !dataManagementHasMore && <div className="data-management-empty">{dataManagementTab === 'archived' ? localize('暂无已归档数据', 'No archived data') : localize('暂无已删除数据', 'No deleted data')}</div>}
          {visibleManagedData.map((item) => {
            const located = Boolean(locateTarget && item.entityType === locateTarget.type && item.id === locateTarget.id && highlightedLocateRequestId === locateTarget.requestId)
            return <div ref={(node) => { const key = `${item.entityType}-${item.id}`; if (node) dataManagementRowRefs.current.set(key, node); else dataManagementRowRefs.current.delete(key) }}
              className={`data-management-row ${dataManagementTab === 'archived' ? 'with-project' : 'with-relations'}${located ? ' data-located-target' : ''}`} key={JSON.stringify([item.type, item.id, item.noteTarget?.version, item.noteTarget?.revision])}>
            <span className={`data-kind ${item.type === '项目' ? 'project' : item.type === '看板' ? 'board' : item.type === '习惯' ? 'habit' : item.type === 'Tag' ? 'tag' : item.type === '笔记' ? 'note' : 'card'}`}>{dataTypeLabel(item.type)}</span>
            <div className="data-item-copy"><strong>{localizeGeneratedName(item.title, item.titleAutoGenerated)}</strong>{item.context && <span>{item.context}</span>}</div>
            <div className="data-relation-cell">
              {item.projectName && <><span title={localizeGeneratedName(item.projectName, item.projectNameAutoGenerated)}>{localizeGeneratedName(item.projectName, item.projectNameAutoGenerated)}</span>{item.projectStatus && <small className={`status-${item.projectStatus === '正常' ? 'active' : item.projectStatus === '已删除' ? 'deleted' : 'archived'}`}>{dataStatusLabel(item.projectStatus)}</small>}</>}
            </div>
            {dataManagementTab === 'deleted' && <div className="data-relation-cell">
              {item.boardName && <><span title={localizeGeneratedName(item.boardName, item.boardNameAutoGenerated)}>{localizeGeneratedName(item.boardName, item.boardNameAutoGenerated)}</span>{item.boardStatus && <small className={`status-${item.boardStatus === '正常' ? 'active' : item.boardStatus === '已删除' ? 'deleted' : 'archived'}`}>{dataStatusLabel(item.boardStatus)}</small>}</>}
            </div>}
            <time>{item.changedAt ? new Date(item.changedAt).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN', {
              year: 'numeric', month: '2-digit', day: '2-digit',
              hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
            }) : localize('时间未知', 'Unknown time')}</time>
            <div className="data-management-actions">
              <DataRestoreAction item={item} />
              {dataManagementTab === 'deleted' && item.permanentlyDelete && <DataPermanentDeleteAction item={item} />}
            </div>
          </div>})}
          {managementReadFailed
            ? <button type="button" onClick={() => loadManagementNext.current?.()}>{localize('重新加载', 'Retry')}</button>
            : locatedDataIndex < 0 && dataManagementHasMore && <AutoLoadMore className="cards-load-more project-level"
              resetKey={managementRowsRead} label={localize('正在加载更多数据', 'Loading more data')}
              onLoad={() => loadManagementNext.current?.()} />}
        </div>
      </section>}
    </div>
      : activeTab === 'display' ? <div className="settings-panel settings-content-region bottom-docked-surface">
        <section className="theme-settings-block">
          <div className="settings-row theme-selector-row">
            <div><strong>{localize("主题", "Theme")}</strong><span>{localize("配色、明暗模式和界面层次", "Colors, appearance and surfaces")}</span></div>
            <div className="theme-selector-control">
              <span className="theme-color-preview" style={{ background: themeSettings.activeThemeId === 'default'
                ? DEFAULT_THEME_PALETTE.color
                : themeSettings.activeThemeId === 'custom' ? themeSettings.customDraft.color
                  : themeSettings.themes.find((theme) => theme.id === themeSettings.activeThemeId)?.color || DEFAULT_THEME_PALETTE.color }} />
              <select className="settings-select" value={themeSettings.activeThemeId} onChange={(event) => selectTheme(event.target.value)}>
                <option value="default">{localize("默认主题", "Default theme")}</option>
                {themeSettings.themes.map((theme) => <option key={theme.id} value={theme.id}>{theme.title}</option>)}
                <option value="custom">{localize("新建自定义主题…", "New custom theme…")}</option>
              </select>
            </div>
          </div>
          <ThemeSummary settings={themeSettings} onCreate={onCreateTheme} onEdit={onEditTheme} onDelete={onDeleteTheme} />
        </section>
        <div className="settings-row"><div><strong>{localize("每行看板列数", "Kanbans per row")}</strong><span>{localize("项目主页同时展示的看板数量", "Number of kanbans shown together on the project page")}</span></div>
          <select className="settings-select" value={boardColumns} onChange={(event) => {
            const value = event.target.value === 'auto' ? 'auto' : Number(event.target.value)
            if (value === 'auto' && boardWidth === 'auto') {
              setDisplaySettingNotice(localize('看板个数和看板宽度不能同时设为自适应，请先将看板宽度改为固定宽度。', 'Kanban count and kanban width cannot both be automatic. Choose a fixed kanban width first.'))
              return
            }
            setDisplaySettingNotice('')
            onBoardColumnsChange(value)
          }}>
            <option value="auto">{localize("自适应", "Auto")}</option>
            {[3, 4, 5, 6, 7, 8].map((value) => <option key={value} value={value}>{value} {localize("列", "columns")}</option>)}
          </select>
        </div>
        <div className="settings-row"><div><strong>{localize("看板宽度", "Kanban width")}</strong><span>{localize("调整看板和卡片的横向空间", "Adjust the horizontal space for kanbans and cards")}</span></div>
          <select className="settings-select" value={boardWidth} disabled={import.meta.env.DEV && customBoardLayoutEnabled} onChange={(event) => {
            const value = event.target.value as 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide'
            if (value === 'auto' && boardColumns === 'auto') {
              setDisplaySettingNotice(localize('看板个数和看板宽度不能同时设为自适应，请先设置固定的每行看板列数。', 'Kanban count and kanban width cannot both be automatic. Choose a fixed number of kanban columns first.'))
              return
            }
            setDisplaySettingNotice('')
            onBoardWidthChange(value)
          }}>
            <option value="auto">{localize("自适应", "Auto")}</option><option value="narrow">{localize("窄", "Narrow")}</option><option value="medium">{localize("中", "Medium")}</option><option value="wide">{localize("宽", "Wide")}</option>
            <option value="extra-wide">{localize('超宽', 'Extra wide')}</option>
          </select>
        </div>
        {displaySettingNotice && <div className="settings-display-notice" role="alert">{displaySettingNotice}</div>}
        {import.meta.env.DEV && <div className="settings-row"><div><strong className="settings-checkbox-title"><input type="checkbox" checked={customBoardLayoutEnabled}
          onChange={(event) => onCustomBoardLayoutEnabledChange(event.target.checked)} />{localize('自定义看板布局参数', 'Custom kanban layout parameters')}</strong><span>{localize('启用后使用已保存的看板宽度、看板边距、卡片边距与间距、标题高度', 'When enabled, uses the saved kanban width, kanban gap, card inset and gap, and header height')}</span></div>
          <button type="button" className="secondary-button settings-compact-button" onClick={onOpenBoardLayoutTuner}>{localize('设置参数', 'Set parameters')}</button>
        </div>}
        <div className="settings-row"><div><strong>{localize("看板最大高度", "Maximum kanban height")}</strong><span>{localize("内容较少时自动收缩；拖拽看板下边缘可单独调整上限", "Shrinks to fit content; drag a kanban’s bottom edge to set its own limit")}</span></div>
          <select className="settings-select" value={boardHeight} onChange={(event) => onBoardHeightChange(event.target.value as 'small' | 'medium' | 'large' | 'extra-large')}>
            <option value="small">{localize("小", "Small")}</option><option value="medium">{localize("中", "Medium")}</option>
            <option value="large">{localize("大", "Large")}</option><option value="extra-large">{localize("超大", "Extra large")}</option>
          </select>
        </div>
        <div className="settings-row"><div><strong>{localize("字体大小", "Text size")}</strong><span>{localize("调整应用内文字的整体显示大小", "Adjust text size throughout the app")}</span></div>
          <select className="settings-select" value={fontSize} onChange={(event) => onFontSizeChange(event.target.value as 'small' | 'medium' | 'large' | 'extra-large')}>
            <option value="small">{localize("小", "Small")}</option><option value="medium">{localize("中", "Medium")}</option><option value="large">{localize("大", "Large")}</option><option value="extra-large">{localize("超大", "Extra large")}</option>
          </select>
        </div>
      </div>
      : activeTab === 'shortcuts' ? <div className="shortcut-panels settings-content-region">
        <section className="settings-panel shortcut-section shortcut-board">
          <header className="shortcut-section-title"><strong>{localize("全局快捷键", "Global shortcuts")}</strong><span>{localize("在其他应用中也可以使用", "Available while using other apps")}</span></header>
          <div className="settings-row shortcut-settings-row"><div><strong>{localize("快速添加到收件箱", "Quick Add to Inbox")}</strong><span>{localize("唤醒快速添加对话框，无需打开应用主界面", "Open Quick Add without opening the main window")}</span></div>
            <div className="shortcut-control-wrap">
              <button ref={shortcutButtonRef} className={capturingShortcut ? 'shortcut-capture active' : 'shortcut-capture'}
                onClick={() => { if (!capturingShortcut) void beginShortcutCapture() }}
                onKeyDown={(event) => { if (capturingShortcut) void captureShortcut(event) }}
                onBlur={() => { if (capturingShortcut) void cancelShortcutCapture() }}>
                {capturingShortcut ? localize('请按新的组合键…', 'Press a new key combination…') : formatShortcut(inboxShortcut)}
              </button>
              {!capturingShortcut && canonicalShortcut(inboxShortcut) !== canonicalShortcut(desktopShortcuts().inbox) &&
                <button type="button" className="shortcut-reset" onClick={() => void resetInboxShortcut()}>{localize("恢复默认", "Restore default")}</button>}
              {shortcutError && <span className="shortcut-error">{shortcutError}</span>}
            </div>
          </div>
        </section>
        <section className="settings-panel shortcut-section shortcut-board">
          <header className="shortcut-section-title"><strong>{localize("应用内快捷键", "In-app shortcuts")}</strong><span>{localize("点击快捷键后，直接按下新的组合键", "Select a shortcut, then press the new key combination")}</span></header>
          {shortcutEntries.map(([key, title, description, indexedMaximum]) =>
            <div id={`settings-shortcut-${key}`} className="settings-row shortcut-settings-row" key={key}>
              <div><strong>{title}</strong><span>{description}</span></div>
              <div className="shortcut-control-wrap">
                <button type="button" className={capturingAppShortcut === key ? 'shortcut-capture active' : 'shortcut-capture'}
                  onClick={() => { setCapturingAppShortcut(key); setAppShortcutError('') }}
                  onKeyDown={(event) => { if (capturingAppShortcut === key) captureAppShortcut(event, key, indexedMaximum) }}
                  onBlur={() => { if (capturingAppShortcut === key) { setCapturingAppShortcut(null); setAppShortcutError('') } }}>
                  {capturingAppShortcut === key ? (indexedMaximum ? formatLocalized('请按组合键 + 1…{maximum}', 'Press a key combination + 1…{maximum}', { maximum: indexedMaximum }) : localize('请按新的组合键…', 'Press a new key combination…'))
                    : indexedMaximum ? formatIndexedShortcut(appShortcuts[key], indexedMaximum) : formatShortcut(appShortcuts[key])}
                </button>
                {capturingAppShortcut !== key && canonicalShortcut(appShortcuts[key]) !== canonicalShortcut(desktopShortcuts()[key]) &&
                  <button type="button" className="shortcut-reset" onClick={() => {
                    setAppShortcutError('')
                    onAppShortcutChange(key, desktopShortcuts()[key])
                  }}>{localize("恢复默认", "Restore default")}</button>}
                {capturingAppShortcut === key && appShortcutError && <span className="shortcut-error">{appShortcutError}</span>}
              </div>
            </div>)}
        </section>
      </div>
      : activeTab === 'system' ? <div className="settings-panel settings-content-region bottom-docked-surface">
        <div className="settings-section-label">{localize("专业版", "Pro")}</div>
        <div className="settings-row purchase-settings-row"><div><strong>{purchaseStatus.isPro ? localize('专业版已解锁', 'Pro unlocked') : localize('免费版', 'Free edition')}</strong>
          <span>{purchaseStatus.isPro
            ? isWindows()
              ? localize('工作空间、项目和卡片不限量', 'Unlimited workspaces, projects and cards')
              : localize('Mac 专业版 · 工作空间、项目和卡片不限量', 'Pro for Mac · Unlimited workspaces, projects and cards')
            : localize('2 个工作空间 · 每空间 3 个项目 · 卡片不限量', '2 workspaces · 3 projects per workspace · Unlimited cards')}</span>
          {!purchaseStatus.isPro && <span>{isWindows()
            ? localize('每个项目 5 个看板，每个空间 3 个活跃习惯。云同步和新建隐私空间需要专业版。', '5 kanbans per project and 3 active habits per workspace. Cloud sync and new private spaces require Pro.')
            : localize('每个项目 5 个看板，每个空间 3 个活跃习惯。隐私空间和云同步需单独购买本平台专业版。', '5 kanbans per project and 3 active habits per workspace. Private space and sync require Pro on this platform.')}</span>}
          {!purchaseStatus.isPro && !purchaseStatus.available && <span>{isWindows()
            ? localize('当前 Windows 测试版暂不支持购买或恢复专业版。', 'Pro purchases and restoration are unavailable in this Windows preview.')
            : localize('购买功能仅在 Mac App Store 构建中可用', 'Purchases are available only in the Mac App Store build')}</span>}
          {purchaseError || purchaseStatus.error ? <em className="purchase-error">{purchaseError || purchaseStatus.error}</em> : null}</div>
          {!isWindows() && <div className="purchase-actions">
            {!purchaseStatus.isPro && <button className="primary-button" disabled={purchaseBusy || !purchaseStatus.available || !purchaseStatus.canMakePayments}
              onClick={() => void runPurchase('buy')}>{purchaseStatus.state === 'purchasing' ? localize('购买处理中…', 'Purchasing…')
                : purchaseStatus.formattedPrice ? formatLocalized('买断 Mac 专业版 · {price}', 'Buy Pro for Mac · {price}', { price: purchaseStatus.formattedPrice }) : localize('买断 Mac 专业版', 'Buy Pro for Mac')}</button>}
            <button className="secondary-button" disabled={purchaseBusy || !purchaseStatus.available || purchaseStatus.state === 'restoring'}
              onClick={() => void runPurchase('restore')}>{purchaseStatus.state === 'restoring' ? localize('正在恢复…', 'Restoring…') : localize('恢复购买', 'Restore purchases')}</button>
          </div>}
        </div>
        <DeviceAbout />
        {!isWindows() && <SupportDeveloper status={purchaseStatus} />}
        <h3>{localize('法律与隐私', 'Legal and privacy')}</h3>
        <LegalDocuments language={language} />
        <div className="settings-row"><div><strong>{localize("语言", "Language")}</strong></div>
          <select className="settings-select" value={language} onChange={(event) => onLanguageChange(event.target.value as 'zh-CN' | 'en')}>
            <option value="zh-CN">{NATIVE_LANGUAGE_NAMES['zh-CN']}</option><option value="en">{NATIVE_LANGUAGE_NAMES.en}</option>
          </select>
        </div>
      </div>
      : activeTab === 'reminders' ? <div key="reminders" className="settings-panel settings-content-region bottom-docked-surface">
        <div className="settings-section-label">{localize('系统提醒', 'System reminders')}</div>
        <div className="settings-row"><div><strong>{isWindows() ? localize('Windows 通知', 'Windows notifications') : localize('macOS 通知权限', 'macOS notification permission')}</strong><span>{!reminderSystemStatus
          ? localize('正在检查系统通知状态…', 'Checking the system notification status…')
          : isWindows()
            ? reminderSystemStatus.schedulingFailed
              ? localize('部分通知未能显示，将自动重试。请检查 Windows 通知设置。', 'Some notifications could not be shown and will retry. Check Windows notification settings.')
            : reminderSystemStatus.supported
              ? localize('请在 Windows 设置中允许移山看板发送通知。', 'Allow Yishan Kanban to send notifications in Windows Settings.')
              : localize('当前系统不支持桌面通知。', 'Desktop notifications are unavailable on this system.')
          : reminderSystemStatus.authorization === 'denied'
            ? localize('系统通知已关闭，提醒会保留为待投递，不会被误记为已发送。', 'System notifications are off. Reminders remain pending instead of being marked as delivered.')
            : reminderSystemStatus.canDeliver
              ? reminderSystemStatus.schedulingFailed
                ? localize('通知权限正常，部分提醒未能安排，应用会自动重试。', 'Notifications are allowed. Some reminders could not be scheduled and will retry automatically.')
                : localize('已允许系统通知。', 'System notifications are allowed.')
              : reminderSystemStatus.authorization === 'not_determined'
                ? localize('尚未授权系统通知。', 'System notification permission has not been requested yet.')
                : localize('当前无法确认通知权限，请检查系统设置。', 'Notification permission could not be confirmed. Check System Settings.')}</span></div>
          {reminderSystemStatus?.authorization === 'not_determined'
            ? <button className="secondary-button settings-compact-button" disabled={reminderPermissionBusy}
              onClick={() => void enableReminderNotifications()}>{localize('启用提醒', 'Enable reminders')}</button>
            : isWindows() || reminderSystemStatus?.authorization === 'denied'
              ? <button className="secondary-button settings-compact-button"
                onClick={() => void window.api.openReminderSystemSettings()}>{localize('打开系统设置', 'Open System Settings')}</button>
              : null}
        </div>
        <div className="settings-section-label">{localize("默认提醒", "Default reminders")}</div>
        {([
          ['defaultStartReminderMinutes', localize('默认开始提醒', 'Default start reminder'), defaultStartReminderMinutes],
          ['defaultDueReminderMinutes', localize('默认截止提醒', 'Default due reminder'), defaultDueReminderMinutes]
        ] as const).map(([key, label, minutes]) => <div className="settings-row" key={key}>
          <div><strong>{label}</strong><span>{key === 'defaultStartReminderMinutes'
            ? localize('普通任务新增开始时间时自动添加，保留已有的开始提醒。', 'Applied when a task gets a start time. Existing start reminders take priority.')
            : localize('普通任务新增截止时间时自动添加，保留已有的截止提醒。', 'Applied when a task gets a due time. Existing due reminders take priority.')}</span></div>
          <select className="settings-select" aria-label={label} value={minutes} onChange={(event) => {
            const value = Number(event.target.value)
            onReminderDefaultChange(key, value)
            if (value >= 0 && reminderSystemStatus?.authorization === 'not_determined') void enableReminderNotifications()
          }}>
            {DEFAULT_REMINDER_CHOICES.map((value) => <option key={value} value={value}>
              {value < 0 ? localize('不提醒', 'Off') : value === 0 ? localize('准时', 'On time')
                : value === 1440 ? localize('提前 1 天', '1 day before')
                  : value >= 60 ? localize(`提前 ${value / 60} 小时`, value === 60 ? '1 hour before' : '2 hours before')
                    : localize(`提前 ${value} 分钟`, `${value} min before`)}
            </option>)}
          </select>
        </div>)}
        <div id="settings-notifications" className="settings-section-label">{localize("本机通知", "Notifications on this Mac")}</div>
        {([
          ['hideTitle', localize('隐藏通知中的任务标题', 'Hide task titles in notifications')],
          ['group', localize('合并同一时刻的提醒', 'Group simultaneous reminders')],
          ['quiet', localize('勿扰时段', 'Quiet hours')]
        ] as const).map(([key, label]) => <label className="settings-row" key={key}>
          <div><strong>{label}</strong><span>{key === 'quiet'
            ? localize('结束后汇总提醒，起止时间相同则不生效', 'Deliver a summary afterwards. Equal times disable quiet hours.')
            : localize('仅影响本机后续通知', 'Applies to future notifications on this Mac')}</span></div>
          <input type="checkbox" aria-label={label} checked={notifications[key]}
            onChange={(event) => onNotificationsChange({ ...notifications, [key]: event.target.checked })} />
        </label>)}
        {notifications.quiet && <div className="settings-row">
          <strong>{localize('本地时间', 'Local time')}</strong>
          <div>{(['start', 'end'] as const).map((key) => <label key={key}>
            {key === 'start' ? localize('从', 'From') : localize('至', 'To')}
            <input type="time" value={notifications[key]} onChange={(event) => {
              if (event.target.value) onNotificationsChange({ ...notifications, [key]: event.target.value })
            }} />
          </label>)}</div>
        </div>}
      </div>
      : <div key="card" className="settings-panel settings-content-region bottom-docked-surface">
        <div className="settings-section-label">{localize("普通卡片", "Regular cards")}</div>
        <div className="settings-row"><div><strong>{localize("普通卡片默认开始时间", "Default start time for regular cards")}</strong><span>{localize("新设置卡片开始时间时使用", "Used when adding a start time to a card")}</span></div>
          <input className="settings-time-input" type="time" value={defaultStartTime}
            onChange={(event) => { if (event.target.value) onDefaultStartTimeChange(event.target.value) }} />
        </div>
        <div className="settings-row"><div><strong>{localize("默认截止时间", "Default due time")}</strong><span>{localize("新设置卡片截止时间时使用", "Used when adding a due time to a card")}</span></div>
          <input className="settings-time-input" type="time" value={defaultDueTime}
            onChange={(event) => { if (event.target.value) onDefaultDueTimeChange(event.target.value) }} />
        </div>
        <div className="settings-section-label">{localize('习惯', 'Habits')}</div>
        <label className="settings-row">
          <div><strong>{localize('允许未来打卡', 'Allow future check-ins')}</strong>
            <span>{localize('仅限计划内的日期，统计仍截至今天。', 'Only scheduled dates are eligible. Statistics include records through today.')}</span>
          </div>
          <input type="checkbox" checked={allowFutureHabitCheckins} onChange={event => onFutureHabitCheckinsChange(event.target.checked)} />
        </label>
        <div id="settings-repeat" className="settings-section-label">{localize("重复卡片设置", "Recurring card settings")}</div>
        <div className="settings-row"><div><strong>{localize("允许提前结束的数量", "Early completion limit")}</strong><span>{localize("超过该数量即不再生成新的未来实例", "Stop generating new future instances after this limit is exceeded")}</span></div>
          <RecurrenceNumberInput min={0} max={100} value={repeatEarlyCompletionLimit} onChange={onRepeatEarlyCompletionLimitChange} />
        </div>
        <div className="settings-row"><div><strong>{localize("默认开始时间（小时）", "Default start time (hourly)")}</strong><span>{localize("小时周期按卡片触发小时的指定分钟开始，可选 0–59", "Hourly tasks start at the selected minute of the occurrence hour (0–59)")}</span></div>
          <label className="settings-number-with-unit">
            <RecurrenceNumberInput min={0} max={59} value={repeatHourlyStartMinute} onChange={onRepeatHourlyStartMinuteChange} />
            <span>{localize("分钟", "minutes")}</span>
          </label>
        </div>
        <div className="settings-row"><div><strong>{localize("默认开始时间（天、周、月）", "Default start time (daily, weekly, monthly)")}</strong><span>{localize("天、周、月按卡片触发当天的此时间开始", "Daily, weekly, and monthly tasks start at this time on the occurrence day")}</span></div>
          <input className="settings-time-input" type="time" value={repeatDefaultStartTime}
            onChange={(event) => { if (event.target.value) onRepeatDefaultStartTimeChange(event.target.value) }} />
        </div>
        <div className="settings-row"><div><strong>{localize("默认执行时长（小时任务）", "Default duration (hourly tasks)")}</strong><span>{localize("新建小时重复任务时使用", "Used for new hourly repeating tasks")}</span></div>
          <label className="settings-number-with-unit">
            <RecurrenceNumberInput min={1} max={1440} value={repeatHourlyDurationMinutes} onChange={onRepeatHourlyDurationMinutesChange} />
            <span>{localize("分钟", "minutes")}</span>
          </label>
        </div>
        <div className="settings-row"><div><strong>{localize("默认执行时长（天、周、月任务）", "Default duration (daily, weekly, monthly tasks)")}</strong><span>{localize("新建天、周、月重复任务时使用", "Used for new daily, weekly, and monthly repeating tasks")}</span></div>
          <label className="settings-number-with-unit">
            <RecurrenceNumberInput min={1} max={744} value={repeatLongDurationHours} onChange={onRepeatLongDurationHoursChange} />
            <span>{localize("小时", "hours")}</span>
          </label>
        </div>
        <div id="settings-focus" className="settings-section-label">{localize("推进", "Focus")}</div>
        <div className="settings-row"><div><strong>{localize("单次推进时长", "Focus timer duration")}</strong><span>{localize("设置每次推进的默认时长", "Set the default duration of a focus session")}</span></div>
          <select className="settings-select" value={focusDurationMinutes}
            onChange={(event) => onFocusDurationChange(Math.min(120, Math.max(10, Number(event.target.value))))}>
            {focusDurationOptions(focusDurationMinutes).map((minutes) => <option key={minutes} value={minutes}>{minutes === 120
              ? localize('120 分钟（2 小时）', '120 minutes (2 hours)')
              : formatLocalized('{minutes} 分钟', '{minutes} minutes', { minutes })}</option>)}
          </select>
        </div>
        <div className="settings-row"><div><strong>{isWindows() ? localize('任务栏推进进度', 'Taskbar focus progress') : localize("Dock 推进提示", "Dock focus indicator")}</strong><span>{isWindows() ? localize('在任务栏图标上显示推进进度和暂停状态', 'Show focus progress and pause status on the taskbar icon') : localize("推进时在 macOS Dock 图标显示剩余时间", "Show remaining focus time on the macOS Dock icon")}</span></div>
          <button className={dockTimerEnabled ? 'switch-control active' : 'switch-control'} role="switch" aria-checked={dockTimerEnabled}
            onClick={() => onDockTimerChange(!dockTimerEnabled)}><span /></button>
        </div>
        <div className="settings-row"><div><strong>{isWindows() ? localize('系统托盘推进提示', 'System tray focus indicator') : localize("状态栏推进提示", "Menu bar focus indicator")}</strong><span>{isWindows() ? localize('悬停查看任务和计时，右键管理推进', 'Hover for the task and timer. Right-click for focus controls.') : localize("推进时在 macOS 状态栏显示剩余时间", "Show remaining focus time in the macOS menu bar")}</span></div>
          <button className={statusBarTimerEnabled ? 'switch-control active' : 'switch-control'} role="switch" aria-checked={statusBarTimerEnabled}
            onClick={() => onStatusBarTimerChange(!statusBarTimerEnabled)}><span /></button>
        </div>
      </div>}
    </>}
  </section>
}
