import { useState } from 'react'
import type { FocusProjectTotal } from '../../../shared/types'
import { formatFocusTime } from '../../../shared/utils'
import { localize as t } from '../contexts/LanguageContext'
import { focusDistribution, statisticsWindows } from '../domain/statistics'
import { History } from '../features/focus/FocusHistory'

function label(row: FocusProjectTotal) {
  return row.projectId ? row.title || t('已移除的项目', 'Removed project') : t('未分配', 'Unassigned')
}

export function FocusDistribution({ totals, start, end }: {
  totals: FocusProjectTotal[]; start: string; end: string
}) {
  const [expanded, setExpanded] = useState(false)
  const [selectedId, select] = useState<string>()
  const { minutes, leading, rest, other, unassigned } = focusDistribution(totals)
  const selected = totals.find(row => row.projectId === selectedId)
  const { bounds, labels } = statisticsWindows(start, end)
  const values = (title: string, row: Pick<FocusProjectTotal, 'minutes' | 'sessions'>) => {
    const percent = 100 * row.minutes / minutes
    return <>
      <span className="distribution-title">{title}</span>
      <span className="distribution-bar" aria-hidden="true"><i style={{ width: percent + '%' }} /></span>
      <strong>{formatFocusTime(row.minutes)}</strong>
      <span>{percent > 0 && percent < 0.1 ? '<0.1' : Number(percent.toFixed(1))}%</span>
      <span>{row.sessions} {t('次', 'sessions')}</span>
    </>
  }
  const projectRow = (row: FocusProjectTotal) =>
    <button type="button" key={row.projectId} className={row.projectId ? 'distribution-row' : 'distribution-row unassigned'}
      aria-haspopup="dialog" onClick={() => select(row.projectId)}>{values(label(row), row)}</button>
  return <article className="statistics-card themed-card-surface selected-period focus-distribution">
    <header><span>{t('项目推进时间分布', 'Focus time by project')}</span><small>{labels[0]}</small></header>
    {minutes <= 0 ? <p>{t('所选时段内暂无推进时长', 'No focus time in this period')}</p> : <>
      {leading.map(projectRow)}
      {rest.length > 0 && <>
        <button type="button" className="distribution-row other" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {values((expanded ? '▾ ' : '▸ ') + t('其他项目', 'Other projects') + ' (' + rest.length + ')', other)}
        </button>
        {expanded && <div className="distribution-extra">{rest.map(projectRow)}</div>}
      </>}
      {unassigned && projectRow(unassigned)}
      <p>{t('按记录产生时的项目归属统计。点击项目查看推进记录。', 'Grouped by project at the time of focus. Select a row to see records.')}</p>
    </>}
    {selected && <History selection={{ projectId: selected.projectId, heading: label(selected) + ' · ' + labels[0],
      distribution: { start: bounds[1], end: bounds[0] } }} close={() => select(undefined)} />}
  </article>
}
