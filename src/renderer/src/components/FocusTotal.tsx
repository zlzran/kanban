import { useFocusHistory } from '../features/focus/FocusHistory'
import { formatFocusHours } from '../../../shared/utils'
import { formatLocalized } from '../contexts/LanguageContext'
import { CardActionIcon } from './icons/AppIcons'

export function FocusTotal({ scope, minutes, projectId, boardId }: {
  scope: 'project' | 'board'
  projectId: string
  boardId?: string
  minutes: number
  pomodoros: number
}): React.JSX.Element {
  const open = useFocusHistory()
  const count = formatFocusHours(minutes)
  const tooltip = formatLocalized('累计用时 {minutes} 分钟', 'Time spent: {minutes} min', {
    minutes: Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1)
  })
  return <button type="button" className={`${scope}-focus-stat`} onClick={event => {
    event.stopPropagation()
    open({ projectId, boardId })
  }} aria-label={scope === 'project'
    ? formatLocalized('查看项目推进记录，{time}', 'View project focus history, {time}', { time: count })
    : formatLocalized('查看看板推进记录，{time}', 'View kanban focus history, {time}', { time: count })} data-tooltip={tooltip}>
    <CardActionIcon name="focus" /><span>{count}</span>
  </button>
}
