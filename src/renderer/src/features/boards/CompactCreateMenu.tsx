import { useFloatingMenu } from '../../hooks/useContextMenuPosition'
import { PlusOutlined } from '../../components/icons/Glyph'
import { useEffect, useRef, useState } from 'react'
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
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useFloatingMenu<HTMLDivElement>(open ? triggerRef : null, 'end', 'below')

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [open])


  return <>
    <button ref={triggerRef} type="button" className={className} title={tooltip ?? title} aria-label={title} disabled={disabled}
      aria-expanded={open} onClick={(event) => { event.stopPropagation(); setOpen((value) => !value) }}><PlusOutlined /></button>
    {open && createPortal(<div ref={popoverRef} className="compact-create-menu app-floating-menu app-floating-menu-portal"
      role="menu" onPointerDown={(event) => event.stopPropagation()}>
      {options.map((option) => <button type="button" role="menuitem" key={option.label} onClick={() => {
        setOpen(false)
        option.onSelect()
      }}>{option.label}</button>)}
    </div>, document.body)}
  </>
}
