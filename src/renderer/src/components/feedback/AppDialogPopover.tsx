import { formatLocalized, localize } from '../../contexts/LanguageContext'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface AppDialogOptions {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  verificationText?: string
}

export interface AppDialogChoiceOptions {
  title: string
  message?: string
  choices: Array<{ label: string; value: string; primary?: boolean }>
}

interface AppDialogRequest extends AppDialogOptions {
  id: number
  kind: 'alert' | 'confirm' | 'choice'
  choices?: AppDialogChoiceOptions['choices']
  anchor: { left: number; right: number; top: number; bottom: number } | null
  resolve: (result: boolean | string | null) => void
}

let nextRequestId = 1
let requestListener: ((request: AppDialogRequest | null) => void) | null = null
const requestQueue: AppDialogRequest[] = []

function currentAnchor(): AppDialogRequest['anchor'] {
  const element = document.activeElement
  if (!(element instanceof HTMLElement) || element === document.body) return null
  const rect = element.getBoundingClientRect()
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
}

function enqueue(kind: AppDialogRequest['kind'], options: AppDialogOptions & { choices?: AppDialogChoiceOptions['choices'] }): Promise<boolean | string | null> {
  return new Promise((resolve) => {
    requestQueue.push({ ...options, id: nextRequestId++, kind, anchor: currentAnchor(), resolve })
    if (requestQueue.length === 1) requestListener?.(requestQueue[0])
  })
}

function settleCurrent(result: boolean | string | null): void {
  const request = requestQueue.shift()
  request?.resolve(result)
  requestListener?.(requestQueue[0] || null)
}

export async function showAppAlert(options: AppDialogOptions): Promise<void> {
  await enqueue('alert', options)
}

export function showAppConfirm(options: AppDialogOptions): Promise<boolean> {
  return enqueue('confirm', options).then((result) => result === true)
}

export function showAppChoice(options: AppDialogChoiceOptions): Promise<string | null> {
  return enqueue('choice', options).then((result) => typeof result === 'string' ? result : null)
}

export function AppDialogPopoverHost(): React.JSX.Element | null {
  const [request, setRequest] = useState<AppDialogRequest | null>(null)
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const [verificationValue, setVerificationValue] = useState('')
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    requestListener = setRequest
    setRequest(requestQueue[0] || null)
    return () => { if (requestListener === setRequest) requestListener = null }
  }, [])

  useEffect(() => setVerificationValue(''), [request?.id])

  useLayoutEffect(() => {
    if (!request) return
    const popover = popoverRef.current
    if (!popover) return
    popover.showPopover()
    const updatePosition = (): void => {
      const rect = popover.getBoundingClientRect()
      if (!request.anchor) {
        setPosition({
          left: Math.max(8, (window.innerWidth - rect.width) / 2),
          top: Math.max(8, (window.innerHeight - rect.height) / 2)
        })
        return
      }
      const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, request.anchor.right - rect.width))
      const below = request.anchor.bottom + 7
      const top = below + rect.height <= window.innerHeight - 8
        ? below
        : Math.max(8, request.anchor.top - rect.height - 7)
      setPosition({ left, top })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => {
      window.removeEventListener('resize', updatePosition)
      if (popover.matches(':popover-open')) popover.hidePopover()
    }
  }, [request])

  useEffect(() => {
    if (!request) return
    const closeOnOutsideClick = (event: PointerEvent): void => {
      if (!popoverRef.current?.contains(event.target as Node)) settleCurrent(request.kind === 'confirm' ? false : null)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') settleCurrent(request.kind === 'confirm' ? false : null)
    }
    document.addEventListener('pointerdown', closeOnOutsideClick, true)
    document.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick, true)
      document.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [request])

  if (!request) return null
  return <div ref={popoverRef} popover="manual" className={`app-dialog-popover${request.danger ? ' danger' : ''}`}
    style={position} role={request.kind === 'alert' ? 'alertdialog' : 'dialog'} aria-modal="false" aria-label={request.title}
    onPointerDown={(event) => event.stopPropagation()}>
    <strong>{request.title}</strong>
    {request.message && <p>{request.message}</p>}
    {request.kind === 'confirm' && request.verificationText && <label className="app-dialog-verification">
      <span>{formatLocalized('请输入“{value}”以确认', 'Enter “{value}” to confirm', { value: request.verificationText })}</span>
      <input autoFocus value={verificationValue} onChange={(event) => setVerificationValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && verificationValue.trim() === request.verificationText) settleCurrent(true)
        }} />
    </label>}
    <div className="app-dialog-popover-actions">
      {request.kind === 'confirm' && <button autoFocus={!request.verificationText} onClick={() => settleCurrent(false)}>{request.cancelLabel || localize('取消', 'Cancel')}</button>}
      {request.kind === 'choice' && request.choices?.map((choice, index) => <button key={choice.value}
        autoFocus={index === 0} className={choice.primary ? 'confirm' : undefined}
        onClick={() => settleCurrent(choice.value)}>{choice.label}</button>)}
      {request.kind !== 'choice' && <button autoFocus={request.kind === 'alert'} className={request.danger ? 'danger' : 'confirm'}
        disabled={Boolean(request.verificationText && verificationValue.trim() !== request.verificationText)} onClick={() => settleCurrent(true)}>
        {request.confirmLabel || (request.kind === 'alert' ? localize('知道了', 'OK') : localize('确认', 'Confirm'))}
      </button>}
    </div>
  </div>
}
