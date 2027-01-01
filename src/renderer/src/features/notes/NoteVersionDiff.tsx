import { useMemo, useRef, useState } from 'react'
import { localize as t } from '../../contexts/LanguageContext'
import { compareNoteText, type Row } from './compareNoteText'

function cell(row: Row, side: 'left' | 'right') {
  const number = row[side]
  const hidden = side === 'left' ? 'added' : 'removed'
  return <div className={number ? side : 'gap'}>
    <small aria-hidden="true">{number}</small>
    <div>{number && row.changes.map(({ kind, text }, index) => {
      if (kind === hidden) return null
      if (kind === 'same') return text
      const Tag = kind === 'added' ? 'ins' : 'del'
      return <Tag key={index}>{text}</Tag>
    })}</div>
  </div>
}

export function NoteVersionDiff({ before, after }: { before: string; after: string }) {
  const { rows, groups } = useMemo(() => compareNoteText(before, after), [before, after])
  const viewport = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)
  function jump(direction: number) {
    const next = !active && direction < 0 ? groups : (active - 1 + direction + groups) % groups + 1
    setActive(next)
    viewport.current?.querySelector('[data-group="' + next + '"]')?.scrollIntoView({ block: 'center' })
  }
  return <div className="note-version-diff">
    <header>
      {groups ? <>
        <span>{active || '–'} / {groups} {t('处差异', 'changes')}</span>
        <button type="button" aria-label={t('上一处差异', 'Previous change')} onClick={() => jump(-1)}>↑</button>
        <button type="button" aria-label={t('下一处差异', 'Next change')} onClick={() => jump(1)}>↓</button>
      </> : <span role="status">{t('与当前版本的 Markdown 内容一致', 'Markdown matches the current version')}</span>}
    </header>
    <div className="note-diff-content" tabIndex={0} ref={viewport}>
      <div className="nd-head"><strong>{t('历史版本', 'Historical version')}</strong><strong>{t('当前版本', 'Current version')}</strong></div>
      {rows.map((row, index) => <div key={index} className="nd-row" data-group={row.group || undefined}
        aria-current={!!active && row.group === active}>
        {cell(row, 'left')}{cell(row, 'right')}
      </div>)}
    </div>
  </div>
}
