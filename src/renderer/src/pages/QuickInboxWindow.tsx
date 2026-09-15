import { activateLanguage, localize } from '../contexts/LanguageContext'
import { useEffect, useState } from 'react'
import { LanguageProvider, type AppLanguage } from '../contexts/LanguageContext'

function isBoardState(value: unknown): value is BoardState {
  return Boolean(value && typeof value === 'object' && (value as Partial<BoardState>).version === 1
    && Array.isArray((value as Partial<BoardState>).boards))
}

export function QuickInboxWindow(): React.JSX.Element {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fontSize, setFontSize] = useState<'small' | 'medium' | 'large' | 'extra-large'>('medium')
  const [language, setLanguage] = useState<AppLanguage>('zh-CN')

  useEffect(() => {
    void window.api.loadBoards().then((stored) => {
      if (!isBoardState(stored)) return
      const size = stored.displaySettings?.fontSize
      if (size === 'small' || size === 'medium' || size === 'large' || size === 'extra-large') setFontSize(size)
      setLanguage(stored.displaySettings?.language === 'en' ? 'en' : 'zh-CN')
    }).catch(() => undefined)
  }, [])

  async function submit(): Promise<void> {
    if (!title.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      await window.api.quickAddInbox(title, content)
    } catch (reason) {
      setSaving(false)
      setError(reason instanceof Error ? reason.message : localize('添加失败', 'Could not add'))
    }
  }

  activateLanguage(language)
  return <LanguageProvider language={language}><div className={`modal-backdrop quick-inbox-backdrop font-${fontSize}`}>
    <section className="quick-inbox-modal" onKeyDown={(event) => {
      if (event.key === 'Escape') void window.api.closeQuickInbox()
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && title.trim()) void submit()
    }}>
      <header><h2>{localize("快速添加到收件箱", "Quick Add to Inbox")}</h2></header>
      <div className="modal-body">
        <label>{localize("标题", "Title")}<input autoFocus maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={localize("输入标题", "Enter a title")} /></label>
        <label>{localize("内容", "Details")}<textarea rows={5} value={content} onChange={(event) => setContent(event.target.value)} placeholder={localize("输入内容（可选）", "Enter details (optional)")} /></label>
        {error && <span className="quick-inbox-error">{error}</span>}
      </div>
      <footer><button className="secondary-button" onClick={() => void window.api.closeQuickInbox()}>{localize("取消", "Cancel")}</button><button className="primary-button" disabled={!title.trim() || saving} onClick={() => void submit()}>{saving ? localize('添加中…', 'Adding…') : localize('添加', 'Add')}</button></footer>
    </section>
  </div></LanguageProvider>
}
