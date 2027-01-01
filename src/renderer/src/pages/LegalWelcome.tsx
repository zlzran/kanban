import { useState } from 'react'
import { activateLanguage, localize, type AppLanguage } from '../contexts/LanguageContext'
import icon from '../app-icon.png'
import termsZh from '../../../../docs/launch/terms-zh.txt?raw'
import termsEn from '../../../../docs/launch/terms-en.txt?raw'
import privacyZh from '../../../../docs/launch/privacy-zh.txt?raw'
import privacyEn from '../../../../docs/launch/privacy-en.txt?raw'
import backupZh from '../../../../docs/launch/backup-zh.txt?raw'
import backupEn from '../../../../docs/launch/backup-en.txt?raw'
import licenses from '../../../../docs/launch/licenses.txt?raw'
import './legal.css'

export function LegalDocuments({ language }: { language: AppLanguage }) {
  const en = language === 'en'
  const documents = [
    ['terms', localize('用户服务协议', 'Terms of use'), en ? termsEn : termsZh],
    ['privacy-policy', localize('隐私政策', 'Privacy policy'), en ? privacyEn : privacyZh],
    ['backup', localize('数据安全与备份说明', 'Data safety and backups'), en ? backupEn : backupZh],
    ['licenses', localize('第三方开源许可', 'Open source licenses'), licenses]
  ]
  return <>{documents.map(([id, title, text]) =>
    <details key={id} id={'settings-' + id} className={id === 'privacy-policy' ? 'settings-privacy-policy legal-document' : 'legal-document'}>
      <summary>{title}</summary>
      <div tabIndex={0}>{id === 'licenses' ? text : text.trim().split(/\n\n+/).map((p, i) =>
        /^(重要提示：|Important:|[一二三四五六]、|\d+\. )/.test(p) ? <p key={i}><strong>{p}</strong></p> : <p key={i}>{p}</p>)}</div>
    </details>)}</>
}

export function LegalWelcome() {
  const [language, setLanguage] = useState<AppLanguage>(navigator.language.startsWith('zh') ? 'zh-CN' : 'en')
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  activateLanguage(language)
  async function accept() {
    if (!checked || busy) return
    setBusy(true)
    setFailed(false)
    if (!await window.api.acceptLegalTerms().catch(() => false)) {
      setFailed(true)
      setBusy(false)
    }
  }
  return <main className="legal-welcome"><section>
    <header><img alt="" src={icon} width={58} height={58} />
      <button type="button" disabled={busy} onClick={() => {
        setLanguage(language === 'en' ? 'zh-CN' : 'en')
        setChecked(false)
      }}>{localize('English', '简体中文')}</button>
    </header>
    <h1>{localize('欢迎使用移山看板', 'Welcome to Yishan Kanban')}</h1>
    <p>{localize('工作空间主要保存在本机。请定期导出备份，另存到安全位置。同步也会传播删除操作，不能替代备份。',
      'Workspaces are stored locally. Export backups regularly and keep them somewhere safe. Sync propagates deletions and cannot replace a backup.')}</p>
    <aside>{localize('忘记隐私密码且无法通过安全问题验证，可能永久无法解锁。开发者不提供人工恢复。请特别阅读协议第四、五条的访问风险与责任限制。',
      'If you forget your private space password and cannot verify your answers, you may permanently lose access. Manual recovery is unavailable. Read sections 4 and 5 on access risks and liability.')}</aside>
    <LegalDocuments language={language} />
    <label><input type="checkbox" disabled={busy} checked={checked} onChange={e => setChecked(e.target.checked)} />
      {localize('我已阅读并同意《用户服务协议》，并已阅读《隐私政策》和《数据安全与备份说明》。',
        'I agree to the Terms of Use and have read the terms, Privacy Policy and Data Safety and Backups guide.')}</label>
    {failed && <p role="alert">{localize('无法在本机保存确认记录。请检查可用空间和权限后重试。', 'Could not save your choice. Check available storage and permissions and try again.')}</p>}
    <footer><button disabled={busy} onClick={() => window.close()}>{localize('退出', 'Quit')}</button>
      <button disabled={!checked || busy} onClick={() => void accept()}>{localize('同意并开始使用', 'Agree and continue')}</button></footer>
  </section></main>
}
