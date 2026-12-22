import { formatFocusDecimal } from '../../../shared/utils'
import { formatLocalized } from '../contexts/LanguageContext'
import { CardActionIcon } from './icons/AppIcons'

export function FocusTotal({ scope, minutes, pomodoros }: {
  scope: 'project' | 'board'
  minutes: number
  pomodoros: number
}): React.JSX.Element {
  const count = formatFocusDecimal(pomodoros)
  const tooltip = formatLocalized('已累计 {pomodoros} 个番茄，共 {minutes} 分钟', '{pomodoros} pomodoros, {minutes} minutes total', {
    pomodoros: count, minutes: Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1)
  })
  return <span className={`${scope}-focus-stat`} role="img" aria-label={tooltip} data-tooltip={tooltip}>
    <CardActionIcon name="focus" /><span>{count}</span>
  </span>
}
