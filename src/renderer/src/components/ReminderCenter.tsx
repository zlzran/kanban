import { subscribeEntities } from '../platform/entitySubscriptions'
import { useEffect, useRef, useState } from 'react'
import type { ReminderActivity, ReminderCursor, ReminderDelay, ReminderHistoryScope, UpcomingReminder } from '../../../shared/types'
import { localize } from '../contexts/LanguageContext'
import { workspaceRepository } from '../platform/electronWorkspaceRepository'
import CardTimeFields from '../features/boards/CardTimeFields'
import ReminderNotice from './ReminderNotice'

type Tab = 'upcoming' | ReminderHistoryScope
type Entry = UpcomingReminder | ReminderActivity

function dayLabel(date: Date): string {
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return localize('今天', 'Today')
  today.setDate(today.getDate() + 1)
  if (date.toDateString() === today.toDateString()) return localize('明天', 'Tomorrow')
  return date.toLocaleDateString(localize('zh-CN', 'en-US'), {
    month: 'short', day: 'numeric', weekday: 'short',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'
  })
}

function entryTime(item: Entry): string {
  return 'triggerAt' in item ? item.triggerAt : item.kind === 'snoozed' ? item.occurredAt : item.scheduledAt
}

function statusLabel(item: Entry): string {
  if ('triggerAt' in item) {
    if (item.snoozed) return localize('已延后', 'Snoozed')
    if (item.anchor === 'at') return localize('指定时间', 'Fixed time')
    const anchor = item.anchor === 'start' ? localize('开始', 'Start') : localize('截止', 'Due')
    return item.offsetMinutes ? localize(`${anchor}前 ${item.offsetMinutes} 分钟`, `${item.offsetMinutes} min before ${anchor.toLowerCase()}`) : anchor
  }
  if (item.kind === 'missed') return localize('已错过', 'Missed')
  if (item.kind === 'snoozed') return localize('已延后', 'Snoozed')
  return item.deliveryConfirmed ? localize('已送达', 'Delivered') : localize('已发出', 'Sent')
}

export default function ReminderCenter({ onLocate, onUnread, onMuted }: {
  onLocate: (id: string) => void
  onMuted: (muted: boolean) => void
  onUnread: (count: number) => void
}): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('history')
  const [upcoming, setUpcoming] = useState<UpcomingReminder[]>([])
  const [activity, setActivity] = useState<ReminderActivity[]>([])
  const [cursor, setCursor] = useState<ReminderCursor | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<BoardCard | null>(null)
  const [delayId, setDelayId] = useState('')
  const [muted, setMuted] = useState<boolean | null>(null)
  const [changingMute, setChangingMute] = useState(false)
  const muteRevision = useRef(0)
  const [confirmClear, setConfirmClear] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const version = useRef(0)
  const reload = (): void => setRevision((value) => value + 1)

  useEffect(() => {
    const unsubscribe = window.api.onReminderActivityChanged(reload)
    const stop = subscribeEntities(['card', 'board', 'project', 'reminder_settings'], () => reload())
    return () => { unsubscribe(); stop() }
  }, [])

  useEffect(() => {
    const request = ++version.current
    setLoading(true)
    async function refresh(): Promise<void> {
      if (tab !== 'upcoming') await workspaceRepository.markReminderActivityRead(tab)
      if (request !== version.current) return
      const readMuteRevision = muteRevision.current
      const [page, history, silent] = await Promise.all([
        tab === 'upcoming' ? workspaceRepository.loadUpcomingReminders() : null,
        workspaceRepository.loadReminderActivity(500, tab === 'history'),
        workspaceRepository.remindersMuted()
      ])
      if (request !== version.current) return
      if (page) { setUpcoming(page.items); setCursor(page.nextCursor) }
      if (readMuteRevision === muteRevision.current) {
        setMuted(silent)
        onMuted(silent)
      }
      setActivity(history.items)
      onUnread(history.unreadCount)
    }
    void refresh().catch(() => {
      if (request === version.current) setError(localize('无法加载提醒，请重试。', 'Could not load reminders. Try again.'))
    }).finally(() => { if (request === version.current) setLoading(false) })
    return () => { version.current++ }
  }, [tab, revision, onUnread, onMuted])

  useEffect(() => {
    if (tab !== 'upcoming' || !upcoming.length || editing) return
    const delay = Date.parse(upcoming[0].triggerAt) - Date.now()
    // Recheck when the next time passes even if notifications are disabled.
    const timer = window.setTimeout(reload, Math.max(100, Math.min(delay + 250, 2147483647)))
    return () => window.clearTimeout(timer)
  }, [upcoming, tab, editing])

  async function toggleMute(): Promise<void> {
    if (changingMute || muted === null) return
    setChangingMute(true)
    setError('')
    try {
      const next = await workspaceRepository.setReminderMute(!muted)
      muteRevision.current++
      setMuted(next)
      onMuted(next)
    } catch {
      setError(localize('未能切换勿扰模式，请重试。', 'Could not change Do Not Disturb. Try again.'))
    } finally {
      setChangingMute(false)
    }
  }

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() } catch {
      setError(localize('操作未完成，请刷新后重试。', 'Could not complete the action. Refresh and try again.'))
    } finally { setBusy(false) }
  }

  function delay(item: Entry, minutes: ReminderDelay['minutes']): void {
    void run(async () => {
      const changed = await workspaceRepository.delayReminder({
        id: 'reminderId' in item ? item.reminderId : item.id,
        triggerAt: entryTime(item), minutes
      })
      setDelayId('')
      if (!changed) setError(localize('这条提醒已变更或失效，请重新选择。', 'This reminder changed or expired. Select it again.'))
      setTab('upcoming')
      reload()
    })
  }

  if (editing) return <>
    <header><button type="button" onClick={() => { setEditing(null); reload() }}>{localize('返回', 'Back')}</button>
      <strong>{localize('编辑提醒', 'Edit reminders')}</strong></header>
    <div className="reminder-edit"><strong>{editing.title || localize('未命名卡片', 'Untitled card')}</strong>
      <CardTimeFields card={editing} remindersOnly onChange={() => {}} />
    </div>
  </>

  const missed = activity.filter((item) => item.kind === 'missed')
  const entries: Entry[] = tab === 'upcoming' ? upcoming : tab === 'missed' ? missed : activity.filter((item) => item.kind !== 'missed')
  const tabs = [
    ['history', localize('历史记录', 'History')],
    ['upcoming', localize('即将提醒', 'Upcoming')],
    ['missed', localize('已错过', 'Missed') + (missed.length ? ` (${missed.length})` : '')]
  ] as const

  return <>
    <header><strong>{localize('提醒中心', 'Reminder center')}</strong>
      <div className="reminder-center-actions">
        <button type="button" aria-pressed={muted ?? false} disabled={changingMute || muted === null}
          title={localize('此设备所有工作区的任务和专注提醒', 'Task and focus notifications for all workspaces on this device')}
          onClick={() => void toggleMute()}>{localize('勿扰模式', 'Do Not Disturb')}</button>
        <button type="button" disabled={busy || loading || !activity.length} onClick={() => {
          setConfirmClear(true)
        }}>{localize('清空', 'Clear')}</button>
      </div>
    </header>
    {confirmClear && <div className="reminder-notice" role="alert">
      {localize('清空历史和已错过的记录？待发提醒将保留。', 'Clear history and missed reminders? Upcoming reminders will be kept.')}
      <button type="button" disabled={busy} onClick={() => setConfirmClear(false)}>{localize('取消', 'Cancel')}</button>
      <button type="button" disabled={busy} onClick={() => void run(async () => {
        await workspaceRepository.clearReminderActivity()
        setConfirmClear(false)
        reload()
      })}>{localize('确认清空', 'Confirm clear')}</button>
    </div>}
    <div className="reminder-tabs">{tabs.map(([key, label]) =>
      <button key={key} type="button" aria-pressed={tab === key} disabled={busy} onClick={() => {
        setConfirmClear(false); setDelayId(''); setError(''); setTab(key)
      }}>{label}</button>)}</div>
    <ReminderNotice muted={muted === true} />
    {error && <div role="alert" className="reminder-notice">{error}
      <button type="button" onClick={() => { setError(''); reload() }}>{localize('刷新', 'Refresh')}</button></div>}
    {!entries.length && !error && <span className="reminder-center-empty">
      {loading ? localize('正在加载…', 'Loading…') : tab === 'upcoming' ? localize('暂无即将到来的提醒', 'No upcoming reminders')
        : tab === 'missed' ? localize('没有错过的提醒', 'No missed reminders') : localize('暂无提醒记录', 'No reminder activity')}
    </span>}
    <div className="reminder-center-list" key={tab}>
      {entries.map((item, index) => {
        const date = new Date(entryTime(item))
        const group = index === 0 || new Date(entryTime(entries[index - 1])).toDateString() !== date.toDateString()
        const future = 'triggerAt' in item
        const path = future ? [item.project, item.kanban].filter(Boolean).join(' / ') : ''
        return <div key={item.id}>
          {group && <h4>{dayLabel(date)}</h4>}
          <div className="reminder-entry">
            <button type="button" className="reminder-target" onClick={() => onLocate(item.cardId)}>
              <time dateTime={entryTime(item)}>{date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
              <strong>{item.title || localize('未命名卡片', 'Untitled card')}</strong>
              <small><span className={!future ? item.kind : ''}>{statusLabel(item)}</span>{path && ' · ' + path}</small>
            </button>
            {(future || item.canDelay) && <div className="reminder-actions">
              <button type="button" disabled={busy} aria-expanded={item.id === delayId}
                onClick={() => setDelayId(item.id === delayId ? '' : item.id)}>{localize('延后', 'Snooze')}</button>
              <button type="button" disabled={busy} onClick={() => void run(async () => {
                const [card] = await workspaceRepository.loadCardEntities([item.cardId])
                if (!card || card.cardType !== 'task') { setError(localize('任务已不可用。', 'Task unavailable.')); return }
                setEditing(card)
              })}>{localize('编辑', 'Edit')}</button>
            </div>}
          </div>
          {item.id === delayId && <div className="reminder-delays">
            {([5, 10, 30, 60] as const).map((minutes) => <button key={minutes} type="button" disabled={busy}
              onClick={() => delay(item, minutes)}>{localize(`${minutes} 分钟`, `${minutes} min`)}</button>)}
          </div>}
        </div>
      })}
      {tab === 'upcoming' && cursor && <button type="button" disabled={loading || busy} onClick={() => void run(async () => {
        const current = version.current
        const next = await workspaceRepository.loadUpcomingReminders(cursor)
        if (version.current !== current) return
        setUpcoming((items) => [...items, ...next.items])
        setCursor(next.nextCursor)
      })}>{localize('加载更多', 'Load more')}</button>}
    </div>
  </>
}
