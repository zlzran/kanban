import { localize } from '../../contexts/LanguageContext'
export interface BoardEditorModalProps {
  value: { id: string | null; title: string }
  onChange: (value: { id: string | null; title: string }) => void
  onClose: () => void
  onSave: () => void
}

export function BoardEditorModal({ value, onChange, onClose, onSave }: BoardEditorModalProps): React.JSX.Element {
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="board-modal" onKeyDown={(event) => { if (event.key === 'Enter' && value.title.trim()) onSave() }}>
      <header><h2>{value.id ? localize('重命名看板', 'Rename kanban') : localize('新建看板', 'New kanban')}</h2><button className="icon-button" onClick={onClose}>×</button></header>
      <div className="modal-body">
        <label>{localize("名称", "Name")}<input autoFocus maxLength={40} value={value.title} onChange={(event) => onChange({ ...value, title: event.target.value })} placeholder={localize("输入看板名称", "Enter kanban name")} /></label>
      </div>
      <footer><button className="secondary-button" onClick={onClose}>{localize("取消", "Cancel")}</button><button className="primary-button" onClick={onSave} disabled={!value.title.trim()}>{localize("确定", "OK")}</button></footer>
    </section>
  </div>
}

export default BoardEditorModal
