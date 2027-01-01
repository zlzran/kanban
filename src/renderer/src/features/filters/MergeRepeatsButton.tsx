import { localize } from '../../contexts/LanguageContext'

export function MergeRepeatsButton({ value, onChange, mode = 'hide' }: {
  value: boolean
  onChange: (value: boolean) => void
  mode?: 'hide' | 'merge'
}): React.JSX.Element {
  const mergeMode = mode === 'merge'
  return <button type="button" className={value ? 'merge-repeats-button selected' : 'merge-repeats-button'}
    aria-pressed={value} title={mergeMode
      ? value ? localize('显示全部重复任务', 'Show all recurring tasks') : localize('每组重复任务只保留一条', 'Keep one card per recurring task')
      : value ? localize('显示重复任务', 'Show recurring tasks') : localize('隐藏所有重复任务', 'Hide all recurring tasks')}
    onClick={() => onChange(!value)}>{mergeMode ? localize('合并重复', 'Merge repeats') : localize('隐藏重复', 'Hide repeats')}</button>
}

export default MergeRepeatsButton
