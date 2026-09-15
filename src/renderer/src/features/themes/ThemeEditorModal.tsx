import { ThemeEditorPopover } from '../settings/SettingsPage'

export interface ThemeEditorModalProps {
  palette: ThemePalette
  initialTitle: string
  editing: boolean
  onChange: (palette: ThemePalette) => void
  onCancel: () => void
  onSave: (title: string) => void
}

/**
 * Theme editor modal. Structural wrapper around the existing ThemeEditorPopover
 * from SettingsPage so that call sites can import a dedicated modal component
 * from the themes feature namespace. Behavior is strictly preserved.
 */
export function ThemeEditorModal(props: ThemeEditorModalProps): React.JSX.Element {
  return <ThemeEditorPopover {...props} />
}

export default ThemeEditorModal
