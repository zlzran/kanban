import { localize } from '../../contexts/LanguageContext'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EyeIcon, FlagIcon } from '../../components/icons/AppIcons'
import { TagProjectFilter } from '../boards/BoardComponents'
import BoardStatusFilterAction from '../boards/BoardStatusFilterAction'
import MergeRepeatsButton from './MergeRepeatsButton'

export function OverdueFilterControl({ value, onChange, projects, selectedProjectIds, onProjectChange, flaggedOnly, onFlaggedOnlyChange, leading, compact = false, mergeRepeats, onMergeRepeatsChange }: {
  value: BoardFilter
  onChange: (value: BoardFilter) => void
  projects: Project[]
  selectedProjectIds: Set<string>
  onProjectChange: (selectedIds: Set<string>) => void
  flaggedOnly?: boolean
  onFlaggedOnlyChange?: (value: boolean) => void
  leading?: React.ReactNode
  compact?: boolean
  mergeRepeats?: boolean
  onMergeRepeatsChange?: (value: boolean) => void
}): React.JSX.Element {
  return <section className={compact ? 'overdue-display-bar compact' : 'overdue-display-bar'}>
    <div className="page-display-leading">
      {leading}
    </div>
    <div className="overdue-display-action">
      <TagProjectFilter projects={projects} selectedIds={selectedProjectIds} onChange={onProjectChange} />
      {onMergeRepeatsChange && <MergeRepeatsButton mode="merge" value={Boolean(mergeRepeats)} onChange={onMergeRepeatsChange} />}
      {onFlaggedOnlyChange && <button className={flaggedOnly ? 'overdue-flag-filter selected' : 'overdue-flag-filter'}
        aria-pressed={Boolean(flaggedOnly)} data-tooltip={flaggedOnly ? localize('显示全部过期任务', 'Show all overdue tasks') : localize('只显示重要的过期任务', 'Show important overdue tasks only')}
        aria-label={localize("只显示重要的过期任务", "Important overdue tasks only")} onClick={() => onFlaggedOnlyChange(!flaggedOnly)}>
        <FlagIcon filled={flaggedOnly} />
      </button>}
      <BoardStatusFilterAction value={value} managementOpen={false} onOpen={() => undefined} onChange={onChange} />
    </div>
  </section>
}

export function InboxHeader({ count, settings, onChange }: {
  count: number
  settings: BoardState['inboxSettings']
  onChange: (settings: BoardState['inboxSettings']) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState({ left: 8, top: 8 })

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

  const toggleOpen = (): void => {
    if (open) { setOpen(false); return }
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 166
    const height = 208
    setPosition({
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
      top: rect.bottom + 6 + height <= window.innerHeight - 8 ? rect.bottom + 6 : Math.max(8, rect.top - height - 6)
    })
    setOpen(true)
  }

  const options: Array<{ key: keyof BoardState['inboxSettings']; label: string }> = [
    { key: 'waiting', label: localize('等待中', 'Waiting') },
    { key: 'in_progress', label: localize('进行中', 'In progress') },
    { key: 'done', label: localize('已完成', 'Completed') },
    { key: 'staged', label: localize('将来某时', 'Someday') },
    { key: 'abandoned', label: localize('已暂停', 'Paused') }
  ]
  return <>
    <header className="topbar inbox-topbar page-top-region">
      <div className="topbar-title"><h1>{localize("收件箱", "Inbox")}</h1><span>{count}</span></div>
    </header>
    <section className="overdue-display-bar inbox-display-bar page-filter-region">
      <div className="page-display-leading" />
      <div className="inbox-manager overdue-display-action" ref={containerRef}>
        <button ref={buttonRef} className={open ? 'overdue-display-button active' : 'overdue-display-button'} onClick={toggleOpen}
          data-tooltip={localize("卡片状态", "Card status")} aria-label={localize("收件箱卡片状态", "Inbox card status")}><EyeIcon /></button>
        {open && createPortal(<div ref={popoverRef} className="inbox-manager-popover app-floating-menu app-floating-menu-portal" style={{ ...position, right: 'auto' }} onPointerDown={(event) => event.stopPropagation()}>
          <strong>{localize("卡片状态", "Card status")}</strong>
          {options.map((option) => <label key={option.key}>
            <input type="checkbox" checked={settings[option.key]}
              onChange={(event) => onChange({ ...settings, [option.key]: event.target.checked })} />
            {option.label}
          </label>)}
        </div>, document.body)}
      </div>
    </section>
  </>
}
