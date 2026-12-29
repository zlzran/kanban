import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { themeGroups } from '../../domain/themePresets'
import { normalizeThemePalette } from '../../../../shared/normalizers/theme'
import { themeRegions, type ThemeAppearance, type ThemeRegion, type ThemeSettings } from '../../../../shared/types/theme'
import { localize } from '../../contexts/LanguageContext'
import { regionLevels, regionOffset, resolveAppearance, upgradePalette } from '../../domain/appearance'

const presets = themeGroups.flatMap(group => group.items)
const labels: Record<ThemeRegion, [string, string]> = {
  navigation: ['导航底色', 'Navigation'], sidebar: ['侧边栏', 'Sidebar'], topbar: ['顶部栏', 'Top bar'],
  bottom: ['底部栏', 'Bottom bar'], workspace: ['工作区', 'Workspace'],
  kanban: ['看板', 'Kanbans'], card: ['卡片', 'Cards'], document: ['笔记正文', 'Documents'],
  field: ['输入控件', 'Fields'], floating: ['浮窗与菜单', 'Popovers']
}
const regions: [string, ThemeRegion][] = [
  ['input, textarea, select, .themed-picker-field', 'field'], ['.app-floating-menu, [role=dialog]', 'floating'],
  ['.sidebar', 'sidebar'], ['.page-top-region', 'topbar'], ['.app-bottom-bar', 'bottom'],
  ['.card-item', 'card'], ['.board-column', 'kanban'], ['.note-editor', 'document'],
  ['.settings-panel, .statistics-card, .now-today-panel, .now-suggestions-panel, .now-recent-notes, .notes-sidebar, .habit-grid, .tag-manager, .tag-cards-panel, .calendar-view, .schedule-day-group, .data-management-section', 'kanban']
]
export function ThemeSummary({ settings, onCreate, onEdit, onDelete }: {
  settings: ThemeSettings; onCreate: (copyId?: string) => void; onEdit: (id: string) => void; onDelete: (id: string) => void
}) {
  const saved = settings.themes.find(t => t.id === settings.activeThemeId)
  const colors = saved?.appearance ? resolveAppearance(saved, matchMedia('(prefers-color-scheme: dark)').matches).colors : null
  return <div className="theme-summary">
    {colors && <span>{[colors.sidebar, colors.workspace, colors.kanban, colors.card, saved?.color].map((background, index) =>
      <i key={index} style={{ background }} />)}</span>}
    <div className="theme-actions">
      <button onClick={() => onCreate(saved?.id)}>{saved ? localize('复制为新主题', 'Duplicate theme') : localize('自定义主题', 'Customize theme')}</button>
      {saved && <><button onClick={() => onEdit(saved.id)}>{localize('编辑', 'Edit')}</button>
        <button className="danger" onClick={() => onDelete(saved.id)}>{localize('删除', 'Delete')}</button></>}
    </div>
  </div>
}

function ColorField({ label, color, change, hexOnly }: { hexOnly?: boolean; label: string; color: string; change: (value: string) => void }) {
  const [hex, setHex] = useState(color)
  useEffect(() => setHex(color), [color])
  return <div className="appearance-color">
    {!hexOnly && <input type="color" aria-label={label} value={color} onChange={event => change(event.target.value)} />}
    <input aria-label={label + ' HEX'} value={hex} maxLength={7} spellCheck={false} onBlur={() => setHex(color)}
      onChange={event => {
        const value = event.target.value
        setHex(value)
        if (/^#?[a-f0-9]{6}$/i.test(value)) change('#' + value.replace('#', ''))
      }} />
  </div>
}

function RegionColors({ label, color, change }: {
  label: string; color: string; change: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  return <>
    <div className="appearance-row"><strong>{label}</strong>
      <span className="region-current"><i style={{ background: color }} />{color.toUpperCase()}</span>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? localize('收起', 'Close') : localize('输入色值', 'Enter HEX')}</button>
    </div>
    {open && <div className="appearance-row">{localize('完整色值', 'Full color')}
      <ColorField label={label} color={color} change={change} hexOnly /></div>}
  </>
}

export function ThemeEditorModal({ palette, initialTitle, editing, comparing, onCompare, onChange, onCancel, onSave }: {
  palette: ThemePalette; initialTitle: string; editing: boolean; comparing: boolean
  onCompare: (value: boolean) => void; onChange: (palette: ThemePalette) => void
  onCancel: () => void; onSave: (title: string) => void
}): React.JSX.Element {
  const [title, setTitle] = useState(initialTitle)
  const [advanced, setAdvanced] = useState(false)
  const [picking, setPicking] = useState(false)
  // Keep the global cursor independent of mutations inside ordinary cards.
  useLayoutEffect(() => {
    document.body.classList.add('appearance-editor-open')
    return () => document.body.classList.remove('appearance-editor-open')
  }, [])
  useLayoutEffect(() => {
    if (!picking) return
    document.body.classList.add('appearance-region-picking')
    return () => document.body.classList.remove('appearance-region-picking')
  }, [picking])
  const [region, setRegion] = useState<ThemeRegion>('workspace')
  const [notice, setNotice] = useState('')
  const original = useRef(palette)
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const change = () => setSystemDark(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  const file = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  const draft = upgradePalette(palette)
  const a = draft.appearance!
  const { sources, vars, baseContrast } = resolveAppearance(draft, systemDark)
  const update = (patch: Partial<ThemeAppearance>) => onChange({ ...draft, appearance: { ...a, ...patch } })
  const override = (color: string) => update({
    overrides: { ...a.overrides, [region]: color },
    adjustments: { ...a.adjustments, [region]: adjustment.contrast ? { ...adjustment, lightness: 0, saturation: 0 } : undefined },
    ...(region === 'card' ? { cardOpacity: 100 } : region === 'kanban' ? { kanbanOpacity: 100 } : {})
  })

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open], [popover]:popover-open')) return
      if (picking) setPicking(false)
      else onCancel()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [picking, onCancel])
  useEffect(() => {
    if (!picking) return
    const pick = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element) || panel.current?.contains(target)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'click') return
      setRegion(regions.find(([selector]) => target.closest(selector))?.[1] ?? 'workspace')
      setPicking(false)
    }
    const events = ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'click']
    events.forEach(name => window.addEventListener(name, pick, true))
    return () => events.forEach(name => window.removeEventListener(name, pick, true))
  }, [picking])

  const adjustment = a.adjustments?.[region] ?? { lightness: 0, saturation: 0, contrast: 0 }
  const inherited = regionLevels(sources[region], baseContrast[region], undefined, draft.color)
  const levels = regionLevels(sources[region], baseContrast[region], adjustment, draft.color)
  const customized = Boolean(a.overrides[region] || a.adjustments?.[region])
  function adjustmentSlider(key: keyof typeof levels, label: string) {
    const hue = key === 'hue'
    const value = hue ? Math.round(levels.hue) % 360 : Math.round(levels[key])
    return <label className="appearance-row">{label}<input type="range" aria-label={label}
      className={hue ? 'region-hue' : undefined} min={0} max={hue ? 359 : 100} value={value} onChange={e => {
        const target = Number(e.target.value)
        const next = { ...adjustment }
        if (hue) next.hue = target === Math.round(inherited.hue) % 360 ? undefined : target
        else next[key] = regionOffset(inherited[key], target)
        update({ adjustments: { ...a.adjustments, [region]: next } })
      }} /><output>{value}{hue ? '°' : '%'}</output></label>
  }
  function slider(key: 'tint' | 'contrast' | 'radius' | 'shadow' | 'divider' | 'shade' | 'fieldBorder' | 'doneFade', label: string) {
    const value = a[key]
    return <label className="appearance-row">{label}<input type="range" min={0} max={key === 'radius' ? 12 : key === 'shade' ? 50 : key === 'doneFade' ? 80 : 100}
      value={value} onChange={e => update({ [key]: Number(e.target.value) })} /><output>{value}{key === 'radius' ? 'px' : '%'}</output></label>
  }
  function choices(key: 'mode' | 'cardStyle' | 'kanbanMark' | 'buttonStyle' | 'dateStyle', label: string, items: [string, string][]) {
    return <div className="appearance-row"><span>{label}</span><div className="appearance-options">
      {items.map(([value, text]) => <button key={value} aria-pressed={a[key] === value} onClick={() =>
        update({ [key]: value, ...(key === 'cardStyle' ? { cardOpacity: undefined } : {}) })}>{text}</button>)}
    </div></div>
  }
  function submit() {
    if (!title.trim()) return setNotice(localize('请输入主题名称', 'Enter a theme name'))
    onSave(title)
  }
  const heading = editing ? localize('编辑主题', 'Edit theme') : localize('新建自定义主题', 'New custom theme')
  return createPortal(<aside ref={panel} className="appearance-editor" role="dialog" aria-label={heading}>
    <header><strong>{heading}</strong><button className="icon-button" aria-label={localize('关闭', 'Close')} onClick={onCancel}>×</button></header>
    <input autoFocus className="appearance-name" aria-label={localize('主题名称', 'Theme name')} maxLength={30}
      placeholder={localize('输入主题名称', 'Enter theme name')} value={title} onChange={e => { setTitle(e.target.value); setNotice('') }}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit() }} />
    <nav className="appearance-options">{[localize('基础', 'Basic'), localize('高级', 'Advanced')].map((text, i) =>
      <button key={i} aria-pressed={advanced === Boolean(i)} onClick={() => { setAdvanced(Boolean(i)); setPicking(false) }}>{text}</button>)}</nav>
    <div className="appearance-scroll">
      {!advanced ? <>
        <div className="appearance-presets">{themeGroups.map(group =>
          <section key={group.en}>
            <strong>{localize(group.zh, group.en)}</strong>
            {group.items.map(({ zh, en, palette: next }) =>
              <button key={en} aria-pressed={palette.color === next.color && a.base === next.appearance.base && a.mode === next.appearance.mode}
                onClick={() => {
                  onChange(next)
                  if (!editing && (!title || presets.some(item => title === localize(item.zh, item.en)))) setTitle(localize(zh, en))
                  setNotice('')
                }}>
                <i aria-hidden="true" style={{ background: next.appearance.base }}><b style={{ background: next.color }} /></i>
                {localize(zh, en)}
              </button>)}
          </section>)}</div>
        {choices('mode', localize('明暗', 'Mode'), [['light', localize('浅色', 'Light')], ['dark', localize('深色', 'Dark')], ['system', localize('系统', 'System')]])}
        <div className="appearance-row">{localize('强调色', 'Accent')}<ColorField label={localize('强调色', 'Accent')} color={palette.color} change={color => onChange({ ...draft, color })} /></div>
        <div className="appearance-row">{localize('背景基色', 'Base')}<ColorField label={localize('背景基色', 'Base')} color={a.base} change={base => update({ base })} /></div>
        {vars['--accent-workspace'] !== palette.color && <small className="appearance-hint">{localize('已自动调整强调文字的对比度', 'Accent text adjusted for contrast')}</small>}
        {slider('tint', localize('背景染色', 'Tint'))}
        {slider('contrast', localize('对比度', 'Contrast'))}
        {slider('radius', localize('圆角', 'Radius'))}
        {slider('shadow', localize('阴影', 'Shadow'))}
        {choices('cardStyle', localize('卡片', 'Cards'), [['list', localize('列表', 'List')], ['soft', localize('轻量', 'Soft')], ['solid', localize('独立', 'Solid')]])}
      </> : <>
        <button className="secondary-button" aria-pressed={picking} onClick={() => setPicking(!picking)}>{picking ? localize('点击左侧界面选择区域', 'Click an area in the app') : localize('从界面选取区域', 'Pick an area')}</button>
        <div className="appearance-regions">{themeRegions.map(key => <button key={key} aria-pressed={key === region} onClick={() => setRegion(key)}>
          <i style={{ background: vars['--area-' + key] }} />{localize(labels[key][0], labels[key][1])}{(a.overrides[key] || a.adjustments?.[key]) && <b>·</b>}</button>)}</div>
        <RegionColors key={region} label={localize(labels[region][0], labels[region][1])}
          color={vars['--area-' + region]} change={override} />
        {region === 'kanban' && <small className="appearance-hint">{localize('包括项目看板、笔记目录、设置和统计等区域', 'Includes project kanbans, notes outline, settings and statistics')}</small>}
        {adjustmentSlider('hue', localize('色相', 'Hue'))}
        {adjustmentSlider('saturation', localize('饱和度', 'Saturation'))}
        {adjustmentSlider('lightness', localize('明度', 'Lightness'))}
        {adjustmentSlider('contrast', localize('文字对比度', 'Text contrast'))}
        <div className="appearance-row"><button disabled={!customized} onClick={() => update({
          ...(region === 'card' ? { cardOpacity: undefined } : region === 'kanban' ? { kanbanOpacity: 100 } : {}),
          overrides: { ...a.overrides, [region]: undefined }, adjustments: { ...a.adjustments, [region]: undefined }
        })}>{customized ? localize('恢复继承', 'Inherit') : localize('自动继承', 'Inherited')}</button>
          <button onClick={() => update({ overrides: {}, adjustments: {}, cardOpacity: undefined, kanbanOpacity: 100 })}>{localize('重置全部区域', 'Reset all areas')}</button></div>
        {region === 'card' && <>
          {slider('doneFade', localize('完成淡化', 'Done fade'))}
          <label className="appearance-row">{localize('完成删除线', 'Strike completed tasks')}<input type="checkbox" checked={a.strike} onChange={e => update({ strike: e.target.checked })} /></label>
          {choices('dateStyle', localize('日期', 'Dates'), [['text', localize('文字', 'Text')], ['badge', localize('标签', 'Badge')]])}
        </>}
        {region === 'kanban' && choices('kanbanMark', localize('看板颜色', 'Kanban'), [['dot', localize('圆点', 'Dot')], ['line', localize('色条', 'Line')], ['title', localize('标题', 'Title')]])}
        {region === 'floating' && slider('shade', localize('遮罩深度', 'Backdrop'))}
        {region === 'field' && slider('fieldBorder', localize('输入框边框', 'Field border'))}
        <strong>{localize('全局样式', 'Global styles')}</strong>
        {slider('divider', localize('分隔线', 'Dividers'))}
        {choices('buttonStyle', localize('按钮', 'Buttons'), [['soft', localize('柔和', 'Soft')], ['outline', localize('描边', 'Outline')], ['solid', localize('实色', 'Solid')]])}
        <div className="appearance-row">
          <input hidden type="file" accept=".json" ref={file} onChange={async e => {
            const source = e.target.files?.[0]
            e.target.value = ''
            if (!source) return
            try {
              if (source.size > 65536) throw Error()
              const data = JSON.parse(await source.text())
              if (data.format !== 'yishan-theme-1' || !/^#[a-f0-9]{6}$/i.test(data.palette?.color)) throw Error()
              if (!panel.current) return
              onChange(normalizeThemePalette(data.palette))
              if (!editing && typeof data.title === 'string') setTitle(data.title.slice(0, 30))
              setNotice('')
            } catch { setNotice(localize('请选择移山看板导出的主题文件', 'Choose a theme exported by Yishan Kanban')) }
          }} />
          <button onClick={() => file.current?.click()}>{localize('导入主题', 'Import theme')}</button>
          <button onClick={() => {
            const link = document.createElement('a')
            link.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ format: 'yishan-theme-1', title, palette }))
            link.download = (title.trim() || 'Yishan') + '.json'
            link.click()
          }}>{localize('导出主题', 'Export theme')}</button>
        </div>
      </>}
    </div>
    {notice && <small role="alert">{notice}</small>}
    <footer><button onClick={() => { onChange(original.current); setTitle(initialTitle); setNotice('') }}>{localize('重置', 'Reset')}</button>
      <button aria-pressed={comparing} onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); onCompare(true) }}
        onLostPointerCapture={() => onCompare(false)} onKeyDown={e => { if (e.key === ' ') onCompare(true) }}
        onKeyUp={() => onCompare(false)} onBlur={() => onCompare(false)}>{localize('按住对比', 'Hold to compare')}</button>
      <button className="secondary-button" onClick={onCancel}>{localize('取消', 'Cancel')}</button>
      <button className="primary-button" onClick={submit}>{editing ? localize('保存修改', 'Save changes') : localize('保存主题', 'Save theme')}</button></footer>
  </aside>, document.body)
}
export default ThemeEditorModal
