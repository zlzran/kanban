import { app, Menu, Tray, type NativeImage, type MenuItemConstructorOptions } from 'electron'
import { focusDisplayMs } from '../../shared/utils/focusClock'
import { appLanguage, focusDisplaySettings, mainWindow, setStatusBarTray, statusBarFocus, statusBarTray, type StatusBarFocus } from './appState'
import { mainLocalize } from './localize'

export function windowsProgress(focus: StatusBarFocus | null, now: number): number {
  if (!focus || focus.untimed) return -1
  if (focus.elapsedMs != null) return focus.running ? 2 : 1
  if (focus.durationMs <= 0) return -1
  return Math.min(1, Math.max(0, 1 - focusDisplayMs(focus, now) / focus.durationMs))
}

export function createWindowsTray(icon: NativeImage, show: () => void, inbox: () => void,
  perform: (action: 'pause' | 'resume') => void): () => void {
  if (process.platform !== 'win32') return () => {}
  let lastMenu = ''
  let lastTip = ''
  let failed = false
  const openList = (item?: StatusBarFocus, end = false): void => {
    show()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('focus:list-action',
      item ? { cardId: item.cardId, targetType: item.targetType, endsAt: item.endsAt, end } : undefined)
  }
  return () => {
    const now = Date.now()
    const focus = statusBarFocus
    const settings = focusDisplaySettings
    if (mainWindow && !mainWindow.isDestroyed()) {
      const progress = settings.dockTimerEnabled ? windowsProgress(focus, now) : -1
      mainWindow.setProgressBar(progress, { mode: progress < 0 ? 'none' : progress > 1 ? 'indeterminate' : focus?.running ? 'normal' : 'paused' })
    }
    if (failed) return
    try {
      if (!statusBarTray || statusBarTray.isDestroyed()) {
        const tray = new Tray(icon)
        tray.on('click', show)
        setStatusBarTray(tray)
        lastMenu = lastTip = ''
      }
      const tray = statusBarTray!
      const current = settings.statusBarTimerEnabled && !focus?.untimed ? focus : null
      const name = mainLocalize('移山看板', 'Yishan Kanban')
      const label = current && settings.activeCardId === current.cardId ? settings.activeTitle : undefined
      let tip = name
      if (current) {
        const ms = focusDisplayMs(current, now)
        const seconds = Math.ceil(ms / 1000)
        const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
        tip = (current.running ? mainLocalize('正在推进', 'Focusing') : mainLocalize('已暂停', 'Paused')) +
          ' · ' + time + ' · ' + (label || name)
      }
      if (tip !== lastTip) { tray.setToolTip(tip); lastTip = tip }
      // Keep the native context menu stable while the timer ticks.
      const key = JSON.stringify([appLanguage, current, label, settings.pausedTitles])
      if (key === lastMenu) return
      const items: MenuItemConstructorOptions[] = [
        { label: mainLocalize('显示移山看板', 'Show Yishan Kanban'), click: show },
        { label: mainLocalize('快速收件箱', 'Quick inbox'), click: inbox }
      ]
      if (current) {
        items.push({ type: 'separator' })
        if (label) items.push({ label: label.replaceAll('&', '&&'), enabled: false })
        items.push(current.running
          ? { label: mainLocalize('暂停推进', 'Pause Focus'), click: () => perform('pause') }
          : { label: mainLocalize('继续推进', 'Resume Focus'), click: () => perform('resume') },
        { label: mainLocalize('结束推进', 'End Focus'), click: () => openList(current, true) })
        current.pausedSessions?.forEach((item, index) => {
          if (!item.untimed) items.push({
            label: mainLocalize('继续', 'Resume') + ' · ' + (settings.pausedTitles?.[index] || mainLocalize('任务', 'Task')).replaceAll('&', '&&'),
            click: () => openList(item)
          })
        })
      }
      items.push({ label: mainLocalize('打开推进列表', 'Open focus list'), click: () => openList() },
        { type: 'separator' }, { label: mainLocalize('退出移山看板', 'Quit Yishan Kanban'), click: () => app.quit() })
      tray.setContextMenu(Menu.buildFromTemplate(items))
      lastMenu = key
    } catch (error) {
      failed = true
      statusBarTray?.destroy()
      setStatusBarTray(null)
      show()
      console.error('Windows tray unavailable', error)
    }
  }
}
