import { useEffect, useState } from 'react'
import type { ReminderSystemStatus } from '../../../shared/types'
import { localize } from '../contexts/LanguageContext'

export default function ReminderNotice({ muted = false }: { muted?: boolean }): React.JSX.Element | null {
  const [status, setStatus] = useState<ReminderSystemStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let version = 0
    const refresh = (): void => {
      const request = ++version
      void window.api.getReminderSystemStatus().then((result) => {
        if (request !== version) return
        setStatus(result)
        setFailed(false)
      }).catch(() => { if (request === version) setFailed(true) })
    }
    refresh()
    window.addEventListener('focus', refresh)
    const unsubscribe = window.api.onReminderActivityChanged(refresh)
    return () => { version++; unsubscribe(); window.removeEventListener('focus', refresh) }
  }, [retry])

  if (muted) {
    if (!failed && !status?.schedulingFailed) return null
    return <div className="reminder-notice" role="status">
      {localize('勿扰模式已开启，但部分已安排的系统通知可能仍会送达。', 'Do Not Disturb is on, but previously scheduled notifications may still arrive.')}
    </div>
  }
  if (!failed && (!status || (status.canDeliver && !status.schedulingFailed))) return null
  const denied = status?.authorization === 'denied'
  const ask = status?.authorization === 'not_determined'
  const warning = failed ? localize('无法检查通知设置。', 'Could not check notification settings.')
    : denied ? localize('系统通知已关闭，请在系统设置中允许通知。', 'Allow notifications in System Settings to receive reminders.')
      : ask ? localize('尚未启用系统通知。', 'Notifications are not enabled yet.')
        : !status?.canDeliver ? localize('暂时无法确认通知权限，请检查系统设置。', 'Check notification permissions in System Settings.')
          : localize('部分提醒未能安排，应用会自动重试。', 'Some reminders could not be scheduled. The app will retry automatically.')

  async function resolve(): Promise<void> {
    try {
      if (failed) setRetry((value) => value + 1)
      else if (ask) { await window.api.requestReminderPermission(); setRetry((value) => value + 1) }
      else if (!await window.api.openReminderSystemSettings()) setFailed(true)
    } catch { setFailed(true) }
  }

  return <div className="reminder-notice" role="status">
    <span>{warning}</span>
    {(failed || !status?.canDeliver) && <button type="button" onClick={() => void resolve()}>
      {failed ? localize('重试', 'Retry') : ask ? localize('启用提醒', 'Enable reminders') : localize('打开系统设置', 'Open System Settings')}
    </button>}
  </div>
}
