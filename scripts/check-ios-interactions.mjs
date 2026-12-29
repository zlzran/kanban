// SwiftUI wiring guards complement Swift behavior tests and the touch editor suite.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const strings = JSON.parse(readFileSync('native/ios/YishanKanbanIOS/Localizable.xcstrings', 'utf8')).strings
// Optional after xcodebuild. Xcode may omit untranslated entries from the bundle.
if (process.argv.includes('--app')) {
  const app = process.argv[process.argv.indexOf('--app') + 1]
  assert.ok(app, 'Specify the built app after --app')
  for (const language of ['zh-Hans', 'en']) {
    const file = join(app, language + '.lproj', 'Localizable.strings')
    const bundled = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }))
    let checked = 0
    for (const [key, entry] of Object.entries(strings)) {
      const unit = entry.localizations?.[language]?.stringUnit
      if (unit?.state !== 'translated') continue
      assert.equal(bundled[key], unit.value, language + ' ' + key)
      checked++
    }
    assert.ok(checked > 0, language)
    console.log(language, checked, 'compiled translations verified')
  }
}
for (const key of [
  '操作历史', '暂无操作历史', '清空操作历史', '撤销到此处', '重做到此处', '撤销 %lld 步？', '重做 %lld 步？',
  '笔记导入与导出', '选择 Markdown 和图片', '选择文件夹', '导入到 %@', '导出并附带图片', '导出 ZIP 文件',
  '今天要做', '从建议中选择今天真正要推进的事情。', '推荐类型', '智能推荐', '换一批',
  '暂无符合条件的任务', '为你推荐', '撤销跳过', '重置跳过', '最近编辑的笔记',
  '加入今天', '跳过', '本次跳过', '今天跳过', '跳过 7 天',
  '不再推荐', '移出今天', '继续推进', '重要且紧急', '重要但不紧急',
  '临近截止', '待处理较久', '长期未处理', '当前正在推进', '刚刚逾期',
  '已逾期 %lld 分钟', '已逾期 %lld 小时', '已逾期 %lld 天', '24 小时内截止', '3 天内截止',
  '有 %lld 个后续任务依赖它', '重要且至少 7 天未推进', '已标记重要', '上次推进 · %@', '曾经推进过',
  '正在推进', '待处理超过 7 天', '没有阻塞，现在可开始', '推荐理由，%@', '跳过名单已满，请先重置跳过。',
  '项目', '日历', '更多', '固定到底栏', '取消固定', '编辑底栏', '恢复默认', '点图钉选择入口，拖动手柄排序。底栏最多显示五项，再点当前末位可查看其余已选入口。', '本周', '本月', '日程', '过期', '任务视图', '状态视图', '笔记视图',
  '历史累计', '近7天', '近30天', '近90天', '近1年', '完成 %lld/%lld天 · %lld%%', '%@ · 总计 %@%@ · 日均 %@%@']) {
  const translations = strings[key]?.localizations
  assert.equal(translations?.['zh-Hans']?.stringUnit.value, key)
  const english = translations.en?.stringUnit.value
  assert.ok(english && !/\p{Script=Han}/u.test(english), key)
  assert.deepEqual(english.match(/%(?:lld|@|%)/g), key.match(/%(?:lld|@|%)/g), key)
}
for (const key of ['今天', '全天', '添加全天任务', '截止日期范围', '重置筛选', '收件箱', '收藏与最近访问', '与当前版本对比', '清空最近访问', '收藏首页', '取消收藏首页', '永久保留', '取消保留']) {
  assert.equal(strings[key].localizations['zh-Hans']?.stringUnit.value, key)
  assert.ok(strings[key].localizations.en?.stringUnit.value)
}
const source = readFileSync('native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanWorkspaceView.swift', 'utf8')
// Rule reminders are templates. Fixed dates belong to individual tasks only.
includes(source, 'if isRule { Label("规则提醒"', 'if isRule || (card.cardType == .task && !card.isDirectory)',
  'isRule ? repeatDueEnabled : hasDue', 'card.generatedByRuleId != nil && card.triggerAt != nil',
  'if !isRule {\n      fixedReminderControls', 'specs: merged.sorted(by: Self.reminderOrder), isRule: isRule')
const reminderModel = readFileSync('native/ios/YishanKanbanKernelContract/Sources/YishanKanbanIOSFeatures/YishanKanbanWorkspaceModel.swift', 'utf8')
includes(reminderModel, 'if isRule && specs.isEmpty {\n        try await refillReminderQueue()',
  'guard isRule || !reminders.isEmpty else')
function section(start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, start)
  return source.slice(from, to)
}
function includes(text, ...items) {
  for (const item of items) assert.ok(text.includes(item), item)
}
// Keep the app accent used by Color.accentColor in sync with the Mac default preset.
const iosApp = 'native/ios/YishanKanbanIOS'
const project = readFileSync(join(iosApp, 'YishanKanbanIOS.xcodeproj/project.pbxproj'), 'utf8')
assert.equal(project.match(/ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME = AccentColor;/g)?.length, 2)
const palette = JSON.parse(readFileSync(join(iosApp, 'Assets.xcassets/AccentColor.colorset/Contents.json'), 'utf8'))
const channels = palette.colors.find(item => item.idiom === 'universal').color.components
const rgb = ['red', 'green', 'blue'].map(key => Number(channels[key]).toString(16).padStart(2, '0')).join('')
const presets = readFileSync('src/renderer/src/domain/themePresets.ts', 'utf8')
assert.equal('#' + rgb, presets.match(/const defaultTheme = theme\([^#]+(#[a-fA-F0-9]{6})/)[1].toLowerCase())
includes(readFileSync(join(iosApp, 'YishanKanbanIOSApp.swift'), 'utf8'), '.modifier(YishanTheme())')
includes(source, 'accent.isEmpty ? "#' + rgb.toUpperCase() + '" : accent', 'content.tint(resolved).accentColor(resolved)')
assert.doesNotMatch(source, /\.accentColor\(accent.isEmpty \? nil/)
includes(source, '@State private var appSection: AppSection = .initialSelection()', '.onChange(of: appSection) { section in', 'section.remember()')
assert.ok(!source.includes('@AppStorage("yishankanban.ios.selected-section")'))
includes(source, 'moreDestination(pinned: moreSlot)', 'pinnedMoreSection = section',
  'placement(value.translation.height).lift', 'Text(model.focusTargetTitle(state))')
const pageLayout = section('func belowFocusBanner', '}.rootPage()')
includes(pageLayout, 'FocusTimerBanner(model: model, state: state)', 'self.belowFocusBanner(model)', '!model.untimedBannerHidden')
assert.ok(pageLayout.indexOf('controls()') < pageLayout.indexOf('self.belowFocusBanner(model)'))
assert.doesNotMatch(source, /safeAreaInset\(edge: \.top[^\n]*\n[^\n]*FocusTimerBanner/)
const notice = section('private var floatingNotice:', 'public var body: some View')
includes(notice, 'model.importantNotice', 'model.undo()', 'model.redo()', 'model.dismissImportantNotice()', '!Task.isCancelled')
includes(source, '@AppStorage("yishankanban.ios.bottom-layout")', 'layout.remembered(pinnedMoreSection)',
  'ForEach(visible, id:', 'ForEach(overflow, id:', 'ForEach(layout.order, id:',
  '.onMove { indices, destination in', 'updated.move(indices, to: destination)', 'toggleBottomPin(section)',
  'layout.bar(slot).dropLast()', 'Button(action: tapMoreTab)', 'Button(action: editBottomBar)', 'pinnedMoreSection = .settings', 'layout.overflow(moreSlot)', 'Divider().opacity(0.45)', 'bottomOptions.padding')
assert.doesNotMatch(section('private var compactBottomBar:', 'private func primaryShortcut'), /Nav-more|编辑底栏/)
assert.match(section('private var moreMenu:', 'private struct SettingsResult'), /ForEach\(overflow[\s\S]*Button\(action: editBottomBar\)[\s\S]*Nav-more/)
assert.doesNotMatch(section('private var bottomOptions:', 'private var sectionMenu:'), /SettingsSection|\.settings/)
assert.doesNotMatch(section('private func activateBottomSection(', 'private var compactBottomBar:'), /\.planning|\.settings/)
assert.doesNotMatch(section('private var sectionOptions:', 'let topHeight: CGFloat'), /\.planning|PlanningListMode|moreSlot == \.settings/)
includes(source, 'let hasOptions = moreSlot == .projects || moreSlot == .now')
const mobileNavigation = section('private var compactNavigation:', 'private func quickSidebar(')
includes(mobileNavigation, '.overlay(alignment: .bottom) { floatingNotice }')
assert.ok(mobileNavigation.indexOf('floatingNotice') > mobileNavigation.indexOf('quickSidebar(height:'))
includes(mobileNavigation, 'if globalSearchPresented', 'searchPage.background')
const quickSearch = section('private func performQuickSidebarAction', 'case .privacy:')
includes(quickSearch, 'case .search:', 'quickSidebarExpanded = false', 'appSection == .projects && compactProjectSurface == .notes', 'globalSearchPresented = true')
assert.doesNotMatch(quickSearch, /projects: \[project\]/)
includes(source, 'case .search: return "Nav-SearchIcon"', 'autofocus: searchAnchor == nil', 'if globalSearchPresented { globalSearchPresented = false }')
assert.doesNotMatch(source, /AppMenuAction\("搜索", glyph: "Nav-SearchIcon"/)
includes(notice, '.padding(.bottom, 2)')
const tagEditor = section('private struct ProjectTagViewEditor:', 'private struct CardEntrySheet:')
assert.doesNotMatch(tagEditor, /prefix\(120\)|statusMappings\.filter/)
includes(tagEditor, 'IOSTagProduct', 'statusMappings: statusMappings', 'missingCategories', 'options.product.index(of: preferred)')
const tagHome = section('private struct TagListView:', 'private struct TagEditorSheet:')
assert.doesNotMatch(tagHome, /查看标签卡片|browse:/)
includes(tagHome, 'if let total = counts[tag.id]?.last {', 'Text(String(total))', '.accessibilityHint("打开卡片列表")')
assert.doesNotMatch(tagHome, /上移|下移|AppMenuAction|editingTag/)
includes(tagHome, 'TagInlineActions', 'expandedRow = expanded ? nil : row', 'TextField("标签名称"', 'await model.renameTag')
assert.ok(!tagHome.includes('NavigationLink("无标签")'))
assert.doesNotMatch(tagHome, /常用筛选|标签统计|组合筛选/)
const tagResults = section('private struct TagCardListView:', '  private var statusOptions:')
assert.ok(!tagResults.includes('无标签'))
includes(tagResults, 'let tag: Tag', 'AppMenuGroup("状态")', 'AppMenuGroup("项目")')
assert.doesNotMatch(tagResults, /组合筛选|批量|editTags/)
includes(tagResults, 'receiveTagCard', 'model.addDroppedTag')
includes(tagHome, 'model.pinTag', 'TagMergeSheet', '连同子标签删除', 'acceptTagDrop')
const tagManager = section('private struct TagListView:', 'private struct NoteSiblingSorter:')
assert.equal(tagManager.split('TagDisclosure(model: model').length - 1, 1)
assert.doesNotMatch(tagHome, /TagDisclosure\(|Nav-MoreIcon|NavigationLink|Nav-RightOutlined|Nav-DownOutlined/)
includes(tagHome, '展开子标签', '折叠子标签', 'model.toggleTagBranch(tag.id)', 'cardListTag = tag')
includes(tagManager, 'collapsed: model.collapsedTags', 'liftedTag(origin: geo.frame(in: .global).origin)', 'touch = drag',
  'TagDragGeometry.center', 'TagDragGeometry.hit(drag.location', 'coordinateSpace: .global', 'geo.frame(in: .global)', 'liftedFrame = nil', '.allowsHitTesting(false)')
includes(tagManager, 'LongPressGesture(', 'tagGesture(tag)', 'drag.translation.width < -42', 'model.moveTag(tag, beside: target, placement: placement)', 'model.toggleTagBranch(hint.id)')
includes(tagManager, 'eligibleParents', 'tree.paths[tag.id]', 'model.loadDeletionImpact(type: "tag"', 'verification != tag.title', '新增子标签')
const statusColumns = section('private struct ProjectStatusView:', 'private struct TagListView:')
includes(statusColumns, 'scope: .status(projectId, activeStatus, mergeRepeats)')
assert.doesNotMatch(statusColumns, /guard restoredStatusProject == projectId else \{ return \}\s*list\.clear\(\)|toggleVisibleCard\(card, statuses: \[activeStatus\]\)\s*await reload\(\)/)
assert.doesNotMatch(source, /cardListRevision[^\n]*\{ list\.clear\(\); await reload\(\) \}/)
includes(statusColumns, 'Color.accentColor.opacity(filtered ? 0.55 : 0.42)', 'Color.accentColor.opacity(0.08) : Color.clear, in: Capsule()')
includes(statusColumns, 'statuses: [activeStatus]', 'statusSwitcher', 'selectedStatuses.indices.contains(index + step)', 'statusCount(option.id)')
assert.doesNotMatch(statusColumns, /visibleKanbans|model\.selectKanban|\.boardId ==|\.status ==/)
includes(source, 'if surface == .status { statusStep += step; return }',
  'let surface: ProjectSurface = todayLocation == nil ? compactProjectSurface : .tasks')
assert.doesNotMatch(source, /guard !switchingPage, todayLocation == nil/)
assert.deepEqual(Array.from(statusColumns.matchAll(/\("([a-z_]+)", "[^"]+", "[0-9a-f]{6}"\)/g), m => m[1]),
  ['staged', 'in_progress', 'done', 'abandoned', 'waiting'])
includes(source, 'projectWorkspace.overlay(alignment: .bottom) { floatingNotice }')
assert.doesNotMatch(source, /\.safeAreaInset\([^)]*\)\s*\{\s*(?:if let notice|floatingNotice)/)
includes(source, 'private var inboxSelection = IOSPageStatusDefaults.activeSelection',
  'private var importantStatusesValue = IOSPageStatusDefaults.activeSelection',
  'AppMenuAction("重置筛选", glyph: "Nav-UndoOutlined") { inboxSelection = IOSPageStatusDefaults.activeSelection }')
const planner = section('private struct PlanningCardList:', 'private struct CalendarEventSummary:')
includes(planner, 'mode.selectedStatusIDs(statusesValue)', 'selectedStatuses != mode.statusIDs', 'mode.wrappedValue.statusIDs', 'anchor: anchorDate, projectIds: selectedProjectIds',
  'fetchPage(cursor: cursor)', 'monthPreview: mode == .month', 'allDayRow(day, width: width',
  'prepareQuickAdd(day, allDay: true)', 'initialAllDay: quickAllDay', 'pageBoards[card.boardId]')
assert.equal(source.match(/TaskTimeFields\(allDay: \$allDay/g)?.length, 2)
includes(planner, 'CalendarDragSource(scope: model.dragScope', 'receive(tokens, day: day, y: point.y)',
  'receive(tokens, day: day, allDay: true)', '.deadline(date)', 'model.reschedule(card, to: destination)',
  'previewRules[event.card.id] ?? event.card', 'model.forecast(page.cards')
includes(planner, 'LunarLabel.months(', 'LunarLabel.accessible(', 'LunarLabel.text(day, full: false',
  'deviceZone.identifier')
includes(source, 'NavigationLink("操作历史")', 'model.replayHistory(redo:', 'model.clearHistory()',
  'NoteTransferSheet(model:', 'NoteTransfer.importFiles(', 'NoteTransfer.export(notes, format:',
  'NoteSyncImages.readLocal(url, workspace:', 'NoteImportFiles.scopedNotes(')
const projectPage = section('private var compactProjectWorkspace:', 'private var compactProjectSurfaceContent:')
includes(projectPage, '.belowFocusBanner(model)', 'Text(verbatim: selectedProjectTitle)', '.lineLimit(nil)',
  '.fixedSize(horizontal: false, vertical: true)', '.mobilePageTitle()')
includes(section('func mobilePageTitle()', 'func rootPage()'), 'font(.title2.bold())',
  'foregroundStyle(Color.primary)', '.accessibilityAddTraits(.isHeader)')
includes(source, 'Text("收件箱").mobilePageTitle()', 'Text(appSection == .important ? "重要" : "今天").mobilePageTitle()')
const settingsPager = section('private struct SettingsResult:', 'private var appearanceMode:')
const settingsNames = section('private enum SettingsSection:', 'enum IOSAppearanceMode:')
const settingsStrip = section('private func settingsTabs(', 'private func settingsDetail(')
assert.doesNotMatch(settingsStrip, /\b(?:Label|Image)\s*\(|\.symbol\b/)
includes(settingsStrip, 'Text(section.title)')
assert.doesNotMatch(settingsPager, /\b(?:Label|Image)\s*[({]|\bsyncGlyph\b/)
includes(settingsNames, 'case data, display, shortcuts, cards, reminders, system')
includes(source, 'settingsSection: SettingsSection = .data')
const macSettings = readFileSync('src/renderer/src/features/settings/SettingsPage.tsx', 'utf8')
const macTabs = macSettings.split('className="settings-tabs page-top-region"')[1].split('</nav>')[0]
const desktopTitles = [...macTabs.matchAll(/>\{localize\(['"]([^'"]+)['"], ['"]([^'"]+)['"]\)/g)]
  .map(([, zh, en]) => [zh, en])
const phoneTitles = [...settingsNames.matchAll(/return String\(localized: "([^"]+)"\)/g)]
  .map(([, zh]) => [zh, strings[zh].localizations.en.stringUnit.value])
assert.equal(desktopTitles.length, 6)
assert.deepEqual(phoneTitles, desktopTitles)
assert.equal(desktopTitles.at(-1)[0], '系统')
assert.ok(macSettings.includes("['data', 'display', 'shortcuts', 'card', 'reminders', 'system']"))
includes(settingsPager, 'TabView(selection: $settingsSection)', 'settingsDetail(section).tag(section)',
  '.tabViewStyle(.page(indexDisplayMode: .never))', 'SettingsEdgePaging(advance: advanceSettings)',
  'current.next(step, counts: counts)', 'settingsDataPage = children[target.child]',
  'settingsSection = pages[target.section]',
  'settingsTabs(selectedPage: settingsSection)', 'let selected = section == selectedPage',
  '.task(id: selectedPage)', 'reader.scrollTo(selectedPage.rawValue, anchor: .center)',
  'Button("恢复侧边栏按钮位置") { sidebarLift = 0 }', 'CFBundleShortVersionString', 'CFBundleVersion',
  'TextField("搜索设置", text: $settingsSearch)', 'Picker("数据", selection: $settingsDataPage)',
  'title: "系统 · 隐私政策", section: .system', 'title: "系统 · 支持作者与打赏", section: .system',
  'DeveloperTips()', 'NavigationLink("隐私政策")', 'settingsSection = item.section', 'settingsDataPage = page', 'initialLifecycle: managementLifecycle, embedded: true',
  'CardDefaultsSettingsView(model: model, remindersOnly: false)', 'CardDefaultsSettingsView(model: model, remindersOnly: true)',
  'ReminderPreferences(model: model)', 'model.reloadReminderAuthorization()', 'WorkspaceHistoryList(model: model)')
for (const tab of ['cards', 'reminders', 'display', 'data', 'shortcuts', 'system']) {
  includes(settingsPager, 'if settingsSection == .' + tab)
}
const noteOutline = section('private struct ProjectNotesView:', 'private func includeAncestors(of ids:')
includes(noteOutline, 'AppMenuAction("添加笔记", glyph: "Nav-FileTextOutlined") { prepareNewNote(kanbanId: kanban.id) }',
  'AppMenuAction("添加目录", glyph: "Nav-FolderOutlined") { prepareNewDirectory(kanbanId: kanban.id) }', 'missingNoteDestination = true',
  'WorkspaceDrag(payload: kanban.id.hasPrefix', 'model.dragScope + ":outline-board:"')
includes(noteOutline, 'Button { openHome(kanban) }', 'Button { openHome(kanban, directory: entry) }',
  'hasChildren: parents.contains(entry.id)', 'ForEach(folded ? [] : orderedOutline(notes)')
assert.match(noteOutline, /if !notes.isEmpty \{\s+disclosure\(collapsed: folded, name: "看板"/)
assert.match(noteOutline, /if parents.contains\(entry.id\) \{\s+disclosure\(collapsed: folds.entries.contains\(entry.id\), name: "目录"/)
assert.doesNotMatch(noteOutline, /hasChildren: parents.contains\(entry.id\) \|\||Label\("看板首页"/)
assert.doesNotMatch(noteOutline, /添加笔记到此看板/)
assert.equal(noteOutline.split('.background(handle(').length - 1, 3)
includes(noteOutline, 'processDrop(token, board: board, parent: entry, zone: zone, preview: true)')
includes(noteOutline, '.compactNoteSections()', 'directPan.cancel()', 'accept: outlineDrop(board, parent: entry).accept')
includes(noteOutline, '.modifier(outlineDrop(kanban.id))')
assert.doesNotMatch(noteOutline, /批量添加子?笔记|batchTarget|Label\("收藏与最近访问"/)
includes(noteOutline, 'AppMenuAction("收藏与最近访问"', 'if groups.isEmpty && !loading')
includes(source, '.navigationTitle("视图管理").detailTitleStyle()', '.navigationTitle("数据管理").detailTitleStyle()')
assert.doesNotMatch(projectPage, /navigationTitle\(selectedProjectTitle\)/)
includes(section('private struct QuickCardTags:', 'private struct CardManagementMenu'), 'complete: commit', 'persisted == selection')
includes(section('private struct TagSelectionSheet:', 'private struct NoteSiblingSorter:'), 'complete(selection)',
  '@State private var selection: Set<String>', 'tree.toggling(id, in: selection', 'let checked = selection',
  'selected: checked.contains(tag.id)', 'selected: checked.contains(id)', '.accessibilityElement(children: .contain)')
includes(section('private struct QuickCardTags:', 'private struct CardManagementMenu'),
  'loadAuthoritativeCard(card.id)', 'Set(saved.tagIds) == selection')
const swipe = section('private func swipeProjectPage', 'private var compactProjectTagViews')
includes(swipe, 'ProjectSwipeRoute.resolve(y: value.startY', 'model.visibleProjects',
  'await model.selectProject(', 'await model.selectKanban(', 'visibleProjectKanbans.indices.contains',
  'HorizontalPagePan(move: swipeProjectPage)', 'slide.track(value.dx)', 'slide.rebound()', 'swipePosition: outlineStep', 'swipePosition: tagStep')
assert.doesNotMatch(swipe, /TabView\(selection: compactKanbanSelection/)
// Keep the outgoing frame until data is ready. Never animate the page header or capture invalid swipes.
const slide = section('private final class PageSlide', 'public struct YishanKanbanWorkspaceView')
includes(slide, 'resizableSnapshotView', 'accessibilityReduceMotion', 'if reduceMotion { reset(); return }',
  'waiting ? nil : readyPage', 'Task.isCancelled', 'slide.reset()', 'host.isUserInteractionEnabled = false')
includes(swipe, 'projectSlide.direction == 0', 'SwipeViewport(slide: projectSlide, waiting: switchingPage,')
assert.match(swipe, /visibleProjects.indices.contains\(next\)[^]*?projectSlide.capture\(step\)\s+await model.selectProject/)
assert.match(swipe, /visibleProjectKanbans.indices.contains[^]*?kanbanSlide.capture\(step\)[^]*?await model.selectKanban/)
includes(source, 'value: loading ? nil : kanban.id', 'SwipeViewport(slide: reportSlide, edges:',
  'contentSlide?.capture(step)', 'page != nil && !loading', 'reportSlide.capture(next.rawValue - tab.rawValue)')
const kanbanStrip = section('private var compactKanbanSwitcher:', '.background(.bar)')
includes(kanbanStrip, 'proxy.scrollTo(id)', 'Text(kanban.displayTitle).fontWeight(.semibold).hidden()')
assert.doesNotMatch(kanbanStrip, /scrollTo\(id,\s*anchor:/)
assert.match(swipe, /compactProjectSurfaceSwitcher[^]*?compactKanbanSwitcher[^]*?SwipeViewport\(slide: kanbanSlide, waiting: switchingPage,[^]*?\) \{\s+if let kanban[^]*?IOSKanbanColumn/)
assert.equal(source.split('.slidingContent(contentSlide, edges:').length - 1, 3)
includes(slide, 'PagePanMotion.offset', 'frame.transform = CGAffineTransform', 'slide.releaseOffset')
includes(source, 'reportSlide.track(pan.dx)', 'reportSlide.rebound()', 'state == .began || state == .changed',
  'state == .ended ? PagePanMotion.release', 'contentSlide?.rebound()')
const header = section('private struct ProjectPageHeader', 'private struct ProjectCustomTagView')
assert.doesNotMatch(section('if let switcher {', 'private func standalone('), /Text\(title\)/)
includes(header, 'switcher', 'action()')
includes(section('private func projectRow(', 'private struct ProjectPickerPointer'), 'AppMenuRow(title: project.title', 'selected: project.id == model.selectedProjectId')
const menuRow = section('private struct AppMenuRow:', 'private struct MenuHeight:')
includes(menuRow, 'fixedSize(horizontal: false, vertical: true)', '.frame(width: 22)', '.frame(minHeight: 44)',
  'Image("Nav-CheckOutlined")', '.opacity(selected ? 1 : 0)', '.isSelected')
assert.ok(menuRow.indexOf('Text(verbatim: title)') < menuRow.indexOf('Image("Nav-CheckOutlined")'))
assert.doesNotMatch(source, /\? "Nav-CheckOutlined" :|if selected \{ Label\(/)
includes(source, 'AppSelect("主题色"', 'AppSelect("执行状态"', 'taskMenuIcon($0.rawValue)',
  'AppMenuAction("笔记视图", glyph: "Nav-FileTextOutlined", selected:', 'AppMultiSelect(title: option.title',
  'command.pending = action', '.onDisappear { command.finish() }')
const inbox = section('private func cardCollectionPage(', 'private func suggestionRow(')
includes(inbox, 'inbox.addCard', 'inbox.more', 'inbox.batchAdd')
assert.match(inbox, /Label\("添加卡片".*\s*\.font\(\.headline\)\.frame\(maxWidth: \.infinity,/)
assert.match(inbox, /AppMenu\s*\{\s*AppMenuAction\("批量添加", glyph: "Nav-UnorderedListOutlined"\)/)
assert.doesNotMatch(section('private var nowPageView:', 'private var nowTodayCards:'), /\.disabled\([^)]*(savingToday|changingSuggestions)/)
includes(section('private func persistToday(', 'private func skipNowCard('), 'guard !savingToday, !changingSuggestions')
assert.doesNotMatch(section('private func suggestionRow(', 'private func todayCardRow('), /startFocus|FocusTomato/)
includes(section('private func todayCardRow(', 'private func reloadNowPage('), 'todayFocusCard = card','TaskFocusControls')
includes(section('private struct TaskFocusControls:', 'private struct TaskFocusHistory:'), 'model.startFocus', 'countUp: countUp', 'model.focusPreferenceKey', '10...120', '[15,30,45,60]')
includes(section('private var inboxFilter:', '@State private var inboxCards:'), 'Nav-EyeIcon', 'inbox.statusFilter', 'inboxSelection')
includes(inbox, 'Text(String(inboxTotal))', 'inboxFilter', 'columnStatuses: inboxStatuses', 'Text(String(importantTotal))')
includes(section('private struct MobileSearchMenu:', 'private struct PageSearchField:'), 'options.notes', 'options.projects', 'options.lifecycle', '$draft.types', 'options.statuses', '$draft.important', '$draft.merge', '.sheet(item: $tool)', 'options = draft', 'search.filter.', 'case .lifecycle', 'options.folder', 'options.board', 'options.tag')
const settlement = section('private struct FocusEndRequest:', 'private struct FocusAllocationList:')
includes(settlement, 'request.matches(model)', 'elapsed >= 60_000', 'model.discardPaused(request.item)',
  'paused: request.parked ? request.item : nil', 'journalOverride: journal', 'request.resumeOnCancel')
includes(section('private struct FocusSessionPanel:', 'private struct FocusTimerBanner:'), 'confirmFocusSwitch',
  'FocusBannerProgress(state: item', 'FocusEndButton(model: model, item: item)', 'FocusSettingsRows(model: model)')
includes(section('private struct FocusTimerBanner:', 'private struct CardManagementMenu'),
  'await locate(state.cardId)', 'FocusEndButton(model: model, item: state)', 'FocusSwitcher(model: model, selectedMarker: $model.selectedFocusMarker)', 'model.hideUntimedBanner()')
includes(source, '(7, "近 7 天")', '(30, "近 30 天")', 'records.first?.summary', 'totals.average')
const quickEntry = section('private func performQuickSidebarAction', '@ViewBuilder private var compactSectionContent')
includes(quickEntry, 'focusPanel = true')
assert.doesNotMatch(quickEntry, /toggleFocusPause|startFocus/)
includes(source, 'let count = model.focusState?.sessions.count, count > 1', 'Text("不计时").tag(2)')
assert.doesNotMatch(section('private struct FocusSwitcher:', 'private struct FocusTimerBanner:'), /FocusSettingsRows|FocusSessionPanel/)
includes(section('private struct FocusSwitcher:', 'private struct FocusTimerBanner:'), 'ActiveFocusSweep()', 'FocusBannerPalette.warning.opacity(0.11)')
const timerControls = section('private struct FocusSwitcher:', 'private struct CardManagementMenu')
assert.doesNotMatch(timerControls, /ResumeFocusIcon|Nav-Pause|Nav-PlayCircleOutlined|Nav-CheckOutlined/)
includes(timerControls, 'actionLabel(state.running ? "暂停" : "继续")', 'actionLabel("结束")', 'control("Nav-DownOutlined")')
includes(section('private struct FocusSessionPanel:', 'private struct FocusSwitcher:'), 'TextField("分钟"', 'durationText = String(value)', '.disabled(!countUp && minutes == nil)')
includes(section('private struct YishanKanbanTaskRow:', 'private static func parseDate'), 'ActiveFocusSweep()', 'ResumeFocusIcon()')
const focusBanner = section('private enum FocusBannerPalette', 'private struct CardManagementMenu')
includes(focusBanner, 'c9862d', 'warning.opacity(0.11)', 'warning.opacity(0.14)', '.opacity(0.18)',
  'state.countdownFraction(at: context.date)', 'FocusBannerProgress(state: state, fraction: fraction)',
  'bounds.size.width * fraction', 'bounds.size.width * 0.24', 'paused: !state.running || reduceMotion',
  'state.sweepOffset(at: tick.date, reduceMotion: reduceMotion)', '.allowsHitTesting(false)')
includes(source, 'model.askBeforeSwitching', 'model.showTimerBanner', 'model.focusState == pending.previous')
includes(source, 'inbox.statusFilter', 'model.loadSystemInboxPage(statuses: inboxStatuses)', 'cursor: cursor, statuses: inboxStatuses', 'search.filters', 'model.noteCatalog', 'model.previewTriggers', 'model.cardInformation', 'cardId: id)', 'TaskFocusHistory')
assert.doesNotMatch(source, /startFocus\(targetId: [^,]+, targetType: "(project|board)"/)
assert.doesNotMatch(section('private struct YishanKanbanTaskRow', 'private static func parseDate'), /onHover|Nav-Delete|Nav-Edit/)
includes(source, '.fullScreenCover(isPresented: Binding(get: { note &&', 'scheduleNoteAutosave()', 'kanban.statusFilter')
assert.match(source, /if !automatic && card.cardType != \.note \{\s*Button\("保存"\)/)
// A fullScreenCover alone can still host a short editor embedded in a card form.
const creation = section('private struct NewTaskSheet:', 'private struct VisitHistoryView:')
const repeatSettings = section('private var repeatSettings:', 'private var noteCanvas:')
const taskPreview = section('private struct YishanKanbanTaskRow:', 'private static func parseDate')
includes(taskPreview, 'Image("Nav-RecurrenceRuleIcon")', 'Image("Nav-SyncOutlined")')
includes(source, 'Label("重复", image: "Nav-RecurrenceRuleIcon")', 'action("Nav-SyncOutlined", "查看重复实例信息"')
includes(creation, 'RepeatEntry(enabled: repeatRule', 'RepeatChoices(', 'TriggerPreview(', 'model.addRecurrenceRule(')
includes(repeatSettings, 'RepeatChoices(', 'TriggerPreview(', 'RepeatPolicyFields(', 'RecurrenceDates(')
assert.doesNotMatch(repeatSettings, /model\.(updateRecurrenceRule|addRecurrenceRule|updateCard)\(/)
includes(taskPreview, 'RepeatCaption(', 'showingRecurrence = true', 'if !compactCards && !card.content.isEmpty')
assert.doesNotMatch(taskPreview, /Text\(instanceId\)/)
includes(source, 'RepeatEntry(enabled: isRule || convertToRule', 'convertTask: convertToRule')
const canvas = section('private var noteCanvas:', 'private var propertiesForm:')
includes(canvas, 'IOSBlockNoteEditor(document:', '.frame(maxWidth: .infinity, maxHeight: .infinity)',
  'Divider()', 'noteEditorBridge.webView?.evaluateJavaScript')
assert.doesNotMatch(canvas, /HomeOutline|子目录与笔记|Form \{|\.frame\((?:minHeight|height): \d+|CardInformation\(/)
const properties = section('private var propertiesForm:', 'var body: some View')
assert.doesNotMatch(properties, /IOSBlockNoteEditor\(/)
const panel = section('private struct CardDetailContent:', 'private var canChangeDirectory:')
const primaryFields = section('private var primaryFields:', 'private var scheduleRow:')
assert.match(primaryFields, /\.submitLabel\(\.next\)\s*\.onSubmit \{ focusedField = \.content \}/)
includes(properties, 'primaryFields', 'if automatic { scheduleRow }', 'taskTags', 'viewingInstance = true')
includes(panel, 'if canAddChild {', 'openRepeatEditor()',
  'while panelDirty', 'panelCommit:', 'if automatic && phase != .active', 'queuePanelSave(',
  'busy || panelDirty || needsConfirmation', 'TaskScheduleEditor(', 'TaskFocusControls(')
includes(taskPreview, 'if card.flagged &&', 'editingTime = true', 'editingRule = true', 'if !showsChildDisclosure')
includes(primaryFields, 'flagged.toggle()', 'Nav-FlagFilled', 'Nav-FlagIcon')
includes(repeatSettings, 'ruleDraft = ruleBeforeEditing', 'Button("取消")', 'Button("完成")')
const rowTools = section('private var shortcuts: some View', 'private var actionRow: some View')
includes(section('private var compactProjectSurfaceSwitcher:', 'private var builtInPins:'),
  'viewManagerButton.padding(.trailing, 4)')
includes(section('private var viewManagerButton:', 'private var compactProjectSurfaceSwitcher:'), '.labelStyle(.iconOnly)', 'width: 44, height: 44')
assert.doesNotMatch(header, /Nav-SearchIcon|Nav-PlusOutlined/)
includes(header, 'var showsCompactAction = false', 'if showsCompactAction')
assert.doesNotMatch(noteOutline, /全部展开|全部折叠/)
includes(noteOutline, 'noteQuery: $query, showsCompactAction: true', 'AppMenuAction("查找笔记"')
includes(section('private struct ProjectTagViewManager:', 'private struct ProjectTagViewEditor:'),
  'Label("新建标签视图", image: "Nav-PlusOutlined")', '.sheet(item: $draft)', 'ProjectTagViewEditor(model: model, value: editor.view)')
includes(section('private struct ProjectTagViewEditor:', 'private struct ProjectPageHeader'),
  'model.tagTree.rows', 'model.tagTree.paths', 'await model.refreshCardTagTitles()')
includes(section('private struct CardManagementMenu<', 'private var managementMenu: some View'),
  'IOSCardActionPolicy.showsInlineActions(card)', 'ExpandableCard(selection: model.inlineSelection')
assert.match(rowTools, /if IOSCardActionPolicy\.usesTaskPanel\(card\) \{\s*action\("Nav-ClockIcon"/)
const order = ['Nav-PlusOutlined', 'FocusTomato', 'Nav-FormOutlined', 'Nav-TagOutlined',
  'Nav-Delete', 'Nav-AssignIcon', 'Nav-ClockIcon', 'Nav-MoreIcon']
for (const [index, glyph] of order.entries()) {
  assert.ok(rowTools.includes(glyph))
  if (index) assert.ok(rowTools.indexOf(glyph) > rowTools.indexOf(order[index - 1]))
}
includes(rowTools, 'IOSCardActionPolicy.canAssign(card)', 'IOSCardActionPolicy.canAddChild(card)',
  'showingInstance = true', 'confirmingDelete = true', 'perform: openDetails')
includes(source, 'selection.toggle(id)', 'selection.expanded == id', 'SlidingCardPage(isNote: card.cardType == .note', 'back: closePanel',
  'transaction.disablesAnimations = true', 'entered && !leaving ? distance : width', 'IOSCardSwipe.shouldClose(', 'withTransaction(transaction) { dismissed() }',
  'QuickCardTags(model:', 'CardEntrySheet(isChild: false, contextTitle: "", editing: card)')
assert.doesNotMatch(panel, /panelHeight|panelActions|taskChips/)
includes(panel, 'ruleBeforeEditing = ruleDraft', 'showRepeatSettings = true')
assert.doesNotMatch(taskPreview, /Nav-FlagIcon|\.swipeActions/)
includes(source, 'Button("设置时间", glyph:', 'Button("移动到", glyph:', 'Button("打开所属重复规则")')
assert.doesNotMatch(properties, /sheet\(isPresented: \$showRepeatSettings/)
includes(source, '.sheet(isPresented: $showRepeatSettings) { repeatSettings }')
includes(properties, 'CardInformation(model:', 'Button("版本历史")', 'Button("Markdown 预览")')
includes(source, 'noteCanvas.opacity(showingNoteInfo ? 0 : 1)', '.accessibilityHidden(showingNoteInfo)',
  'if card.cardType != .note || showingNoteInfo { propertiesForm }', 'Label("笔记信息", image: "Nav-Info")',
  'ToolbarItem(placement: .principal) { noteTools }', 'self.fullScreenCover(item: selection')

assert.ok(source.split('.onSubmit { focusedField = .content }').length >= 3)
const projectMenu = section('private var compactProjectWorkspace:', 'private var compactProjectSurfaceContent')
assert.doesNotMatch(projectMenu, /\bprivacyControl\b|\.createProject|Button\(action: synchronize\)/)
assert.doesNotMatch(section('private struct ProjectTagViewManager:', 'private struct ProjectTagViewEditor:'), /项目收件箱|saveProjectInboxVisibility/)
assert.ok(projectMenu.indexOf('隐藏项目收件箱') > projectMenu.indexOf('删除项目'))
includes(section('private var builtInPins:', 'private func compactSurfaceButton'), 'surface == .notes ? model.selectedProjectHasNotes', 'statusViewPinned == true', 'notesViewPinned == true')
includes(projectMenu, 'projectPrivacyControl(project.id)', '隐藏项目收件箱', '重命名项目')
const privacyMenu = section('private func projectPrivacyControl', 'private var projectWorkspace:')
includes(privacyMenu, '设为隐私项目', '移出隐私空间', 'privacyTarget = (id, model.workspaceCacheGeneration)', 'model.changePrivacy("set"')
assert.doesNotMatch(privacyMenu, /if let privacy = model.privacy, privacy.unlocked/)
includes(source, 'projectId: target?.id', 'target.generation != model.workspaceCacheGeneration', 'project.privacy')
includes(source, 'model.refreshCardTagTitles()', 'model.tagCatalogRevision')
includes(section('private struct YishanKanbanTaskRow:', 'private struct NoteHeadingList:'), 'CardTagLabels(card: card, titles: model.cardTagTitles, model: model)')
includes(readFileSync('src/renderer/src/features/boards/CardItem.tsx', 'utf8'), 'card.tagIds.includes(tag.id)', 'assignedTags.slice(0,4)).map(tag=>', 'card-tag-chip-title', 'card-tag-inline')
const column = section('private struct IOSKanbanColumn', 'private struct WorkspaceDrag')
includes(column, 'AppMenuAction("隐藏项目收件箱", glyph: "Nav-EyeIcon")', 'saveProjectInboxVisibility(projectId: kanban.projectId, visible: false)')
includes(section('private var compactProjectWorkspace:', 'private var compactProjectSurfaceContent'), 'projectInboxVisible ? "隐藏项目收件箱" : "显示项目收件箱"', 'saveProjectInboxVisibility(projectId: project.id, visible: visible)')
includes(section('private var compactKanbanSwitcher:', 'private struct IOSKanbanColumn'), 'Button("隐藏项目收件箱", glyph: "Nav-inbox")')
includes(column, 'Nav-Serial', 'Nav-Parallel', 'model.columnMinutes(kanban)', 'model.moveColumn(kanban, to: project.id)')
includes(source, 'Picker("子卡片执行方式", selection: Binding(', 'model.setChildExecution(base, mode: mode)')
const hierarchy = section('private struct HierarchicalCardItem', 'private enum WorkspaceEditorTarget')
includes(hierarchy, 'if depth == 0 {', 'RoundedRectangle(cornerRadius: 13', 'depth < 2 ? 12 : 0',
  'Color.accentColor.opacity', 'expanded.toggle()', 'IOSCardActionPolicy.completedChildren',
  'ChildWindowMetrics.height', 'LazyVStack(spacing: 0)', 'Divider().padding', 'if rows.count > 5')
assert.ok(!hierarchy.includes('5 * 66') && !hierarchy.includes('CGFloat(depth + 1)'))
includes(hierarchy, 'Menu("子卡片状态")', 'ControlGroup {', '子卡片执行方式', 'model.setChildExecution(card, mode: mode)', 'childPages.load(model, parent: card.id, statuses: childStatuses, restart: true)', 'hasMore: childPages.hasMore', 'ChildPageFooter(pages: childPages)')
includes(source, 'model.restoreLocation(location.origin)', 'proxy.scrollTo(anchor', 'model.statusFeedback[card.id]', 'model.showDetailFeedback()')
const library = section('private struct ProjectNoteLibrary:', 'private struct NoteVersionComparison:')
includes(library, 'model.libraryNotes(project)', 'model.clearRecentNotes(project)', 'model.reorderFavorites(ids, project: project)', 'model.toggleFavorite(note.id, project: project)')
includes(source, 'model.recordRecentNote(card.id, project: project)', 'NoteVersionComparison(before: version.markdown', 'current.plainTextProjection : current.markdownProjection', 'proxy.scrollTo(diff.changes[selected]')
includes(source, 'homeFavoriteButton(kanban, directory: entry)', '.contextMenu { homeFavoriteButton(kanban) }', 'NoteHistoryPeriod.classify(', 'await loadVersions(through: id)', 'version.pinned == true ? "取消保留" : "永久保留"')
assert.ok(!source.includes('if !isNoteHome, let project = (kanbans'))
const comparison = section('private struct NoteVersionComparison:', 'private struct ProjectNotesView:')
includes(comparison, 'Text(highlighted(row, color: color))', 'row.group == selected', 'strikethroughStyle', 'underlineStyle')
const boundTask = section('private func openBoundTask(', 'private func openReferenceTarget(')
includes(boundTask, 'await captureLatestNoteDraft()', 'await saveNoteDraftIfNeeded()', 'NoteTaskLink.target(blockId: blockId, document: base.document)', 'task.cardType == .task', 'task.lifecycleStatus == .normal', 'pendingTodo = task', 'model.returnBoundTask(', 'NoteTaskLink.change(change', 'await model.saveNoteDocument(base, payload: next, editorSave: true)')
includes(source, 'if type == "bound_task" { await openBoundTask(id)', 'if card.cardType == .note { Task { await refreshCleanNote() } }')
const focusReport = section('private struct FocusReportView:', 'private struct FocusRecordList:')
includes(focusReport, 'data.projects.prefix(5)', 'data.unassigned', 'FocusHeatmap(daily:', 'model.focusBreakdown(projects:', 'ReportFilters(model: model, projects: $projects', 'FocusDrilldown(projects: projects', 'FocusRecordList(model: model, scope: $0)', 'model.lockedFocusProjects')
includes(source, 'tabButton(.focus, "推进")', 'unassignedOnly: scope?.unassigned ?? false')
const tasks = section('private struct TaskReportDetails:', 'private struct FocusReportView:')
includes(tasks, 'model.taskReport(query', 'before: cursor', 'dimension: selection.dimension', 'backlogSections(info)', 'comparisons(data.trend.groups', 'TaskComparisonRow.rows(groups', 'reviewSections(review, query)', 'report.medianMinutes', 'item.generated', 'model.lockedFocusProjects', 'card.cardType == .task')
includes(source, 'StatisticsProjectPicker(model:', 'scope?.projects ?? projects', 'reportNavigation.restore = reportNavigation.away', 'if navigation.pending != nil { locateFromReport() }')
includes(tasks, 'ReportFilters(model: model, projects: $projects', 'Button("在项目中定位")', 'proxy.scrollTo(anchor.cardID', 'previous.valid(model)', 'seen.insert($0.id)')
includes(source, 'kind == "project" && group.id.isEmpty ? String(localized: "未分配")', '.contentMargins(.bottom, 96, for: .scrollContent)')
includes(source, 'tabButton(.tasks, "任务")', 'TaskReportView(locateFromReport:', 'tab.adjacent(dx:', 'HorizontalPagePan(area: calendarArea)', 'touch.location(in: calendar)', 'StatisticsSegments(label: "任务统计"', 'StatisticsSegments(label: "对比"', 'recognizer.cancelsTouchesInView = false', 'scroll.contentSize.width <= scroll.bounds.width + 1', 'statisticsBoardTitle(row.board)', 'statisticsBoardTitle(group.title)', 'tabButton(.projects, "项目")', 'tabButton(.tags, "标签")', 'tabButton(.review, "复盘")', 'tabButton(.overview, "总览")')
includes(source, 'NaturalReportPeriod.thisWeek', 'NaturalReportPeriod.lastWeek', 'NaturalReportPeriod.thisMonth', 'NaturalReportPeriod.lastMonth')
includes(tasks, 'model.periodMetrics(request)', 'periodFocus?.period(i)', 'start: q.comparisons[i+1]', 'periodHabits', 'habits.planned')
includes(tasks, 'PeriodReportSection(model:', 'includesToday: q.calendar.isDate(last, inSameDayAs: today)).id(key)', 'DisclosureGroup(isExpanded: $expanded)', 'Text(verbatim: title)', 'guard expanded, document == nil', 'UIPasteboard.general.string = document.markdown', 'ShareLink(item: document.markdown)')
const habits = section('private struct HabitListView:', 'private struct HabitEditorSheet:')
includes(habits, 'if !editMode.isEditing && !editingEntry', 'HorizontalPagePan(area: navigationArea, cancelTaps: true)', 'preferences.mode.adjacent(step)', 'HorizontalPagePan(cancelTaps: true)', 'HabitDay.weekStep(release: pan.release)', 'moveWeek(-1)', 'moveWeek(1)', 'Button("回到本周") { picked = nil }')
includes(habits, 'HabitInlineEditor(model:', 'HabitEntryInput.decrement(value)', 'HabitNumberSelection.toggle(numericSelection, habitId: habit.id, day: date)', 'numberControl(habit, numericDay)', 'HabitNumberField(draft: draft', 'adjust(draft.habit, draft.date, draft.record, next)', 'HabitCountButtons(value: value ?? 0)', 'Button("减一")', 'HabitEntryInput.parse(input)', 'previous: checkin', 'Button("清除记录"', 'Button("取消") { close() }', '!editingEntry')
assert.doesNotMatch(habits, /HabitCheckinSheet|sheet\(item: \$selected/)
includes(habits, '.slidingContent(habitSlide, edges:', 'count: HabitListMode.allCases.count', 'if pan.tracking { habitSlide.track(pan.dx); return }', 'habitSlide.rebound()', 'habitSlide.capture(step)', 'loadedPeriod == periodKey && !loading', 'habitSlide.reset()')
assert.match(habits, /modeTabs\.disabled\(editingEntry\)[^]*?ScrollViewReader[^]*?\.slidingContent\(habitSlide/)
includes(habits, '.onTapGesture {', 'guard !habitSlide.isMoving else { return }', 'guard !editingEntry && !editMode.isEditing else { return }')
const numericRow = section('private func habitRow(_ habit:', 'private struct HabitHistoryView:')
assert.ok(!numericRow.includes('return eligible.last'))
includes(numericRow, 'guard let selected = numericSelection', 'selected.habitId == habit.id', 'habit.kind != "boolean" ? numericDate(habit)', 'date.id == numericDay?.id', 'TextField("完成值", text: $input)', 'Button(action: cancel)', 'Button("填入目标值")')
assert.doesNotMatch(numericRow, /Text\(date\.date, format:[^\n]*\.font\(\.caption2\)/)
const habitOverview = section('private func overview(_ planned:', 'private func habitRow(')
includes(habits, 'Text("本月").tag(HabitListMode.month)', '} header: {', 'overview(planned)', '.listStyle(.plain)', 'guard allowFuture || date.id <= today.id else { futureNotice = UUID(); return }', 'HabitFutureNotice(token: $futureNotice)', 'content.overlay(alignment: .bottom)')
includes(habitOverview, 'if weekly {', 'ForEach(periodDays)', 'moveMonth(-1)', 'moveMonth(1)', 'dailyNavigation', 'Text("今日完成")', 'Text("当日完成")', 'moveDay(-1)', 'moveDay(1)', 'in: ...(allowFuture ? Date.distantFuture : today.date)', '.datePickerStyle(.graphical)')
includes(habits, 'checkinAnchor: day.date, monthly: monthly', 'period == periodKey', 'loadedPeriod != periodKey', 'monthSquare(date', 'count: 8)')
includes(habits, 'AppMenuAction("打卡记录", glyph: "Nav-VersionHistoryIcon")', 'HabitDay.period(anchor', 'model.habitHistory(habit, days: days)', 'token == key', 'guard allowFuture || day.id <= today.id else { futureNotice = UUID(); return }', 'guard day.scheduled(current)', 'setHabitCheckin(habit, day: day', 'checkin?.targetAtCheckin', '.confirmationDialog(day.id', 'model.lockedFocusProjects')
includes(habits, 'preferences.reorder(ids, among:', 'preferences.visible(all', 'preferences.focusedProjects', 'HabitDisplayPreferences.Status.open', 'UserDefaults.standard.set(data, forKey: key)')
includes(planner, 'CalendarTimelinePosition.initial(days:', 'reader.scrollTo(target, anchor: .top)', 'pinnedHeader(width: width)', 'CalendarTimelinePosition.marker(clock.date)', '.task(id: days + [anchorDate])')
const calendarSummary = section('private struct CalendarEventSummary:', 'private struct CalendarDayCardList:')
const dayDetail = section('private struct CalendarDayCardList:', 'private struct PlanningDayGroup')
for (const page of [planner, dayDetail]) {
  includes(page, '.task(id: pages.revision)', 'pages.fail(refresh:', 'pages.receive(page.cards', 'Button("重试")')
}
includes(planner, 'Text(LocalizedStringKey(item.title))', 'displayedScope != displayScopeKey')
includes(planner, 'Button { showDay(day) }', 'Button { addOnDay(day) }', 'pendingDayView = day')
assert.doesNotMatch(planner, /\.onTapGesture \{ addOnDay\(day\) \}/)
includes(source, 'Attempt(position: position, retry: retry)', 'inboxCursor.map(ListPagePosition.init)',
  'ListContinuation(position: .init(cursor)) { await loadMoreSearchResults() }',
  'model.loadDataManagement(lifecycle: tab, after: last)', 'located.visible(excluding: locked)')
assert.doesNotMatch(source, /ProgressView\(\).*\.task \{ await loadMore\(\)/)
includes(habits, 'HabitHistoryActions(model: model, habitId: habit.id)', 'LocalizedStringKey(statisticsRange.title)')
includes(source, 'model.batchHistoryCount(board: "__yishankanban_inbox__", redo: false)',
  'model.batchHistoryCount(board: "__yishankanban_inbox__", redo: true)', 'mode: $model.planningMode')
includes(calendarSummary, 'time(range.calendarStart)', 'time(range.end)', 'Text("截止")', 'Text("开始")')
assert.ok(!calendarSummary.includes('Nav-reminders'))
console.log('iOS interaction wiring checks passed')

const syncApp = readFileSync('native/ios/YishanKanbanIOS/YishanKanbanIOSApp.swift', 'utf8')
includes(source, 'WorkspaceInfoLabel(details: workspaceDetails)', 'LongPressGesture(minimumDuration: 0.45).exclusively(before: TapGesture())')
assert.equal(syncApp.split('WorkspaceInfoLabel(details:').length - 1, 3)
includes(syncApp, 'String(localized: "创建来源")', 'String(localized: "创建时间")', 'String(localized: "空间编号")')
assert.match(source, /case \.synchronize:\s+synchronize\(\)/)
includes(syncApp, 'reportSyncFailure(syncUpgradeMessage, manual: true)', 'manualSyncFeedback = true',
  'model.showSyncNotice(String(localized: "正在同步"))', 'reportSyncFailure(message, manual: manualSyncFeedback)',
  'model.clearSyncNotice()')
assert.ok(!syncApp.includes('accessError = lastSyncError'))
assert.match(syncApp, /await session\.restoreLastWorkspaceIfNeeded\(\)[\s\S]*await session\.synchronizeAfterForeground\(\)/)
assert.match(syncApp, /func synchronizeAfterForeground\(\) async [\s\S]*?initialPull: Void = pollForegroundWorkspace\(\)/)
assert.ok(syncApp.includes('await session.pollForegroundWorkspace(periodic: true)'))
assert.ok(source.includes('case success = "Nav-synchronized"'))
assert.ok(source.includes('case .success: return Color(red: 0.086, green: 0.561, blue: 0.514)'))
assert.match(source, /else if action == \.synchronize \{\s+syncGlyph/)
assert.ok(source.includes('.foregroundStyle(syncIndicator.color)'))
assert.doesNotMatch(syncApp, /syncMessage\s*=\s*"(同步完成|同步成功|工作空间已下载并同步到本机)/)
const cardTimer = section('private struct TaskFocusControls:', 'private struct TaskFocusHistory:')
assert.doesNotMatch(cardTimer, /FocusSettingsRows|推进设置/)
includes(cardTimer, 'model.focusMinutesPerSession', '查看推进记录', '计时方式')
const quickTimer = section('private struct FocusSessionPanel:', 'private struct FocusSwitcher:')
for (const [panel, title] of [[cardTimer, '开始推进'], [quickTimer, '开始快速推进']]) {
  const start = panel.slice(panel.indexOf(title)).split('.disabled(')[0]
  includes(start, title, '.frame(maxWidth: .infinity)', '.buttonStyle(.borderedProminent)', '.controlSize(.large)')
}
includes(source, 'Section("推进设置") { FocusSettingsRows(model: model) }')
assert.doesNotMatch(source, /skipOccurrence|跳过本次/)
