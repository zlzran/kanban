import { useEffect, useState } from 'react'
import type { SystemInfo } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'

export function DeviceAbout(): React.JSX.Element {
  const [info, setInfo] = useState<SystemInfo>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.api.getSystemInfo().then(value => {
      if (active) setInfo(value)
    }).catch(() => { if (active) setError(localize('无法读取设备信息', 'Could not load device information')) })
    return () => { active = false }
  }, [])

  return <section className="device-about">
    <div className="settings-section-label">{localize('关于', 'About')}</div>
    {info && <>
      <div className="settings-row">
        <div><strong>{localize('设备名称', 'Device name')}</strong>
          <span>{localize('名称和编号会随新建工作空间同步，已有空间的创建来源保持不变。', 'The name and code sync with new workspaces. Existing workspaces keep their original creator details.')}</span>
        </div>
        <span className="device-name">{info.deviceName}</span>
      </div>
      <div className="settings-row">
        <div><strong>{localize('本机编号', 'Device code')}</strong><span>{info.platform === 'win32' ? localize('设备类型  Windows · 版本', 'Device type  Windows · Version') : localize('设备类型  Mac · 版本', 'Device type  Mac · Version')} {info.appVersion}</span></div>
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
