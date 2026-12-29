import { useEffect, useState } from 'react'
import type { SystemInfo } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'

export function DeviceAbout(): React.JSX.Element {
  const [info, setInfo] = useState<SystemInfo>()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.api.getSystemInfo().then(value => {
      if (active) { setInfo(value); setDraft(value.deviceName) }
    }).catch(() => { if (active) setError(localize('无法读取设备信息', 'Could not load device information')) })
    return () => { active = false }
  }, [])

  async function save(): Promise<void> {
    if (!info || busy) return
    setBusy(true)
    setError('')
    try {
      const deviceName = await window.api.setDeviceName(draft)
      setInfo({ ...info, deviceName })
      setDraft(deviceName)
    } catch { setError(localize('设备名称未保存，请重试', 'Could not save the device name. Try again.')) }
    finally { setBusy(false) }
  }

  return <section className="device-about">
    <div className="settings-section-label">{localize('关于', 'About')}</div>
    {info && <>
      <div className="settings-row">
        <div><strong>{localize('设备名称', 'Device name')}</strong>
          <span>{localize('名称和编号会随新建工作空间同步，已有空间的创建来源保持不变。', 'The name and code sync with new workspaces. Existing workspaces keep their original creator details.')}</span>
        </div>
        <form onSubmit={event => { event.preventDefault(); void save() }}>
          <input aria-label={localize('设备名称', 'Device name')} maxLength={48} value={draft} disabled={busy}
            onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setDraft(info.deviceName) }} />
          <button className="secondary-button" disabled={busy || draft === info.deviceName}>{localize('保存', 'Save')}</button>
        </form>
      </div>
      <div className="settings-row">
        <div><strong>{localize('本机编号', 'Device code')}</strong><span>{localize('设备类型  Mac · 版本', 'Device type  Mac · Version')} {info.appVersion}</span></div>
        <div className="device-code"><code>{info.deviceCode}</code>
          <button type="button" className="secondary-button" onClick={() => {
            setError('')
            void navigator.clipboard.writeText(info.deviceCode).catch(() => setError(localize('请选中编号手动复制', 'Select the code and copy it manually.')))
          }}>{localize('复制', 'Copy')}</button>
        </div>
      </div>
    </>}
    {error && <span role="alert" className="database-error">{error}</span>}
  </section>
}
