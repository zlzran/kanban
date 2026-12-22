import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { acceleratorFromEvent, canonicalShortcut, formatIndexedShortcut, formatShortcut, indexedShortcutMatches, normalizeIndexedShortcut } from '../../utils/shortcuts'
import type { ActiveWorkspaceCounts, DataManagementItem, DataManagementLocateTarget, DataManagementRecord, PermanentDeletionImpact, ReminderSystemStatus, RemoteSyncWorkspace, SyncConflictItem, SyncConnectionInfo, SyncProviderType, SyncStatusSummary, WorkspaceSnapshotInfo, WorkspaceSyncSetting } from '../../../../shared/types'
import { DEFAULT_SHORTCUTS, DEFAULT_THEME_PALETTE } from '../../../../shared/constants'
import { normalizeThemePalette } from '../../../../shared/normalizers'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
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
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8, width: 180 })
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
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  const toggle = (): void => {
    if (disabled) return
    if (open) { setOpen(false); return }
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setPosition({
      left: Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - rect.width - 8)),
      top: rect.bottom,
      width: rect.width
    })
    setOpen(true)
  }

  return <span className="sync-provider-menu">
    <button ref={triggerRef} type="button" className={`sync-provider-trigger${open ? ' open' : ''}`}
      disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
      <span>{selectedLabel}</span><i aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={menuRef} className="sync-provider-popover app-floating-menu app-floating-menu-portal"
      style={position} role="menu" aria-label={localize('服务类型', 'Service type')} onPointerDown={(event) => event.stopPropagation()}>
      {options.map((option) => <button type="button" role="menuitemradio" aria-checked={option.value === value}
        className={option.value === value ? 'selected' : ''} key={option.value}
        onClick={() => { onChange(option.value); setOpen(false) }}>{option.label}</button>)}
    </div>, document.body)}
  </span>
}

const dataTypeLabel = (type: DataManagementItem['type']): string => ({
  项目: localize('项目', 'Project'), 看板: localize('看板', 'Board'), 卡片: localize('卡片', 'Card'), 习惯: localize('习惯', 'Habit'), Tag: 'Tag'
})[type]
const dataStatusLabel = (status: DataManagementItem['projectStatus']): string => ({
  '': '', 正常: localize('正常', 'Active'), 已归档: localize('已归档', 'Archived'), 已删除: localize('已删除', 'Deleted')
})[status]

function hexToRgb(color: string): { r: number; g: number; b: number } {
  const normalized = /^#[0-9a-f]{6}$/i.test(color) ? color.slice(1) : DEFAULT_THEME_PALETTE.color.slice(1)
  return { r: Number.parseInt(normalized.slice(0, 2), 16), g: Number.parseInt(normalized.slice(2, 4), 16), b: Number.parseInt(normalized.slice(4, 6), 16) }
}

function rgbToHex(r: number, g: number, b: number): string {
  const channel = (value: number): string => Math.min(255, Math.max(0, Math.round(value))).toString(16).padStart(2, '0')
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

function DataRestoreAction({ item }: { item: DataManagementItem }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); return }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 250
    const estimatedHeight = item.restoreBlockedMessage ? 116 : 126
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width))
    const below = rect.bottom + 6
    const top = below + estimatedHeight <= window.innerHeight - 8 ? below : Math.max(8, rect.top - estimatedHeight - 6)
    setPosition({ left, top })
    setOpen(true)
  }

  return <div className="data-restore-action" ref={containerRef}>
    <button ref={buttonRef} className="data-restore-button" onClick={toggle}>{localize("恢复", "Restore")}</button>
    {open && createPortal(<div ref={popoverRef} className="data-restore-popover" style={position} role="alertdialog"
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
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const displayedItemTitle = localizeGeneratedName(item.title, item.titleAutoGenerated)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    const closeOnViewportChange = (): void => setOpen(false)
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('resize', closeOnViewportChange)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('resize', closeOnViewportChange)
    }
  }, [open])

  function toggle(): void {
    if (open) { setOpen(false); setVerificationValue(''); return }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.min(340, window.innerWidth - 16)
    const estimatedHeight = 260
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width))
    const below = rect.bottom + 6
    const top = below + estimatedHeight <= window.innerHeight - 8 ? below : Math.max(8, rect.top - estimatedHeight - 6)
    setPosition({ left, top })
    setOpen(true)
    setImpact(null)
    setImpactError(false)
    const type = item.type === '项目' ? 'project' : item.type === '看板' ? 'board' : item.type === '卡片' ? 'card' : item.type === '习惯' ? 'habit' : 'tag'
    void workspaceRepository.loadPermanentDeletionImpact(type, item.id).then(setImpact).catch(() => setImpactError(true))
  }

  const consequence = item.type === '项目' ? localize('该项目及其所有看板、卡片都会被永久删除。', 'This project and all of its boards and cards will be permanently deleted.')
    : item.type === '看板' ? localize('该看板及其中的所有卡片都会被永久删除。', 'This board and all of its cards will be permanently deleted.')
      : item.type === '习惯' ? localize('该习惯及其全部打卡记录都会被永久删除。', 'This habit and all of its check-in records will be permanently deleted.')
        : item.type === 'Tag' ? localize('该 Tag 会被永久删除，并从所有卡片中移除关联。', 'This tag will be permanently deleted and removed from all cards.')
        : localize('该卡片及其所有子卡片都会被永久删除。', 'This card and all of its child cards will be permanently deleted.')
  const requiresVerification = (impact?.totalCardCount || 0) > 10
  const boardNames = impact?.boardNames.map((name) => `“${deletionImpactBoardName(name)}”`).join(localize('、', ', ')) || ''
  const omittedBoardCount = impact ? Math.max(0, impact.boardCount - impact.boardNames.length) : 0
  const impactDescription = impact ? item.type === '习惯' ? '' : `${item.type === '项目' || item.type === 'Tag'
    ? `${formatLocalized('涉及看板：{count} 个', 'Kanbans affected: {count}', { count: impact.boardCount })}${boardNames ? `\n${boardNames}${omittedBoardCount ? formatLocalized('等 {count} 个', ' and {count} more', { count: omittedBoardCount }) : ''}` : ''}\n`
    : ''}${formatLocalized(
      '卡片总数：{total} 张\n去重后卡片数：{unique} 张（重复任务按 1 张计算）',
      'Total cards: {total}\nUnique cards: {unique} (recurring tasks count as one)',
      { total: impact.totalCardCount, unique: impact.uniqueCardCount }
    )}` : ''

  useLayoutEffect(() => {
    if (!open) return
    const anchor = buttonRef.current?.getBoundingClientRect()
    const popover = popoverRef.current?.getBoundingClientRect()
    if (!anchor || !popover) return
    const gutter = 8
    const gap = 6
    const left = Math.min(window.innerWidth - popover.width - gutter, Math.max(gutter, anchor.right - popover.width))
    const below = anchor.bottom + gap
    const top = below + popover.height <= window.innerHeight - gutter
      ? below
      : Math.max(gutter, anchor.top - popover.height - gap)
    setPosition((current) => current.left === left && current.top === top ? current : { left, top })
  }, [open, item.id, requiresVerification])

  return <div className="data-delete-action" ref={containerRef}>
    <button ref={buttonRef} className="data-delete-button" onClick={toggle}>{localize("彻底删除", "Delete permanently")}</button>
    {open && createPortal(<div ref={popoverRef} className="data-delete-popover" style={position} role="alertdialog"
      aria-label={formatLocalized('确认彻底删除{type}', 'Confirm permanently deleting {type}', { type: dataTypeLabel(item.type) })} onPointerDown={(event) => event.stopPropagation()}>
      <strong>{formatLocalized('确认彻底删除{type}', 'Confirm permanently deleting {type}', { type: dataTypeLabel(item.type) })}</strong>
      <p>{consequence}{'\n\n'}{impactError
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

export function ThemeEditorPopover({ palette, initialTitle, editing, onChange, onCancel, onSave }: {
  palette: ThemePalette
  initialTitle: string
  editing: boolean
  onChange: (palette: ThemePalette) => void
  onCancel: () => void
  onSave: (title: string) => void
}): React.JSX.Element {
  const [title, setTitle] = useState(initialTitle)
  const [notice, setNotice] = useState('')
  const rgb = hexToRgb(palette.color)

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onCancel])

  function update(patch: Partial<ThemePalette>): void {
    setNotice('')
    onChange(normalizeThemePalette({ ...palette, ...patch }))
  }

  function updateChannel(channel: 'r' | 'g' | 'b', value: number): void {
    const next = { ...rgb, [channel]: Math.min(255, Math.max(0, Number(value) || 0)) }
    update({ color: rgbToHex(next.r, next.g, next.b) })
  }

  function submit(): void {
    if (!title.trim()) {
      setNotice(localize('请输入主题名称', 'Enter a theme name'))
      return
    }
    onSave(title)
  }

  return createPortal(<aside className="theme-floating-editor" role="dialog" aria-label={editing ? localize('编辑主题', 'Edit theme') : localize('新建自定义主题', 'New custom theme')}>
    <header><div><strong>{editing ? localize('编辑主题', 'Edit theme') : localize('自定义主题', 'Custom theme')}</strong><span>{localize("调整后可在项目页面实时预览", "Changes are previewed live on the project page")}</span></div>
      <button type="button" className="icon-button" onClick={onCancel} aria-label={localize("关闭", "Close")}>×</button></header>
    <div className="theme-editor">
      <div className="theme-color-editor">
        <label className="theme-color-well" title={localize("选择主题颜色", "Choose theme color")}><input type="color" value={palette.color}
          onChange={(event) => update({ color: event.target.value })} /><span style={{ background: palette.color }} /></label>
        <span className="theme-hex-value">{palette.color.toUpperCase()}</span>
        {(['r', 'g', 'b'] as const).map((channel) => <label className="theme-rgb-channel" key={channel}>
          <span>{channel.toUpperCase()}</span><input type="number" min="0" max="255" value={rgb[channel]}
            onChange={(event) => updateChannel(channel, Number(event.target.value))} />
        </label>)}
      </div>
      <div className="theme-brightness-controls">
        {([['projectBrightness', localize('项目', 'Project')], ['boardBrightness', localize('看板', 'Board')], ['cardBrightness', localize('卡片', 'Card')]] as const).map(([key, label]) => <label key={key}>
          <span>{label}</span><input type="range" min="60" max="100" step="1" value={palette[key]}
            onChange={(event) => update({ [key]: Number(event.target.value) })} /><strong>{palette[key]}</strong>
        </label>)}
      </div>
      <div className="theme-save-row">
        <input autoFocus type="text" maxLength={30} value={title} placeholder={localize("输入主题名称", "Enter theme name")}
          onChange={(event) => { setTitle(event.target.value); setNotice('') }} onKeyDown={(event) => { if (event.key === 'Enter') submit() }} />
        {notice && <span className="theme-save-notice">{notice}</span>}
      </div>
    </div>
    <footer><button type="button" onClick={onCancel}>{localize("取消", "Cancel")}</button><button type="button" className="primary" onClick={submit}>{editing ? localize('保存修改', 'Save changes') : localize('保存主题', 'Save theme')}</button></footer>
  </aside>, document.body)
}

const SETTINGS_TABS = ['data', 'display', 'shortcuts', 'card', 'system'] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]
export type DataManagementTab = 'archived' | 'deleted'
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

export function SettingsPage({ workspaceSummary, workspaceSummaryHidden, workspaceSummaryError, hiddenProjectIds, switching, purchaseStatus, locateTarget, requestedLocation, onLocationChange, onCreate, onChoose, onUseDefault, onDeleteWorkspace, onOpenBoardLayoutTuner, language, boardColumns, boardWidth, customBoardLayoutEnabled, boardHeight, fontSize, themeSettings, dockTimerEnabled, statusBarTimerEnabled, focusDurationMinutes, defaultStartTime, defaultDueTime, repeatDefaultStartTime, repeatHourlyStartMinute, repeatHourlyDurationMinutes, repeatLongDurationHours, repeatEarlyCompletionLimit, inboxShortcut, appShortcuts, onLanguageChange, onBoardColumnsChange, onBoardWidthChange, onCustomBoardLayoutEnabledChange, onBoardHeightChange, onFontSizeChange, onThemeSettingsChange, onCreateTheme, onEditTheme, onDeleteTheme, onDockTimerChange, onStatusBarTimerChange, onFocusDurationChange, onDefaultStartTimeChange, onDefaultDueTimeChange, onRepeatDefaultStartTimeChange, onRepeatHourlyStartMinuteChange, onRepeatHourlyDurationMinutesChange, onRepeatLongDurationHoursChange, onRepeatEarlyCompletionLimitChange, onInboxShortcutChange, onAppShortcutChange, onPermanentlyDelete, onShowNotice }: {
  workspaceSummary: ActiveWorkspaceCounts | null
  workspaceSummaryHidden: boolean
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
  defaultStartTime: string
  defaultDueTime: string
  repeatDefaultStartTime: string
  repeatHourlyStartMinute: number
  repeatHourlyDurationMinutes: number
  repeatLongDurationHours: number
  repeatEarlyCompletionLimit: number
  inboxShortcut: string
  appShortcuts: ShortcutSettings
  onLanguageChange: (value: 'zh-CN' | 'en') => void
  onBoardColumnsChange: (value: number | 'auto') => void
  onBoardWidthChange: (value: 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide') => void
  onCustomBoardLayoutEnabledChange: (value: boolean) => void
  onBoardHeightChange: (value: 'small' | 'medium' | 'large' | 'extra-large') => void
  onFontSizeChange: (value: 'small' | 'medium' | 'large' | 'extra-large') => void
  onThemeSettingsChange: (value: ThemeSettings) => void
  onCreateTheme: () => void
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
  onPermanentlyDelete: (type: DataManagementItem['type'], id: string) => void
  onShowNotice: (message: string) => void
}): React.JSX.Element {
  const isMacOS = navigator.platform.toLowerCase().includes('mac')
  const [databaseInfo, setDatabaseInfo] = useState<DatabaseInfo | null>(null)
  const [databaseError, setDatabaseError] = useState('')
  const [backupExporting, setBackupExporting] = useState(false)
  const [workspaceSnapshots, setWorkspaceSnapshots] = useState<WorkspaceSnapshotInfo[]>([])
  const [snapshotBusy, setSnapshotBusy] = useState(false)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('')
  const [newWorkspaceName, setNewWorkspaceName] = useState('')
  const [newWorkspacePath, setNewWorkspacePath] = useState('')
  const [newWorkspaceAnchor, setNewWorkspaceAnchor] = useState<DOMRect | null>(null)
  const [workspaceDeleteAnchor, setWorkspaceDeleteAnchor] = useState<DOMRect | null>(null)
  const [remoteWorkspaceAnchor, setRemoteWorkspaceAnchor] = useState<DOMRect | null>(null)
  const [workspaceDialogMode, setWorkspaceDialogMode] = useState<'create' | 'rename'>('create')
  const [activeTab, setActiveTab] = useState<SettingsTab>(requestedLocation?.tab || lastSettingsTab)
  const [dataManagementTab, setDataManagementTab] = useState<DataManagementTab>(requestedLocation?.dataTab || 'archived')
  const [dataManagementLimit, setDataManagementLimit] = useState(DATA_MANAGEMENT_PAGE_SIZE)
  const [dataManagementRecords, setDataManagementRecords] = useState<DataManagementRecord[]>([])
  const [dataManagementTotal, setDataManagementTotal] = useState(0)
  const [dataManagementHasMore, setDataManagementHasMore] = useState(false)
  const [dataManagementRefresh, setDataManagementRefresh] = useState(0)
  const [syncStatus, setSyncStatus] = useState<SyncStatusSummary | null>(null)
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictItem[]>([])
  const [syncBusyId, setSyncBusyId] = useState<string | null>(null)
  const [syncRefresh, setSyncRefresh] = useState(0)
  const [syncConnection, setSyncConnection] = useState<SyncConnectionInfo | null>(null)
  const [syncConnectionLoaded, setSyncConnectionLoaded] = useState(false)
  const [syncConnectionBusy, setSyncConnectionBusy] = useState(false)
  const [syncConnectionError, setSyncConnectionError] = useState('')
  const [remoteSyncWorkspaces, setRemoteSyncWorkspaces] = useState<RemoteSyncWorkspace[]>([])
  const [remoteSyncWorkspacesLoaded, setRemoteSyncWorkspacesLoaded] = useState(false)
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
  const remoteWorkspacePopoverRef = useRef<HTMLElement | null>(null)
  const dataManagementRowRefs = useRef(new Map<string, HTMLDivElement>())
  const dataManagementActionsRef = useRef({ onPermanentlyDelete })
  const applyingRequestedLocationRef = useRef(false)
  dataManagementActionsRef.current = { onPermanentlyDelete }
  const selectedProviderConnection = syncConnection?.configured
    && syncConnection.provider === syncProviderType ? syncConnection : null
  const selectedProviderIsConfigured = Boolean(selectedProviderConnection)

  useEffect(() => { lastSettingsTab = activeTab }, [activeTab])

  useEffect(() => {
    if (activeTab !== 'display') return
    let cancelled = false
    void window.api.getReminderSystemStatus().then((status) => { if (!cancelled) setReminderSystemStatus(status) })
    return () => { cancelled = true }
  }, [activeTab])

  async function enableReminderNotifications(): Promise<void> {
    setReminderPermissionBusy(true)
    try { setReminderSystemStatus(await window.api.requestReminderPermission()) }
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
    setActiveTab((current) => current === 'data' ? current : 'data')
    setDataManagementTab((current) => current === locateTarget.lifecycle ? current : locateTarget.lifecycle)
  }, [locateTarget])
  useEffect(() => { setDataManagementLimit(DATA_MANAGEMENT_PAGE_SIZE) }, [dataManagementTab])
  useEffect(() => {
    if (!remoteWorkspaceAnchor) return
    const closeOutside = (event: PointerEvent): void => {
      const path = event.composedPath()
      if (!path.includes(remoteWorkspaceButtonRef.current as EventTarget)
        && !path.includes(remoteWorkspacePopoverRef.current as EventTarget)) setRemoteWorkspaceAnchor(null)
    }
    const closeOnEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setRemoteWorkspaceAnchor(null) }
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
    void Promise.all([workspaceRepository.loadSyncStatus(), workspaceRepository.loadSyncConflicts(100), syncService.connection(), syncService.workspaceSettings()]).then(([status, conflicts, connection, workspaceSettings]) => {
      if (cancelled) return
      setSyncStatus(status)
      setSyncConflicts(conflicts.items)
      setSyncConnection(connection)
      setSyncProviderType('s3')
      setSyncConnectionLoaded(true)
      setWorkspaceSyncSettings(workspaceSettings)
    }).catch((error) => {
      if (!cancelled) setSyncConnectionLoaded(true)
      console.error('加载同步状态失败', error)
    })
    return () => { cancelled = true }
  }, [activeTab, syncRefresh])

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
      setSyncRefresh((value) => value + 1)
    } catch {
      setSyncConnectionError(localize('无法连接对象存储，请核对地址、存储桶、区域、凭据和访问权限。',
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
  async function importRemoteWorkspace(workspace: RemoteSyncWorkspace): Promise<void> {
    setSyncConnectionBusy(true)
    setSyncConnectionError('')
    try {
      const localWorkspaceId = await syncService.importRemoteWorkspace(workspace.workspaceId)
      setRemoteWorkspaceAnchor(null)
      await onUseDefault(localWorkspaceId)
    } catch {
      setSyncConnectionError(localize('无法下载远端工作空间，请检查同步连接和远端数据完整性后重试。',
        'Could not download the remote workspace. Check the sync connection and remote data integrity, then try again.'))
    } finally { setSyncConnectionBusy(false) }
  }
  async function loadRemoteWorkspaces(): Promise<void> {
    setRemoteSyncWorkspacesLoading(true)
    setSyncConnectionError('')
    try {
      setRemoteSyncWorkspaces(await syncService.remoteWorkspaces())
      setRemoteSyncWorkspacesLoaded(true)
    } catch {
      setSyncConnectionError(localize('无法读取云端空间，请检查同步连接后重试。', 'Could not load cloud workspaces. Check the sync connection and try again.'))
    } finally { setRemoteSyncWorkspacesLoading(false) }
  }
  async function deleteRemoteWorkspace(): Promise<void> {
    if (!remoteWorkspaceDeleteTarget) return
    setSyncConnectionBusy(true)
    setSyncConnectionError('')
    try {
      await syncService.deleteRemoteWorkspace(remoteWorkspaceDeleteTarget.workspaceId)
      setRemoteWorkspaceDeleteTarget(null)
      setRemoteSyncWorkspaces(await syncService.remoteWorkspaces())
      setWorkspaceSyncSettings(await syncService.workspaceSettings())
      setSyncRefresh((value) => value + 1)
      onShowNotice(localize('云端副本已删除；本地工作空间和文件仍然保留。',
        'The cloud copy was deleted. Local workspaces and files were kept.'))
    } catch {
      setSyncConnectionError(localize('无法删除云端空间，请检查对象存储的列举和删除权限后重试。',
        'Could not delete the cloud workspace. Check object-store list and delete permissions, then try again.'))
    } finally { setSyncConnectionBusy(false) }
  }
  async function toggleWorkspaceSync(workspaceId: string, enabled: boolean): Promise<void> {
    setSyncConnectionBusy(true)
    setSyncConnectionError('')
    try {
      await syncService.setWorkspaceEnabled(workspaceId, enabled)
      setWorkspaceSyncSettings((current) => current.map((item) => item.workspaceId === workspaceId
        ? { ...item, enabled } : item))
      setSyncRefresh((value) => value + 1)
    } catch {
      setSyncConnectionError(localize('无法修改这个工作空间的同步设置，请先确认 S3 已连接。',
        'Could not update sync for this workspace. Make sure S3 is connected first.'))
    } finally { setSyncConnectionBusy(false) }
  }
  useEffect(() => {
    const refresh = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../../../shared/types').RemoteEntityChange[]>).detail || []
      if (changes.some((change) => change.entityType === 'project' || change.entityType === 'board'
        || change.entityType === 'card' || change.entityType === 'habit' || change.entityType === 'tag')) {
        setSyncRefresh((value) => value + 1)
      }
    }
    window.addEventListener('yishankanban:entities-changed', refresh)
    return () => window.removeEventListener('yishankanban:entities-changed', refresh)
  }, [])
  useEffect(() => {
    if (activeTab !== 'data') return
    let cancelled = false
    const locate = locateTarget && locateTarget.lifecycle === dataManagementTab
      ? { type: locateTarget.type, id: locateTarget.id } : null
    void workspaceRepository.loadDataManagementPage(dataManagementTab, dataManagementLimit, locate).then((page) => {
      if (cancelled) return
      const records = (page.located && !page.records.some((record) => record.type === page.located?.type && record.id === page.located.id)
        ? [page.located, ...page.records] : page.records).filter((record) => {
          const projectId = record.type === 'project' ? record.id : record.projectId
          return !projectId || !hiddenProjectIds.has(projectId)
        }).sort((left, right) =>
        (right.changedAt || '').localeCompare(left.changedAt || '') || left.id.localeCompare(right.id))
      setDataManagementRecords(records)
      // Pagination authority is the unfiltered SQLite result. Privacy filtering
      // can remove every row from an early page; using the visible length as
      // the total would stop before later visible records are reached.
      setDataManagementTotal(page.total)
      setDataManagementHasMore(page.records.length < page.total)
    }).catch((error) => console.error('加载数据管理列表失败', error))
    return () => { cancelled = true }
  }, [activeTab, dataManagementLimit, dataManagementRefresh, dataManagementTab, hiddenProjectIds, locateTarget])

  useEffect(() => {
    void window.api.getDatabaseInfo().then(setDatabaseInfo).catch(() => setDatabaseError(localize('无法读取数据库信息', 'Could not read database information')))
  }, [])

  useEffect(() => {
    if (databaseInfo?.workspaceId) setSelectedWorkspaceId(databaseInfo.workspaceId)
  }, [databaseInfo?.workspaceId])

  useEffect(() => {
    if (activeTab !== 'data' || !databaseInfo?.workspaceId) return
    void refreshWorkspaceSnapshots()
  }, [activeTab, databaseInfo?.workspaceId])

  useEffect(() => {
    const switchSettingsTab = (event: KeyboardEvent): void => {
      const target = event.target
      const editingText = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
        || (target instanceof HTMLElement && target.isContentEditable)
      if (editingText) return
      const index = indexedShortcutMatches(event, appShortcuts.projectTabs, SETTINGS_TABS.length)
      const tab = index ? SETTINGS_TABS[index - 1] : undefined
      if (!tab) return
      event.preventDefault()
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
        setDatabaseInfo(info)
        setSelectedWorkspaceId(info.workspaceId)
        // Workspace removal/import changes which remote identities are already
        // represented locally. Refresh this mapping immediately so the cloud
        // import picker never filters against a stale pre-switch snapshot.
        try { setWorkspaceSyncSettings(await syncService.workspaceSettings()) } catch { /* connection UI will retry */ }
        setRemoteSyncWorkspacesLoaded(false)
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
    const result = await window.api.setInboxShortcut(DEFAULT_SHORTCUTS.inbox)
    if (!result.success) {
      setShortcutError(result.error || localize('恢复默认快捷键失败', 'Could not restore the default shortcut'))
      return
    }
    onInboxShortcutChange(DEFAULT_SHORTCUTS.inbox)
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
      setDatabaseInfo(await window.api.getDatabaseInfo())
      onShowNotice(localize('工作空间备份已导出', 'Workspace backup exported'))
    } catch {
      onShowNotice(localize(
        '无法导出工作空间备份，请检查保存位置后重试',
        'Could not export the workspace backup. Check the save location and try again.'
      ))
    } finally {
      setBackupExporting(false)
    }
  }

  async function refreshWorkspaceSnapshots(): Promise<void> {
    try { setWorkspaceSnapshots(await window.api.listWorkspaceSnapshots()) }
    catch (error) { console.error('Failed to load workspace snapshots', error); setWorkspaceSnapshots([]) }
  }

  async function createSnapshot(): Promise<void> {
    setSnapshotBusy(true)
    try {
      await workspaceRepository.flushPendingWrites()
      await window.api.createWorkspaceSnapshot()
      await refreshWorkspaceSnapshots()
      onShowNotice(localize('工作区快照已创建', 'Workspace snapshot created'))
    } catch (error) {
      console.error('Failed to create workspace snapshot', error)
      onShowNotice(localize('无法创建工作区快照，请重试', 'Could not create the workspace snapshot. Try again.'))
    } finally { setSnapshotBusy(false) }
  }

  async function restoreSnapshot(snapshot: WorkspaceSnapshotInfo): Promise<void> {
    if (!window.confirm(formatLocalized('确认恢复“{name}”？当前状态会先自动保存为保护快照。',
      'Restore “{name}”? The current state will first be saved as a protection snapshot.', { name: snapshot.name }))) return
    setSnapshotBusy(true)
    try {
      await workspaceRepository.flushPendingWrites()
      await window.api.restoreWorkspaceSnapshot(snapshot.id)
      await switchDatabase(() => onUseDefault(databaseInfo?.workspaceId))
      await refreshWorkspaceSnapshots()
      onShowNotice(localize('工作区快照已恢复', 'Workspace snapshot restored'))
    } catch (error) {
      console.error('Failed to restore workspace snapshot', error)
      onShowNotice(localize('快照恢复失败，当前工作区未被替换', 'Snapshot restore failed. The current workspace was not replaced.'))
    } finally { setSnapshotBusy(false) }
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

  const managedData = useMemo<DataManagementItem[]>(() => dataManagementRecords.map((record) => {
    const projectStatus: DataManagementItem['projectStatus'] = record.projectLifecycle === 'deleted' ? '已删除'
      : record.projectLifecycle === 'archived' ? '已归档' : record.projectId ? '正常' : ''
    const boardStatus: DataManagementItem['boardStatus'] = record.boardLifecycle === 'deleted' ? '已删除'
      : record.boardLifecycle === 'archived' ? '已归档' : record.boardId ? '正常' : ''
    const blockers: string[] = []
    if (record.type === 'board' && record.projectLifecycle !== 'active') blockers.push(formatLocalized('所属项目“{name}”', 'project “{name}”', { name: localizeGeneratedName(record.projectName, record.projectNameAutoGenerated) }))
    if (record.type === 'card') {
      if (record.projectLifecycle === 'deleted' || (record.lifecycle === 'archived' && record.projectLifecycle === 'archived')) blockers.push(formatLocalized('所属项目“{name}”', 'project “{name}”', { name: localizeGeneratedName(record.projectName, record.projectNameAutoGenerated) }))
      if (record.lifecycle === 'deleted' && record.boardLifecycle === 'deleted') blockers.push(formatLocalized('所属看板“{name}”', 'kanban “{name}”', { name: localizeGeneratedName(record.boardName, record.boardNameAutoGenerated) }))
      if (record.lifecycle === 'deleted' && record.parentDeleted) blockers.push(formatLocalized('父卡片“{name}”', 'parent card “{name}”', { name: record.parentTitle || localize('无标题', 'Untitled') }))
    }
    if (record.type === 'tag' && record.parentDeleted) blockers.push(formatLocalized('上级 Tag“{name}”', 'parent tag “{name}”', { name: record.parentTitle }))
    const type = record.type === 'project' ? '项目' : record.type === 'board' ? '看板' : record.type === 'card' ? '卡片' : record.type === 'habit' ? '习惯' : 'Tag'
    const restore = (): void => {
      void workspaceRepository.restoreEntity(record.type, record.id).then(() => {
        setDataManagementRefresh((value) => value + 1)
        window.dispatchEvent(new CustomEvent('yishankanban:data-management-restored', { detail: record }))
      }).catch((error) => console.error('恢复数据失败', error))
    }
    return {
      id: record.id, type, title: record.title || '无标题', titleAutoGenerated: record.titleAutoGenerated,
      context: record.type === 'tag' && record.parentTitle ? formatLocalized('上级 Tag：{tag}', 'Parent tag: {tag}', { tag: record.parentTitle }) : '',
      projectName: record.type === 'project' ? '' : record.projectName, projectNameAutoGenerated: record.projectNameAutoGenerated,
      projectStatus: record.type === 'project' ? '' : projectStatus,
      boardName: record.type === 'card' ? record.boardName : '', boardNameAutoGenerated: record.boardNameAutoGenerated,
      boardStatus: record.type === 'card' ? boardStatus : '',
      restoreBlockedMessage: blockers.length ? formatLocalized('{parents}当前不可用，请先恢复上级数据。', '{parents} are unavailable. Restore the parent data first.', { parents: blockers.join(localize('和', ' and ')) }) : null,
      changedAt: record.changedAt, restore,
      ...(record.lifecycle === 'deleted' ? { permanentlyDelete: () => {
        dataManagementActionsRef.current.onPermanentlyDelete(type, record.id)
        window.setTimeout(() => setDataManagementRefresh((value) => value + 1), 120)
      } } : {})
    }
  }), [dataManagementRecords, language])
  const locatedDataIndex = locateTarget ? managedData.findIndex((item) => {
    const entityType = item.type === '项目' ? 'project' : item.type === '看板' ? 'board' : item.type === '卡片' ? 'card' : 'tag'
    return entityType === locateTarget.type && item.id === locateTarget.id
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
    const visibleName = workspace.name.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase()
    const localNameConflict = !mapping && databaseInfo?.workspaces.some((item) =>
      item.name.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase() === visibleName)
    return { workspace, mapping, localWorkspace, localNameConflict }
  })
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
    configure: localize('请先在下方连接 S3 兼容对象存储', 'Connect S3-compatible object storage below first'),
    switching: localize('工作空间切换或同步操作完成后即可更改', 'You can change this after the workspace or sync operation finishes'),
    'select-active': localize('请先切换到这个工作空间', 'Switch to this workspace first')
  } satisfies Record<Exclude<WorkspaceSyncControlReason, null>, string>)[reason as Exclude<WorkspaceSyncControlReason, null>] || ''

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
    {syncStatus?.lastError && <div className="sync-last-error">{localize('最近一次同步未成功，将自动重试。', 'The latest sync did not finish and will retry automatically.')}</div>}
    <div className="settings-section-label">{localize('同步冲突', 'Sync conflicts')}</div>
    <div className="sync-conflict-list">
      {syncConflicts.length === 0 && <div className="data-management-empty">{localize('暂无需要处理的冲突', 'No conflicts need attention')}</div>}
      {syncConflicts.map((conflict) => <div className="sync-conflict-row" key={conflict.id}>
        <div className="sync-conflict-main"><strong>{conflict.entityTitle || conflict.entityId}</strong>
          <span>{formatLocalized('{type} · 冲突字段：{fields}', '{type} · Conflicting fields: {fields}', {
            type: ({ project: localize('项目', 'Project'), board: localize('看板', 'Kanban'), card: localize('卡片', 'Card'), reminder_settings: localize('提醒设置', 'Reminder settings'), card_relation: localize('卡片关系', 'Card relation'), note_document: localize('笔记', 'Note'), note_block: localize('笔记块', 'Note block'), tag: 'Tag', app_state: localize('设置', 'Setting'), focus_record: localize('专注记录', 'Focus record') })[conflict.entityType],
            fields: conflict.conflictingFields.map((field) => ({
              __delete__: localize('删除', 'Deletion'), block: localize('内容', 'Content'),
              parentBlockId: localize('层级位置', 'Parent'), sort: localize('排列顺序', 'Order'),
              blockType: localize('块类型', 'Block type'), deletedAt: localize('删除状态', 'Deletion state')
            })[field] || field).join('、') || localize('未知', 'Unknown')
          })}</span>
          {(conflict.entityType === 'note_block' || conflict.entityType === 'reminder_settings') && <div className="sync-conflict-previews">
            <div><b>{localize('本机内容', 'This device')}</b><p>{conflict.localPreview || localize('内容为空或不可用', 'Empty or unavailable')}</p></div>
            <div><b>{localize('云端内容', 'Cloud version')}</b><p>{conflict.remotePreview || localize('内容为空或不可用', 'Empty or unavailable')}</p></div>
          </div>}
        </div>
        <time>{new Date(conflict.createdAt).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN')}</time>
        <div className="sync-conflict-actions">
          <button disabled={syncBusyId === conflict.id} onClick={() => {
            setSyncBusyId(conflict.id)
            void workspaceRepository.resolveSyncConflict(conflict.id, 'keep_local').then(() => setSyncRefresh((value) => value + 1))
              .catch((error) => console.error('保留本地版本失败', error)).finally(() => setSyncBusyId(null))
          }}>{localize('保留本地', 'Keep local')}</button>
          <button className="secondary-button" disabled={syncBusyId === conflict.id} onClick={() => {
            setSyncBusyId(conflict.id)
            void workspaceRepository.resolveSyncConflict(conflict.id, 'use_remote').then(() => setSyncRefresh((value) => value + 1))
              .catch((error) => console.error('采用云端版本失败', error)).finally(() => setSyncBusyId(null))
          }}>{localize('采用云端', 'Use cloud')}</button>
        </div>
      </div>)}
    </div>
  </section>

  return <section className="settings-view">
    <nav className="settings-tabs page-top-region" aria-label={localize("设置分类", "Settings category")}>
      <button className={activeTab === 'data' ? 'active' : ''} aria-pressed={activeTab === 'data'} onClick={() => setActiveTab('data')}>{localize('数据', 'Data')}</button>
      <button className={activeTab === 'display' ? 'active' : ''} aria-pressed={activeTab === 'display'} onClick={() => setActiveTab('display')}>{localize("显示", "Display")}</button>
      <button className={activeTab === 'shortcuts' ? 'active' : ''} aria-pressed={activeTab === 'shortcuts'} onClick={() => setActiveTab('shortcuts')}>{localize("快捷键", "Shortcuts")}</button>
      <button className={activeTab === 'card' ? 'active' : ''} aria-pressed={activeTab === 'card'} onClick={() => setActiveTab('card')}>{localize("卡片", "Cards")}</button>
      <button className={activeTab === 'system' ? 'active' : ''} aria-pressed={activeTab === 'system'} onClick={() => setActiveTab('system')}>{localize("系统", "System")}</button>
    </nav>
    <section className="page-filter-region settings-filter-region" aria-label={localize("设置操作", "Settings actions")} />
    {activeTab === 'data' ? <><div className="settings-data-page settings-content-region">
      <div className="settings-panel">
        <div className="database-settings-row">
          <div className="workspace-loader">
            <label htmlFor="workspace-select">{localize("工作空间", "Workspace")}</label>
            <select id="workspace-select" className="settings-select workspace-select" value={selectedWorkspaceId || databaseInfo?.workspaceId || ''} disabled={switching || !databaseInfo}
              onChange={(event) => {
                const workspaceId = event.target.value
                setSelectedWorkspaceId(workspaceId)
                void switchDatabase(() => onUseDefault(workspaceId))
              }}>
              {databaseInfo?.workspaces.map((space) => <option value={space.id} key={space.id}>{localizeGeneratedName(space.name, space.nameAutoGenerated)}</option>)}
            </select>
            {databaseInfo && workspaceSyncControl && <>
              <label className="workspace-sync-toggle"><input type="checkbox" aria-describedby={workspaceSyncControl.reason ? 'workspace-sync-guidance' : undefined}
                checked={currentWorkspaceSyncEnabled} disabled={workspaceSyncControl.disabled}
                onChange={(event) => void toggleWorkspaceSync(databaseInfo.workspaceId, event.target.checked)} />
                {currentWorkspaceSyncEnabled ? localize('关闭云同步', 'Turn off cloud sync') : localize('开启云同步', 'Turn on cloud sync')}</label>
              {workspaceSyncControl.reason && <span id="workspace-sync-guidance" className="workspace-sync-guidance">{workspaceSyncGuidance(workspaceSyncControl.reason)}</span>}
            </>}
            {workspaceSummaryHidden
              ? <span className="settings-value">{localize('隐私空间已锁定，解锁后显示统计', 'Private projects are locked; unlock them to show workspace totals')}</span>
              : workspaceSummaryError
                ? <span className="settings-value">{localize('暂时无法读取统计，请重新进入设置后重试', 'Workspace totals could not be loaded. Reopen Settings to try again.')}</span>
                : workspaceSummary
                  ? <span className="settings-value">{workspaceSummary.projectCount} {localize("个项目 ·", "projects ·")}{workspaceSummary.boardCount} {localize("个看板 ·", "boards ·")}{workspaceSummary.cardCount} {localize("张卡片", " cards")}</span>
                  : <span className="settings-value" aria-busy="true">{localize('正在统计…', 'Calculating totals…')}</span>}
          </div>
          <div className="database-actions">
            <div className="database-buttons">
              <button className="primary" onClick={(event) => {
                setWorkspaceDialogMode('create')
                setNewWorkspaceName('')
                setNewWorkspacePath(databaseInfo?.defaultWorkspaceDirectory || '')
                setNewWorkspaceAnchor(event.currentTarget.getBoundingClientRect())
              }} disabled={switching}>{localize("新建空间", "New workspace")}</button>
              <button onClick={() => void switchDatabase(onChoose)} disabled={switching}>{localize("从本地导入", "Import from local storage")}</button>
              <button onClick={() => void exportWorkspaceBackup()} disabled={switching || backupExporting || !databaseInfo}>
                {backupExporting ? localize('正在导出…', 'Exporting…') : localize('导出备份', 'Export backup')}
              </button>
              <button ref={remoteWorkspaceButtonRef} disabled={switching || syncConnectionBusy || !syncConnection?.configured}
                title={!syncConnection?.configured ? localize('请先连接云同步服务', 'Connect a cloud sync service first') : undefined}
                onClick={(event) => {
                  if (remoteWorkspaceAnchor) { setRemoteWorkspaceAnchor(null); return }
                  setRemoteSyncWorkspacesLoaded(false)
                  setRemoteWorkspaceAnchor(event.currentTarget.getBoundingClientRect())
                  void loadRemoteWorkspaces()
                }}>{localize('从云端导入', 'Import from cloud')}</button>
              <button onClick={(event) => {
                const workspace = databaseInfo?.workspaces.find((space) => space.id === selectedWorkspaceId)
                setWorkspaceDialogMode('rename')
                setNewWorkspaceName(workspace ? localizeGeneratedName(workspace.name, workspace.nameAutoGenerated) : '')
                setNewWorkspaceAnchor(event.currentTarget.getBoundingClientRect())
              }} disabled={switching || !databaseInfo || selectedWorkspaceId !== databaseInfo.workspaceId}>{localize("重命名空间", "Rename workspace")}</button>
              <button className="danger" onClick={(event) => setWorkspaceDeleteAnchor(event.currentTarget.getBoundingClientRect())}
                disabled={switching || !databaseInfo || databaseInfo.workspaces.length <= 1}>{localize("移除空间", "Remove workspace")}</button>
              <button onClick={() => void revealWorkspace()} disabled={!databaseInfo || selectedWorkspaceId !== databaseInfo.workspaceId}>{localize("在 Finder 中显示", "Show in Finder")}</button>
            </div>
          </div>
          <div className="workspace-directory-info">
            <strong>{localize("工作空间目录", "Workspace folder")}</strong>
            <span className="database-path" title={databaseInfo?.workspaces.find((space) => space.id === selectedWorkspaceId)?.path || databaseInfo?.workspaceDirectory}>
              {databaseInfo?.workspaces.find((space) => space.id === selectedWorkspaceId)?.path || databaseInfo?.workspaceDirectory || localize('正在读取路径…', 'Reading path…')}
            </span>
            {databaseError && <span className="database-error">{databaseError}</span>}
          </div>
        </div>
        <section className="workspace-snapshots" aria-label={localize('工作区快照', 'Workspace snapshots')}>
          <header><div><strong>{localize('工作区快照', 'Workspace snapshots')}</strong>
            <span>{localize('快照包含数据库和笔记实际引用的图片，可在原空间内恢复。', 'Snapshots contain the database and note images actually referenced by it, and can be restored in place.')}</span></div>
            <button type="button" className="primary" disabled={switching || snapshotBusy || !databaseInfo}
              onClick={() => void createSnapshot()}>{snapshotBusy ? localize('正在处理…', 'Working…') : localize('创建快照', 'Create snapshot')}</button></header>
          <div className="workspace-snapshot-list">
            {workspaceSnapshots.map((snapshot) => <div className="workspace-snapshot-row" key={snapshot.id}>
              <div><strong>{snapshot.name}</strong><span>{new Date(snapshot.createdAt).toLocaleString()} · {snapshot.assetCount} {localize('个图片资源', 'image resources')}</span></div>
              <button type="button" disabled={switching || snapshotBusy} onClick={() => void restoreSnapshot(snapshot)}>{localize('恢复', 'Restore')}</button>
            </div>)}
            {!workspaceSnapshots.length && <span className="data-management-empty">{localize('还没有工作区快照', 'No workspace snapshots yet')}</span>}
          </div>
        </section>
        {newWorkspaceAnchor && createPortal(<aside className="workspace-create-popover app-floating-menu" style={{
          top: Math.min(window.innerHeight - (workspaceDialogMode === 'create' ? 205 : 150), newWorkspaceAnchor.bottom + 7),
          left: Math.max(8, Math.min(window.innerWidth - 288, newWorkspaceAnchor.right - 280))
        }}>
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
          className="workspace-create-popover remote-workspace-import-popover app-floating-menu" style={{
            top: Math.max(8, Math.min(window.innerHeight - 330, remoteWorkspaceAnchor.bottom + 7)),
            left: Math.max(8, Math.min(window.innerWidth - 438, remoteWorkspaceAnchor.right - 430))
          }} aria-label={localize('从云端导入工作空间', 'Import workspace from cloud')}>
          <strong>{localize('从云端导入工作空间', 'Import workspace from cloud')}</strong>
          <p>{localize('这是一次性下载。导入后，该空间通过底边栏同步按钮进行后续同步。', 'This is a one-time download. After import, use the bottom-bar sync button for that workspace.')}</p>
          {remoteSyncWorkspacesLoading || !remoteSyncWorkspacesLoaded
            ? <div className="data-management-empty">{localize('正在读取云端空间…', 'Loading cloud workspaces…')}</div>
            : <div className="remote-workspace-list">
              {remoteWorkspaceRows.length === 0
                ? <div className="data-management-empty">{localize('云端没有检测到任何工作空间', 'No workspaces were detected in cloud storage')}</div>
                : remoteWorkspaceRows.map(({ workspace, mapping, localWorkspace, localNameConflict }) => <div className="remote-workspace-row" key={workspace.workspaceId}>
                    <div><strong>{workspace.name}</strong>
                      <span>{mapping
                        ? formatLocalized('对应本地空间：{name}', 'Mapped to local workspace: {name}', {
                          name: localWorkspace ? localizeGeneratedName(localWorkspace.name, localWorkspace.nameAutoGenerated)
                            : localize('本地空间不可用', 'Local workspace unavailable')
                        })
                        : localNameConflict ? localize('本地已有同名空间，无法导入', 'A local workspace with this name already exists')
                          : localize('未对应本地空间', 'Not mapped to a local workspace')}</span>
                    </div>
                    <div className="remote-workspace-actions">
                      {!mapping && <button disabled={syncConnectionBusy || localNameConflict}
                        title={localNameConflict ? localize('请先重命名本地空间或删除重复的云端空间', 'Rename the local workspace or delete the duplicate cloud workspace first') : undefined}
                        onClick={() => void importRemoteWorkspace(workspace)}>{syncConnectionBusy
                        ? localize('正在导入…', 'Importing…') : localize('导入', 'Import')}</button>}
                      <button className="danger" disabled={syncConnectionBusy}
                        onClick={() => setRemoteWorkspaceDeleteTarget(workspace)}>{localize('删除云端副本', 'Delete cloud copy')}</button>
                    </div>
                  </div>)}
            </div>}
          {syncConnectionError && <div className="sync-connection-error" role="alert">{syncConnectionError}</div>}
          <footer><button onClick={() => setRemoteWorkspaceAnchor(null)}>{localize('关闭', 'Close')}</button></footer>
        </aside>, document.body)}
        {remoteWorkspaceDeleteTarget && createPortal(<div className="modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !syncConnectionBusy) setRemoteWorkspaceDeleteTarget(null)
        }}><section className="remote-workspace-delete-dialog" role="alertdialog"
          aria-label={localize('确认删除云端副本', 'Confirm deleting cloud copy')}>
          <strong>{localize('确认删除云端副本', 'Confirm deleting cloud copy')}</strong>
          <p>{formatLocalized('将删除“{name}”在云端的全部同步数据，并停止本机对应空间的同步。本地工作空间和 SQLite 文件会保留。其他设备检测到删除记录后也会停止上传，避免旧数据重新创建该空间。',
            'This deletes all synced cloud data for “{name}” and stops syncing its mapped workspace on this device. Local workspaces and SQLite files are kept. Other devices will stop uploading after detecting the deletion marker, preventing stale data from recreating it.',
            { name: remoteWorkspaceDeleteTarget.name })}</p>
          <p className="remote-workspace-delete-warning">{localize('该操作无法通过 YishanKanban 撤销。', 'This action cannot be undone in YishanKanban.')}</p>
          <footer><button disabled={syncConnectionBusy} onClick={() => setRemoteWorkspaceDeleteTarget(null)}>{localize('取消', 'Cancel')}</button>
            <button className="danger" disabled={syncConnectionBusy} onClick={() => void deleteRemoteWorkspace()}>{syncConnectionBusy
              ? localize('正在删除…', 'Deleting…') : localize('删除云端副本', 'Delete cloud copy')}</button></footer>
        </section></div>, document.body)}
        {workspaceDeleteAnchor && databaseInfo && createPortal(<aside className="workspace-create-popover workspace-delete-popover app-floating-menu" style={{
          top: Math.min(window.innerHeight - 190, workspaceDeleteAnchor.bottom + 7),
          left: Math.max(8, Math.min(window.innerWidth - 288, workspaceDeleteAnchor.right - 280))
        }} role="alertdialog" aria-label={localize('确认移除工作空间', 'Confirm removing workspace')}>
          <strong>{localize('确认移除工作空间', 'Confirm removing workspace')}</strong>
          <p>{formatLocalized('只会从应用中移除“{name}”的登记信息，不会删除本地文件。之后仍可从原路径重新导入。', 'This only removes “{name}” from the app. Local files will not be deleted, and the workspace can be imported again from its original location.', { name: (() => { const workspace = databaseInfo.workspaces.find((space) => space.id === selectedWorkspaceId); return localizeGeneratedName(workspace?.name || databaseInfo.workspaceName, workspace?.nameAutoGenerated) })() })}</p>
          <footer><button onClick={() => setWorkspaceDeleteAnchor(null)}>{localize('取消', 'Cancel')}</button><button className="danger" disabled={switching}
            onClick={() => void confirmWorkspaceDeletion()}>{localize('移除', 'Remove')}</button></footer>
        </aside>, document.body)}
        {currentWorkspaceSyncManagement}
      </div>
      <section className="data-management-section bottom-docked-surface">
        <nav className="data-management-tabs" aria-label={localize("数据管理分类", "Data management category")}>
          <button className={dataManagementTab === 'archived' ? 'active' : ''} onClick={() => setDataManagementTab('archived')}>{localize("已归档", "Archived")}</button>
          <button className={dataManagementTab === 'deleted' ? 'active' : ''} onClick={() => setDataManagementTab('deleted')}>{localize("已删除", "Deleted")}</button>
        </nav>
        <div className="data-management-list">
          {managedData.length > 0 && <div className={`data-management-header ${dataManagementTab === 'archived' ? 'with-project' : 'with-relations'}`}>
            <span>{localize("类型", "Type")}</span><span>{localize("名称", "Name")}</span><span>{localize("所属项目", "Project")}</span>{dataManagementTab === 'deleted' && <span>{localize("所属看板", "Board")}</span>}<span>{dataManagementTab === 'archived' ? localize('归档时间', 'Archived at') : localize('删除时间', 'Deleted at')}</span><span>{localize("操作", "Actions")}</span>
          </div>}
          {managedData.length === 0 && <div className="data-management-empty">{dataManagementTab === 'archived' ? localize('暂无已归档数据', 'No archived data') : localize('暂无已删除数据', 'No deleted data')}</div>}
          {visibleManagedData.map((item) => {
            const entityType = item.type === '项目' ? 'project' : item.type === '看板' ? 'board' : item.type === '卡片' ? 'card' : 'tag'
            const located = Boolean(locateTarget && entityType === locateTarget.type && item.id === locateTarget.id && highlightedLocateRequestId === locateTarget.requestId)
            return <div ref={(node) => { const key = `${entityType}-${item.id}`; if (node) dataManagementRowRefs.current.set(key, node); else dataManagementRowRefs.current.delete(key) }}
              className={`data-management-row ${dataManagementTab === 'archived' ? 'with-project' : 'with-relations'}${located ? ' data-located-target' : ''}`} key={`${item.type}-${item.id}`}>
            <span className={`data-kind ${item.type === '项目' ? 'project' : item.type === '看板' ? 'board' : item.type === '习惯' ? 'habit' : item.type === 'Tag' ? 'tag' : 'card'}`}>{dataTypeLabel(item.type)}</span>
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
          {locatedDataIndex < 0 && dataManagementHasMore && <AutoLoadMore className="cards-load-more project-level"
            resetKey={`${dataManagementRecords.length}:${dataManagementLimit}`} label={localize('正在加载更多数据', 'Loading more data')}
            onLoad={() => setDataManagementLimit((current) => Math.min(dataManagementTotal, current + DATA_MANAGEMENT_PAGE_SIZE))} />}
        </div>
      </section>
      <div className="settings-panel sync-settings-page">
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
              <button className="secondary-button" disabled={syncConnectionBusy}
                onClick={beginEditingSyncConnection}>{localize('编辑', 'Edit')}</button>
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
              <label>{localize('服务地址（AWS 可留空）', 'Endpoint (empty for AWS)')}<input value={s3Endpoint} onChange={(event) => setS3Endpoint(event.target.value)} placeholder={localize('https://s3.example.com', 'https://s3.example.com')} /></label>
              <label>{localize('区域', 'Region')}<input value={s3Region} onChange={(event) => setS3Region(event.target.value)} /></label>
              <label>{localize('存储桶', 'Bucket')}<input value={s3Bucket} onChange={(event) => setS3Bucket(event.target.value)} /></label>
              <label>{localize('路径前缀', 'Path prefix')}<input value={s3Prefix} onChange={(event) => setS3Prefix(event.target.value)} /></label>
              <label>{localize('Access Key ID', 'Access Key ID')}<input value={s3AccessKeyId} autoComplete="off" onChange={(event) => setS3AccessKeyId(event.target.value)} /></label>
              <label>{localize('Secret Access Key', 'Secret Access Key')}<input type="password" value={s3SecretAccessKey} autoComplete="new-password" onChange={(event) => setS3SecretAccessKey(event.target.value)} /></label>
              <label>{localize('临时会话令牌（可选）', 'Session token (optional)')}<input type="password" value={s3SessionToken} autoComplete="new-password" onChange={(event) => setS3SessionToken(event.target.value)} /></label>
              <label className="sync-path-style"><input type="checkbox" checked={s3PathStyle} onChange={(event) => setS3PathStyle(event.target.checked)} />{localize('使用路径样式寻址', 'Use path-style addressing')}</label>
              {syncConnectionMode === 'edit' && <div className="sync-credential-edit-note">{localize('出于安全考虑，现有凭据不会显示。保存修改时请重新输入 Access Key 和 Secret Key。', 'For security, saved credentials are never displayed. Re-enter the Access Key and Secret Key to save changes.')}</div>}
              <div className="sync-connection-actions"><button disabled={syncConnectionBusy || !s3Region.trim() || !s3Bucket.trim() || !s3AccessKeyId.trim() || !s3SecretAccessKey}
                onClick={() => void connectS3Service()}>{syncConnectionMode === 'edit' ? localize('保存并验证', 'Save and verify') : localize('连接对象存储', 'Connect object storage')}</button>
                {syncConnectionMode === 'edit' && <button className="secondary-button" disabled={syncConnectionBusy}
                  onClick={() => { setSyncConnectionMode('summary'); setSyncConnectionError('') }}>{localize('取消', 'Cancel')}</button>}
                <span>{localize('凭据使用系统安全存储加密，只保存在此设备。', 'Credentials are encrypted by system secure storage and stay on this device.')}</span></div>
          </>}
          {syncConnectionError && <div className="sync-connection-error" role="alert">{syncConnectionError}</div>}
        </div>
        </>}
      </div></div></>
      : activeTab === 'display' ? <div className="settings-panel settings-content-region bottom-docked-surface">
        <section className="theme-settings-block">
          <div className="settings-row theme-selector-row">
            <div><strong>{localize("主题", "Theme")}</strong><span>{localize("设置应用配色和层级亮度", "Set app colors and surface brightness")}</span></div>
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
          {themeSettings.activeThemeId === 'default' && <div className="theme-summary">
            <span><i style={{ background: DEFAULT_THEME_PALETTE.color }} />{localize('RGB 179, 179, 179', 'RGB 179, 179, 179')}</span>
            <span>{localize("项目", "Project")}{DEFAULT_THEME_PALETTE.projectBrightness}</span><span>{localize("看板", "Board")}{DEFAULT_THEME_PALETTE.boardBrightness}</span><span>{localize("卡片", "Cards")}{DEFAULT_THEME_PALETTE.cardBrightness}</span>
          </div>}
          {themeSettings.activeThemeId !== 'default' && themeSettings.activeThemeId !== 'custom' && (() => {
            const theme = themeSettings.themes.find((item) => item.id === themeSettings.activeThemeId)
            if (!theme) return null
            const rgb = hexToRgb(theme.color)
            return <div className="theme-summary"><span><i style={{ background: theme.color }} />{formatLocalized('RGB {red}, {green}, {blue}', 'RGB {red}, {green}, {blue}', { red: rgb.r, green: rgb.g, blue: rgb.b })}</span>
              <span>{localize("项目", "Project")}{theme.projectBrightness}</span><span>{localize("看板", "Board")}{theme.boardBrightness}</span><span>{localize("卡片", "Cards")}{theme.cardBrightness}</span>
              <div className="theme-actions"><button type="button" onClick={() => onEditTheme(theme.id)}>{localize("编辑", "Edit")}</button>
                <button type="button" className="danger" onClick={() => onDeleteTheme(theme.id)}>{localize("删除", "Delete")}</button></div></div>
          })()}
        </section>
        <div className="settings-row"><div><strong>{localize("每行看板列数", "Boards per row")}</strong><span>{localize("项目主页同时展示的看板数量", "Number of boards shown together on the project page")}</span></div>
          <select className="settings-select" value={boardColumns} onChange={(event) => {
            const value = event.target.value === 'auto' ? 'auto' : Number(event.target.value)
            if (value === 'auto' && boardWidth === 'auto') {
              setDisplaySettingNotice(localize('看板个数和看板宽度不能同时设为自适应，请先将看板宽度改为固定宽度。', 'Board count and board width cannot both be automatic. Choose a fixed board width first.'))
              return
            }
            setDisplaySettingNotice('')
            onBoardColumnsChange(value)
          }}>
            <option value="auto">{localize("自适应", "Auto")}</option>
            {[3, 4, 5, 6, 7, 8].map((value) => <option key={value} value={value}>{value} {localize("列", "columns")}</option>)}
          </select>
        </div>
        <div className="settings-row"><div><strong>{localize("看板宽度", "Board width")}</strong><span>{localize("调整看板和卡片的横向空间", "Adjust the horizontal space for boards and cards")}</span></div>
          <select className="settings-select" value={boardWidth} disabled={import.meta.env.DEV && customBoardLayoutEnabled} onChange={(event) => {
            const value = event.target.value as 'auto' | 'narrow' | 'medium' | 'wide' | 'extra-wide'
            if (value === 'auto' && boardColumns === 'auto') {
              setDisplaySettingNotice(localize('看板个数和看板宽度不能同时设为自适应，请先设置固定的每行看板列数。', 'Board count and board width cannot both be automatic. Choose a fixed number of board columns first.'))
              return
            }
            setDisplaySettingNotice('')
            onBoardWidthChange(value)
          }}>
            <option value="auto">{localize("自适应", "Auto")}</option><option value="narrow">{localize("窄", "Narrow")}</option><option value="medium">{localize("中", "Medium")}</option><option value="wide">{localize("宽", "Wide")}</option>
            {(isMacOS || boardWidth === 'extra-wide') && <option value="extra-wide">{localize('超宽', 'Extra wide')}</option>}
          </select>
        </div>
        {displaySettingNotice && <div className="settings-display-notice" role="alert">{displaySettingNotice}</div>}
        {import.meta.env.DEV && <div className="settings-row"><div><strong className="settings-checkbox-title"><input type="checkbox" checked={customBoardLayoutEnabled}
          onChange={(event) => onCustomBoardLayoutEnabledChange(event.target.checked)} />{localize('自定义看板布局参数', 'Custom board layout parameters')}</strong><span>{localize('启用后使用已保存的看板宽度、看板边距、卡片边距与间距、标题高度', 'When enabled, uses the saved board width, board gap, card inset and gap, and header height')}</span></div>
          <button type="button" className="secondary-button settings-compact-button" onClick={onOpenBoardLayoutTuner}>{localize('设置参数', 'Set parameters')}</button>
        </div>}
        <div className="settings-row"><div><strong>{localize("看板最大高度", "Maximum board height")}</strong><span>{localize("内容较少时自动收缩；拖拽看板下边缘可单独调整上限", "Shrinks to fit content; drag a board’s bottom edge to set its own limit")}</span></div>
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
              {!capturingShortcut && canonicalShortcut(inboxShortcut) !== canonicalShortcut(DEFAULT_SHORTCUTS.inbox) &&
                <button type="button" className="shortcut-reset" onClick={() => void resetInboxShortcut()}>{localize("恢复默认", "Restore default")}</button>}
              {shortcutError && <span className="shortcut-error">{shortcutError}</span>}
            </div>
          </div>
        </section>
        <section className="settings-panel shortcut-section shortcut-board">
          <header className="shortcut-section-title"><strong>{localize("应用内快捷键", "In-app shortcuts")}</strong><span>{localize("点击快捷键后，直接按下新的组合键", "Select a shortcut, then press the new key combination")}</span></header>
          {([
            ['projectTabs', localize('切换标签页', 'Switch tabs'), localize('在支持多标签的页面中切换到对应序号；可用数字由当前页面的标签数量决定', 'Switch to a numbered tab; available numbers depend on the current page'), 9],
            ['projectViews', localize('切换项目视图', 'Switch project views'), localize('按界面顺序切换已固定的任务、状态、笔记和标签视图', 'Switch among pinned task, status, notes, and tag views in interface order'), 9],
            ['planTabs', localize('切换计划标签', 'Switch Plan tabs'), localize('在计划页面中切换日历、日程和过期标签', 'Switch among Calendar, Schedule, and Overdue in Plan'), 3],
            ['boards', localize('进入项目主页', 'Open project home'), localize('无论当前在哪个页面，都返回项目主界面', 'Return to the main project view from any page')],
            ['inboxView', localize('进入收件箱', 'Open Inbox'), localize('打开侧边栏的系统收件箱', 'Open the system Inbox from the sidebar')],
            ['important', localize('进入重要页面', 'Open Important'), localize('打开所有标记为重要的卡片', 'Open all cards marked as important')],
            ['habits', localize('进入习惯页面', 'Open Habits'), localize('打开侧边栏的习惯页面', 'Open the Habits page from the sidebar')],
            ['tags', localize('进入 Tag 页面', 'Open Tags'), localize('打开 Tag 管理与相关卡片页面', 'Open tag management and related cards')],
            ['settings', localize('进入设置页面', 'Open Settings'), localize('打开应用设置页面', 'Open application settings')],
            ['plan', localize('进入计划页面', 'Open Plan'), localize('打开日历、日程和过期任务页面', 'Open Calendar, Schedule, and Overdue tasks')],
            ['search', localize('打开搜索', 'Open Search'), localize('打开全局搜索对话框', 'Open global search')],
            ['visitHistory', localize('打开足迹', 'Open visit history'), localize('打开最近访问记录', 'Open recent visit history')],
            ['projectFocus', localize('打开聚焦', 'Open project focus'), localize('打开或关闭底栏的项目聚焦菜单', 'Open or close the project focus menu in the bottom bar')],
            ['syncWorkspace', localize('同步当前空间', 'Sync current workspace'), localize('立即同步当前工作空间', 'Sync the current workspace now')],
            ['globalFocus', localize('全局推进', 'Global focus'), localize('开始不归属于项目、看板或卡片的全局番茄钟', 'Start a global focus timer without a project, kanban, or card')],
            ['newSiblingCard', localize('在上方新增同级卡片', 'Add sibling card above'), localize('在当前焦点卡片上方新增一张同级卡片', 'Add a sibling card above the focused card')],
            ['newChildCard', localize('新增子卡片', 'Add child card'), localize('为当前焦点卡片新增一张子卡片', 'Add a child card to the focused card')],
            ['editCardContent', localize('编辑卡片内容', 'Edit card content'), localize('进入当前选中卡片的内容编辑框', 'Focus the content editor of the selected card')],
            ['undo', localize('撤回', 'Undo'), localize('撤回最近一次数据操作', 'Undo the most recent data operation')],
            ['redo', localize('重做', 'Redo'), localize('重新执行刚才撤回的操作', 'Redo the operation that was just undone')]
          ] as Array<[AppShortcutKey, string, string, number?]>).map(([key, title, description, indexedMaximum]) =>
            <div className="settings-row shortcut-settings-row" key={key}>
              <div><strong>{title}</strong><span>{description}</span></div>
              <div className="shortcut-control-wrap">
                <button type="button" className={capturingAppShortcut === key ? 'shortcut-capture active' : 'shortcut-capture'}
                  onClick={() => { setCapturingAppShortcut(key); setAppShortcutError('') }}
                  onKeyDown={(event) => { if (capturingAppShortcut === key) captureAppShortcut(event, key, indexedMaximum) }}
                  onBlur={() => { if (capturingAppShortcut === key) { setCapturingAppShortcut(null); setAppShortcutError('') } }}>
                  {capturingAppShortcut === key ? (indexedMaximum ? formatLocalized('请按组合键 + 1…{maximum}', 'Press a key combination + 1…{maximum}', { maximum: indexedMaximum }) : localize('请按新的组合键…', 'Press a new key combination…'))
                    : indexedMaximum ? formatIndexedShortcut(appShortcuts[key], indexedMaximum) : formatShortcut(appShortcuts[key])}
                </button>
                {capturingAppShortcut !== key && canonicalShortcut(appShortcuts[key]) !== canonicalShortcut(DEFAULT_SHORTCUTS[key]) &&
                  <button type="button" className="shortcut-reset" onClick={() => {
                    setAppShortcutError('')
                    onAppShortcutChange(key, DEFAULT_SHORTCUTS[key])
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
            ? localize('项目和卡片数量不受免费版限制', 'Project and card limits are removed')
            : localize('工作空间数量不限；每个空间 3 个项目；每个项目 100 张卡片', 'Unlimited workspaces, with up to 3 projects per workspace and 100 cards per project')}</span>
          {!purchaseStatus.isPro && !purchaseStatus.available && <span>{localize('购买功能仅在 Mac App Store 构建中可用', 'Purchases are available only in the Mac App Store build')}</span>}
          {purchaseError || purchaseStatus.error ? <em className="purchase-error">{purchaseError || purchaseStatus.error}</em> : null}</div>
          <div className="purchase-actions">
            {!purchaseStatus.isPro && <button className="primary-button" disabled={purchaseBusy || !purchaseStatus.available || !purchaseStatus.canMakePayments}
              onClick={() => void runPurchase('buy')}>{purchaseStatus.state === 'purchasing' ? localize('购买处理中…', 'Purchasing…')
                : purchaseStatus.formattedPrice ? formatLocalized('买断专业版 · {price}', 'Buy Pro · {price}', { price: purchaseStatus.formattedPrice }) : localize('买断专业版', 'Buy Pro')}</button>}
            <button className="secondary-button" disabled={purchaseBusy || !purchaseStatus.available || purchaseStatus.state === 'restoring'}
              onClick={() => void runPurchase('restore')}>{purchaseStatus.state === 'restoring' ? localize('正在恢复…', 'Restoring…') : localize('恢复购买', 'Restore purchases')}</button>
          </div>
        </div>
        <div className="settings-row"><div><strong>{localize("语言", "Language")}</strong></div>
          <select className="settings-select" value={language} onChange={(event) => onLanguageChange(event.target.value as 'zh-CN' | 'en')}>
            <option value="zh-CN">{NATIVE_LANGUAGE_NAMES['zh-CN']}</option><option value="en">{NATIVE_LANGUAGE_NAMES.en}</option>
          </select>
        </div>
      </div>
      : <div className="settings-panel settings-content-region bottom-docked-surface">
        <div className="settings-section-label">{localize("重复卡片设置", "Recurring card settings")}</div>
        <div className="settings-row"><div><strong>{localize("允许提前结束的数量", "Early completion limit")}</strong><span>{localize("超过该数量即不再生成新的未来实例", "Stop generating new future instances after this limit is exceeded")}</span></div>
          <input className="settings-number-input" type="number" min="0" max="100" step="1" value={repeatEarlyCompletionLimit}
            onChange={(event) => onRepeatEarlyCompletionLimitChange(Math.min(100, Math.max(0, Math.floor(Number(event.target.value) || 0))))} />
        </div>
        <div className="settings-row"><div><strong>{localize("默认开始时间（小时）", "Default start time (hourly)")}</strong><span>{localize("小时周期按卡片触发小时的指定分钟开始，可选 0–59", "Hourly tasks start at the selected minute of the occurrence hour (0–59)")}</span></div>
          <label className="settings-number-with-unit">
            <input className="settings-number-input" type="number" min="0" max="59" step="1" value={repeatHourlyStartMinute}
              onChange={(event) => onRepeatHourlyStartMinuteChange(Math.min(59, Math.max(0, Math.floor(Number(event.target.value) || 0))))} />
            <span>{localize("分钟", "minutes")}</span>
          </label>
        </div>
        <div className="settings-row"><div><strong>{localize("默认开始时间（天、周、月）", "Default start time (daily, weekly, monthly)")}</strong><span>{localize("天、周、月按卡片触发当天的此时间开始", "Daily, weekly, and monthly tasks start at this time on the occurrence day")}</span></div>
          <input className="settings-time-input" type="time" value={repeatDefaultStartTime}
            onChange={(event) => onRepeatDefaultStartTimeChange(event.target.value)} />
        </div>
        <div className="settings-row"><div><strong>{localize("默认执行时长（小时任务）", "Default duration (hourly tasks)")}</strong><span>{localize("新建小时重复任务时使用", "Used for new hourly repeating tasks")}</span></div>
          <label className="settings-number-with-unit">
            <input className="settings-number-input" type="number" min="1" step="1" value={repeatHourlyDurationMinutes}
              onChange={(event) => onRepeatHourlyDurationMinutesChange(Math.max(1, Math.floor(Number(event.target.value) || 1)))} />
            <span>{localize("分钟", "minutes")}</span>
          </label>
        </div>
        <div className="settings-row"><div><strong>{localize("默认执行时长（天、周、月任务）", "Default duration (daily, weekly, monthly tasks)")}</strong><span>{localize("新建天、周、月重复任务时使用", "Used for new daily, weekly, and monthly repeating tasks")}</span></div>
          <label className="settings-number-with-unit">
            <input className="settings-number-input" type="number" min="1" step="1" value={repeatLongDurationHours}
              onChange={(event) => onRepeatLongDurationHoursChange(Math.max(1, Math.floor(Number(event.target.value) || 1)))} />
            <span>{localize("小时", "hours")}</span>
          </label>
        </div>
        <div className="settings-section-label">{localize("时间与推进设置", "Time and focus settings")}</div>
        <div className="settings-row"><div><strong>{localize("普通卡片默认开始时间", "Default start time for regular cards")}</strong><span>{localize("新设置卡片开始时间时使用", "Used when adding a start time to a card")}</span></div>
          <input className="settings-time-input" type="time" value={defaultStartTime}
            onChange={(event) => onDefaultStartTimeChange(event.target.value)} />
        </div>
        <div className="settings-row"><div><strong>{localize("默认截止时间", "Default due time")}</strong><span>{localize("新设置卡片截止时间时使用", "Used when adding a due time to a card")}</span></div>
          <input className="settings-time-input" type="time" value={defaultDueTime}
            onChange={(event) => onDefaultDueTimeChange(event.target.value)} />
        </div>
        <div className="settings-row"><div><strong>{localize("推进番茄时长", "Focus timer duration")}</strong><span>{localize("设置一个完整番茄的推进时间；提前结束满五分之一即可计入统计", "Set the duration of a full focus session; ending after one fifth still counts in statistics")}</span></div>
          <select className="settings-select" value={focusDurationMinutes}
            onChange={(event) => onFocusDurationChange(Math.min(120, Math.max(10, Number(event.target.value))))}>
            {Array.from({ length: 23 }, (_, index) => 10 + index * 5).map((minutes) => <option key={minutes} value={minutes}>{minutes === 120
              ? localize('120 分钟（2 小时）', '120 minutes (2 hours)')
              : formatLocalized('{minutes} 分钟', '{minutes} minutes', { minutes })}</option>)}
          </select>
        </div>
        <div className="settings-section-label">{localize('系统提醒', 'System reminders')}</div>
        <div className="settings-row"><div><strong>{localize('macOS 通知权限', 'macOS notification permission')}</strong><span>{!reminderSystemStatus
          ? localize('正在检查系统通知状态…', 'Checking the system notification status…')
          : reminderSystemStatus.authorization === 'denied'
            ? localize('系统通知已关闭，提醒会保留为待投递，不会被误记为已发送。', 'System notifications are off. Reminders remain pending instead of being marked as delivered.')
            : reminderSystemStatus.canDeliver
              ? localize('通知权限正常，卡片提醒可以投递。', 'Notification permission is ready and card reminders can be delivered.')
              : reminderSystemStatus.authorization === 'not_determined'
                ? localize('尚未授权系统通知。', 'System notification permission has not been requested yet.')
                : localize('当前无法确认通知权限，请检查系统设置。', 'Notification permission could not be confirmed. Check System Settings.')}</span></div>
          {reminderSystemStatus?.authorization === 'not_determined'
            ? <button className="secondary-button settings-compact-button" disabled={reminderPermissionBusy}
              onClick={() => void enableReminderNotifications()}>{localize('启用提醒', 'Enable reminders')}</button>
            : reminderSystemStatus?.authorization === 'denied'
              ? <button className="secondary-button settings-compact-button"
                onClick={() => void window.api.openReminderSystemSettings()}>{localize('打开系统设置', 'Open System Settings')}</button>
              : null}
        </div>
        <div className="settings-section-label">{localize("推进提示", "Focus indicators")}</div>
        <div className="settings-row"><div><strong>{localize("Dock 推进提示", "Dock focus indicator")}</strong><span>{localize("推进时在 macOS Dock 图标显示剩余时间", "Show remaining focus time on the macOS Dock icon")}</span></div>
          <button className={dockTimerEnabled ? 'switch-control active' : 'switch-control'} role="switch" aria-checked={dockTimerEnabled}
            onClick={() => onDockTimerChange(!dockTimerEnabled)}><span /></button>
        </div>
        <div className="settings-row"><div><strong>{localize("状态栏推进提示", "Menu bar focus indicator")}</strong><span>{localize("推进时在 macOS 状态栏显示剩余时间", "Show remaining focus time in the macOS menu bar")}</span></div>
          <button className={statusBarTimerEnabled ? 'switch-control active' : 'switch-control'} role="switch" aria-checked={statusBarTimerEnabled}
            onClick={() => onStatusBarTimerChange(!statusBarTimerEnabled)}><span /></button>
        </div>
      </div>}
  </section>
}
