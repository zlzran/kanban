import { formatLocalized, localize } from '../../contexts/LanguageContext'
import { DEFAULT_CUSTOM_BOARD_LAYOUT, type CustomBoardLayout } from '../../../../shared/types'

export type BoardLayoutTuning = CustomBoardLayout
export const DEFAULT_BOARD_LAYOUT_TUNING = DEFAULT_CUSTOM_BOARD_LAYOUT

export function BoardLayoutTuner({ value, onChange, onReset, onCancel, onSave }: {
  value: BoardLayoutTuning
  onChange: (value: BoardLayoutTuning) => void
  onReset: () => void
  onCancel: () => void
  onSave: () => void
}): React.JSX.Element {
  const controls = [
    { key: 'boardWidth', label: localize('看板宽度', 'Kanban width'), min: 180, max: 480, step: 2 },
    { key: 'boardGap', label: localize('看板边距', 'Kanban gap'), min: 0, max: 40, step: 1 },
    { key: 'cardInset', label: localize('卡片边距', 'Card inset'), min: 0, max: 24, step: 1 },
    { key: 'cardGap', label: localize('卡片间距', 'Card gap'), min: 0, max: 24, step: 1 },
    { key: 'boardHeaderHeight', label: localize('看板标题高度', 'Kanban header height'), min: 36, max: 80, step: 1 }
  ] as const
  const cardWidth = Math.max(0, value.boardWidth - 2 - value.cardInset * 2)

  return <aside className="board-layout-tuner" role="dialog" aria-label={localize('自定义看板布局参数', 'Custom kanban layout parameters')}>
    <header><div><strong>{localize('自定义看板布局参数', 'Custom kanban layout parameters')}</strong><span>{localize('拖动滑块，在项目主页实时预览', 'Drag sliders to preview changes on the project page')}</span></div>
      <button type="button" className="icon-button" onClick={onCancel} aria-label={localize('关闭', 'Close')}>×</button></header>
    <div className="board-layout-tuner-controls">
      {controls.map(({ key, label, min, max, step }) => <label key={key}>
        <span>{label}</span>
        <input type="range" min={min} max={max} step={step} value={value[key]}
          onChange={(event) => onChange({ ...value, [key]: Number(event.target.value) })} />
        <strong>{formatLocalized('{value}px', '{value}px', { value: value[key] })}</strong>
      </label>)}
      <small>{formatLocalized('当前卡片宽度约：{value}px', 'Approximate card width: {value}px', { value: cardWidth })}</small>
    </div>
    <footer><button type="button" onClick={onReset}>{localize('恢复默认', 'Reset')}</button><button type="button" onClick={onCancel}>{localize('取消', 'Cancel')}</button><button type="button" className="primary" onClick={onSave}>{localize('保存参数', 'Save parameters')}</button></footer>
  </aside>
}
