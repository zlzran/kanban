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
  targetName: string
  childMode: boolean
  onClose: () => void
  onAdd: (items: BatchCardInput[]) => boolean
}

export function BatchAddCardsModal({ targetName, childMode, onClose, onAdd }: BatchAddCardsModalProps): React.JSX.Element {
  const [value, setValue] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const items = useMemo(() => parseBatchCards(value), [value])
  useEffect(() => textareaRef.current?.focus(), [])

  const submit = (): void => {
    if (items.length && onAdd(items)) onClose()
  }

  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="board-modal batch-add-cards-modal" onKeyDown={(event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submit()
      if (event.key === 'Escape') onClose()
    }}>
      <header><h2>{childMode ? localize('批量添加子卡片', 'Batch add subcards') : localize('批量添加卡片', 'Batch add cards')}</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label={localize('关闭', 'Close')}>×</button></header>
      <div className="modal-body">
        <p className="batch-add-target">{formatLocalized('添加到：{name}', 'Add to: {name}', { name: targetName })}</p>
        <label>{localize('卡片文本', 'Card text')}
          <textarea ref={textareaRef} rows={12} value={value} onChange={(event) => setValue(event.target.value)}
            placeholder={localize('每行一张卡片：标题 | 内容\n没有“|”时整行作为标题', 'One card per line: Title | Details\nWithout “|”, the whole line becomes the title')} />
        </label>
        <small className="field-hint">{formatLocalized('将创建 {count} 张卡片。内容中的其他“|”会被保留。', '{count} card(s) will be created. Additional “|” characters in details are preserved.', { count: items.length })}</small>
      </div>
      <footer><button type="button" className="secondary-button" onClick={onClose}>{localize('取消', 'Cancel')}</button>
        <button type="button" className="primary-button" disabled={!items.length} onClick={submit}>{localize('批量添加', 'Batch add')}</button></footer>
    </section>
  </div>
}

export default BatchAddCardsModal
