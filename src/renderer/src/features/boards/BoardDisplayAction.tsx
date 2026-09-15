import { localize, localizeCardStatus } from '../../contexts/LanguageContext'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EyeIcon } from '../../components/icons/AppIcons'
import { CARD_FILTER_OPTIONS, type BoardParentDisplay } from './cardDisplayUtils'

export default function BoardDisplayAction({ value, managementOpen, onOpen, onChange }: {
  value: BoardParentDisplay
  managementOpen: boolean
  onOpen: () => void
  onChange: (display: BoardParentDisplay) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const options: Array<{ value: BoardParentDisplay }> = CARD_FILTER_OPTIONS

  useEffect(() => { if (managementOpen) setOpen(false) }, [managementOpen])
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
    const width = 140
    const estimatedHeight = 190
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width))
    const below = rect.bottom + 6
    const top = below + estimatedHeight <= window.innerHeight - 8 ? below : Math.max(8, rect.top - estimatedHeight - 6)
    setPosition({ left, top })
    onOpen()
    setOpen(true)
  }

  return <div className="board-display-action" ref={containerRef}>
    <button ref={buttonRef} className={open ? 'icon-button board-display-button active' : 'icon-button board-display-button'}
      onPointerDown={(event) => event.stopPropagation()} onDragStart={(event) => event.preventDefault()}
      onClick={toggle} title={localize("卡片状态", "Card status")} aria-label={localize("卡片状态", "Card status")}><EyeIcon /></button>
    {open && createPortal(<div ref={popoverRef} className="board-display-popover app-floating-menu" style={position} role="radiogroup" aria-label={localize("卡片状态", "Card status")}
      onPointerDown={(event) => event.stopPropagation()}>
      <strong>{localize("卡片状态", "Card status")}</strong>
      {options.map((option) => <label key={option.value}>
        <input type="radio" name="board-parent-display" value={option.value} checked={value === option.value}
          onChange={() => { onChange(option.value); setOpen(false) }} />
        <span>{localizeCardStatus(option.value)}</span>
      </label>)}
    </div>, document.body)}
  </div>
}
