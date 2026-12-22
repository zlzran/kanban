import { PlusOutlined } from '../../components/icons/Glyph'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface CompactCreateMenuOption {
  label: string
  onSelect: () => void
}

export function CompactCreateMenu({ className, title, tooltip, options, disabled = false }: {
  className: string
  title: string
  tooltip?: string
  options: CompactCreateMenuOption[]
  disabled?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const popover = popoverRef.current
    if (!trigger || !popover) return
    const anchor = trigger.getBoundingClientRect()
    const rect = popover.getBoundingClientRect()
    const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, anchor.right - rect.width))
    const top = anchor.bottom + rect.height + 6 <= window.innerHeight - 8
      ? anchor.bottom + 6
      : Math.max(8, anchor.top - rect.height - 6)
    setPosition({ left, top })
  }, [open])

  return <>
    <button ref={triggerRef} type="button" className={className} title={tooltip ?? title} aria-label={title} disabled={disabled}
      aria-expanded={open} onClick={(event) => { event.stopPropagation(); setOpen((value) => !value) }}><PlusOutlined /></button>
    {open && createPortal(<div ref={popoverRef} className="compact-create-menu app-floating-menu app-floating-menu-portal"
      style={position} role="menu" onPointerDown={(event) => event.stopPropagation()}>
      {options.map((option) => <button type="button" role="menuitem" key={option.label} onClick={() => {
        setOpen(false)
        option.onSelect()
      }}>{option.label}</button>)}
    </div>, document.body)}
  </>
}
