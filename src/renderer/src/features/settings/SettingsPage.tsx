import { formatLocalized, localize, localizeGeneratedName } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { acceleratorFromEvent, canonicalShortcut, formatIndexedShortcut, formatShortcut, indexedShortcutMatches, normalizeIndexedShortcut } from '../../utils/shortcuts'
import type { DataManagementItem } from '../../../../shared/types'
import { INBOX_BOARD_ID, DEFAULT_SHORTCUTS, DEFAULT_THEME_PALETTE } from '../../../../shared/constants'
import { normalizeThemePalette } from '../../../../shared/normalizers'
import { boardDeletionImpact, boardListDescription, cardCountDescription, cardDeletionImpact, projectDeletionImpact, tagDeletionImpact } from '../../domain/deletionImpact'

type AppShortcutKey = Exclude<keyof ShortcutSettings, 'inbox'>

const dataTypeLabel = (type: DataManagementItem['type']): string => ({
  项目: localize('项目', 'Project'), 看板: localize('看板', 'Board'), 卡片: localize('卡片', 'Card'), Tag: 'Tag'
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
      <strong>{item.restoreBlockedMessage ? localize('暂时无法恢复', 'Cannot restore yet') : formatLocalized('恢复{type}', 'Restore {type}', { type: dataTypeLabel(item.type) })}</strong>
      <p>{item.restoreBlockedMessage || formatLocalized('确认恢复“{title}”？', 'Restore “{title}”?', { title: item.title })}</p>
      <div className="data-restore-popover-actions">
        <button onClick={() => setOpen(false)}>{item.restoreBlockedMessage ? localize('知道了', 'OK') : localize('取消', 'Cancel')}</button>
        {!item.restoreBlockedMessage && <button className="confirm" onClick={() => { item.restore(); setOpen(false) }}>{localize("确认恢复", "Restore")}</button>}
      </div>
    </div>, document.body)}
  </div>
}

function DataPermanentDeleteAction({ item, boards }: { item: DataManagementItem; boards: Board[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [verificationValue, setVerificationValue] = useState('')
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
  }

  const consequence = item.type === '项目' ? localize('该项目及其所有看板、卡片都会被永久删除。', 'This project and all of its boards and cards will be permanently deleted.')
    : item.type === '看板' ? localize('该看板及其中的所有卡片都会被永久删除。', 'This board and all of its cards will be permanently deleted.')
      : item.type === 'Tag' ? localize('该 Tag 会被永久删除，并从所有卡片中移除关联。', 'This tag will be permanently deleted and removed from all cards.')
        : localize('该卡片及其所有子卡片都会被永久删除。', 'This card and all of its child cards will be permanently deleted.')
  const deletionState = { boards }
  const impact = item.type === '项目' ? projectDeletionImpact(deletionState, item.id)
    : item.type === '看板' ? boardDeletionImpact(deletionState, item.id)
      : item.type === 'Tag' ? tagDeletionImpact(deletionState, item.id)
        : cardDeletionImpact(deletionState, item.id)
  const requiresVerification = impact.totalCardCount > 10
  const impactDescription = `${item.type === '项目' || item.type === 'Tag' ? `${boardListDescription(impact)}\n` : ''}${cardCountDescription(impact)}`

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
      <strong>{formatLocalized('彻底删除{type}', 'Permanently delete {type}', { type: dataTypeLabel(item.type) })}</strong>
      <p>{consequence}{'\n\n'}{impactDescription}<em>{localize("彻底删除后无法恢复。", "This cannot be undone.")}</em></p>
      {requiresVerification && <label className="data-delete-verification">
        <span>{formatLocalized('请输入“{title}”以确认', 'Enter “{title}” to confirm', { title: displayedItemTitle })}</span>
        <input autoFocus value={verificationValue} onChange={(event) => setVerificationValue(event.target.value)} />
      </label>}
      <div className="data-delete-popover-actions">
        <button onClick={() => { setOpen(false); setVerificationValue('') }}>{localize("取消", "Cancel")}</button>
        <button className="danger" disabled={requiresVerification && verificationValue.trim() !== displayedItemTitle}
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
        <label>
          <span>{localize("圆角", "Corner radius")}</span><input type="range" min="0" max="20" step="1" value={palette.cornerRadius}
            onChange={(event) => update({ cornerRadius: Number(event.target.value) })} /><strong>{palette.cornerRadius}{localize('px', 'px')}</strong>
        </label>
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
const NATIVE_LANGUAGE_NAMES = { 'zh-CN': '简体中文', en: 'English' } as const
let lastSettingsTab: (typeof SETTINGS_TABS)[number] = 'data'

export function SettingsPage({ projectCount, boardCount, cardCount, projects, boards, tags, switching, onCreate, onChoose, onUseDefault, language, boardColumns, boardWidth, boardHeight, fontSize, themeSettings, dockTimerEnabled, statusBarTimerEnabled, inAppFocusBannerEnabled, focusDurationMinutes, defaultStartTime, defaultDueTime, repeatDefaultStartTime, repeatHourlyStartMinute, repeatHourlyDurationMinutes, repeatLongDurationHours, repeatEarlyCompletionLimit, inboxShortcut, appShortcuts, onLanguageChange, onBoardColumnsChange, onBoardWidthChange, onBoardHeightChange, onFontSizeChange, onThemeSettingsChange, onCreateTheme, onEditTheme, onDeleteTheme, onDockTimerChange, onStatusBarTimerChange, onInAppFocusBannerChange, onFocusDurationChange, onDefaultStartTimeChange, onDefaultDueTimeChange, onRepeatDefaultStartTimeChange, onRepeatHourlyStartMinuteChange, onRepeatHourlyDurationMinutesChange, onRepeatLongDurationHoursChange, onRepeatEarlyCompletionLimitChange, onInboxShortcutChange, onAppShortcutChange, onRestoreProject, onRestoreBoard, onRestoreCard, onRestoreTag, onPermanentlyDelete, onShowNotice }: {
  projectCount: number
  boardCount: number
  cardCount: number
  projects: Project[]
  boards: Board[]
  tags: CardTag[]
  switching: boolean
  onCreate: (name: string) => Promise<DatabaseInfo | null>
  onChoose: (name: string) => Promise<DatabaseInfo | null>
  onUseDefault: (id?: string) => Promise<DatabaseInfo | null>
  language: 'zh-CN' | 'en'
  boardColumns: number | 'auto'
  boardWidth: 'auto' | 'narrow' | 'medium' | 'wide'
  boardHeight: 'small' | 'medium' | 'large' | 'extra-large'
  fontSize: 'small' | 'medium' | 'large' | 'extra-large'
  themeSettings: ThemeSettings
  dockTimerEnabled: boolean
  statusBarTimerEnabled: boolean
  inAppFocusBannerEnabled: boolean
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
  onBoardWidthChange: (value: 'auto' | 'narrow' | 'medium' | 'wide') => void
  onBoardHeightChange: (value: 'small' | 'medium' | 'large' | 'extra-large') => void
  onFontSizeChange: (value: 'small' | 'medium' | 'large' | 'extra-large') => void
  onThemeSettingsChange: (value: ThemeSettings) => void
  onCreateTheme: () => void
  onEditTheme: (themeId: string) => void
  onDeleteTheme: (themeId: string) => void
  onDockTimerChange: (value: boolean) => void
  onStatusBarTimerChange: (value: boolean) => void
  onInAppFocusBannerChange: (value: boolean) => void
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
  onRestoreProject: (projectId: string) => void
  onRestoreBoard: (boardId: string) => void
  onRestoreCard: (cardId: string) => void
  onRestoreTag: (tagId: string) => void
  onPermanentlyDelete: (type: DataManagementItem['type'], id: string) => void
  onShowNotice: (message: string) => void
}): React.JSX.Element {
  const [databaseInfo, setDatabaseInfo] = useState<DatabaseInfo | null>(null)
  const [databaseError, setDatabaseError] = useState('')
  const [newWorkspaceName, setNewWorkspaceName] = useState('')
  const [newWorkspaceAnchor, setNewWorkspaceAnchor] = useState<DOMRect | null>(null)
  const [workspaceDialogMode, setWorkspaceDialogMode] = useState<'create' | 'import' | 'rename'>('create')
  const [activeTab, setActiveTab] = useState<(typeof SETTINGS_TABS)[number]>(lastSettingsTab)
  const [dataManagementTab, setDataManagementTab] = useState<'archived' | 'deleted'>('archived')
  const [capturingShortcut, setCapturingShortcut] = useState(false)
  const [shortcutError, setShortcutError] = useState('')
  const [capturingAppShortcut, setCapturingAppShortcut] = useState<AppShortcutKey | null>(null)
  const [appShortcutError, setAppShortcutError] = useState('')
  const [displaySettingNotice, setDisplaySettingNotice] = useState('')
  const shortcutButtonRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => { lastSettingsTab = activeTab }, [activeTab])

  useEffect(() => {
    void window.api.getDatabaseInfo().then(setDatabaseInfo).catch(() => setDatabaseError(localize('无法读取数据库信息', 'Could not read database information')))
  }, [])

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
      if (info) setDatabaseInfo(info)
      return info
    } catch (error) {
      setDatabaseError(error instanceof Error ? error.message : localize('切换数据库失败', 'Could not switch database'))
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
    } else {
      await switchDatabase(() => workspaceDialogMode === 'create' ? onCreate(name) : onChoose(name))
    }
    setNewWorkspaceName('')
    setNewWorkspaceAnchor(null)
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

  async function exportWorkspaceBackup(): Promise<void> {
    const exportedPath = await window.api.exportWorkspace()
    if (!exportedPath) return
    setDatabaseInfo(await window.api.getDatabaseInfo())
    const workspace = databaseInfo?.workspaces.find((space) => space.id === databaseInfo.workspaceId)
    onShowNotice(formatLocalized('工作空间“{workspace}”的备份已导出到“{path}”', 'Backup of workspace “{workspace}” was exported to “{path}”', {
      workspace: localizeGeneratedName(databaseInfo?.workspaceName || '当前工作空间', workspace?.nameAutoGenerated), path: exportedPath
    }))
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

  const projectsById = new Map(projects.map((project) => [project.id, project]))
  const tagsById = new Map(tags.map((tag) => [tag.id, tag]))
  const projectStatus = (project: Project | undefined): DataManagementItem['projectStatus'] => {
    if (!project) return ''
    if (project.deletedAt) return '已删除'
    if (project.archivedAt) return '已归档'
    return '正常'
  }
  const boardStatus = (board: Board | undefined): DataManagementItem['boardStatus'] => {
    if (!board) return ''
    if (board.status === 'deleted') return '已删除'
    if (board.status === 'archived') return '已归档'
    return '正常'
  }
  const boardRestoreBlock = (board: Board): string | null => {
    const project = projectsById.get(board.projectId)
    if (!project) return localize('未找到该看板的所属项目，暂时无法恢复。', 'The board’s project could not be found, so it cannot be restored yet.')
    const status = projectStatus(project)
    return status === '正常' ? null : formatLocalized('所属项目“{project}”当前为{status}，请先恢复所属项目。', 'Project “{project}” is currently {status}. Restore the project first.', { project: localizeGeneratedName(project.title, project.titleAutoGenerated), status: dataStatusLabel(status) })
  }
  const deletedBoardRestoreBlock = (board: Board): string | null => {
    const project = projectsById.get(board.projectId)
    if (!project) return localize('未找到该看板的所属项目，暂时无法恢复。', 'The board’s project could not be found, so it cannot be restored yet.')
    return project.deletedAt ? formatLocalized('所属项目“{project}”当前为已删除，请先恢复所属项目。', 'Project “{project}” is deleted. Restore the project first.', { project: localizeGeneratedName(project.title, project.titleAutoGenerated) }) : null
  }
  const deletedCardRestoreBlock = (board: Board, card: BoardCard): string | null => {
    const project = projectsById.get(board.projectId)
    if (!project) return localize('未找到该卡片的所属项目，暂时无法恢复。', 'The card’s project could not be found, so it cannot be restored yet.')
    const deletedParents: string[] = []
    if (project.deletedAt) deletedParents.push(formatLocalized('所属项目“{name}”', 'project “{name}”', { name: localizeGeneratedName(project.title, project.titleAutoGenerated) }))
    if (board.status === 'deleted') deletedParents.push(formatLocalized('所属看板“{name}”', 'board “{name}”', { name: localizeGeneratedName(board.title, board.titleAutoGenerated) }))
    let deletedParentCard = false
    let parentId = card.parentId
    while (parentId) {
      const parent = board.cards.find((candidate) => candidate.id === parentId)
      if (!parent) break
      if (parent.status === 'deleted') {
        deletedParentCard = true
        deletedParents.push(formatLocalized('父卡片“{name}”', 'parent card “{name}”', { name: localizeGeneratedName(parent.title || '无标题', parent.titleAutoGenerated) }))
        break
      }
      parentId = parent.parentId
    }
    if (!deletedParents.length) return null
    if (deletedParents.length === 1 && deletedParentCard) {
      return formatLocalized('{parent}当前为已删除，请先恢复父卡片。', '{parent} is deleted. Restore the parent card first.', { parent: deletedParents[0] })
    }
    return formatLocalized('{parents}当前为已删除，请先恢复上级数据。', '{parents} are deleted. Restore the parent data first.', { parents: deletedParents.join(localize('和', ' and ')) })
  }
  const archivedData: DataManagementItem[] = [
    ...projects.filter((project) => project.archivedAt).map((project) => ({
      id: project.id, type: '项目' as const, title: project.title, titleAutoGenerated: project.titleAutoGenerated, context: '', projectName: '', projectStatus: '' as const,
      boardName: '', boardStatus: '' as const, restoreBlockedMessage: null,
      changedAt: project.archivedAt || '', restore: () => onRestoreProject(project.id)
    })),
    ...boards.filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'archived').map((board) => {
      const project = projectsById.get(board.projectId)
      return {
        id: board.id, type: '看板' as const, title: board.title, titleAutoGenerated: board.titleAutoGenerated, context: '', projectName: project?.title || localize('所属项目不存在', 'Project not found'), projectNameAutoGenerated: project?.titleAutoGenerated,
        projectStatus: projectStatus(project), boardName: '', boardStatus: '' as const, restoreBlockedMessage: boardRestoreBlock(board),
        changedAt: board.statusChangedAt || '', restore: () => onRestoreBoard(board.id)
      }
    })
  ].sort((left, right) => new Date(right.changedAt).getTime() - new Date(left.changedAt).getTime())
  const deletedData: DataManagementItem[] = [
    ...tags.filter((tag) => tag.deletedAt).map((tag) => ({
      id: tag.id, type: 'Tag' as const, title: tag.title, titleAutoGenerated: tag.titleAutoGenerated,
      context: tag.parentId ? formatLocalized('上级 Tag：{tag}', 'Parent tag: {tag}', { tag: tagsById.get(tag.parentId) ? localizeGeneratedName(tagsById.get(tag.parentId)!.title, tagsById.get(tag.parentId)!.titleAutoGenerated) : localize('不存在', 'Not found') }) : '',
      projectName: '', projectStatus: '' as const, boardName: '', boardStatus: '' as const,
      restoreBlockedMessage: tag.parentId && tagsById.get(tag.parentId)?.deletedAt
        ? formatLocalized('上级 Tag“{tag}”当前为已删除，请先恢复上级 Tag。', 'Parent tag “{tag}” is deleted. Restore it first.', { tag: localizeGeneratedName(tagsById.get(tag.parentId)!.title, tagsById.get(tag.parentId)!.titleAutoGenerated) })
        : null,
      changedAt: tag.deletedAt || '', restore: () => onRestoreTag(tag.id), permanentlyDelete: () => onPermanentlyDelete('Tag', tag.id)
    })),
    ...projects.filter((project) => project.deletedAt).map((project) => ({
      id: project.id, type: '项目' as const, title: project.title, titleAutoGenerated: project.titleAutoGenerated, context: '', projectName: '', projectStatus: '' as const,
      boardName: '', boardStatus: '' as const, restoreBlockedMessage: null, changedAt: project.deletedAt || '',
      restore: () => onRestoreProject(project.id), permanentlyDelete: () => onPermanentlyDelete('项目', project.id)
    })),
    ...boards.filter((board) => board.id !== INBOX_BOARD_ID && board.status === 'deleted').map((board) => {
      const project = projectsById.get(board.projectId)
      return {
        id: board.id, type: '看板' as const, title: board.title, titleAutoGenerated: board.titleAutoGenerated, context: '', projectName: project?.title || localize('所属项目不存在', 'Project not found'), projectNameAutoGenerated: project?.titleAutoGenerated,
        projectStatus: projectStatus(project), boardName: '', boardStatus: '' as const, restoreBlockedMessage: deletedBoardRestoreBlock(board),
        changedAt: board.statusChangedAt || '', restore: () => onRestoreBoard(board.id), permanentlyDelete: () => onPermanentlyDelete('看板', board.id)
      }
    }),
    ...boards.flatMap((board) => {
      const project = projectsById.get(board.projectId)
      return board.cards.filter((card) => card.status === 'deleted').map((card) => ({
        id: card.id, type: '卡片' as const, title: card.title || '无标题', titleAutoGenerated: card.titleAutoGenerated, context: '',
        projectName: project?.title || localize('所属项目不存在', 'Project not found'), projectNameAutoGenerated: project?.titleAutoGenerated, projectStatus: projectStatus(project),
        boardName: board.title, boardNameAutoGenerated: board.titleAutoGenerated, boardStatus: boardStatus(board), restoreBlockedMessage: deletedCardRestoreBlock(board, card),
        changedAt: card.statusChangedAt || card.updatedAt, restore: () => onRestoreCard(card.id),
        permanentlyDelete: () => onPermanentlyDelete('卡片', card.id)
      }))
    })
  ].sort((left, right) => new Date(right.changedAt).getTime() - new Date(left.changedAt).getTime())
  const managedData = dataManagementTab === 'archived' ? archivedData : deletedData

  return <section className="settings-view">
    <nav className="settings-tabs page-top-region" aria-label={localize("设置分类", "Settings category")}>
      <button className={activeTab === 'data' ? 'active' : ''} aria-pressed={activeTab === 'data'} onClick={() => setActiveTab('data')}>{localize("数据", "Data")}</button>
      <button className={activeTab === 'display' ? 'active' : ''} aria-pressed={activeTab === 'display'} onClick={() => setActiveTab('display')}>{localize("显示", "Display")}</button>
      <button className={activeTab === 'shortcuts' ? 'active' : ''} aria-pressed={activeTab === 'shortcuts'} onClick={() => setActiveTab('shortcuts')}>{localize("快捷键", "Shortcuts")}</button>
      <button className={activeTab === 'card' ? 'active' : ''} aria-pressed={activeTab === 'card'} onClick={() => setActiveTab('card')}>{localize("卡片", "Cards")}</button>
      <button className={activeTab === 'system' ? 'active' : ''} aria-pressed={activeTab === 'system'} onClick={() => setActiveTab('system')}>{localize("系统", "System")}</button>
    </nav>
    <section className="page-filter-region settings-filter-region" aria-label={localize("设置操作", "Settings actions")} />
    {activeTab === 'data' ? <div className="settings-data-page settings-content-region">
      <div className="settings-panel">
        <div className="database-settings-row">
          <div className="workspace-loader">
            <label htmlFor="workspace-select">{localize("工作空间", "Workspace")}</label>
            <select id="workspace-select" className="settings-select workspace-select" value={databaseInfo?.workspaceId || ''} disabled={switching || !databaseInfo}
              onChange={(event) => void switchDatabase(() => onUseDefault(event.target.value))}>
              {databaseInfo?.workspaces.map((space) => <option value={space.id} key={space.id}>{localizeGeneratedName(space.name, space.nameAutoGenerated)}</option>)}
            </select>
            <span className="settings-value">{projectCount} {localize("个项目 ·", "projects ·")}{boardCount} {localize("个看板 ·", "boards ·")}{cardCount} {localize("张卡片", " cards")}</span>
          </div>
          <div className="database-actions">
            <div className="database-buttons">
              <button className="primary" onClick={(event) => { setWorkspaceDialogMode('create'); setNewWorkspaceName(''); setNewWorkspaceAnchor(event.currentTarget.getBoundingClientRect()) }} disabled={switching}>{localize("新建空间", "New workspace")}</button>
              <button onClick={(event) => { setWorkspaceDialogMode('import'); setNewWorkspaceName(''); setNewWorkspaceAnchor(event.currentTarget.getBoundingClientRect()) }} disabled={switching}>{localize("导入新空间", "Import workspace")}</button>
              <button onClick={(event) => {
                const workspace = databaseInfo?.workspaces.find((space) => space.id === databaseInfo.workspaceId)
                setWorkspaceDialogMode('rename')
                setNewWorkspaceName(databaseInfo ? localizeGeneratedName(databaseInfo.workspaceName, workspace?.nameAutoGenerated) : '')
                setNewWorkspaceAnchor(event.currentTarget.getBoundingClientRect())
              }} disabled={switching || !databaseInfo}>{localize("重命名空间", "Rename workspace")}</button>
              <button onClick={() => void exportWorkspaceBackup()} disabled={switching}>{localize("导出备份", "Export backup")}</button>
              <button onClick={() => void revealWorkspace()} disabled={!databaseInfo}>{localize("在 Finder 中显示", "Show in Finder")}</button>
            </div>
          </div>
          <div className="workspace-directory-info">
            <strong>{localize("工作空间目录", "Workspace folder")}</strong>
            <span className="database-path" title={databaseInfo?.path}>{databaseInfo?.path || localize('正在读取路径…', 'Reading path…')}</span>
            {databaseError && <span className="database-error">{databaseError}</span>}
          </div>
        </div>
        {newWorkspaceAnchor && createPortal(<aside className="workspace-create-popover app-floating-menu" style={{
          top: Math.min(window.innerHeight - 150, newWorkspaceAnchor.bottom + 7),
          left: Math.max(8, Math.min(window.innerWidth - 288, newWorkspaceAnchor.right - 280))
        }}>
          <strong>{workspaceDialogMode === 'create' ? localize('新建工作空间', 'New workspace') : workspaceDialogMode === 'import' ? localize('导入为新工作空间', 'Import as new workspace') : localize('重命名工作空间', 'Rename workspace')}</strong>
          <input autoFocus value={newWorkspaceName} maxLength={60} placeholder={localize("输入空间名称", "Enter workspace name")}
            onChange={(event) => setNewWorkspaceName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setNewWorkspaceAnchor(null)
              if (event.key === 'Enter' && newWorkspaceName.trim()) void submitWorkspaceDialog()
            }} />
          <footer><button onClick={() => setNewWorkspaceAnchor(null)}>{localize("取消", "Cancel")}</button><button className="confirm" disabled={!newWorkspaceName.trim()}
            onClick={() => void submitWorkspaceDialog()}>{workspaceDialogMode === 'create' ? localize('创建', 'Create') : workspaceDialogMode === 'import' ? localize('选择备份并导入', 'Choose backup and import') : localize('保存名称', 'Save name')}</button></footer>
        </aside>, document.body)}
      </div>
      <section className="data-management-section bottom-docked-surface">
        <nav className="data-management-tabs" aria-label={localize("数据管理分类", "Data management category")}>
          <button className={dataManagementTab === 'archived' ? 'active' : ''} onClick={() => setDataManagementTab('archived')}>{localize("已归档", "Archived")}</button>
          <button className={dataManagementTab === 'deleted' ? 'active' : ''} onClick={() => setDataManagementTab('deleted')}>{localize("已删除", "Deleted")}</button>
        </nav>
        <div className="data-management-list">
          {managedData.length > 0 && <div className={`data-management-header ${dataManagementTab === 'archived' ? 'with-project' : 'with-relations'}`}>
            <span>{localize("类型", "Type")}</span><span>{localize("名称", "Name")}</span><span>{localize("所属项目", "Project")}</span>{dataManagementTab === 'deleted' && <span>{localize("所属看板", "Board")}</span>}<span>{localize("变更时间", "Changed")}</span><span>{localize("操作", "Actions")}</span>
          </div>}
          {managedData.length === 0 && <div className="data-management-empty">{dataManagementTab === 'archived' ? localize('暂无已归档数据', 'No archived data') : localize('暂无已删除数据', 'No deleted data')}</div>}
          {managedData.map((item) => <div className={`data-management-row ${dataManagementTab === 'archived' ? 'with-project' : 'with-relations'}`} key={`${item.type}-${item.id}`}>
            <span className={`data-kind ${item.type === '项目' ? 'project' : item.type === '看板' ? 'board' : item.type === 'Tag' ? 'tag' : 'card'}`}>{dataTypeLabel(item.type)}</span>
            <div className="data-item-copy"><strong>{localizeGeneratedName(item.title, item.titleAutoGenerated)}</strong>{item.context && <span>{item.context}</span>}</div>
            <div className="data-relation-cell">
              {item.projectName && <><span title={localizeGeneratedName(item.projectName, item.projectNameAutoGenerated)}>{localizeGeneratedName(item.projectName, item.projectNameAutoGenerated)}</span>{item.projectStatus && <small className={`status-${item.projectStatus === '正常' ? 'active' : item.projectStatus === '已删除' ? 'deleted' : 'archived'}`}>{dataStatusLabel(item.projectStatus)}</small>}</>}
            </div>
            {dataManagementTab === 'deleted' && <div className="data-relation-cell">
              {item.boardName && <><span title={localizeGeneratedName(item.boardName, item.boardNameAutoGenerated)}>{localizeGeneratedName(item.boardName, item.boardNameAutoGenerated)}</span>{item.boardStatus && <small className={`status-${item.boardStatus === '正常' ? 'active' : item.boardStatus === '已删除' ? 'deleted' : 'archived'}`}>{dataStatusLabel(item.boardStatus)}</small>}</>}
            </div>}
            <time>{item.changedAt ? new Date(item.changedAt).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : localize('时间未知', 'Unknown time')}</time>
            <div className="data-management-actions">
              <DataRestoreAction item={item} />
              {dataManagementTab === 'deleted' && item.permanentlyDelete && <DataPermanentDeleteAction item={item} boards={boards} />}
            </div>
          </div>)}
        </div>
      </section>
    </div>
      : activeTab === 'display' ? <div className="settings-panel settings-content-region bottom-docked-surface">
        <section className="theme-settings-block">
          <div className="settings-row theme-selector-row">
            <div><strong>{localize("主题", "Theme")}</strong><span>{localize("设置应用配色、层级亮度以及看板和卡片圆角", "Set app colors, surface brightness, and board/card corner radius")}</span></div>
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
            <span>{localize("项目", "Project")}{DEFAULT_THEME_PALETTE.projectBrightness}</span><span>{localize("看板", "Board")}{DEFAULT_THEME_PALETTE.boardBrightness}</span><span>{localize("卡片", "Cards")}{DEFAULT_THEME_PALETTE.cardBrightness}</span><span>{localize("圆角", "Corner radius")}{DEFAULT_THEME_PALETTE.cornerRadius}{localize('px', 'px')}</span>
          </div>}
          {themeSettings.activeThemeId !== 'default' && themeSettings.activeThemeId !== 'custom' && (() => {
            const theme = themeSettings.themes.find((item) => item.id === themeSettings.activeThemeId)
            if (!theme) return null
            const rgb = hexToRgb(theme.color)
            return <div className="theme-summary"><span><i style={{ background: theme.color }} />{formatLocalized('RGB {red}, {green}, {blue}', 'RGB {red}, {green}, {blue}', { red: rgb.r, green: rgb.g, blue: rgb.b })}</span>
              <span>{localize("项目", "Project")}{theme.projectBrightness}</span><span>{localize("看板", "Board")}{theme.boardBrightness}</span><span>{localize("卡片", "Cards")}{theme.cardBrightness}</span><span>{localize("圆角", "Corner radius")}{theme.cornerRadius}{localize('px', 'px')}</span>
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
          <select className="settings-select" value={boardWidth} onChange={(event) => {
            const value = event.target.value as 'auto' | 'narrow' | 'medium' | 'wide'
            if (value === 'auto' && boardColumns === 'auto') {
              setDisplaySettingNotice(localize('看板个数和看板宽度不能同时设为自适应，请先设置固定的每行看板列数。', 'Board count and board width cannot both be automatic. Choose a fixed number of board columns first.'))
              return
            }
            setDisplaySettingNotice('')
            onBoardWidthChange(value)
          }}>
            <option value="auto">{localize("自适应", "Auto")}</option><option value="narrow">{localize("窄", "Narrow")}</option><option value="medium">{localize("中", "Medium")}</option><option value="wide">{localize("宽", "Wide")}</option>
          </select>
        </div>
        {displaySettingNotice && <div className="settings-display-notice" role="alert">{displaySettingNotice}</div>}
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
            ['projectViews', localize('切换项目视图', 'Switch project views'), localize('按界面顺序切换主视图、状态视图和已固定的标签视图', 'Switch among the main, status, and pinned tag views in interface order'), 9],
            ['planTabs', localize('切换计划标签', 'Switch Plan tabs'), localize('在计划页面中切换日历、日程和过期标签', 'Switch among Calendar, Schedule, and Overdue in Plan'), 3],
            ['boards', localize('进入项目主页', 'Open project home'), localize('无论当前在哪个页面，都返回项目主界面', 'Return to the main project view from any page')],
            ['tags', localize('进入 Tag 页面', 'Open Tags'), localize('打开 Tag 管理与相关卡片页面', 'Open tag management and related cards')],
            ['settings', localize('进入设置页面', 'Open Settings'), localize('打开应用设置页面', 'Open application settings')],
            ['plan', localize('进入计划页面', 'Open Plan'), localize('打开日历、日程和过期任务页面', 'Open Calendar, Schedule, and Overdue tasks')],
            ['search', localize('打开搜索', 'Open Search'), localize('打开全局搜索对话框', 'Open global search')],
            ['newSiblingCard', localize('在上方新增同级卡片', 'Add sibling card above'), localize('在当前焦点卡片上方新增一张同级卡片', 'Add a sibling card above the focused card')],
            ['newChildCard', localize('新增子卡片', 'Add child card'), localize('为当前焦点卡片新增一张子卡片', 'Add a child card to the focused card')],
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
        <div className="settings-section-label">{localize("推进提示", "Focus indicators")}</div>
        <div className="settings-row"><div><strong>{localize("Dock 推进提示", "Dock focus indicator")}</strong><span>{localize("推进时在 macOS Dock 图标显示剩余时间", "Show remaining focus time on the macOS Dock icon")}</span></div>
          <button className={dockTimerEnabled ? 'switch-control active' : 'switch-control'} role="switch" aria-checked={dockTimerEnabled}
            onClick={() => onDockTimerChange(!dockTimerEnabled)}><span /></button>
        </div>
        <div className="settings-row"><div><strong>{localize("状态栏推进提示", "Menu bar focus indicator")}</strong><span>{localize("推进时在 macOS 状态栏显示剩余时间", "Show remaining focus time in the macOS menu bar")}</span></div>
          <button className={statusBarTimerEnabled ? 'switch-control active' : 'switch-control'} role="switch" aria-checked={statusBarTimerEnabled}
            onClick={() => onStatusBarTimerChange(!statusBarTimerEnabled)}><span /></button>
        </div>
        <div className="settings-row"><div><strong>{localize("应用内 Banner 推进提示", "In-app focus banner")}</strong><span>{localize("推进时在应用内部显示计时 Banner", "Show the focus timer banner inside the app")}</span></div>
          <button className={inAppFocusBannerEnabled ? 'switch-control active' : 'switch-control'} role="switch" aria-checked={inAppFocusBannerEnabled}
            onClick={() => onInAppFocusBannerChange(!inAppFocusBannerEnabled)}><span /></button>
        </div>
      </div>}
  </section>
}
