import { trackFloatingMenu } from '../../hooks/useContextMenuPosition'
import { FocusSessionSummary, bannerProgress } from '../../layouts/AppSidebar'
import { focusDisplayMs } from '../../../../shared/utils/focusClock'
import { formatDuration } from '../../../../shared/utils'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { findFocus } from '../../../../shared/utils/focusSessions'
import { createPortal } from 'react-dom'
import { localize, formatLocalized } from '../../contexts/LanguageContext'
import { CardActionIcon } from '../../components/icons/AppIcons'
import { cardFocusPreferences } from '../../platform/cardFocusPreferences'
import { captureWorkspaceGuard } from '../../platform/electronWorkspaceRepository'
import { focusDurationOptions } from '../../utils/focusDurations'
import type { AppLayoutProps } from '../../layouts/AppLayout'
import { useFocusHistory } from './FocusHistory'

type Settings = Pick<AppLayoutProps, 'directFocusSwitch' | 'onDirectFocusSwitch' | 'focusIndicators' | 'onFocusIndicatorChange'
  | 'focus' | 'countUp' | 'globalFocusDurationMinutes' | 'onFocusDurationChange'>

export function FocusSettings({ directFocusSwitch, onDirectFocusSwitch, focusIndicators, onFocusIndicatorChange,
  focus, countUp, globalFocusDurationMinutes, onFocusDurationChange }: Settings) {
  return (
      <details className="focus-settings">
        <summary>{localize('推进设置', 'Focus settings')}</summary>
        <div className="focus-preferences">
          <label>{localize('切换前询问', 'Confirm before switching')}
            <button type="button" role="switch" aria-label={localize('切换前询问', 'Confirm before switching')}
              aria-checked={!directFocusSwitch} className={directFocusSwitch ? 'switch-control' : 'switch-control active'}
              onClick={() => onDirectFocusSwitch(!directFocusSwitch)}><span /></button>
          </label>
          <label>{(focus ? focus.elapsedMs != null : countUp) ? localize('倒计时默认时长', 'Countdown duration') : focus ? localize('默认时长（下次生效）', 'Next session duration') : localize('默认时长', 'Default duration')}
            <select value={globalFocusDurationMinutes} onChange={event => onFocusDurationChange(Number(event.target.value))}>
              {focusDurationOptions(globalFocusDurationMinutes).map(minutes =>
                <option key={minutes} value={minutes}>{formatLocalized('{n} 分钟', '{n} min', { n: minutes })}</option>)}
            </select>
          </label>
          {([
            ['inAppFocusBannerEnabled', localize('应用内推进条', 'In-app banner')],
            ['statusBarTimerEnabled', localize('菜单栏计时', 'Menu bar timer')],
            ['dockTimerEnabled', localize('Dock 计时', 'Dock timer')]
          ] as const).map(([key, label]) => <label key={key}>{label}
            <button type="button" role="switch" aria-label={label} aria-checked={focusIndicators[key]}
              className={focusIndicators[key] ? 'switch-control active' : 'switch-control'}
              onClick={() => onFocusIndicatorChange(key, !focusIndicators[key])}><span /></button>
          </label>)}
        </div>
      </details>
  )
}

type Target = { id: string; title: string; anchor: HTMLButtonElement }
type PanelSettings = Pick<AppLayoutProps, 'globalFocusDurationMinutes' | 'onStartTaskTimer' | 'focus' | 'onStopFocus'>
const Context = createContext<((target: Target) => void) | null>(null)
export const useCardFocusPanel = () => useContext(Context)

export function CardFocusProvider({ settings, children }: { settings: PanelSettings; children: React.ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null)
  const toggle = useCallback((next: Target) => {
    setTarget(current => current?.anchor === next.anchor ? null : next)
  }, [])
  return <Context.Provider value={toggle}>
    {children}
    {target && <Panel key={target.id} target={target} settings={settings} dismiss={setTarget} />}
  </Context.Provider>
}

function Panel({ target, settings, dismiss }: { target: Target; settings: PanelSettings; dismiss: (value: null) => void }) {
  const ref = useRef<HTMLElement>(null)
  const history = useFocusHistory()
  const [minutes, setMinutes] = useState(String(settings.globalFocusDurationMinutes))
  const [untimed, setUntimed] = useState(false)
  const [countUp, setCountUp] = useState(false)
  const [prefs, setPrefs] = useState<Awaited<ReturnType<typeof cardFocusPreferences>> | null>()
  const { anchor, title, id } = target
  const session = findFocus(settings.focus, id)
  const [now, setNow] = useState(Date.now)
  const time = session ? focusDisplayMs(session, now) : 0
  useEffect(() => {
    if (!session?.running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [session?.running])
  useEffect(() => {
    let closed = false
    const active = captureWorkspaceGuard()
    void cardFocusPreferences(id).then(value => {
      if (closed || !active()) return
      if (value.saved) {
        setCountUp(value.saved.countUp)
        setMinutes(String(value.saved.minutes))
      }
      setPrefs(value)
    }).catch(() => { if (!closed) setPrefs(null) })
    return () => { closed = true }
  }, [id])
  useLayoutEffect(() => {
    const panel = ref.current!
    const close = () => dismiss(null)
    const stopPositioning = trackFloatingMenu(panel, anchor, 'end', 'below', 7, close)
    const outside = (event: Event) => {
      if (!panel.contains(event.target as Node) && !anchor.contains(event.target as Node)) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close()
      anchor.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('yishankanban:workspace-switched', close)
    return () => {
      stopPositioning()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('yishankanban:workspace-switched', close)
    }
  }, [anchor, dismiss])
  const valid = validFocusMinutes(minutes)
  const start = () => {
    if (session || prefs === undefined || (!untimed && !countUp && !valid)) return
    const choice = { countUp, minutes: valid ? Number(minutes) : settings.globalFocusDurationMinutes }
    dismiss(null)
    settings.onStartTaskTimer(id, { ...choice, untimed, onStarted: () => { if (!untimed) prefs?.write(choice) } })
  }
  return createPortal(<section ref={ref} role="dialog" aria-label={localize('卡片推进', 'Task focus')}
    className="card-focus-panel global-focus-duration-popover app-floating-menu app-floating-menu-portal"
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <header><strong title={title}>{title}</strong>
      <button type="button" className="icon-button" aria-label={localize('关闭', 'Close')} onClick={() => dismiss(null)}>×</button>
    </header>
    {session && <div className="focus-queue">
      <div className="focus-session-row focus-queue-row" data-live={session.running || !!session.untimed}>
        <FocusSessionSummary session={session} name={null} duration={formatDuration(time)} percent={bannerProgress(session, time)} />
        {!session.untimed && <button type="button" onClick={() => settings.onStartTaskTimer(id)}>
          {session.running ? localize('暂停', 'Pause') : localize('继续', 'Resume')}
        </button>}
        <button type="button" onClick={() => { dismiss(null); settings.onStopFocus(session) }}>{localize('结束推进', 'End focus')}</button>
      </div>
    </div>}
    {!session && <fieldset disabled={prefs === undefined}>
      <div className="focus-session-actions focus-mode" role="group" aria-label={localize('计时方式', 'Timer mode')}>
        <button type="button" aria-pressed={!untimed && !countUp} onClick={() => { setUntimed(false); setCountUp(false) }}>{localize('倒计时', 'Countdown')}</button>
        <button type="button" aria-pressed={!untimed && countUp} onClick={() => { setUntimed(false); setCountUp(true) }}>{localize('正计时', 'Stopwatch')}</button>
        <button type="button" aria-pressed={untimed} onClick={() => setUntimed(true)}>{localize('不计时', 'Untimed')}</button>
      </div>
      {!untimed && !countUp && <>
        <DurationPicker minutes={minutes} setMinutes={setMinutes} start={start} />
      </>}
      <button type="button" className="focus-start-default" disabled={!untimed && !countUp && !valid} onClick={() => start()}>
        <CardActionIcon name="focus" />{localize('开始推进', 'Start focus')}
      </button>
    </fieldset>}
    <button type="button" className="focus-current-title" onClick={() => { dismiss(null); history({ cardId: id, cardTitle: title }) }}>
      {localize('查看推进记录', 'View focus history')}
    </button>
  </section>, document.body)
}

export const validFocusMinutes = (value: string) => /^\d+$/.test(value) && Number(value) >= 10 && Number(value) <= 120

export function DurationPicker({ minutes, setMinutes, start, presets = [15, 30, 45, 60] }: {
  minutes: string; setMinutes: (value: string) => void; start: () => void; presets?: number[]
}) {
  const valid = validFocusMinutes(minutes)
  return <>
        <div className="focus-presets focus-mode" role="group" aria-label={localize('常用时长', 'Presets')}>
          {presets.map(n => <button type="button" key={n} aria-pressed={Number(minutes) === n}
            onClick={() => setMinutes(String(n))}>{formatLocalized('{n} 分钟', '{n} min', { n })}</button>)}
        </div>
        <label className="focus-custom-duration">{localize('自定义时长（分钟）', 'Custom duration (min)')}
          <input type="number" min="10" max="120" step="1" value={minutes} aria-invalid={!valid}
            onChange={event => setMinutes(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') start() }} />
        </label>
        {!valid && <small>{localize('请输入 10 至 120 的整数', 'Enter a whole number from 10 to 120')}</small>}
  </>
}
