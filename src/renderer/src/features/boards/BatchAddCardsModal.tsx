import { useEffect, useMemo, useRef, useState } from 'react'
import { formatLocalized, localize } from '../../contexts/LanguageContext'

export interface BatchCardInput {
  title: string
  content: string
}

export function parseBatchCards(value: string): BatchCardInput[] {
  return value.split(/\r?\n/).flatMap((line) => {
    const trimmed = line.trim()
    if (!trimmed) return []
    const halfWidthSeparator = trimmed.indexOf('|')
    const fullWidthSeparator = trimmed.indexOf('｜')
    const separator = halfWidthSeparator < 0
      ? fullWidthSeparator
      : fullWidthSeparator < 0 ? halfWidthSeparator : Math.min(halfWidthSeparator, fullWidthSeparator)
    const title = (separator < 0 ? trimmed : trimmed.slice(0, separator)).trim()
    if (!title) return []
    return [{ title, content: separator < 0 ? '' : trimmed.slice(separator + 1).trim() }]
  })
}

interface BatchAddCardsModalProps {
  notes?: boolean
  targetName: string
  childMode: boolean
  onClose: () => void
  onAdd: (items: BatchCardInput[]) => boolean | Promise<boolean>
}

export function BatchAddCardsModal({ notes, targetName, childMode, onClose, onAdd }: BatchAddCardsModalProps): React.JSX.Element {
  const [value, setValue] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const items = useMemo(() => parseBatchCards(value), [value])
  useEffect(() => textareaRef.current?.focus(), [])

  const [busy, setBusy] = useState(false)
  const submit = async (): Promise<void> => {
    if (busy || !items.length) return
    setBusy(true)
    try {
      if (await onAdd(items)) onClose()
    } finally {
      setBusy(false)
    }
  }

  return <div className="modal-backdrop" onMouseDown={(event) => !busy && event.target === event.currentTarget && onClose()}>
    <section className="board-modal batch-add-cards-modal" onKeyDown={(event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submit()
      if (!busy && event.key === 'Escape') onClose()
    }}>
      <header><h2>{notes ? localize('批量添加笔记', 'Batch add notes') : childMode ? localize('批量添加子卡片', 'Batch add subcards') : localize('批量添加卡片', 'Batch add cards')}</h2>
        <button type="button" className="icon-button" disabled={busy} onClick={onClose} aria-label={localize('关闭', 'Close')}>×</button></header>
      <div className="modal-body">
        <p className="batch-add-target">{formatLocalized('添加到：{name}', 'Add to: {name}', { name: targetName })}</p>
        <label>{notes ? localize('笔记文本', 'Note text') : localize('卡片文本', 'Card text')}
          <textarea disabled={busy} ref={textareaRef} rows={12} value={value} onChange={(event) => setValue(event.target.value)}
            placeholder={notes ? localize('每行一篇笔记，用 | 分隔标题和正文。', 'One note per line. Use | to separate the title and body.') : localize('每行一个任务，用 | 分隔标题和内容。', 'One task per line. Use | to separate the title and details.')} />
        </label>
        <small className="field-hint">{notes ? formatLocalized('将创建 {count} 篇笔记。', '{count} note(s) will be created.', { count: items.length }) : formatLocalized('将创建 {count} 张卡片。', '{count} card(s) will be created.', { count: items.length })}</small>
      </div>
      <footer><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{localize('取消', 'Cancel')}</button>
        <button type="button" className="primary-button" disabled={busy || !items.length} onClick={submit}>{localize('批量添加', 'Batch add')}</button></footer>
    </section>
  </div>
}

export default BatchAddCardsModal
