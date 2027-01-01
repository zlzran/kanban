import { Fragment, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { localize } from '../../contexts/LanguageContext'
import { captureWorkspaceGuard, storeTaskImages } from '../../platform/electronWorkspaceRepository'
import './taskImages.css'

const imageToken = /!\[image\]\((yishankanban-attachment:\/\/image\/[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))\)/g
const token = (src: string) => '![image](' + src + ')'
const serialize = (parts: string[], remove?: number): string =>
  parts.map((part, i) => i === remove ? '' : i % 2 ? token(part) : part).join('')

function Viewer({ src, close, remove }: { src: string; close: () => void; remove: () => void }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(<dialog className="task-photo-viewer" ref={dialog}
    onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()} onCancel={close}>
    <header>
      <button onClick={() => setScale(Math.max(0.5, scale - .5))} aria-label={localize('缩小', 'Zoom out')}>−</button>
      <button onClick={() => setScale(1)}>{Math.round(scale * 100)}%</button>
      <button onClick={() => setScale(Math.min(5, scale + .5))} aria-label={localize('放大', 'Zoom in')}>+</button>
      <button onClick={remove}>{localize('删除图片', 'Remove image')}</button>
      <button onClick={close}>{localize('关闭', 'Close')}</button>
    </header>
    <div><img src={src} draggable={false} style={{ width: scale * 100 + '%', height: scale * 100 + '%' }}
      onDoubleClick={() => setScale(scale === 1 ? 2 : 1)} /></div>
  </dialog>, document.body)
}

export interface TaskInput {
  focusEnd(): void
  flush(save: (value: string) => void): void
}

interface Props {
  initial: string
  input: Ref<TaskInput>
  commit(value: string): void
  cancel(): void
  dropped?: File[]
}

export function TaskImageEditor({ initial, input, commit, cancel, dropped }: Props): React.JSX.Element {
  const [value, render] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [preview, setPreview] = useState<number>()
  const draft = useRef(initial)
  const pending = useRef(false)
  const afterImport = useRef<((value: string) => void) | null>(null)
  const container = useRef<HTMLDivElement>(null)
  const caret = useRef<number | null>(null)
  const parts = value.split(imageToken)
  const fields = () => container.current?.querySelectorAll('textarea')
  function update(next: string): void { draft.current = next; render(next) }
  function flush(save: (text: string) => void): void {
    if (pending.current) afterImport.current = save
    else save(draft.current)
  }
  useImperativeHandle(input, () => ({
    flush,
    focusEnd() {
      const field = fields()?.item(parts.length >> 1)
      if (!field) return
      field.focus({ preventScroll: true })
      field.setSelectionRange(field.value.length, field.value.length)
    }
  }))
  useLayoutEffect(() => {
    if (caret.current === null || busy) return
    const field = fields()?.item(caret.current)
    caret.current = null
    field?.focus({ preventScroll: true })
    field?.setSelectionRange(0, 0)
  }, [value, busy, preview])

  function insert(files: File[], i: number, start: number, end: number): void {
    if (pending.current || !files.length) return
    pending.current = true
    setBusy(true)
    setFailed(false)
    const active = captureWorkspaceGuard()
    const old = draft.current.split(imageToken)
    void storeTaskImages(files, sources => {
      if (!active()) return
      old[i] = old[i].slice(0, start) + sources.map(token).join('') + old[i].slice(end)
      caret.current = i / 2 + sources.length
      update(serialize(old))
    }, () => {
      if (active()) setFailed(true)
    }, () => {
      pending.current = false
      setBusy(false)
      const save = afterImport.current
      afterImport.current = null
      if (save && active()) save(draft.current)
    })
  }
  const started = useRef(false)
  useLayoutEffect(() => {
    if (dropped?.length && !started.current) {
      started.current = true
      const last = parts.length - 1
      insert(dropped, last, parts[last].length, parts[last].length)
    }
  }, [dropped])

  return <div ref={container} className="task-photo-editor" onClick={e => e.stopPropagation()}
    onDoubleClick={e => e.stopPropagation()} onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget) && !e.relatedTarget?.closest('.task-photo-viewer') && preview === undefined) flush(commit)
    }}>
    {parts.map((part, i) => i % 2
      ? <button key={i} type="button" className="task-photo-thumb" onMouseDown={e => e.preventDefault()}
          onClick={() => setPreview(i)} disabled={busy}>
          <img src={part} draggable={false} alt={localize('查看图片', 'View image')} />
        </button>
      : <textarea key={i} className="card-inline-input content" value={part} rows={1} readOnly={busy}
          aria-label={localize('编辑卡片内容', 'Edit card details')}
          onChange={e => {
            const next = draft.current.split(imageToken)
            next[i] = e.currentTarget.value
            update(serialize(next))
          }}
          onPaste={e => {
            const files = imageFiles(e.clipboardData)
            if (!files.length) return
            e.preventDefault()
            insert(files, i, e.currentTarget.selectionStart, e.currentTarget.selectionEnd)
          }}
          onDrop={e => {
            const files = imageFiles(e.dataTransfer)
            if (!files.length) return
            e.stopPropagation()
            e.preventDefault()
            insert(files, i, e.currentTarget.selectionStart, e.currentTarget.selectionEnd)
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur() }
            if (e.key === 'Escape' && !pending.current) cancel()
          }} />)}
    {busy && <span role="status">{localize('正在插入图片…', 'Inserting image…')}</span>}
    {failed && <span role="alert">{localize('无法插入图片，请检查格式和大小', 'Cannot insert image. Check the format and size.')}</span>}
    {preview !== undefined && <Viewer src={parts[preview]} close={() => {
      caret.current = (preview + 1) / 2
      setPreview(undefined)
    }} remove={() => {
      caret.current = (preview - 1) / 2
      update(serialize(parts, preview))
      setPreview(undefined)
    }} />}
  </div>
}

export function imageFiles(data: DataTransfer): File[] {
  return Array.from(data.files).filter(file => file.type.startsWith('image/'))
}

export function TaskBody({ value, remove }: { value: string; remove(value: string): void }): React.JSX.Element {
  const [preview, setPreview] = useState<number>()
  if (!value.includes("![image](")) return <>{value}</>
  const parts = value.split(imageToken)
  return <>{parts.map((part, i) => i % 2
    ? <img className="task-body-photo" key={i} loading="lazy" draggable={false}
        alt={localize('查看图片', 'View image')} src={part}
        onClick={e => { e.stopPropagation(); setPreview(i) }} />
    : <Fragment key={i}>{part}</Fragment>)}
    {preview !== undefined && parts[preview] && <Viewer src={parts[preview]} close={() => setPreview(undefined)}
      remove={() => {
        remove(serialize(parts, preview))
        setPreview(undefined)
      }} />}
  </>
}
