import { useState } from 'react'
import type { TaskComparison, TaskReview, TaskTrendRequest } from '../../../shared/types'
import { formatFocusTime as time } from '../../../shared/utils'
import { localize as t } from '../contexts/LanguageContext'
import type { ReportUnit, statisticsReport } from '../domain/statistics'

export function reportChoices() {
  return [['thisWeek', t('本周', 'This week')], ['lastWeek', t('上周', 'Last week')],
    ['thisMonth', t('本月', 'This month')], ['lastMonth', t('上月', 'Last month')]]
}

type Props = {
  period: string; change: (value: string) => void; unit?: ReportUnit; labels: string[]; current: boolean
  report: ReturnType<typeof statisticsReport>; review?: TaskReview | null; groups?: TaskComparison[] | null
  taskScope: TaskTrendRequest['taskScope']; projectNames: string[]; restricted: boolean; retry: () => void
}

function rate(done: number, total: number) {
  return total ? Number((done * 100 / total).toFixed(1)) + '% (' + done + '/' + total + ')' : '—'
}

function delta(value: number, format: (n: number) => string = String) {
  return (value > 0 ? '+' : value < 0 ? '−' : '') + format(Math.abs(value))
}

function reportLines({ report, current, labels, taskScope }: Props, review: TaskReview, groups: TaskComparison[]) {
  const [now, prev] = report.periods
  const { habit, projectTotals, focusDays } = report
  const days = report.current.trend?.days ?? []
  const added = days.reduce((sum, d) => sum + d.created, 0)
  const generated = days.reduce((sum, d) => sum + d.generated, 0)
  const c = review.counts
  const lines: [string, string][] = []
  lines.push([t('任务', 'Tasks'), t(`新增 ${added} 项，其中自动生成 ${generated} 项。完成 ${now.completed} 项。`,
    `${added} created, including ${generated} generated. ${now.completed} completed.`)])
  const active = (focusDays ?? []).filter(day => day.minutes > 0).length
  lines.push([t('推进', 'Focus'), t(`${now.sessions} 次，共 ${time(now.minutes)}，活跃 ${active} 天。`,
    `${now.sessions} sessions, ${time(now.minutes)} across ${active} active days.`)])
  const change = current
    ? t(`上期完成 ${prev.completed} 项，推进 ${time(prev.minutes)}。本期含未结束的今天。`,
      `Previous period: ${prev.completed} completed, ${time(prev.minutes)} of focus. This period includes today so far.`)
    : t(`完成数变化 ${delta(now.completed - prev.completed)}，推进时长变化 ${delta(now.minutes - prev.minutes, time)}。`,
      `Change in completions ${delta(now.completed - prev.completed)}, focus time ${delta(now.minutes - prev.minutes, time)}.`)
  lines.push([t('对比', 'Comparison'), labels[1] + ' · ' + change])
  const quality = [t('按时完成率 ', 'On-time rate ') + rate(c.onTime, c.onTime + c.late),
    t('处理周期中位数 ', 'Median lead time ') + (c.duration ? time(review.medianMinutes) : '—')]
  if (taskScope !== 'ordinary') quality.push(t('周期任务完成率 ', 'Recurring completion ') + rate(c.instanceDone, c.instanceDone + c.instanceOpen))
  lines.push([t('完成质量', 'Completion'), quality.join(' · ')])
  const top = groups.filter(g => g.completed > 0).sort((a, b) => b.completed - a.completed).slice(0, 3)
  if (top.length) lines.push([t('完成最多', 'Most completions'), top.map(g =>
    (g.title || t('未分配', 'Unassigned')) + ' × ' + g.completed).join(' · ')])
  const focus = projectTotals.filter(g => g.minutes > 0).sort((a, b) => b.minutes - a.minutes).slice(0, 3)
  if (focus.length) lines.push([t('推进最多', 'Most focus'), focus.map(g =>
    (g.title || (g.projectId ? t('已移除的项目', 'Removed project') : t('未分配', 'Unassigned'))) + ' ' + time(g.minutes)).join(' · ')])
  if (habit?.planned) lines.push([t('习惯完成率', 'Habit completion'), rate(habit.completed, habit.planned)])
  const { overdue, importantOverdue } = report.current
  lines.push([t('当前待跟进', 'Follow-up now'), t(`当前过期 ${overdue} 项，其中重要 ${importantOverdue} 项。`,
    `${overdue} currently overdue, including ${importantOverdue} important tasks.`)])
  return lines
}

export function PeriodReport(props: Props) {
  const { unit, labels, period, change, review, groups, restricted, projectNames, taskScope, retry } = props
  const [copied, setCopied] = useState('')
  const [failed, setFailed] = useState(false)
  const title = (unit === 'week' ? t('周报', 'Weekly report') : unit === 'month' ? t('月报', 'Monthly report')
    : t('复盘报告', 'Review report')) + ' · ' + labels[0]
  const scope = [restricted ? projectNames.join(' / ') || t('所选范围', 'Selected scope') : t('全部可见项目', 'All visible projects'),
    taskScope === 'ordinary' ? t('普通任务', 'Ordinary tasks') : taskScope === 'recurring' ? t('周期任务', 'Recurring tasks') : t('全部任务', 'All tasks'),
    taskScope && t('推进和习惯不按任务类型筛选', 'Task type only filters task metrics')].filter(Boolean).join(' · ')
  const lines = review && groups ? reportLines(props, review, groups) : []
  const plain = (value: string) => value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>]/g, '\\$&')
  const markdown = ['## ' + title, plain(scope), lines.map(([key, value]) => '- **' + key + '**  ' + plain(value)).join('\n')].join('\n\n')
  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(markdown)
      setFailed(false)
      window.setTimeout(() => setCopied(''), 2000)
    } catch { setFailed(true) }
  }
  return <article className="statistics-card themed-card-surface selected-period period-report">
    <header><span>{title}</span>
      <div className="trend-units">{reportChoices().map(([value, name]) =>
        <button key={value} aria-pressed={period === value} onClick={() => change(value)}>{name}</button>)}</div>
      <button className="copy-report" disabled={!lines.length} onClick={() => void copy()}>
        {copied === markdown && !failed ? t('已复制', 'Copied') : t('复制报告', 'Copy report')}</button>
    </header>
    <small>{scope}</small>
    {review === null || groups === null ? <p>{t('报告数据不完整', 'Report data unavailable')} <button onClick={retry}>{t('重试', 'Retry')}</button></p>
      : !lines.length ? <p role="status">{t('正在生成报告…', 'Preparing report…')}</p>
      : <dl>{lines.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
    {failed && <><p role="alert">{t('复制失败，请手动复制下方内容。', 'Copy failed. Select the text below to copy manually.')}</p>
      <textarea readOnly aria-label={title} value={markdown} onFocus={e => e.target.select()} /></>}
  </article>
}
