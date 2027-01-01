import { useStatisticsRead } from '../hooks/useStatisticsRead'
import type { TaskReview, TaskTrendRequest } from '../../../shared/types'
import { formatFocusTime } from '../../../shared/utils'
import { localize as t } from '../contexts/LanguageContext'
import { statisticsWindows } from '../domain/statistics'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import type { DetailSelection } from './StatisticsDetails'

export function useReview(active: boolean, key: string, ids: string, now: string, start: string, end: string,
  taskScope: TaskTrendRequest['taskScope'], version: number) {
  return useStatisticsRead(active, key, JSON.stringify([now, version]), async () => {
    const { bounds } = statisticsWindows(start, end)
    const { trend } = await workspaceRepository.loadTaskStatistics(JSON.parse(ids), now, ...bounds, {
      metric: 'review', taskScope, bounds: [bounds[1], bounds[0]]
    })
    const data = trend?.review
    if (!data) throw new Error('Missing statistics')
    return data
  })
}

function duration(minutes: number) {
  const days = Math.floor(minutes / 1440)
  return days ? days + t(' 天 ', ' d ') + formatFocusTime(minutes % 1440) : formatFocusTime(minutes)
}

export function Review({ data, ordinary, start, end, open, retry }: {
  data?: TaskReview | null; ordinary: boolean; start: string; end: string
  open: (selection: DetailSelection) => void; retry: () => void
}) {
  if (data === null) return <p role="alert">{t('复盘指标加载失败', 'Could not load review metrics')} <button onClick={retry}>{t('重试', 'Retry')}</button></p>
  if (!data) return <p role="status">{t('正在计算复盘指标…', 'Loading review metrics…')}</p>
  const { counts: c } = data
  const { bounds, labels } = statisticsWindows(start, end)
  const range = { start: bounds[1], end: bounds[0] }
  function row(bucket: string, title: string) {
    return <button disabled={!c[bucket]} aria-haspopup="dialog" onClick={event => {
      event.currentTarget.focus({ preventScroll: true })
      open({ metric: 'review', query: { bucket }, heading: title + ' · ' + labels[0], count: c[bucket], range })
    }}><span>{title}</span><strong>{c[bucket]}</strong></button>
  }
  function rate(done: number, total: number) {
    return <div className="focus-totals"><strong>{total ? Number((100 * done / total).toFixed(1)) + '%' : '—'}</strong>
      <span>{done} / {total}</span></div>
  }
  return <>
    <article className={'statistics-card themed-card-surface backlog review-card' + (ordinary ? ' selected-period' : '')}>
      <header><span>{t('按时完成率', 'On-time completion')}</span><small>{labels[0]}</small></header>
      {rate(c.onTime, c.onTime + c.late)}
      <p>{t('按期内完成任务的当前截止时间计算，无截止时间的任务不计入比例。', 'Uses current deadlines for tasks completed in this period. Undated tasks are excluded from the rate.')}</p>
      {row('onTime', t('按时完成', 'On time'))}
      {row('late', t('逾期完成', 'Late'))}
      {row('noDue', t('无有效截止时间', 'No valid deadline'))}
    </article>
    {!ordinary && <article className="statistics-card themed-card-surface backlog review-card">
      <header><span>{t('周期任务完成率', 'Recurring completion')}</span><small>{labels[0]}</small></header>
      {rate(c.instanceDone, c.instanceDone + c.instanceOpen)}
      <p>{t('按期内已触发实例的当前状态计算，含暂停实例和跨期完成。', 'Uses current status for instances triggered in this period, including paused instances and later completions.')}</p>
      {row('instanceDone', t('已完成实例', 'Completed instances'))}
      {row('instanceOpen', t('未完成实例', 'Open instances'))}
    </article>}
    <article className="statistics-card themed-card-surface backlog selected-period review-card">
      <header><span>{t('任务处理周期', 'Task lead time')}</span><small>{labels[0]}</small></header>
      <div className="focus-totals">
        <span>{t('中位数', 'Median')}</span><strong>{c.duration ? duration(data.medianMinutes) : '—'}</strong>
        <span>{t('平均值', 'Mean')}</span><strong>{c.duration ? duration(data.meanMinutes) : '—'}</strong>
      </div>
      <p>{t('从创建到最近一次完成的总时长，包含等待时间。只统计期内完成且时间有效的任务。', 'Elapsed time from creation to latest completion, including waiting. Only valid durations for tasks completed in this period are included.')}</p>
      {row('duration', t('有效样本', 'Valid samples'))}
      {row('underDay', t('不足 1 天', 'Under 1 day'))}
      {row('underWeek', t('满 1 天，不足 7 天', '1 to under 7 days'))}
      {row('overWeek', t('7 天及以上', '7 days or more'))}
      {!!c.invalidDuration && row('invalidDuration', t('时间异常，已排除', 'Invalid duration, excluded'))}
    </article>
  </>
}
