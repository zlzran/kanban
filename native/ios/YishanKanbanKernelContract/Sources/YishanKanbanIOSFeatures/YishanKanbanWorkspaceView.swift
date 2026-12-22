#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import SwiftUI
#if os(iOS)
import WebKit
import UIKit

enum IOSQuickSidebarAction: String, CaseIterable, Identifiable {
  case visitHistory, projectFocus, reminders, synchronize, globalFocus

  var id: String { rawValue }
  var title: String {
    switch self {
    case .visitHistory: return "足迹"
    case .projectFocus: return "项目专注"
    case .reminders: return "提醒"
    case .synchronize: return "同步"
    case .globalFocus: return "全局番茄钟"
    }
  }
  var symbol: String {
    switch self {
    case .visitHistory: return "shoeprints.fill"
    case .projectFocus: return "scope"
    case .reminders: return "bell"
    case .synchronize: return "arrow.triangle.2.circlepath"
    case .globalFocus: return "timer"
    }
  }
}


private struct YishanKanbanRefreshFromCloudKey: EnvironmentKey {
  static let defaultValue: @MainActor @Sendable () async -> Void = {}
}

private extension EnvironmentValues {
  var yishankanbanRefreshFromCloud: @MainActor @Sendable () async -> Void {
    get { self[YishanKanbanRefreshFromCloudKey.self] }
    set { self[YishanKanbanRefreshFromCloudKey.self] = newValue }
  }
}

private struct DataManagementTarget: Identifiable {
  let lifecycle: String
  let type: String
  let entityId: String
  var id: String { "\(lifecycle):\(type):\(entityId)" }
}

private struct NoteHistoryTarget: Identifiable {
  let projectId: String
  let noteId: String
  var id: String { "\(projectId):\(noteId)" }
}

public struct YishanKanbanWorkspaceView: View {
  private enum AppSection: String, Hashable {
    case now, inbox, projects, planning, search
    case important, habits, tags, statistics, settings
  }
  private enum ProjectSurface: Equatable {
    case tasks, status, notes, custom(String)

    func title(customViews: [IOSProjectTagView]) -> String {
      switch self {
      case .tasks: return "任务视图"
      case .status: return "状态视图"
      case .notes: return "笔记视图"
      case .custom(let id): return customViews.first(where: { $0.id == id })?.title ?? "Tag 视图"
      }
    }

    var symbol: String {
      switch self {
      case .tasks: return "rectangle.3.group"
      case .status: return "square.grid.2x2"
      case .notes: return "note.text"
      case .custom: return "tag"
      }
    }

    var persistedValue: String {
      switch self {
      case .tasks: return "tasks"
      case .status: return "status"
      case .notes: return "notes"
      case .custom(let id): return "custom:\(id)"
      }
    }

    var workspaceViewId: String? {
      switch self {
      case .tasks: return nil
      case .status: return "__status_view__"
      case .notes: return "__notes_view__"
      case .custom(let id): return id
      }
    }
  }
  private enum SettingsSection: String, CaseIterable, Identifiable {
    case data, display, shortcuts, cards, system
    var id: String { rawValue }
    var title: String {
      switch self {
      case .data: return "数据"
      case .display: return "显示"
      case .shortcuts: return "快捷键"
      case .cards: return "卡片"
      case .system: return "系统"
      }
    }
    var symbol: String {
      switch self {
      case .data: return "externaldrive"
      case .display: return "display"
      case .shortcuts: return "keyboard"
      case .cards: return "rectangle.on.rectangle"
      case .system: return "gearshape"
      }
    }
  }
  enum IOSAppearanceMode: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var title: String {
      switch self { case .system: return "跟随系统"; case .light: return "浅色"; case .dark: return "深色" }
    }
    var colorScheme: ColorScheme? {
      switch self { case .system: return nil; case .light: return .light; case .dark: return .dark }
    }
  }
  enum IOSTextSize: String, CaseIterable, Identifiable {
    case small, standard, large, extraLarge
    var id: String { rawValue }
    var title: String {
      switch self { case .small: return "小"; case .standard: return "标准"; case .large: return "大"; case .extraLarge: return "超大" }
    }
    var dynamicTypeSize: DynamicTypeSize {
      switch self { case .small: return .small; case .standard: return .medium; case .large: return .large; case .extraLarge: return .xLarge }
    }
  }
  @ObservedObject private var model: YishanKanbanWorkspaceModel
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass
  @Environment(\.openURL) private var openURL
  private let syncing: Bool
  private let isPro: Bool
  private let purchasePrice: String?
  private let workspaceName: String?
  private let lastSyncAt: Date?
  private let lastSyncError: String?
  private let chooseWorkspace: () -> Void
  private let openSyncSettings: () -> Void
  private let synchronize: () -> Void
  private let refreshFromCloud: @MainActor @Sendable () async -> Void
  private let purchasePro: () -> Void
  private let restorePurchases: () -> Void
  @Binding private var notificationCardId: String?
  @State private var showingNewTask = false
  @State private var newTaskKanbanId: String?
  @State private var bulkAddKanbanId: String?
  @State private var selectedCard: BoardCard?
  @AppStorage("yishankanban.ios.selected-section") private var appSection: AppSection = .projects
  @State private var showingMoreMenu = false
  @State private var showingSectionMenu = false
  @State private var showingProjectPicker = false
  @AppStorage("yishankanban.ios.quick-sidebar-expanded") private var quickSidebarExpanded = false
  @State private var lastPrimarySection: AppSection = .projects
  @State private var planningMode: PlanningListMode = .today
  @State private var settingsSection: SettingsSection = .data
  @State private var compactProjectSurface: ProjectSurface = .tasks
  @State private var showingTagViewManager = false
  @State private var showingVisitHistory = false
  @State private var showingReminderCenter = false
  @State private var inboxCards: [BoardCard] = []
  @State private var inboxCursor: CardPageCursor?
  @State private var importantCards: [BoardCard] = []
  @State private var importantCursor: GlobalCardPageCursor?
  @State private var nowPage: NowCardPage?
  @State private var nowPreferences = IOSNowPreferences()
  @State private var loadingNow = false
  @State private var suggestions = TodaySuggestions()
  @State private var suggestionQueue = "smart"
  @State private var savingToday = false
  @State private var loadingCollectionPage = false
  @AppStorage("yishankanban.ios.important.project-ids") private var importantProjectIdsValue = ""
  @AppStorage("yishankanban.ios.important.statuses") private var importantStatusesValue = "waiting,staged,in_progress,done,abandoned"
  @AppStorage("yishankanban.ios.important.hide-repeats") private var importantHideRepeats = false
  @State private var searchQuery = ""
  @State private var searchResults: [SearchResult] = []
  @State private var searchCursor: SearchPageCursor?
  @State private var searchTotal: Int64 = 0
  @State private var loadingSearchPage = false
  @State private var workspaceEditor: WorkspaceEditorTarget?
  @State private var projectPendingDeletion: Project?
  @State private var kanbanPendingDeletion: KanbanShell?
  @State private var deletionImpact: DeletionImpact?
  @State private var projectBoardRefreshVersion = 0
  @State private var dataManagementTarget: DataManagementTarget?
  @State private var noteHistoryTarget: NoteHistoryTarget?
  @State private var syncStatus: IOSSyncStatus?
  @AppStorage("yishankanban.ios.display.appearance") private var appearanceValue = IOSAppearanceMode.system.rawValue
  @AppStorage("yishankanban.ios.display.text-size") private var textSizeValue = IOSTextSize.standard.rawValue
  @AppStorage("yishankanban.ios.display.compact-cards") private var compactCards = false

  public init(model: YishanKanbanWorkspaceModel, syncing: Bool = false, isPro: Bool = false,
              purchasePrice: String? = nil,
              workspaceName: String? = nil, lastSyncAt: Date? = nil, lastSyncError: String? = nil,
              chooseWorkspace: @escaping () -> Void = {},
              openSyncSettings: @escaping () -> Void = {},
              synchronize: @escaping () -> Void = {},
              refreshFromCloud: @escaping @MainActor @Sendable () async -> Void = {},
              purchasePro: @escaping () -> Void = {},
              restorePurchases: @escaping () -> Void = {},
              notificationCardId: Binding<String?> = .constant(nil)) {
    self.model = model
    self.syncing = syncing
    self.isPro = isPro
    self.purchasePrice = purchasePrice
    self.workspaceName = workspaceName
    self.lastSyncAt = lastSyncAt
    self.lastSyncError = lastSyncError
    self.chooseWorkspace = chooseWorkspace
    self.openSyncSettings = openSyncSettings
    self.synchronize = synchronize
    self.refreshFromCloud = refreshFromCloud
    self.purchasePro = purchasePro
    self.restorePurchases = restorePurchases
    self._notificationCardId = notificationCardId
  }

  public var body: some View {
    Group {
#if os(iOS)
      if horizontalSizeClass == .compact { compactNavigation } else { projectWorkspace }
#else
      projectWorkspace
#endif
    }
    .environment(\.yishankanbanRefreshFromCloud, { await refreshFromCloud() })
    .environment(\.defaultMinListRowHeight, compactCards ? 34 : 44)
    .dynamicTypeSize(textSize.dynamicTypeSize)
    .preferredColorScheme(appearanceMode.colorScheme)
    .safeAreaInset(edge: .top, spacing: 0) {
      if let state = model.focusState { FocusTimerBanner(model: model, state: state) }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if let notice = model.importantNotice {
        HStack(spacing: 10) {
          Text(notice).font(.subheadline).lineLimit(2)
          Spacer()
          if notice.hasPrefix("已撤销"), model.canRedo {
            Button("取消撤销") { Task { await model.redo() } }.font(.caption.weight(.semibold))
          } else if model.canUndo {
            Button("撤销") { Task { await model.undo() } }.font(.caption.weight(.semibold))
          }
          Button("关闭") { model.dismissImportantNotice() }.font(.caption.weight(.semibold))
        }
        .padding(.horizontal, 14).frame(minHeight: 44)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
        .task(id: notice) {
          try? await Task.sleep(nanoseconds: 3_000_000_000)
          if model.importantNotice == notice { model.dismissImportantNotice() }
        }
      }
    }
    .sheet(isPresented: $showingNewTask, onDismiss: {
      newTaskKanbanId = nil
      projectBoardRefreshVersion += 1
      Task { await refreshActiveCollection() }
    }) {
      NewTaskSheet(model: model, destinationKanbanId: newTaskKanbanId, presented: $showingNewTask)
    }
    .sheet(isPresented: Binding(get: { bulkAddKanbanId != nil }, set: { if !$0 { bulkAddKanbanId = nil } }),
      onDismiss: { projectBoardRefreshVersion += 1 }) {
      if let kanbanId = bulkAddKanbanId {
        BatchAddCardsSheet(model: model, kanbanId: kanbanId,
          presented: Binding(get: { bulkAddKanbanId != nil }, set: { if !$0 { bulkAddKanbanId = nil } }))
      }
    }
    .sheet(isPresented: $showingMoreMenu) { moreMenu }
    .sheet(isPresented: $showingSectionMenu) { sectionMenu }
    .sheet(isPresented: $showingVisitHistory) {
      VisitHistoryView(model: model, presented: $showingVisitHistory, open: openVisitHistoryEntry)
    }
    .sheet(isPresented: $showingReminderCenter) {
      ReminderCenterView(model: model, presented: $showingReminderCenter) { activity in
        showingReminderCenter = false
        notificationCardId = activity.cardId
      }
    }
    .sheet(isPresented: $showingTagViewManager) {
      if let projectId = model.selectedProjectId {
        ProjectTagViewManager(model: model, projectId: projectId, presented: $showingTagViewManager)
      }
    }
    .sheet(item: $workspaceEditor) { target in
      WorkspaceEntityEditor(model: model, target: target,
        presented: Binding(get: { workspaceEditor != nil }, set: { if !$0 { workspaceEditor = nil } }))
    }
    .sheet(item: $dataManagementTarget) { target in
      NavigationStack {
        DataManagementView(model: model, initialLifecycle: target.lifecycle,
          locateType: target.type, locateId: target.entityId)
      }
    }
    .sheet(item: $noteHistoryTarget) { target in
      NavigationStack {
        ProjectNotesView(model: model, projectId: target.projectId, initialNoteId: target.noteId)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("关闭") { noteHistoryTarget = nil }
            }
          }
      }
    }
    .sheet(isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: {
        projectBoardRefreshVersion += 1
        Task { await refreshActiveCollection() }
      }) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: model.kanbans,
          presented: Binding(get: { selectedCard != nil },
          set: { if !$0 { selectedCard = nil } }))
      }
    }
    .overlay { if model.loading { ProgressView() } }
    .alert("无法完成操作", isPresented: Binding(get: { model.errorMessage != nil }, set: { visible in
      if !visible { model.dismissError() }
    })) {
      Button("好") { model.dismissError() }
    } message: { Text(model.errorMessage ?? "") }
    .confirmationDialog(completionPromptTitle, isPresented: Binding(
      get: { selectedCard == nil && model.completionPrompt != nil },
      set: { visible in
        if !visible, model.completionPrompt != nil { model.resolveCompletionPrompt(confirmed: false) }
      }), titleVisibility: .visible) {
        if let prompt = model.completionPrompt {
          switch prompt.kind {
          case .unfinishedDescendants:
            Button("仍然完成") { model.resolveCompletionPrompt(confirmed: true) }
            Button("取消", role: .cancel) { model.resolveCompletionPrompt(confirmed: false) }
          case .completeParent:
            Button("完成父卡片") { model.resolveCompletionPrompt(confirmed: true) }
            Button("保留父卡片", role: .cancel) { model.resolveCompletionPrompt(confirmed: false) }
          }
        }
      } message: {
        Text(completionPromptMessage)
      }
    .confirmationDialog(waitingPromptTitle, isPresented: Binding(
      get: { selectedCard == nil && model.waitingPrompt != nil },
      set: { visible in
        if !visible, model.waitingPrompt != nil { model.resolveWaitingPrompt(.cancel) }
      }), titleVisibility: .visible) {
        Button("现在执行") { model.resolveWaitingPrompt(.startNow) }
        Button("强行完成") { model.resolveWaitingPrompt(.completeAnyway) }
        Button("取消", role: .cancel) { model.resolveWaitingPrompt(.cancel) }
      } message: {
        Text(waitingPromptMessage)
      }
    .confirmationDialog("确认删除项目", isPresented: Binding(
      get: { projectPendingDeletion != nil }, set: { if !$0 { clearPendingDeletion() } }),
      titleVisibility: .visible) {
        Button("删除", role: .destructive) {
          guard let project = projectPendingDeletion else { return }
          clearPendingDeletion()
          Task { _ = await model.setProjectLifecycle(project, archived: false) }
        }
        Button("取消", role: .cancel) { clearPendingDeletion() }
      } message: { Text(projectDeletionMessage) }
    .confirmationDialog("确认删除看板", isPresented: Binding(
      get: { kanbanPendingDeletion != nil }, set: { if !$0 { clearPendingDeletion() } }),
      titleVisibility: .visible) {
        Button("删除", role: .destructive) {
          guard let kanban = kanbanPendingDeletion else { return }
          clearPendingDeletion()
          Task { _ = await model.setKanbanLifecycle(kanban, deleted: true) }
        }
        Button("取消", role: .cancel) { clearPendingDeletion() }
      } message: { Text(kanbanDeletionMessage) }
    .onChange(of: appSection) { section in
      recordSectionVisit(section)
      if section == .settings { Task { syncStatus = await model.loadSyncStatus() } }
    }
    .onChange(of: syncing) { active in
      if !active, appSection == .settings { Task { syncStatus = await model.loadSyncStatus() } }
    }
    .onChange(of: model.remoteChangeVersion) { _ in
      Task { await refreshActiveCollection() }
    }
    .onChange(of: selectedCard?.id) { id in
      if id != nil, let card = selectedCard { model.recordCardVisit(card) }
    }
    .task(id: notificationCardId) {
      guard let cardId = notificationCardId else { return }
      appSection = .projects
      if let card = await model.locateCard(cardId) {
        openCard(card, projectId: model.selectedProjectId)
      }
      notificationCardId = nil
    }
  }

  private var completionPromptTitle: String {
    switch model.completionPrompt?.kind {
    case .unfinishedDescendants: return "仍有未完成的子卡片"
    case .completeParent: return "子卡片已全部完成"
    case nil: return "确认完成卡片"
    }
  }

  private var completionPromptMessage: String {
    guard let prompt = model.completionPrompt else { return "" }
    switch prompt.kind {
    case .unfinishedDescendants:
      let title = prompt.cardTitle.isEmpty ? "未命名" : prompt.cardTitle
      return "“\(title)”还有 \(prompt.unfinishedCount) 张未完成的后代卡片。完成父卡片后，这些后代会被隐藏并停止操作。"
    case .completeParent:
      let parent = (prompt.relatedTitle?.isEmpty == false ? prompt.relatedTitle : nil) ?? "未命名"
      return "“\(prompt.cardTitle.isEmpty ? "未命名" : prompt.cardTitle)”完成后，“\(parent)”已经没有未完成的后代。是否同时完成父卡片？"
    }
  }

  private var waitingPromptTitle: String {
    let title = model.waitingPrompt?.cardTitle.isEmpty == false
      ? model.waitingPrompt?.cardTitle ?? "" : "未命名"
    return "“\(title)”正在等待"
  }

  private var waitingPromptMessage: String {
    guard let prompt = model.waitingPrompt else { return "" }
    return "等待原因：\n" + prompt.reasons.map { "• \($0)" }.joined(separator: "\n")
  }

  private var projectDeletionMessage: String {
    guard let project = projectPendingDeletion else { return "" }
    let title = project.title.isEmpty ? "未命名" : project.title
    guard let impact = deletionImpact else {
      return "“\(title)”及其内容会移到已删除，可在数据管理中恢复。"
    }
    return "“\(title)”包含 \(impact.boardCount) 个看板和 \(impact.uniqueCardCount) 张卡片。删除后可在数据管理中恢复。"
  }

  private var kanbanDeletionMessage: String {
    guard let kanban = kanbanPendingDeletion else { return "" }
    let title = kanban.displayTitle
    guard let impact = deletionImpact else {
      return "“\(title)”及其中的卡片会移到已删除，可在数据管理中恢复。"
    }
    return "“\(title)”包含 \(impact.uniqueCardCount) 张卡片。删除后可在数据管理中恢复。"
  }

  @MainActor private func prepareProjectDeletion(_ project: Project) async {
    guard let impact = await model.loadDeletionImpact(type: "project", id: project.id) else { return }
    deletionImpact = impact
    projectPendingDeletion = project
  }

  @MainActor private func prepareKanbanDeletion(_ kanban: KanbanShell) async {
    guard let impact = await model.loadDeletionImpact(type: "board", id: kanban.id) else { return }
    deletionImpact = impact
    kanbanPendingDeletion = kanban
  }

  private func clearPendingDeletion() {
    projectPendingDeletion = nil
    kanbanPendingDeletion = nil
    deletionImpact = nil
  }

  private var projectWorkspace: some View {
    NavigationSplitView {
      List(model.projects, id: \.id, selection: $model.selectedProjectId) { project in
        HStack {
          Label(project.title, systemImage: "folder")
          Spacer()
          Menu {
            Button("开始项目专注", systemImage: "timer") {
              Task { await model.startFocus(targetId: project.id, targetType: "project") }
            }
            Button("重命名项目") { workspaceEditor = .renameProject(project) }
            Button("归档项目") { Task { _ = await model.setProjectLifecycle(project, archived: true) } }
            Button("删除项目", role: .destructive) {
              Task { await prepareProjectDeletion(project) }
            }
          } label: { Image(systemName: "ellipsis").frame(width: 28, height: 28) }
        }.tag(project.id)
      }
      .navigationTitle("项目")
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          Button { workspaceEditor = .createProject } label: { Image(systemName: "plus") }
        }
      }
    } content: {
      List(selection: $model.selectedKanbanId) {
        if let projectId = model.selectedProjectId {
          Section("视图") {
            NavigationLink {
              ProjectStatusView(model: model, projectId: projectId)
            } label: {
              Label("状态视图", systemImage: "square.grid.2x2")
            }
            if model.selectedProjectHasNotes {
              NavigationLink {
                ProjectNotesView(model: model, projectId: projectId)
              } label: {
                Label("笔记视图", systemImage: "note.text")
              }
            }
          }
        }
        Section("看板") {
          ForEach(visibleProjectKanbans, id: \.id) { kanban in
            HStack {
              Circle().fill(Color.yishankanban(hex: kanban.color)).frame(width: 8, height: 8)
              Text(kanban.displayTitle)
              Spacer()
              Text("\(kanban.cardCount)").foregroundStyle(.secondary)
              if !kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
                Menu {
                  Button("重命名看板") { workspaceEditor = .renameKanban(kanban) }
                  Button("归档看板") { Task { _ = await model.setKanbanLifecycle(kanban, deleted: false) } }
                  Button("删除看板", role: .destructive) {
                    Task { await prepareKanbanDeletion(kanban) }
                  }
                } label: { Image(systemName: "ellipsis").frame(width: 28, height: 28) }
              }
            }
            .tag(kanban.id)
          }
        }
      }
      .navigationTitle("看板")
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          Button { workspaceEditor = .createKanban } label: { Image(systemName: "plus") }
            .disabled(model.selectedProjectId == nil)
        }
      }
    } detail: {
      List {
        ForEach(model.cards, id: \.id) { card in
          HierarchicalCardItem(model: model, card: card, depth: 0,
            selectedCard: $selectedCard, changed: { await model.refreshSelectedKanban() })
        }
        if model.canLoadMoreCards {
          ProgressView().frame(maxWidth: .infinity).task { await model.loadMoreCards() }
        }
      }
      .navigationTitle(model.kanbans.first(where: { $0.id == model.selectedKanbanId })?.displayTitle ?? "卡片")
#if os(iOS)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button(action: chooseWorkspace) { Label("切换工作空间", systemImage: "folder") }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          historyButtons
          addTaskButton
          Menu {
            Button(action: synchronize) { Label("立即同步", systemImage: "arrow.triangle.2.circlepath") }
            Button(action: openSyncSettings) { Label("同步设置", systemImage: "externaldrive.badge.icloud") }
          } label: { Image(systemName: "ellipsis.circle") }
          .disabled(syncing)
        }
      }
#else
      .toolbar { cardToolbar }
#endif
    }
    .onChange(of: model.selectedProjectId) { id in
      guard let id else { return }
      Task { await model.selectProject(id) }
    }
    .onChange(of: model.selectedKanbanId) { id in
      guard let id else { return }
      Task { await model.selectKanban(id) }
    }
    .onChange(of: projectInboxVisible) { _ in ensureVisibleKanbanSelection() }
    .onChange(of: model.kanbans.map(\.id)) { _ in ensureVisibleKanbanSelection() }
  }

  private var projectInboxVisible: Bool {
    guard let projectId = model.selectedProjectId else { return true }
    return model.projectTagViewSettings[projectId]?.projectInboxVisible != false
  }

  private var visibleProjectKanbans: [KanbanShell] {
    projectInboxVisible ? model.kanbans
      : model.kanbans.filter { !$0.id.hasPrefix("__yishankanban_project_inbox__:") }
  }

  private func ensureVisibleKanbanSelection() {
    if let selected = model.selectedKanbanId,
       visibleProjectKanbans.contains(where: { $0.id == selected }) { return }
    if let first = visibleProjectKanbans.first {
      Task { await model.selectKanban(first.id) }
    } else {
      model.clearKanbanSelection()
    }
  }

#if os(iOS)
  private var compactNavigation: some View {
    ZStack(alignment: .bottomLeading) {
      VStack(spacing: 0) {
        compactSectionContent.frame(maxWidth: .infinity, maxHeight: .infinity)
        Divider()
        HStack(spacing: 0) {
          bottomButton("今天", symbol: "flag", section: .now)
          bottomButton("收件箱", symbol: "tray", section: .inbox)
          bottomButton("项目", symbol: "rectangle.3.group", section: .projects)
          bottomButton("计划", symbol: "calendar", section: .planning)
          Button {
            if isOverflowSection { showingSectionMenu = true }
            else { showingMoreMenu = true }
          } label: {
            bottomLabel(overflowSectionTitle, symbol: overflowSectionSymbol, selected: isOverflowSection)
          }.buttonStyle(.plain).frame(maxWidth: .infinity)
            .keyboardShortcut("m", modifiers: [.command, .shift])
        }
        .padding(.top, 7)
        .padding(.bottom, 3)
        .background(.bar)
      }
      if showingProjectPicker {
        ProjectPickerOverlay(model: model, presented: $showingProjectPicker) {
          workspaceEditor = .createProject
        }
        .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottomLeading)))
        .zIndex(20)
      }
    }
    .animation(.easeOut(duration: 0.18), value: showingProjectPicker)
    .overlay(alignment: .bottomTrailing) { quickSidebar }
    .animation(.snappy(duration: 0.24), value: quickSidebarExpanded)
  }

  private var quickSidebar: some View {
    HStack(alignment: .bottom, spacing: 6) {
      if quickSidebarExpanded {
        VStack(spacing: 4) {
          ForEach(IOSQuickSidebarAction.allCases) { action in
            quickSidebarButton(action)
          }
        }
        .padding(.vertical, 7)
        .frame(width: 48)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 15, style: .continuous)
            .stroke(Color.secondary.opacity(0.18), lineWidth: 0.5)
        }
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .transition(.move(edge: .trailing).combined(with: .opacity))
      }

      Button {
        quickSidebarExpanded.toggle()
      } label: {
        Image(systemName: "chevron.left")
          .font(.system(size: 13, weight: .bold))
          .rotationEffect(.degrees(quickSidebarExpanded ? 180 : 0))
          .frame(width: 34, height: 42)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .foregroundStyle(.primary)
      .background(.ultraThinMaterial, in: Capsule())
      .overlay { Capsule().stroke(Color.secondary.opacity(0.18), lineWidth: 0.5) }
      .shadow(color: .black.opacity(0.1), radius: 8, y: 3)
      .accessibilityLabel(quickSidebarExpanded ? "隐藏快捷侧边栏" : "显示快捷侧边栏")
    }
    .padding(.trailing, 7)
    .padding(.bottom, 64)
    .zIndex(30)
  }

  private func quickSidebarButton(_ action: IOSQuickSidebarAction) -> some View {
    Button {
      performQuickSidebarAction(action)
    } label: {
      ZStack(alignment: .topTrailing) {
        Image(systemName: quickSidebarSymbol(for: action))
          .font(.system(size: 17, weight: .medium))
          .frame(width: 38, height: 38)
          .contentShape(Rectangle())
        if action == .reminders, model.unreadReminderCount > 0 {
          Text(model.unreadReminderCount > 99 ? "99+" : String(model.unreadReminderCount))
            .font(.system(size: 8, weight: .bold)).foregroundStyle(.white)
            .padding(.horizontal, 3).frame(minWidth: 14, minHeight: 14)
            .background(Color.red, in: Capsule()).offset(x: 3, y: 1)
        }
      }
    }
    .buttonStyle(.plain)
    .foregroundStyle(quickSidebarActionActive(action) ? Color.accentColor : Color.primary)
    .background(quickSidebarActionActive(action) ? Color.accentColor.opacity(0.13) : Color.clear,
      in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .disabled(action == .projectFocus && model.selectedProjectId == nil)
    .accessibilityLabel(action.title)
  }

  private func quickSidebarSymbol(for action: IOSQuickSidebarAction) -> String {
    if action == .synchronize, syncing { return "arrow.triangle.2.circlepath.circle.fill" }
    if action == .globalFocus, let focus = model.focusState, focus.targetType == "global" {
      return focus.running ? "pause.circle.fill" : "play.circle.fill"
    }
    return action.symbol
  }

  private func quickSidebarActionActive(_ action: IOSQuickSidebarAction) -> Bool {
    guard let focus = model.focusState else { return action == .synchronize && syncing }
    switch action {
    case .projectFocus:
      return focus.targetType == "project" && focus.cardId == model.selectedProjectId
    case .globalFocus:
      return focus.targetType == "global"
    case .synchronize:
      return syncing
    default:
      return false
    }
  }

  private func performQuickSidebarAction(_ action: IOSQuickSidebarAction) {
    switch action {
    case .visitHistory:
      showingVisitHistory = true
    case .projectFocus:
      guard let projectId = model.selectedProjectId else { return }
      Task {
        if let focus = model.focusState, focus.targetType == "project", focus.cardId == projectId {
          await model.toggleFocusPause()
        } else {
          await model.startFocus(targetId: projectId, targetType: "project")
        }
      }
    case .reminders:
      showingReminderCenter = true
    case .synchronize:
      guard !syncing else { return }
      synchronize()
    case .globalFocus:
      Task {
        if let focus = model.focusState, focus.targetType == "global" {
          await model.toggleFocusPause()
        } else {
          await model.startFocus(targetId: "", targetType: "global")
        }
      }
    }
  }

  @ViewBuilder private var compactSectionContent: some View {
    switch appSection {
    case .now: nowPageView
    case .inbox:
      cardCollectionPage(title: "收件箱", cards: inboxCards, emptyMessage: "收件箱中没有卡片")
        .task { await reloadCardCollection(.inbox) }
    case .projects: compactProjectWorkspace
    case .planning: planningLanding
    case .search:
      searchPage
    case .important:
      cardCollectionPage(title: "重要", cards: importantCards, emptyMessage: "没有重要卡片")
        .task { await reloadCardCollection(.important) }
    case .habits:
      HabitListView(model: model)
    case .tags:
      TagListView(model: model)
    case .statistics:
      WorkspaceStatisticsView(model: model)
    case .settings:
      settingsPage
    }
  }

  private func cardCollectionPage(title: String, cards: [BoardCard], emptyMessage: String) -> some View {
    NavigationStack {
      List {
        if cards.isEmpty {
          Text(emptyMessage).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
        } else {
          ForEach(cards, id: \.id) { card in
            YishanKanbanTaskRow(model: model, card: card,
              toggleCompletion: {
                Task {
                  await model.toggleCardCompletion(card.id, sourceCard: card)
                  await refreshActiveCollection()
                }
              }, toggleFlagged: {
                Task {
                  _ = await model.toggleCardFlagged(card.id, sourceCard: card)
                  await refreshActiveCollection()
                }
              })
              .contentShape(Rectangle()).onTapGesture { selectedCard = card }
              .cardManagementMenu(card: card, edit: { selectedCard = card },
                toggleCompletion: { Task {
                  await model.toggleCardCompletion(card.id, sourceCard: card)
                  await refreshActiveCollection()
                } }, toggleFlagged: { Task {
                  _ = await model.toggleCardFlagged(card.id, sourceCard: card)
                  await refreshActiveCollection()
                } })
          }
        }
        if (title == "收件箱" ? inboxCursor != nil : importantCursor != nil) {
          ProgressView().frame(maxWidth: .infinity)
            .task { await loadMoreCardCollection(title == "收件箱" ? .inbox : .important) }
        }
      }
      .navigationTitle(title)
      .toolbar {
        if title == "收件箱" {
          ToolbarItem(placement: .primaryAction) {
            Button {
              newTaskKanbanId = "__yishankanban_inbox__"
              showingNewTask = true
            } label: { Image(systemName: "plus") }
          }
        } else {
          ToolbarItem(placement: .primaryAction) { importantFilterMenu }
        }
      }
      .refreshable {
        await refreshFromCloud()
        await reloadCardCollection(title == "收件箱" ? .inbox : .important)
      }
    }
  }

  private var nowPageView: some View {
    NavigationStack {
      List {
        Section {
          let cards = nowTodayCards
          if cards.isEmpty {
            Text("从建议中选择今天真正要推进的事情。").foregroundStyle(.secondary)
          } else {
            ForEach(Array(cards.enumerated()), id: \.element.id) { index, card in
              nowCardRow(card, todayIndex: index)
            }
            .onMove { offsets, destination in
              var ids = cards.map(\.id)
              ids.move(fromOffsets: offsets, toOffset: destination)
              var iterator = ids.makeIterator()
              let visible = Set(ids)
              nowPreferences.cardIds = nowPreferences.cardIds.map { visible.contains($0) ? (iterator.next() ?? $0) : $0 }
              Task { await persistToday() }
            }
          }
        } header: {
          HStack { Text("今天要做"); Spacer(); Text("\(nowTodayCards.count)").foregroundStyle(.secondary) }
        }

        Section {
          HStack {
            Picker("推荐类型", selection: $suggestionQueue) {
              Text("智能推荐").tag("smart")
              ForEach(nowSuggestionGroups, id: \.queue) { group in
                Text("\(group.title) · \(group.cards.count)").tag(group.queue)
              }
            }.labelsHidden()
            Spacer()
            if suggestionQueue == "smart" {
              Button("换一批") { Task { await reloadNowPage(rotate: true) } }.buttonStyle(.bordered)
            }
          }
          if visibleSuggestions.isEmpty {
            Text("暂无符合条件的任务").foregroundStyle(.secondary)
          }
          ForEach(visibleSuggestions, id: \.id) { card in nowCardRow(card, todayIndex: nil) }
        } header: {
          HStack {
            Text("为你推荐")
            Spacer()
            if !nowPreferences.skippedUntil.isEmpty || !suggestions.remaining.isEmpty {
              Button("重置跳过") {
                nowPreferences.skippedUntil = [:]
                suggestions.remaining = [:]
                model.saveSuggestions(suggestions)
                Task { await persistToday() }
              }
            }
          }
        }

        if !nowRecentNotes.isEmpty {
          Section("最近编辑的笔记") {
            ForEach(nowRecentNotes, id: \.id) { card in
              Button { openCard(card, projectId: nowPage?.boards.first(where: { $0.id == card.boardId })?.projectId) } label: {
                Label(card.title.isEmpty ? "未命名笔记" : card.title, systemImage: "note.text")
                  .foregroundStyle(.primary)
              }
            }
          }
        }
      }
      .disabled(savingToday || loadingNow)
      .navigationTitle("今天")
      .toolbar {
        #if os(iOS)
        if nowTodayCards.count > 1 { EditButton() }
        #endif
      }
      .overlay { if loadingNow { ProgressView() } }
      .refreshable { await refreshFromCloud(); await reloadNowPage() }
      .task { await reloadNowPage() }
    }
  }

  private var nowTodayCards: [BoardCard] {
    guard nowPreferences.date == Self.todayKey else { return [] }
    let cards = Dictionary(uniqueKeysWithValues: (nowPage?.cards ?? []).map { ($0.id, $0) })
    return nowPreferences.cardIds.compactMap { cards[$0] }
  }

  private var nowRecentNotes: [BoardCard] {
    let cards = Dictionary(uniqueKeysWithValues: (nowPage?.cards ?? []).map { ($0.id, $0) })
    return (nowPage?.recentNoteIds ?? []).compactMap { cards[$0] }
  }

  private var visibleSuggestions: [BoardCard] {
    if suggestionQueue != "smart" { return nowSuggestionGroups.first { $0.queue == suggestionQueue }?.cards ?? [] }
    let cards = Dictionary(uniqueKeysWithValues: (nowPage?.cards ?? []).map { ($0.id, $0) })
    return suggestions.ids.compactMap { cards[$0] }
  }

  private var nowSuggestionGroups: [(queue: String, title: String, cards: [BoardCard])] {
    let cards = Dictionary(uniqueKeysWithValues: (nowPage?.cards ?? []).map { ($0.id, $0) })
    let today = Set(nowPreferences.date == Self.todayKey ? nowPreferences.cardIds : [])
    let skipped = nowPreferences.skippedUntil.filter { Self.isFutureTimestamp($0.value) }.keys
    let hidden = today.union(skipped)
    let candidates = nowPage?.candidates ?? []
    let definitions = [("focused_unfinished", "继续推进"), ("quadrant_1", "重要且紧急"),
      ("quadrant_2", "重要但不紧急"), ("quadrant_3", "临近截止"),
      ("backlog", "待处理较久"), ("quadrant_4", "长期未处理")]
    return definitions.map { queue, title in
      (queue, title, candidates.filter { $0.queue == queue && !hidden.contains($0.cardId) }.compactMap { cards[$0.cardId] })
    }
  }

  @ViewBuilder private func nowCardRow(_ card: BoardCard, todayIndex: Int?) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
        Task { await model.toggleCardCompletion(card.id, sourceCard: card); await reloadNowPage() }
      }, toggleFlagged: {
        Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await reloadNowPage() }
      })
      HStack(spacing: 8) {
        if todayIndex == nil {
          Button("加入今天") { Task { await addNowCard(card.id) } }.buttonStyle(.borderedProminent)
          Menu("跳过") {
            if suggestionQueue == "smart" {
              Button("本次跳过") { Task { await reloadNowPage(skip: card.id) } }
            }
            Button("今天跳过") { Task { await skipNowCard(card.id, days: 1) } }
            Button("跳过 7 天") { Task { await skipNowCard(card.id, days: 7) } }
            Button("不再推荐") { Task { await skipNowCard(card.id, days: nil) } }
          }.buttonStyle(.bordered)
        } else {
          Button("移出今天") { Task { await removeNowCard(card.id) } }.buttonStyle(.bordered)
        }
        Spacer()
        Button("专注") { Task { await model.startFocus(targetId: card.id, targetType: "card") } }
          .buttonStyle(.bordered)
      }.font(.caption)
    }
    .contentShape(Rectangle()).onTapGesture { selectedCard = card }
  }

  @MainActor private func reloadNowPage(rotate: Bool = false, skip: String? = nil) async {
    guard !loadingNow else { return }
    loadingNow = true
    defer { loadingNow = false }
    let workspace = model.todaySuggestionsKey()
    let day = Self.todayKey
    var preferences = await model.loadNowPreferences()
    if preferences.date != day {
      preferences.date = day
      preferences.cardIds = []
    }
    preferences.skippedUntil = preferences.skippedUntil.filter { Self.isFutureTimestamp($0.value) }
    guard model.todaySuggestionsKey() == workspace else { return }
    var batch = model.todaySuggestions()
    let hidden = Array(preferences.skippedUntil.keys)
    let focus = model.focusState?.targetType == "card" ? model.focusState?.cardId : nil
    guard let page = await model.loadNowPage(focusCardId: focus, todayCardIds: preferences.cardIds,
      skipped: hidden), model.todaySuggestionsKey() == workspace else { return }
    var candidates = page.candidates
    var cards = page.cards
    var boards = page.boards
    let firstPage = Set(candidates.map(\.cardId))
    if rotate || skip != nil || !batch.remaining.isEmpty || batch.ids.contains(where: { !firstPage.contains($0) }) {
      let excluded = hidden + (rotate ? batch.ids : Array(firstPage.subtracting(batch.ids))) + Array(batch.remaining.filter { $0.value > 1 }.keys) + [skip].compactMap { $0 }
      if let more = await model.loadNowPage(focusCardId: focus, todayCardIds: preferences.cardIds, skipped: excluded) {
        let known = Set(cards.map(\.id))
        cards += more.cards.filter { !known.contains($0.id) }
        let knownBoards = Set(boards.map(\.id))
        boards += more.boards.filter { !knownBoards.contains($0.id) }
        let ranked = Set(candidates.map(\.cardId))
        candidates += more.candidates.filter { !ranked.contains($0.cardId) }
      }
    }
    guard model.todaySuggestionsKey() == workspace, !Task.isCancelled else { return }
    batch.update(day: day, ranked: candidates.map(\.cardId),
      important: candidates.filter { $0.queue == "quadrant_1" }.map(\.cardId), rotate: rotate, skip: skip)
    model.saveSuggestions(batch)
    suggestions = batch
    nowPreferences = preferences
    nowPage = NowCardPage(cards: cards, boards: boards, candidates: candidates,
      recentNoteIds: page.recentNoteIds, total: page.total, nextCursor: page.nextCursor)
  }

  @MainActor private func persistToday() async {
    guard !savingToday else { return }
    savingToday = true
    defer { savingToday = false }
    _ = await model.saveNowPreferences(nowPreferences)
    await reloadNowPage()
  }

  @MainActor private func addNowCard(_ id: String) async {
    if nowPreferences.date != Self.todayKey { nowPreferences.cardIds = [] }
    nowPreferences.date = Self.todayKey
    nowPreferences.cardIds.removeAll { $0 == id }
    guard nowPreferences.cardIds.count < 100 else { model.notifyTodayLimit(); return }
    nowPreferences.cardIds.append(id)
    await persistToday()
  }

  @MainActor private func removeNowCard(_ id: String) async {
    nowPreferences.cardIds.removeAll { $0 == id }
    await persistToday()
  }

  @MainActor private func skipNowCard(_ id: String, days: Int?) async {
    let start = days == 1 ? Calendar.current.startOfDay(for: Date()) : Date()
    if let days, let until = Calendar.current.date(byAdding: .day, value: days, to: start) {
      nowPreferences.skippedUntil[id] = ISO8601DateFormatter().string(from: until)
    } else {
      nowPreferences.skippedUntil[id] = "9999-12-31T00:00:00.000Z"
    }
    await persistToday()
  }

  private static var todayKey: String {
    let formatter = DateFormatter(); formatter.calendar = Calendar(identifier: .gregorian)
    formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = .current
    formatter.dateFormat = "yyyy-MM-dd"; return formatter.string(from: Date())
  }

  private static func isFutureTimestamp(_ value: String) -> Bool {
    guard let date = WorkspaceTime.parse(value) else { return false }
    return date > Date()
  }

  private var searchPage: some View {
    NavigationStack {
      List {
        ForEach(searchResults, id: \.id) { result in
          Button {
            Task { await openSearchResult(result) }
          } label: {
            HStack(spacing: 12) {
              Image(systemName: result.type == "project" ? "folder" : result.type == "board"
                ? "rectangle.3.group" : "square")
              VStack(alignment: .leading, spacing: 3) {
                Text(result.title).foregroundStyle(.primary)
                if result.lifecycle != "active" {
                  Text(result.lifecycle == "archived" ? "已归档" : "已删除")
                    .font(.caption2).foregroundStyle(result.lifecycle == "archived" ? .orange : .red)
                }
                if !result.content.isEmpty {
                  Text(result.content).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
              }
            }
          }.disabled(!result.navigable)
        }
        if searchCursor != nil {
          ProgressView().frame(maxWidth: .infinity).task { await loadMoreSearchResults() }
        } else if !searchResults.isEmpty {
          Text("共 \(searchTotal) 项").font(.caption).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
        }
      }
      .navigationTitle("搜索")
      .searchable(text: $searchQuery, prompt: "搜索项目、看板和卡片")
      .overlay {
        if searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          Text("输入关键词开始搜索").foregroundStyle(.secondary)
        } else if searchResults.isEmpty {
          Text("没有找到结果").foregroundStyle(.secondary)
        }
      }
      .task(id: searchQuery) {
        try? await Task.sleep(nanoseconds: 250_000_000)
        guard !Task.isCancelled else { return }
        await reloadSearchResults()
      }
    }
  }

  private var importantProjectIds: [String] {
    let valid = Set(model.projects.map(\.id))
    return importantProjectIdsValue.split(separator: ",").map(String.init).filter { valid.contains($0) }
  }

  private var importantStatuses: [String] {
    let selected = Set(importantStatusesValue.split(separator: ",").map(String.init))
    return Self.collectionStatusOptions.map(\.id).filter { selected.contains($0) }
  }

  private static let collectionStatusOptions: [(id: String, title: String)] = [
    ("waiting", "等待中"), ("staged", "将来某时"), ("in_progress", "进行中"),
    ("done", "已完成"), ("abandoned", "已暂停")
  ]

  private var importantFilterMenu: some View {
    Menu {
      Section("项目") {
        Button("全部项目") {
          importantProjectIdsValue = ""
          Task { await reloadCardCollection(.important) }
        }
        ForEach(model.projects, id: \.id) { project in
          Button("\(importantProjectIds.contains(project.id) ? "✓ " : "")\(project.title)") {
            var ids = Set(importantProjectIds)
            if !ids.insert(project.id).inserted { ids.remove(project.id) }
            importantProjectIdsValue = ids.sorted().joined(separator: ",")
            Task { await reloadCardCollection(.important) }
          }
        }
      }
      Section("状态") {
        ForEach(Self.collectionStatusOptions, id: \.id) { option in
          Button("\(importantStatuses.contains(option.id) ? "✓ " : "")\(option.title)") {
            var values = Set(importantStatuses)
            if !values.insert(option.id).inserted, values.count > 1 { values.remove(option.id) }
            importantStatusesValue = Self.collectionStatusOptions.map(\.id)
              .filter { values.contains($0) }.joined(separator: ",")
            Task { await reloadCardCollection(.important) }
          }
        }
      }
      Toggle("隐藏重复", isOn: Binding(get: { importantHideRepeats }, set: { value in
        importantHideRepeats = value
        Task { await reloadCardCollection(.important) }
      }))
    } label: {
      Image(systemName: importantProjectIds.isEmpty && importantStatuses.count == Self.collectionStatusOptions.count
        && !importantHideRepeats ? "line.3.horizontal.decrease.circle"
        : "line.3.horizontal.decrease.circle.fill")
    }
  }

  @MainActor private func refreshActiveCollection() async {
    switch appSection {
    case .now:
      await reloadNowPage()
    case .inbox:
      await reloadCardCollection(.inbox)
    case .important:
      await reloadCardCollection(.important)
    case .search:
      await reloadSearchResults()
    default:
      break
    }
  }

  @MainActor private func reloadSearchResults() async {
    let value = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else {
      searchResults = []; searchCursor = nil; searchTotal = 0
      return
    }
    loadingSearchPage = true
    searchCursor = nil
    defer { loadingSearchPage = false }
    let page = await model.searchPage(value)
    guard value == searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
    searchResults = page?.results ?? []
    searchCursor = page?.nextCursor
    searchTotal = page?.total ?? 0
  }

  @MainActor private func loadMoreSearchResults() async {
    guard !loadingSearchPage, let cursor = searchCursor else { return }
    let value = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return }
    loadingSearchPage = true
    defer { loadingSearchPage = false }
    guard let next = await model.searchPage(value, cursor: cursor),
          value == searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
    let existing = Set(searchResults.map(\.id))
    searchResults.append(contentsOf: next.results.filter { !existing.contains($0.id) })
    searchCursor = next.nextCursor
    searchTotal = next.total
  }

  @MainActor private func reloadCardCollection(_ section: AppSection) async {
    guard !loadingCollectionPage else { return }
    loadingCollectionPage = true
    defer { loadingCollectionPage = false }
    switch section {
    case .inbox:
      let page = await model.loadSystemInboxPage()
      inboxCards = page?.cards ?? []
      inboxCursor = page?.nextCursor
    case .important:
      let page = await model.loadImportantPage(projectIds: importantProjectIds,
        statuses: importantStatuses, mergeRepeats: importantHideRepeats)
      importantCards = page?.cards ?? []
      importantCursor = page?.nextCursor
    default:
      break
    }
  }

  @MainActor private func loadMoreCardCollection(_ section: AppSection) async {
    guard !loadingCollectionPage else { return }
    loadingCollectionPage = true
    defer { loadingCollectionPage = false }
    switch section {
    case .inbox:
      guard let cursor = inboxCursor, let page = await model.loadSystemInboxPage(cursor: cursor) else { return }
      let known = Set(inboxCards.map(\.id))
      inboxCards.append(contentsOf: page.cards.filter { !known.contains($0.id) })
      inboxCursor = page.nextCursor
    case .important:
      guard let cursor = importantCursor,
            let page = await model.loadImportantPage(cursor: cursor, projectIds: importantProjectIds,
              statuses: importantStatuses, mergeRepeats: importantHideRepeats) else { return }
      let known = Set(importantCards.map(\.id))
      importantCards.append(contentsOf: page.cards.filter { !known.contains($0.id) })
      importantCursor = page.nextCursor
    default:
      break
    }
  }

  @MainActor private func openSearchResult(_ result: SearchResult) async {
    guard result.navigable else { return }
    if result.lifecycle == "archived" || result.lifecycle == "deleted" {
      dataManagementTarget = DataManagementTarget(lifecycle: result.lifecycle,
        type: result.type, entityId: result.id)
      return
    }
    switch result.type {
    case "project":
      await model.selectProject(result.id)
      appSection = .projects
    case "board":
      if let projectId = result.projectId { await model.selectProject(projectId) }
      await model.selectKanban(result.id)
      appSection = .projects
    case "card":
      if let projectId = result.projectId {
        await model.selectProject(projectId)
        if let kanbanId = result.boardId { await model.selectKanban(kanbanId) }
        appSection = .projects
      } else if result.boardId == "__yishankanban_inbox__" {
        appSection = .inbox
      }
      if let card = await model.loadCardEntity(result.id) {
        openCard(card, projectId: result.projectId ?? model.selectedProjectId)
      }
    default:
      break
    }
  }

  private func bottomButton(_ title: String, symbol: String, section: AppSection) -> some View {
    let selected = section == .now ? appSection == .now || appSection == .important : appSection == section
    return Button {
      if section == .projects && appSection == .projects {
        showingProjectPicker = true
      } else if selected && (section == .now || section == .planning) {
        showingSectionMenu = true
      } else {
        appSection = section
        lastPrimarySection = section
      }
    } label: {
      bottomLabel(title, symbol: symbol, selected: selected)
    }.buttonStyle(.plain).frame(maxWidth: .infinity)
      .keyboardShortcut(primaryShortcut(for: section), modifiers: [.command, .shift])
  }

  private func primaryShortcut(for section: AppSection) -> KeyEquivalent {
    switch section {
    case .now: return "n"
    case .inbox: return "i"
    case .projects: return "p"
    case .planning: return "l"
    default: return "m"
    }
  }

  private func bottomLabel(_ title: String, symbol: String, selected: Bool) -> some View {
    VStack(spacing: 3) {
      Image(systemName: symbol).font(.system(size: 20))
      Text(title).font(.caption2)
    }
    .foregroundStyle(selected ? Color.accentColor : Color.secondary)
    .frame(maxWidth: .infinity, minHeight: 43)
  }

  private var isOverflowSection: Bool {
    switch appSection {
    case .search, .habits, .tags, .statistics, .settings: return true
    default: return false
    }
  }

  private var overflowSectionTitle: String {
    switch appSection {
    case .search: return "搜索"
    case .habits: return "习惯"
    case .tags: return "Tag"
    case .statistics: return "统计"
    case .settings: return "设置"
    default: return "更多"
    }
  }

  private var overflowSectionSymbol: String {
    switch appSection {
    case .search: return "magnifyingglass"
    case .habits: return "checkmark.circle"
    case .tags: return "tag"
    case .statistics: return "chart.bar"
    case .settings: return "gearshape"
    default: return "ellipsis"
    }
  }

  private var planningLanding: some View {
    PlanningCardList(model: model, mode: planningMode)
  }

  private var compactProjectWorkspace: some View {
    NavigationStack {
      VStack(spacing: 0) {
        compactProjectSurfaceSwitcher
        Divider()
        compactProjectSurfaceContent
      }
      .navigationTitle(selectedProjectTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) { compactProjectSurfaceMenu }
        ToolbarItemGroup(placement: .topBarTrailing) {
          historyButtons
          Button { workspaceEditor = .createKanban } label: { Image(systemName: "rectangle.stack.badge.plus") }
          Menu {
            if let project = model.projects.first(where: { $0.id == model.selectedProjectId }) {
              Button("开始项目专注", systemImage: "timer") {
                Task { await model.startFocus(targetId: project.id, targetType: "project") }
              }
              Button("重命名项目") { workspaceEditor = .renameProject(project) }
              Button("归档项目") { Task { _ = await model.setProjectLifecycle(project, archived: true) } }
              Button("删除项目", role: .destructive) {
                Task { await prepareProjectDeletion(project) }
              }
            }
            Divider()
            Button("添加项目") { workspaceEditor = .createProject }
            Button(action: synchronize) { Label("立即同步", systemImage: "arrow.triangle.2.circlepath") }
          } label: { Image(systemName: "ellipsis.circle") }
        }
      }
    }
    .onAppear { restoreCompactProjectSurface() }
    .onChange(of: model.selectedProjectId) { _ in restoreCompactProjectSurface() }
    .onChange(of: compactPersistedActiveViewId) { _ in restoreCompactProjectSurface() }
    .onChange(of: model.selectedProjectHasNotes) { hasNotes in
      if !hasNotes, compactProjectSurface == .notes { selectCompactProjectSurface(.tasks) }
    }
    .onChange(of: projectInboxVisible) { _ in ensureVisibleKanbanSelection() }
    .onChange(of: model.kanbans.map(\.id)) { _ in ensureVisibleKanbanSelection() }
  }

  @ViewBuilder private var compactProjectSurfaceContent: some View {
    switch compactProjectSurface {
    case .tasks:
      VStack(spacing: 0) {
        if !visibleProjectKanbans.isEmpty { compactKanbanSwitcher }
        Divider()
        if visibleProjectKanbans.isEmpty {
          VStack(spacing: 12) {
            Image(systemName: "rectangle.3.group").font(.system(size: 38)).foregroundStyle(.secondary)
            Text("没有看板").font(.title3.bold())
            Text("添加看板后即可开始拆分和安排任务。")
              .font(.subheadline).foregroundStyle(.secondary)
          }.frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          TabView(selection: compactKanbanSelection) {
            ForEach(visibleProjectKanbans, id: \.id) { kanban in
              IOSKanbanColumn(model: model, kanban: kanban,
                refreshVersion: projectBoardRefreshVersion,
                selectedCard: $selectedCard,
                addCard: {
                  newTaskKanbanId = kanban.id
                  showingNewTask = true
                }, rename: { workspaceEditor = .renameKanban(kanban) },
                batchAdd: { bulkAddKanbanId = kanban.id },
                archive: { Task { _ = await model.setKanbanLifecycle(kanban, deleted: false) } },
                delete: { Task { await prepareKanbanDeletion(kanban) } },
                didMoveCard: { projectBoardRefreshVersion += 1 })
                .padding(.horizontal, 10)
                .padding(.vertical, 12)
                .tag(kanban.id)
            }
          }
          .tabViewStyle(.page(indexDisplayMode: .never))
          .background(Color.secondary.opacity(0.035))
        }
      }
    case .status:
      if let projectId = model.selectedProjectId {
        ProjectStatusView(model: model, projectId: projectId).id("status:\(projectId)")
      } else { compactProjectPlaceholder }
    case .notes:
      if let projectId = model.selectedProjectId, model.selectedProjectHasNotes {
        ProjectNotesView(model: model, projectId: projectId).id("notes:\(projectId)")
      } else { compactProjectPlaceholder }
    case .custom(let viewId):
      if let projectId = model.selectedProjectId,
         let view = compactProjectTagViews.first(where: { $0.id == viewId }) {
        ProjectCustomTagView(model: model, projectId: projectId, config: view)
          .id("custom:\(projectId):\(viewId)")
      } else { compactProjectPlaceholder }
    }
  }

  private var compactProjectTagViews: [IOSProjectTagView] {
    guard let projectId = model.selectedProjectId else { return [] }
    return model.projectTagViewSettings[projectId]?.views ?? []
  }

  private var compactProjectViewSettings: IOSProjectTagViewSettings? {
    guard let projectId = model.selectedProjectId else { return nil }
    return model.projectTagViewSettings[projectId]
  }

  private var compactProjectSurfaceSwitcher: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 7) {
        if compactProjectViewSettings?.taskViewPinned != false || compactProjectSurface == .tasks {
          compactSurfaceButton(.tasks)
        }
        if compactProjectViewSettings?.statusViewPinned != false || compactProjectSurface == .status {
          compactSurfaceButton(.status)
        }
        if model.selectedProjectHasNotes &&
           (compactProjectViewSettings?.notesViewPinned != false || compactProjectSurface == .notes) {
          compactSurfaceButton(.notes)
        }
        ForEach(compactProjectTagViews.filter {
          $0.pinned == true || compactProjectSurface == .custom($0.id)
        }) { view in
          compactSurfaceButton(.custom(view.id))
        }
      }
      .padding(.horizontal, 12).padding(.vertical, 8)
    }
    .background(.bar)
  }

  private func compactSurfaceButton(_ surface: ProjectSurface) -> some View {
    Button { selectCompactProjectSurface(surface) } label: {
      Label(surface.title(customViews: compactProjectTagViews), systemImage: surface.symbol)
        .font(.subheadline.weight(compactProjectSurface == surface ? .semibold : .regular))
        .foregroundStyle(compactProjectSurface == surface ? Color.accentColor : Color.secondary)
        .lineLimit(1)
        .padding(.horizontal, 10).frame(height: 32)
        .background(compactProjectSurface == surface ? Color.accentColor.opacity(0.12) : .clear,
          in: Capsule())
    }.buttonStyle(.plain)
  }

  private var compactPersistedActiveViewId: String {
    guard let projectId = model.selectedProjectId else { return "" }
    return model.projectTagViewSettings[projectId]?.activeViewId ?? "__tasks_view__"
  }

  private var compactProjectSurfaceMenu: some View {
    Menu {
      Button { selectCompactProjectSurface(.tasks) } label: {
        Label("任务视图", systemImage: compactProjectSurface == .tasks ? "checkmark" : "rectangle.3.group")
      }
      Button { selectCompactProjectSurface(.status) } label: {
        Label("状态视图", systemImage: compactProjectSurface == .status ? "checkmark" : "square.grid.2x2")
      }
      if model.selectedProjectHasNotes {
        Button { selectCompactProjectSurface(.notes) } label: {
          Label("笔记视图", systemImage: compactProjectSurface == .notes ? "checkmark" : "note.text")
        }
      }
      if !compactProjectTagViews.isEmpty {
        Section("自定义视图") {
          ForEach(compactProjectTagViews.sorted {
            ($0.pinned == true ? 0 : 1, compactProjectTagViews.firstIndex(of: $0) ?? 0)
              < ($1.pinned == true ? 0 : 1, compactProjectTagViews.firstIndex(of: $1) ?? 0)
          }) { view in
            Button { selectCompactProjectSurface(.custom(view.id)) } label: {
              Label(view.title, systemImage: compactProjectSurface == .custom(view.id)
                ? "checkmark" : view.pinned == true ? "pin.fill" : "tag")
            }
          }
        }
      }
      Divider()
      Button { showingTagViewManager = true } label: {
        Label("视图管理", systemImage: "slider.horizontal.3")
      }
    } label: {
      Label(compactProjectSurface.title(customViews: compactProjectTagViews), systemImage: compactProjectSurface.symbol)
        .labelStyle(.titleAndIcon).font(.subheadline.weight(.semibold))
    }
  }

  private var compactProjectPlaceholder: some View {
    VStack(spacing: 12) {
      Image(systemName: "folder").font(.system(size: 38)).foregroundStyle(.secondary)
      Text("请选择项目").font(.title3.bold())
      Text("选择项目后可打开任务、状态和笔记视图。")
        .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
    }
    .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func selectCompactProjectSurface(_ surface: ProjectSurface) {
    compactProjectSurface = surface
    guard let projectId = model.selectedProjectId else { return }
    UserDefaults.standard.set(surface.persistedValue, forKey: "yishankanban.ios.project-surface.\(projectId)")
    Task { _ = await model.saveProjectActiveView(projectId: projectId,
      activeViewId: surface.workspaceViewId) }
  }

  private func restoreCompactProjectSurface() {
    guard let projectId = model.selectedProjectId else {
      compactProjectSurface = .tasks
      return
    }
    let workspaceViewId = model.projectTagViewSettings[projectId]?.activeViewId
    let raw: String? = workspaceViewId == "__status_view__" ? "status"
      : workspaceViewId == "__notes_view__" ? "notes"
      : workspaceViewId.map { "custom:\($0)" }
      ?? UserDefaults.standard.string(forKey: "yishankanban.ios.project-surface.\(projectId)")
    let restored: ProjectSurface
    if let raw, raw.hasPrefix("custom:") {
      let id = String(raw.dropFirst(7))
      restored = compactProjectTagViews.contains(where: { $0.id == id }) ? .custom(id) : .tasks
    } else {
      restored = raw == "status" ? .status : raw == "notes" ? .notes : .tasks
    }
    compactProjectSurface = restored == .notes && !model.selectedProjectHasNotes ? .tasks : restored
  }

  private var selectedProjectTitle: String {
    model.projects.first(where: { $0.id == model.selectedProjectId })?.title ?? "选择项目"
  }

  private var compactKanbanSelection: Binding<String> {
    Binding(get: {
      model.selectedKanbanId.flatMap { selected in
        visibleProjectKanbans.contains(where: { $0.id == selected }) ? selected : nil
      } ?? visibleProjectKanbans.first?.id ?? ""
    }, set: { id in
      guard !id.isEmpty, id != model.selectedKanbanId else { return }
      Task { await model.selectKanban(id) }
    })
  }

  private var compactKanbanSwitcher: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(visibleProjectKanbans, id: \.id) { kanban in
            Button {
              Task { await model.selectKanban(kanban.id) }
            } label: {
              HStack(spacing: 6) {
                Circle().fill(Color.yishankanban(hex: kanban.color)).frame(width: 7, height: 7)
                Text(kanban.displayTitle).lineLimit(1)
                Text("\(kanban.cardCount)").font(.caption2).foregroundStyle(.secondary)
              }
              .font(.subheadline.weight(kanban.id == model.selectedKanbanId ? .semibold : .regular))
              .foregroundStyle(kanban.id == model.selectedKanbanId ? Color.primary : Color.secondary)
              .padding(.horizontal, 11).frame(height: 34)
              .background(kanban.id == model.selectedKanbanId ? Color.accentColor.opacity(0.13) : Color.clear,
                in: Capsule())
              .overlay {
                Capsule().stroke(kanban.id == model.selectedKanbanId ? Color.accentColor.opacity(0.45)
                  : Color.secondary.opacity(0.18), lineWidth: 1)
              }
            }
            .buttonStyle(.plain)
            .id(kanban.id)
            .contextMenu {
              if !kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
                Button("重命名看板") { workspaceEditor = .renameKanban(kanban) }
                Button("归档看板") {
                  Task { _ = await model.setKanbanLifecycle(kanban, deleted: false) }
                }
              }
            }
          }
          Button { workspaceEditor = .createKanban } label: {
            Image(systemName: "plus").frame(width: 32, height: 32)
          }
          .buttonStyle(.plain)
          .background(Color.secondary.opacity(0.08), in: Circle())
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
      }
      .onChange(of: model.selectedKanbanId) { id in
        guard let id else { return }
        withAnimation(.easeInOut(duration: 0.22)) { proxy.scrollTo(id, anchor: .center) }
      }
    }
    .background(.bar)
  }

  private var sectionMenu: some View {
    VStack(spacing: 14) {
      Capsule().fill(Color.secondary.opacity(0.35)).frame(width: 36, height: 5).padding(.top, 9)
      if appSection == .now || appSection == .important {
        sectionMenuButton("今天", symbol: "flag", selected: appSection == .now) { appSection = .now }
        sectionMenuButton("重要", symbol: "flag", selected: appSection == .important) { appSection = .important }
      } else if appSection == .planning {
        ForEach(PlanningListMode.allCases, id: \.self) { mode in
          sectionMenuButton(mode.title, symbol: mode.symbol, selected: planningMode == mode) {
            planningMode = mode
          }
        }
      } else if appSection == .settings {
        ForEach(SettingsSection.allCases) { section in
          sectionMenuButton(section.title, symbol: section.symbol, selected: settingsSection == section) {
            settingsSection = section
          }
        }
        Divider()
        sectionMenuButton("更多", symbol: "ellipsis", selected: false, action: returnToMore)
      } else if isOverflowSection {
        sectionMenuButton("更多", symbol: "ellipsis", selected: false, action: returnToMore)
      }
      Spacer(minLength: 8)
    }
    .padding(.horizontal, 18)
    .presentationDetents([.height(appSection == .settings ? 440 : appSection == .planning ? 390 : 280)])
    .presentationDragIndicator(.visible)
  }

  private func sectionMenuButton(_ title: String, symbol: String, selected: Bool,
                                 action: @escaping () -> Void) -> some View {
    Button {
      action()
      showingSectionMenu = false
    } label: {
      HStack(spacing: 12) {
        Image(systemName: symbol).frame(width: 24)
        Text(title)
        Spacer()
        if selected { Image(systemName: "checkmark").foregroundStyle(.tint) }
      }
      .padding(.horizontal, 14).frame(minHeight: 46)
      .background(selected ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.07),
        in: RoundedRectangle(cornerRadius: 12))
    }
    .buttonStyle(.plain)
  }

  private func returnToMore() {
    appSection = lastPrimarySection
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) { showingMoreMenu = true }
  }

  private var moreMenu: some View {
    VStack(spacing: 18) {
      Capsule().fill(Color.secondary.opacity(0.35)).frame(width: 36, height: 5).padding(.top, 9)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 14)], spacing: 18) {
        Button {
          showingMoreMenu = false
          showingReminderCenter = true
        } label: {
          ZStack(alignment: .topTrailing) {
            overflowLabel(title: "提醒", symbol: "bell")
            if model.unreadReminderCount > 0 {
              Text(model.unreadReminderCount > 99 ? "99+" : String(model.unreadReminderCount))
                .font(.caption2.bold()).foregroundStyle(.white)
                .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
                .background(Color.red, in: Capsule()).offset(x: 4, y: -4)
            }
          }
        }.buttonStyle(.plain)
        Button {
          showingMoreMenu = false
          showingVisitHistory = true
        } label: { overflowLabel(title: "足迹", symbol: "shoeprints.fill") }
          .buttonStyle(.plain)
        overflowButton(title: "搜索", symbol: "magnifyingglass", section: .search)
        overflowButton(title: "习惯", symbol: "checkmark.circle", section: .habits)
        overflowButton(title: "Tag", symbol: "tag", section: .tags)
        overflowButton(title: "统计", symbol: "chart.bar", section: .statistics)
        overflowButton(title: "设置", symbol: "gearshape", section: .settings)
      }
      .padding(.horizontal, 20)
      Spacer(minLength: 12)
    }
    .presentationDetents([.height(340)])
    .presentationDragIndicator(.visible)
  }

  private var settingsPage: some View {
    NavigationStack {
      List {
        if settingsSection == .data {
        Section("工作空间") {
          if let workspaceName, !workspaceName.isEmpty {
            LabeledContent("当前工作空间", value: workspaceName)
          }
          Button(action: chooseWorkspace) { Label("切换工作空间", systemImage: "folder") }
          Button(action: synchronize) { Label(syncing ? "正在同步" : "立即同步", systemImage: "arrow.triangle.2.circlepath") }
            .disabled(syncing)
          Button(action: openSyncSettings) { Label("同步设置", systemImage: "externaldrive") }
          NavigationLink { DataManagementView(model: model) } label: {
            Label("数据管理", systemImage: "archivebox")
          }
          NavigationLink { SyncConflictListView(model: model) } label: {
            Label("同步冲突", systemImage: "arrow.triangle.branch")
          }
        }
        Section("同步状态") {
          if syncing {
            Label("正在同步", systemImage: "arrow.triangle.2.circlepath")
          } else if let lastSyncError, !lastSyncError.isEmpty {
            Label(lastSyncError, systemImage: "exclamationmark.triangle")
              .foregroundStyle(.orange)
            Button("重新同步", action: synchronize)
          } else if let lastSyncAt {
            LabeledContent("上次成功同步",
              value: lastSyncAt.formatted(date: .abbreviated, time: .standard))
          } else {
            Text("本次启动后尚未完成同步").foregroundStyle(.secondary)
          }
          if let syncStatus {
            LabeledContent("待上传", value: String(syncStatus.pendingUploadCount))
            LabeledContent("待应用下载", value: String(syncStatus.downloadedPendingCount))
            LabeledContent("正在重试", value: String(syncStatus.retryingCount))
            LabeledContent("未解决冲突", value: String(syncStatus.unresolvedConflictCount))
          }
        }
        }
        if settingsSection == .display {
          Section {
            Picker("外观模式", selection: $appearanceValue) {
              ForEach(IOSAppearanceMode.allCases) { mode in Text(mode.title).tag(mode.rawValue) }
            }
            Picker("文字大小", selection: $textSizeValue) {
              ForEach(IOSTextSize.allCases) { size in Text(size.title).tag(size.rawValue) }
            }
            Toggle("紧凑卡片列表", isOn: $compactCards)
          } header: {
            Text("外观")
          } footer: {
            Text("这些选项仅调整本设备的 iOS 界面，不会改变工作空间数据。")
          }
        }
        if settingsSection == .shortcuts {
          Section("外接键盘 · 页面") {
            shortcutRow("现在", keys: "⌘⇧N")
            shortcutRow("收件箱", keys: "⌘⇧I")
            shortcutRow("项目", keys: "⌘⇧P")
            shortcutRow("计划", keys: "⌘⇧L")
            shortcutRow("更多", keys: "⌘⇧M")
          }
          Section {
            Text("快捷键只在应用位于前台并连接外接键盘时生效；触屏操作仍使用底边栏和手势。")
              .font(.caption).foregroundStyle(.secondary)
          }
        }
        if settingsSection == .system {
        Section("专业版") {
          if isPro {
            Label("已解锁专业版", systemImage: "checkmark.seal.fill").foregroundStyle(.green)
          } else {
            VStack(alignment: .leading, spacing: 4) {
              Text("免费版")
              Text("最多 2 个工作空间；每个工作空间 3 个项目；每个项目 100 张普通卡片。")
                .font(.caption).foregroundStyle(.secondary)
            }
            Button("买断专业版\(purchasePrice.map { " · \($0)" } ?? "")", action: purchasePro)
            Button("恢复购买", action: restorePurchases)
          }
        }
        }
        if settingsSection == .cards {
        Section("卡片") {
          NavigationLink {
            CardDefaultsSettingsView(model: model)
          } label: {
            Label("默认时间与重复任务", systemImage: "clock.badge.checkmark")
          }
        }
        Section("提醒") {
          LabeledContent("通知权限", value: reminderAuthorizationTitle)
          if model.reminderAuthorization == "not_determined" {
            Button("启用通知") { Task { await model.requestReminderAuthorization() } }
          } else if model.reminderAuthorization == "denied" {
            Button("前往系统设置") {
              if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
          } else {
            Button("管理系统通知") {
              if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
          }
          Text("提醒由 iOS 系统调度，退出应用后仍会按时送达。")
            .font(.caption).foregroundStyle(.secondary)
        }
        }
        if settingsSection == .system {
        Section {
          LabeledContent("数据内核", value: "Go Kernel")
          LabeledContent("同步方式", value: "S3")
        } header: { Text("关于") }
        }
      }
      .navigationTitle(settingsSection.title)
      .task {
        syncStatus = await model.loadSyncStatus()
        await model.reloadReminderAuthorization()
      }
    }
  }

  private var appearanceMode: IOSAppearanceMode {
    IOSAppearanceMode(rawValue: appearanceValue) ?? .system
  }

  private var textSize: IOSTextSize {
    IOSTextSize(rawValue: textSizeValue) ?? .standard
  }

  private func shortcutRow(_ title: String, keys: String) -> some View {
    LabeledContent(title, value: keys)
  }

  private var reminderAuthorizationTitle: String {
    switch model.reminderAuthorization {
    case "authorized": return "已允许"
    case "provisional": return "静默允许"
    case "ephemeral": return "临时允许"
    case "denied": return "已关闭"
    case "not_determined": return "尚未设置"
    default: return "正在检查"
    }
  }

  private func overflowButton(title: String, symbol: String, section: AppSection) -> some View {
    Button {
      appSection = section
      showingMoreMenu = false
    } label: { overflowLabel(title: title, symbol: symbol) }
      .buttonStyle(.plain)
  }

  private func overflowLabel(title: String, symbol: String) -> some View {
    VStack(spacing: 9) {
      Image(systemName: symbol).font(.system(size: 24, weight: .regular)).frame(height: 30)
      Text(title).font(.footnote).foregroundStyle(.primary).lineLimit(1)
    }
    .frame(maxWidth: .infinity, minHeight: 82)
    .background(Color.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 14))
  }

  private func recordSectionVisit(_ section: AppSection) {
    let labels: [AppSection: String] = [.now: "现在", .inbox: "收件箱", .projects: "项目", .planning: "计划",
      .search: "搜索", .important: "重要", .habits: "习惯", .tags: "Tag",
      .statistics: "统计", .settings: "设置"]
    if section != .projects, let label = labels[section] {
      model.recordPageVisit(page: section.rawValue, label: label)
    }
  }

  private func openVisitHistoryEntry(_ entry: IOSVisitHistoryEntry) {
    showingVisitHistory = false
    Task {
      if entry.page == "projects", let projectId = entry.projectId {
        appSection = .projects
        await model.selectProject(projectId)
        if let kanbanId = entry.kanbanId { await model.selectKanban(kanbanId) }
        if let cardId = entry.cardId, let card = await model.loadCardEntity(cardId) {
          openCard(card, projectId: projectId)
        }
        return
      }
      if let section = AppSection(rawValue: entry.page) { appSection = section }
    }
  }

  private func openCard(_ card: BoardCard, projectId: String?) {
    switch IOSCardNavigationDestination.resolve(card: card, projectId: projectId) {
    case .card:
      selectedCard = card
    case .note(let projectId, let noteId):
      selectedCard = nil
      appSection = .projects
      noteHistoryTarget = NoteHistoryTarget(projectId: projectId, noteId: noteId)
    }
  }

  private func featureLanding(title: String, message: String, symbol: String,
                              actionTitle: String?, action: @escaping () -> Void) -> some View {
    NavigationStack {
      VStack(spacing: 16) {
        Image(systemName: symbol).font(.system(size: 42, weight: .light)).foregroundStyle(.tint)
        Text(title).font(.title2.bold())
        Text(message).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        if let actionTitle { Button(actionTitle, action: action).buttonStyle(.borderedProminent) }
      }.padding(32).navigationTitle(title)
    }
  }
#endif

#if !os(iOS)
  private var moreMenu: some View { EmptyView() }
  @MainActor private func refreshActiveCollection() async {}
#endif

  @ToolbarContentBuilder
  private var cardToolbar: some ToolbarContent {
    ToolbarItem(placement: .primaryAction) {
      addTaskButton
    }
  }

  private var addTaskButton: some View {
    Button {
      newTaskKanbanId = nil
      showingNewTask = true
    } label: { Image(systemName: "plus") }
      .disabled(model.selectedKanbanId == nil)
  }

  @ViewBuilder private var historyButtons: some View {
    Button { showingReminderCenter = true } label: {
      ZStack(alignment: .topTrailing) {
        Image(systemName: "bell")
        if model.unreadReminderCount > 0 {
          Circle().fill(Color.red).frame(width: 7, height: 7).offset(x: 3, y: -2)
        }
      }
    }.accessibilityLabel(model.unreadReminderCount > 0 ? "提醒，\(model.unreadReminderCount) 条未读" : "提醒")
    Button { Task { await model.undo() } } label: { Image(systemName: "arrow.uturn.backward") }
      .disabled(!model.canUndo)
      .accessibilityLabel("撤销")
    Button { Task { await model.redo() } } label: { Image(systemName: "arrow.uturn.forward") }
      .disabled(!model.canRedo)
      .accessibilityLabel("取消撤销")
  }
}

private struct ReminderCenterView: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var presented: Bool
  let open: (IOSReminderActivity) -> Void

  var body: some View {
    NavigationStack {
      Group {
        if model.reminderActivity.isEmpty {
          VStack(spacing: 12) {
            Image(systemName: "bell.slash").font(.system(size: 38)).foregroundStyle(.secondary)
            Text("暂无提醒记录").font(.headline)
            Text("已经送达、错过或稍后的提醒会显示在这里。")
              .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
          }.padding(28).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          List(model.reminderActivity) { item in
            Button { open(item) } label: {
              HStack(alignment: .top, spacing: 11) {
                Image(systemName: symbol(item.kind)).foregroundStyle(color(item.kind)).frame(width: 22)
                VStack(alignment: .leading, spacing: 4) {
                  HStack(spacing: 6) {
                    Text(item.title).foregroundStyle(.primary).lineLimit(1)
                    if item.readAt == nil { Circle().fill(Color.accentColor).frame(width: 6, height: 6) }
                  }
                  Text(detail(item)).font(.caption).foregroundStyle(.secondary)
                  if let date = Self.date(item.occurredAt) {
                    Text(date, style: .relative).font(.caption2).foregroundStyle(.tertiary)
                  }
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
              }.padding(.vertical, 2)
            }.buttonStyle(.plain)
          }
        }
      }
      .navigationTitle("提醒")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("关闭") { presented = false } }
        if !model.reminderActivity.isEmpty {
          ToolbarItem(placement: .primaryAction) {
            Button("清空", role: .destructive) { Task { await model.clearReminderActivity() } }
          }
        }
      }
      .task {
        await model.reloadReminderActivity()
        await model.markReminderActivityRead()
      }
    }
  }

  private func symbol(_ kind: String) -> String {
    switch kind {
    case "missed": return "exclamationmark.circle"
    case "snoozed": return "clock.arrow.circlepath"
    default: return "bell"
    }
  }

  private func color(_ kind: String) -> Color {
    switch kind {
    case "missed": return .orange
    case "snoozed": return .blue
    default: return .accentColor
    }
  }

  private func detail(_ item: IOSReminderActivity) -> String {
    let anchor = item.anchor == "start" ? "开始" : "截止"
    switch item.kind {
    case "missed": return "错过的\(anchor)提醒"
    case "snoozed": return "已稍后 10 分钟"
    default: return "\(anchor)提醒已送达"
    }
  }

  private static func date(_ value: String) -> Date? {
    return WorkspaceTime.parse(value)
  }
}

private struct CardDefaultsSettingsView: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var value: IOSCardDefaults
  @State private var saving = false
  @State private var saved = false

  init(model: YishanKanbanWorkspaceModel) {
    self.model = model
    _value = State(initialValue: model.cardDefaults)
  }

  var body: some View {
    Form {
      Section("普通卡片") {
        DatePicker("默认开始时间", selection: timeBinding(\.defaultStartTime), displayedComponents: .hourAndMinute)
        DatePicker("默认截止时间", selection: timeBinding(\.defaultDueTime), displayedComponents: .hourAndMinute)
        Text("新建卡片启用时间时使用；日历格子添加仍以所点击的时间为准。")
          .font(.caption).foregroundStyle(.secondary)
      }
      Section("重复任务") {
        DatePicker("天、周、月开始时间", selection: timeBinding(\.repeatDefaultStartTime),
          displayedComponents: .hourAndMinute)
        Stepper("小时任务在第 \(value.repeatHourlyStartMinute) 分钟触发",
          value: $value.repeatHourlyStartMinute, in: 0...59)
        Stepper("小时任务默认执行 \(value.repeatHourlyDurationMinutes) 分钟",
          value: $value.repeatHourlyDurationMinutes, in: 1...1440)
        Stepper("天、周、月默认执行 \(value.repeatLongDurationHours) 小时",
          value: $value.repeatLongDurationHours, in: 1...744)
        Stepper("最多提前结束 \(value.repeatEarlyCompletionLimit) 个未来实例",
          value: $value.repeatEarlyCompletionLimit, in: 0...100)
      }
      if saved { Label("已保存并同步到工作空间", systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
    }
    .navigationTitle("卡片默认设置")
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button("保存") {
          Task {
            saving = true
            saved = await model.saveCardDefaults(value)
            saving = false
          }
        }.disabled(saving)
      }
    }
  }

  private func timeBinding(_ keyPath: WritableKeyPath<IOSCardDefaults, String>) -> Binding<Date> {
    Binding(get: { Self.date(value[keyPath: keyPath]) }, set: { date in
      value[keyPath: keyPath] = Self.time(date)
      saved = false
    })
  }

  private static func date(_ value: String) -> Date {
    let parts = value.split(separator: ":").compactMap { Int($0) }
    let now = Date()
    guard parts.count == 2 else { return now }
    return Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: now) ?? now
  }

  private static func time(_ date: Date) -> String {
    let values = Calendar.current.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", values.hour ?? 0, values.minute ?? 0)
  }
}

#if os(iOS)
private struct ProjectPickerOverlay: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var presented: Bool
  let createProject: () -> Void
  @State private var query = ""
  @AppStorage("yishankanban.ios.recent-projects") private var recentProjectValue = ""

  private var matchingProjects: [Project] {
    let value = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return model.projects }
    return model.projects.filter { $0.title.localizedCaseInsensitiveContains(value) }
  }

  private var recentProjects: [Project] {
    let ids = recentProjectValue.split(separator: ",").map(String.init)
    return ids.compactMap { id in model.projects.first(where: { $0.id == id }) }
  }

  var body: some View {
    GeometryReader { geometry in
      let menuWidth = min(300, max(240, geometry.size.width - 24))
      let projectButtonCenter = geometry.size.width * 0.3
      let menuLeading = min(max(12, projectButtonCenter - menuWidth / 2),
        geometry.size.width - menuWidth - 12)
      let pointerLeading = max(14, min(menuWidth - 32, projectButtonCenter - menuLeading - 9))
      ZStack(alignment: .bottomLeading) {
        Color.black.opacity(0.08)
          .ignoresSafeArea()
          .contentShape(Rectangle())
          .onTapGesture { presented = false }

        VStack(alignment: .leading, spacing: 0) {
          VStack(spacing: 0) {
            HStack {
              Text("切换项目").font(.headline)
              Spacer()
              Button { presented = false } label: {
                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
              }.buttonStyle(.plain)
            }
            .padding(.horizontal, 14).padding(.top, 13).padding(.bottom, 10)

            HStack(spacing: 8) {
              Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
              TextField("搜索项目", text: $query).textInputAutocapitalization(.never)
              if !query.isEmpty {
                Button { query = "" } label: {
                  Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }.buttonStyle(.plain)
              }
            }
            .padding(.horizontal, 11).frame(height: 38)
            .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
            .padding(.horizontal, 12).padding(.bottom, 8)

            ScrollView {
              LazyVStack(alignment: .leading, spacing: 2) {
                if query.isEmpty && !recentProjects.isEmpty {
                  sectionTitle("最近使用")
                  ForEach(recentProjects, id: \.id) { projectRow($0) }
                }
                sectionTitle(query.isEmpty ? "所有项目" : "搜索结果")
                ForEach(matchingProjects, id: \.id) { project in
                  if !query.isEmpty || !recentProjects.contains(where: { $0.id == project.id }) {
                    projectRow(project)
                  }
                }
                if matchingProjects.isEmpty {
                  Text("没有找到项目").font(.subheadline).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity).padding(.vertical, 24)
                }
              }
              .padding(.horizontal, 8).padding(.bottom, 6)
            }

            Divider()
            Button {
              presented = false
              DispatchQueue.main.async { createProject() }
            } label: {
              Label("添加项目", systemImage: "plus").frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).frame(height: 44)
            }
            .buttonStyle(.plain)
          }
          .frame(width: menuWidth, height: min(390, geometry.size.height - 110))
          .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
          .overlay { RoundedRectangle(cornerRadius: 16).stroke(Color.secondary.opacity(0.18)) }
          .shadow(color: .black.opacity(0.18), radius: 18, y: 8)

          ProjectPickerPointer()
            .fill(Color(uiColor: .secondarySystemBackground))
            .frame(width: 18, height: 9)
            .padding(.leading, pointerLeading)
        }
        .padding(.leading, menuLeading)
        .padding(.bottom, 52)
      }
    }
  }

  private func sectionTitle(_ title: String) -> some View {
    Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
      .padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 3)
  }

  private func projectRow(_ project: Project) -> some View {
    Button {
      remember(project.id)
      presented = false
      Task { await model.selectProject(project.id) }
    } label: {
      HStack(spacing: 12) {
        Circle().fill(Color.yishankanban(hex: project.color)).frame(width: 10, height: 10)
        Text(project.title).foregroundStyle(.primary).lineLimit(1)
        Spacer()
        if project.id == model.selectedProjectId {
          Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(.tint)
        }
      }
      .padding(.horizontal, 8)
      .frame(height: 42)
      .background(project.id == model.selectedProjectId ? Color.accentColor.opacity(0.12) : Color.clear,
        in: RoundedRectangle(cornerRadius: 9))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private func remember(_ id: String) {
    var ids = recentProjectValue.split(separator: ",").map(String.init)
    ids.removeAll { $0 == id }
    ids.insert(id, at: 0)
    recentProjectValue = ids.prefix(5).joined(separator: ",")
  }
}

private struct ProjectPickerPointer: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    path.move(to: CGPoint(x: rect.minX, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
    path.closeSubpath()
    return path
  }
}
#endif

private struct IOSKanbanColumn: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let kanban: KanbanShell
  let refreshVersion: Int
  @Binding var selectedCard: BoardCard?
  let addCard: () -> Void
  let rename: () -> Void
  let batchAdd: () -> Void
  let archive: () -> Void
  let delete: () -> Void
  let didMoveCard: () -> Void
  @State private var cards: [BoardCard] = []
  @State private var cursor: CardPageCursor?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var dropTargeted = false

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 9) {
        Circle().fill(Color.yishankanban(hex: kanban.color)).frame(width: 9, height: 9)
        Text(kanban.displayTitle).font(.headline).lineLimit(1)
        Spacer()
        Text("\(kanban.cardCount)").font(.caption).foregroundStyle(.secondary)
        Menu {
            Button("开始看板专注", systemImage: "timer") {
              Task { await model.startFocus(targetId: kanban.id, targetType: "board") }
            }
            Button("批量添加卡片", systemImage: "text.badge.plus", action: batchAdd)
            if !kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
              Button("重命名看板", action: rename)
              Button("归档看板", action: archive)
              Button("删除看板", role: .destructive, action: delete)
            }
        } label: { Image(systemName: "ellipsis").frame(width: 28, height: 28) }
      }.padding(.horizontal, 13).frame(height: 48)
        .draggable("kanban:\(kanban.id)")

      Divider()
      ScrollView {
        LazyVStack(spacing: 9) {
          if cards.isEmpty && !loading {
            Text("暂无卡片").font(.footnote).foregroundStyle(.secondary)
              .frame(maxWidth: .infinity).padding(.vertical, 28)
          }
          ForEach(cards, id: \.id) { card in
            HierarchicalCardItem(model: model, card: card, depth: 0,
              selectedCard: $selectedCard, changed: { await reload() })
              .draggable("card:\(card.id)")
          }
          if cursor != nil {
            ProgressView().padding(.vertical, 8).task { await loadMore() }
          }
          Button(action: addCard) { Label("添加卡片", systemImage: "plus") }
            .buttonStyle(.borderless).padding(.vertical, 10)
        }
        .frame(maxWidth: .infinity)
        .padding(10)
      }
    }
    .frame(maxWidth: .infinity)
    .frame(maxHeight: .infinity, alignment: .top)
    .background(Color(uiColor: .systemGroupedBackground), in: RoundedRectangle(cornerRadius: 15))
    .overlay {
      RoundedRectangle(cornerRadius: 15)
        .stroke(dropTargeted ? Color.accentColor : Color.secondary.opacity(0.16),
          lineWidth: dropTargeted ? 2 : 1)
    }
    .dropDestination(for: String.self, action: { cardIds, _ in
        guard let payload = cardIds.first else { return false }
        Task {
          if payload.hasPrefix("kanban:") {
            if await model.moveKanban(String(payload.dropFirst(7)), before: kanban.id) { didMoveCard() }
          } else if payload.hasPrefix("card:") {
            if await model.moveCard(String(payload.dropFirst(5)), to: kanban.id) { didMoveCard() }
          }
        }
        return true
      }, isTargeted: { dropTargeted = $0 })
    .task(id: "\(kanban.id):\(refreshVersion)") { await reload() }
    .onChange(of: model.remoteChangeVersion) { _ in
      guard model.remotelyChangedKanbanIds.contains(kanban.id) else { return }
      Task { await reload() }
    }
  }

  @MainActor private func reload() async {
    guard !loading else { return }
    loading = true
    defer { loading = false }
    let page = await model.loadKanbanPage(kanban.id)
    cards = page?.cards ?? []
    cursor = page?.nextCursor
  }

  @MainActor private func loadMore() async {
    guard !loading && !loadingMore, let cursor else { return }
    loadingMore = true
    defer { loadingMore = false }
    guard let page = await model.loadKanbanPage(kanban.id, cursor: cursor) else { return }
    let known = Set(cards.map(\.id))
    cards.append(contentsOf: page.cards.filter { !known.contains($0.id) })
    self.cursor = page.nextCursor
  }
}

private struct HierarchicalCardItem: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let depth: Int
  @Binding var selectedCard: BoardCard?
  let changed: () async -> Void
  @State private var expanded = true
  @State private var children: [BoardCard] = []
  @State private var childrenLoaded = false
  @State private var loadingChildren = false
  @State private var showingAddChild = false
  @State private var showingBatchChildren = false
  @State private var confirmingDelete = false
  @State private var childTitle = ""

  private var canAcceptChildren: Bool {
    card.cardType == .directory || card.isDirectory || card.cardType == .recurrenceRule
      || (card.cardType == .task && !card.repeatEnabled)
  }
  private var hasChildren: Bool { (card.directChildCount ?? 0) > 0 || !children.isEmpty }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 5) {
        if hasChildren {
          Button {
            expanded.toggle()
            if expanded { Task { await loadChildrenIfNeeded() } }
          } label: {
            Image(systemName: expanded ? "chevron.down" : "chevron.right")
              .font(.caption2.weight(.semibold)).frame(width: 18, height: 28)
          }.buttonStyle(.plain)
        } else {
          Color.clear.frame(width: 18, height: 28)
        }
        YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
          Task { await model.toggleCardCompletion(card.id, sourceCard: card); await changed() }
        }, toggleFlagged: {
          Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await changed() }
        })
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(10)
      .background(Color(uiColor: .secondarySystemGroupedBackground),
        in: RoundedRectangle(cornerRadius: 11))
      .contentShape(Rectangle())
      .onTapGesture { selectedCard = card }
      .contextMenu { managementMenu }

      if expanded && hasChildren {
        if loadingChildren {
          ProgressView().frame(maxWidth: .infinity).padding(.vertical, 5)
        } else if !children.isEmpty {
          Group {
            if children.count > 5 {
              ScrollView {
                childrenContent
              }.frame(height: 5 * 66)
            } else {
              childrenContent
            }
          }
          .padding(.leading, min(CGFloat(depth + 1) * 10, 28))
        }
      }
    }
    .task { if expanded && hasChildren { await loadChildrenIfNeeded() } }
    .alert("添加子卡片", isPresented: $showingAddChild) {
      TextField("卡片标题", text: $childTitle)
      Button("取消", role: .cancel) { childTitle = "" }
      Button("添加") { Task {
        if await model.addChild(to: card, title: childTitle) != nil {
          childTitle = ""; childrenLoaded = false; await loadChildrenIfNeeded(force: true)
        }
      } }.disabled(childTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    .confirmationDialog("确认删除卡片", isPresented: $confirmingDelete, titleVisibility: .visible) {
      Button("删除", role: .destructive) { Task {
        if await model.deleteCard(card.id, sourceCard: card) { await changed() }
      } }
      Button("取消", role: .cancel) {}
    } message: { Text("“\(card.title)”将移到已删除，可在数据管理中恢复。") }
    .sheet(isPresented: $showingBatchChildren, onDismiss: {
      childrenLoaded = false
      Task { await loadChildrenIfNeeded(force: true) }
    }) {
      BatchAddChildCardsSheet(model: model, parent: card, presented: $showingBatchChildren)
    }
  }

  @ViewBuilder private var childrenContent: some View {
    LazyVStack(spacing: 6) {
      ForEach(children, id: \.id) { child in
        HierarchicalCardItem(model: model, card: child, depth: depth + 1,
          selectedCard: $selectedCard, changed: {
            childrenLoaded = false
            await loadChildrenIfNeeded(force: true)
          })
      }
    }
  }

  @ViewBuilder private var managementMenu: some View {
    Button("编辑卡片", systemImage: "pencil") { selectedCard = card }
    if card.cardType != .directory && !card.isDirectory {
      Button(card.status == .done ? "重新打开" : "标记为完成",
        systemImage: card.status == .done ? "arrow.uturn.backward" : "checkmark.circle") {
        Task { await model.toggleCardCompletion(card.id, sourceCard: card); await changed() }
      }
    }
    if IOSCardActionPolicy.canToggleImportance(card) {
      Button(card.flagged ? "取消重要" : "标记为重要",
        systemImage: card.flagged ? "flag.slash" : "flag") {
        Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await changed() }
      }
    }
    if canAcceptChildren && card.cardType != .recurrenceRule {
      Button("添加子卡片", systemImage: "plus.rectangle.on.rectangle") { showingAddChild = true }
      Button("批量添加子卡片", systemImage: "text.badge.plus") { showingBatchChildren = true }
    }
    if IOSCardActionPolicy.canStartFocus(card) {
      Button("开始专注", systemImage: "timer") {
        Task { await model.startFocus(targetId: card.id, targetType: "card") }
      }
    }
    Divider()
    Button("删除卡片", systemImage: "trash", role: .destructive) { confirmingDelete = true }
  }

  @MainActor private func loadChildrenIfNeeded(force: Bool = false) async {
    guard canAcceptChildren, (!childrenLoaded || force), !loadingChildren else { return }
    loadingChildren = true
    children = await model.loadChildren(of: card.id)
    childrenLoaded = true
    loadingChildren = false
  }
}

private enum WorkspaceEditorTarget: Identifiable {
  case createProject
  case renameProject(Project)
  case createKanban
  case renameKanban(KanbanShell)

  var id: String {
    switch self {
    case .createProject: return "create-project"
    case .renameProject(let project): return "rename-project-\(project.id)"
    case .createKanban: return "create-kanban"
    case .renameKanban(let kanban): return "rename-kanban-\(kanban.id)"
    }
  }

  var initialTitle: String {
    switch self {
    case .renameProject(let project): return project.title
    case .renameKanban(let kanban): return kanban.title
    default: return ""
    }
  }

  var navigationTitle: String {
    switch self {
    case .createProject: return "添加项目"
    case .renameProject: return "重命名项目"
    case .createKanban: return "添加看板"
    case .renameKanban: return "重命名看板"
    }
  }
}

private struct WorkspaceEntityEditor: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let target: WorkspaceEditorTarget
  @Binding var presented: Bool
  @State private var title: String
  @State private var saving = false

  init(model: YishanKanbanWorkspaceModel, target: WorkspaceEditorTarget, presented: Binding<Bool>) {
    self.model = model
    self.target = target
    _presented = presented
    _title = State(initialValue: target.initialTitle)
  }

  var body: some View {
    NavigationStack {
      Form { TextField(target.navigationTitle, text: $title) }
        .navigationTitle(target.navigationTitle)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false } }
          ToolbarItem(placement: .confirmationAction) {
            Button("保存") { save() }
              .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          }
        }
    }.presentationDetents([.height(220)])
  }

  private func save() {
    saving = true
    Task {
      let success: Bool
      switch target {
      case .createProject: success = await model.createProject(title: title)
      case .renameProject(let project): success = await model.renameProject(project, title: title)
      case .createKanban: success = await model.createKanban(title: title)
      case .renameKanban(let kanban): success = await model.renameKanban(kanban, title: title)
      }
      saving = false
      if success { presented = false }
    }
  }
}

private struct PlanningCardList: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  private static let hourHeight: CGFloat = 56
  private static let timeAxisWidth: CGFloat = 52
  private static let minimumDayWidth: CGFloat = 142
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let mode: PlanningListMode
  @State private var cards: [BoardCard] = []
  @State private var selectedCard: BoardCard?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var nextCursor: GlobalCardPageCursor?
  @State private var calendarDayCounts: [String: Int] = [:]
  @State private var expandedMonthDay: Date?
  @State private var quickAddStart: Date?
  @State private var quickAddKanbanId = "__yishankanban_inbox__"
  @State private var anchorDate = Date()
  @AppStorage("yishankanban.ios.plan.project-ids") private var projectIdsValue = ""
  @AppStorage("yishankanban.ios.plan.statuses") private var statusesValue = "waiting,staged,in_progress,done,abandoned"
  @AppStorage("yishankanban.ios.plan.flagged-only") private var flaggedOnly = false
  @AppStorage("yishankanban.ios.plan.hide-repeats") private var hideRepeats = false

  var body: some View {
    Group {
      switch mode {
      case .today, .week:
        timelineView
      case .month:
        monthView
      case .schedule, .overdue:
        scheduleList
      }
    }
    .navigationTitle(mode.title)
    .toolbar { planningToolbar }
    .overlay { if loading { ProgressView() } }
    .task(id: filterScopeKey) { await reload() }
    .refreshable { await refreshFromCloud(); await reload() }
    .sheet(isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: { Task { await reload() } }) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
    .sheet(isPresented: Binding(get: { quickAddStart != nil }, set: { if !$0 { quickAddStart = nil } }),
      onDismiss: { Task { await reload() } }) {
      if let start = quickAddStart {
        NewTaskSheet(model: model, destinationKanbanId: quickAddKanbanId, initialStart: start,
          presented: Binding(get: { quickAddStart != nil }, set: { if !$0 { quickAddStart = nil } }))
      }
    }
    .sheet(isPresented: Binding(get: { expandedMonthDay != nil }, set: { if !$0 { expandedMonthDay = nil } })) {
      if let day = expandedMonthDay {
        CalendarDayCardList(model: model, day: day, projectIds: selectedProjectIds,
          statuses: selectedStatuses, flaggedOnly: flaggedOnly)
      }
    }
  }

  private var scheduleList: some View {
    List {
      emptyState
      ForEach(scheduleGroups, id: \.day) { group in
        Section {
          ForEach(group.cards, id: \.id) { card in
            HStack(alignment: .top, spacing: 10) {
              VStack(alignment: .trailing, spacing: 2) {
                Text(Self.timeOnly(card.planningStart))
                Text(Self.timeOnly(card.dueAt))
              }
              .font(.caption2.monospacedDigit())
              .foregroundStyle(mode == .overdue ? Color.red : .secondary)
              .frame(width: 46, alignment: .trailing)
              .padding(.top, 3)
              Rectangle()
                .fill(kanbanColor(card).opacity(0.75))
                .frame(width: 3, height: 36)
                .clipShape(Capsule())
              YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
                Task {
                  await model.toggleCardCompletion(card.id, sourceCard: card)
                  await reload()
                }
              }, toggleFlagged: {
                Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await reload() }
              })
            }.contentShape(Rectangle()).onTapGesture { selectedCard = card }
              .cardManagementMenu(card: card, edit: { selectedCard = card },
                toggleCompletion: { Task {
                  await model.toggleCardCompletion(card.id, sourceCard: card)
                  await reload()
                } }, toggleFlagged: { Task {
                  _ = await model.toggleCardFlagged(card.id, sourceCard: card)
                  await reload()
                } })
          }
        } header: { Text(Self.dayHeader(group.day)) }
      }
      loadMoreIndicator
    }
  }

  private var timelineView: some View {
    GeometryReader { proxy in
      let days = visibleDays
      let available = max(Self.minimumDayWidth,
        proxy.size.width - Self.timeAxisWidth - 1)
      let dayWidth = mode == .today
        ? available
        : max(Self.minimumDayWidth, available / CGFloat(max(1, days.count)))
      ScrollView([.horizontal, .vertical]) {
        VStack(alignment: .leading, spacing: 0) {
          HStack(alignment: .top, spacing: 0) {
            timelineTimeAxis(day: days.first)
            ForEach(days, id: \.self) { day in timelineDay(day, width: dayWidth) }
          }
          loadMoreIndicator
        }
      }
    }
  }

  private func timelineTimeAxis(day: Date?) -> some View {
    VStack(spacing: 0) {
      Color.clear.frame(width: Self.timeAxisWidth, height: 42)
      ForEach(0..<48, id: \.self) { halfHour in
        let hour = halfHour / 2
        let minute = halfHour.isMultiple(of: 2) ? 0 : 30
        Group {
          if mode == .today, let day {
            Button {
              if let date = Calendar.current.date(byAdding: .minute, value: halfHour * 30,
                to: Calendar.current.startOfDay(for: day)) { prepareQuickAdd(date) }
            } label: {
              timeAxisLabel(hour: hour, minute: minute)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("在 \(String(format: "%02d:%02d", hour, minute)) 添加任务")
          } else {
            timeAxisLabel(hour: hour, minute: minute)
          }
        }
        .frame(width: Self.timeAxisWidth, height: Self.hourHeight / 2)
        .contentShape(Rectangle())
      }
    }
  }

  private func timeAxisLabel(hour: Int, minute: Int) -> some View {
    ZStack(alignment: .topTrailing) {
      Rectangle().fill(Color.secondary.opacity(minute == 0 ? 0.14 : 0.07)).frame(height: 0.5)
      if minute == 0 {
        Text(String(format: "%02d:00", hour))
          .font(.caption2).foregroundStyle(.secondary).padding(.trailing, 5).offset(y: -6)
      }
    }
  }

  private func timelineDay(_ day: Date, width: CGFloat) -> some View {
    let dayCards = cards.filter { Self.displayDay($0) == Calendar.current.startOfDay(for: day) }
    return VStack(spacing: 0) {
      Text(Self.compactDayHeader(day)).font(.caption.weight(.semibold))
        .frame(width: width, height: 42)
      ZStack(alignment: .topLeading) {
        VStack(spacing: 0) {
          ForEach(0..<24, id: \.self) { _ in
            Rectangle().fill(Color.secondary.opacity(0.14)).frame(height: 0.5)
            Color.clear.frame(height: Self.hourHeight - 0.5)
          }
        }
        ForEach(Self.laidOutEvents(dayCards), id: \.card.id) { event in
          Button { selectedCard = event.card } label: {
            CalendarEventSummary(card: event.card)
          }
          .buttonStyle(.plain)
          .frame(width: (width - 8) / CGFloat(event.laneCount), height: event.height,
            alignment: .topLeading)
          .offset(x: CGFloat(event.lane) * ((width - 8) / CGFloat(event.laneCount)) + 4,
            y: event.y)
        }
      }
      .frame(width: width, height: Self.hourHeight * 24)
      .border(Color.secondary.opacity(0.12), width: 0.5)
    }
  }

  private var monthView: some View {
    ScrollView {
      VStack(spacing: 0) {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
          ForEach(["日", "一", "二", "三", "四", "五", "六"], id: \.self) { weekday in
            Text(weekday).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
              .frame(maxWidth: .infinity, minHeight: 30)
          }
          ForEach(monthDays, id: \.self) { day in
            VStack(alignment: .leading, spacing: 3) {
              Text("\(Calendar.current.component(.day, from: day))")
                .font(.caption.weight(Calendar.current.isDateInToday(day) ? .bold : .regular))
                .foregroundStyle(Calendar.current.isDateInToday(day) ? Color.accentColor : .primary)
              ForEach(cardsForMonthDay(day).prefix(5), id: \.id) { card in
                Button { selectedCard = card } label: {
                  CalendarEventSummary(card: card)
                }.buttonStyle(.plain)
              }
              let hiddenCount = max(0, calendarDayCount(day) - 5)
              if hiddenCount > 0 {
                Button("还有 \(hiddenCount) 张") { expandedMonthDay = day }
                  .font(.caption2.weight(.medium)).buttonStyle(.plain).foregroundStyle(.tint)
              }
              Spacer(minLength: 0)
            }
            .padding(5).frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
            .background(Calendar.current.isDateInToday(day) ? Color.accentColor.opacity(0.06) : .clear)
            .border(Color.secondary.opacity(0.13), width: 0.5)
            .contentShape(Rectangle())
            .onTapGesture {
              if let date = Calendar.current.date(bySettingHour: 8, minute: 0, second: 0, of: day) {
                prepareQuickAdd(date)
              }
            }
          }
        }
        loadMoreIndicator
      }
    }
  }

  @ViewBuilder private var emptyState: some View {
    if cards.isEmpty && !loading {
      Text("没有\(mode.title)卡片")
        .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
    }
  }

  @ViewBuilder private var loadMoreIndicator: some View {
    if nextCursor != nil {
      ProgressView().frame(maxWidth: .infinity).padding(8).task { await loadMore() }
    }
  }

  private var visibleDays: [Date] {
    guard let interval = mode.range(anchor: anchorDate) else { return [] }
    let count = mode == .today ? 1 : 7
    return (0..<count).compactMap { Calendar.current.date(byAdding: .day, value: $0, to: interval.start) }
  }

  private var monthDays: [Date] {
    guard let interval = mode.range(anchor: anchorDate) else { return [] }
    let calendar = Calendar.current
    let leading = calendar.component(.weekday, from: interval.start) - 1
    let gridStart = calendar.date(byAdding: .day, value: -leading, to: interval.start) ?? interval.start
    return (0..<42).compactMap { calendar.date(byAdding: .day, value: $0, to: gridStart) }
  }

  private func cardsForMonthDay(_ day: Date) -> [BoardCard] {
    cards.filter { Self.displayDay($0) == Calendar.current.startOfDay(for: day) }
      .sorted { Self.scheduleDate($0) < Self.scheduleDate($1) }
  }

  private func calendarDayCount(_ day: Date) -> Int {
    calendarDayCounts[Self.dayKey(day)] ?? cardsForMonthDay(day).count
  }

  private var scheduleGroups: [PlanningDayGroup] {
    let calendar = Calendar.current
    let grouped = Dictionary(grouping: cards) { card -> Date in
      let date = mode == .overdue ? (card.dueAt.flatMap(Self.parseDate) ?? .distantFuture) : Self.scheduleDate(card)
      return calendar.startOfDay(for: date)
    }
    return grouped.map { day, values in
      PlanningDayGroup(day: day, cards: values.sorted { Self.scheduleDate($0) < Self.scheduleDate($1) })
    }.sorted { lhs, rhs in
      mode == .overdue ? lhs.day > rhs.day : lhs.day < rhs.day
    }
  }

  @MainActor private func reload() async {
    loading = true
    defer { loading = false }
    let page: GlobalCardPage?
    if let interval = mode.range(anchor: anchorDate) {
      page = await model.loadCalendarPage(from: interval.start, to: interval.end,
        projectIds: selectedProjectIds, statuses: selectedStatuses, flaggedOnly: flaggedOnly)
    } else if mode == .schedule {
      page = await model.loadSchedulePage(projectIds: selectedProjectIds, statuses: selectedStatuses,
        flaggedOnly: flaggedOnly, mergeRepeats: hideRepeats)
    } else {
      page = await model.loadOverduePage(projectIds: selectedProjectIds,
        statuses: overdueStatuses, flaggedOnly: flaggedOnly, mergeRepeats: hideRepeats)
    }
    cards = page?.cards ?? []
    nextCursor = page?.nextCursor
    calendarDayCounts = Self.decodeDayCounts(page?.calendarDayCounts)
  }

  @MainActor private func loadMore() async {
    guard !loading && !loadingMore, let cursor = nextCursor else { return }
    loadingMore = true
    defer { loadingMore = false }
    let page: GlobalCardPage?
    if let interval = mode.range(anchor: anchorDate) {
      page = await model.loadCalendarPage(from: interval.start, to: interval.end,
        projectIds: selectedProjectIds, statuses: selectedStatuses, flaggedOnly: flaggedOnly, cursor: cursor)
    } else if mode == .schedule {
      page = await model.loadSchedulePage(projectIds: selectedProjectIds, statuses: selectedStatuses,
        flaggedOnly: flaggedOnly, mergeRepeats: hideRepeats, cursor: cursor)
    } else {
      page = await model.loadOverduePage(projectIds: selectedProjectIds,
        statuses: overdueStatuses, flaggedOnly: flaggedOnly, mergeRepeats: hideRepeats, cursor: cursor)
    }
    guard let page else { return }
    let known = Set(cards.map(\.id))
    cards.append(contentsOf: page.cards.filter { !known.contains($0.id) })
    nextCursor = page.nextCursor
  }

  private static func dayKey(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = .current
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.string(from: date)
  }

  private static func decodeDayCounts(_ values: [String: JSONValue]?) -> [String: Int] {
    guard let values else { return [:] }
    return values.reduce(into: [:]) { result, entry in
      if case .number(let count) = entry.value { result[entry.key] = Int(count) }
    }
  }

  @ToolbarContentBuilder private var planningToolbar: some ToolbarContent {
    if mode.range(anchor: anchorDate) != nil {
      ToolbarItemGroup(placement: .topBarLeading) {
        Button { moveAnchor(-1) } label: { Image(systemName: "chevron.left") }
        Button("今天") { anchorDate = Date() }
        Button { moveAnchor(1) } label: { Image(systemName: "chevron.right") }
      }
    }
    ToolbarItem(placement: .topBarTrailing) {
      Menu {
        Section("项目") {
          Button(selectedProjectIds.isEmpty ? "✓ 全部项目" : "全部项目") { projectIdsValue = "" }
          ForEach(model.projects, id: \.id) { project in
            Button("\(selectedProjectIds.contains(project.id) ? "✓ " : "")\(project.title)") {
              toggleProject(project.id)
            }
          }
        }
        Section("状态") {
          ForEach(Self.filterStatuses, id: \.id) { option in
            Button("\(selectedStatuses.contains(option.id) ? "✓ " : "")\(option.title)") {
              toggleStatus(option.id)
            }
          }
        }
        Section {
          Toggle("仅重要", isOn: $flaggedOnly)
          if mode == .schedule || mode == .overdue { Toggle("隐藏重复", isOn: $hideRepeats) }
        }
      } label: {
        Image(systemName: filtersActive ? "line.3.horizontal.decrease.circle.fill"
          : "line.3.horizontal.decrease.circle")
      }
    }
  }

  private static let filterStatuses = [
    (id: "waiting", title: "等待中"), (id: "staged", title: "未开始"),
    (id: "in_progress", title: "进行中"), (id: "done", title: "已完成"),
    (id: "abandoned", title: "已暂停")
  ]
  private var selectedProjectIds: [String] {
    let valid = Set(model.projects.map(\.id))
    return projectIdsValue.split(separator: ",").map(String.init).filter { valid.contains($0) }
  }
  private var selectedStatuses: [String] {
    let selected = Set(statusesValue.split(separator: ",").map(String.init))
    return Self.filterStatuses.map { $0.id }.filter { selected.contains($0) }
  }
  private var overdueStatuses: [String] {
    selectedStatuses.filter { ["waiting", "staged", "in_progress"].contains($0) }
  }
  private var filtersActive: Bool {
    !selectedProjectIds.isEmpty || flaggedOnly || hideRepeats || selectedStatuses.count != Self.filterStatuses.count
  }
  private var filterScopeKey: String {
    "\(mode.title)|\(anchorDate.timeIntervalSince1970)|\(projectIdsValue)|\(statusesValue)|\(flaggedOnly)|\(hideRepeats)|\(model.remoteChangeVersion)"
  }
  private func toggleProject(_ id: String) {
    var values = Set(projectIdsValue.split(separator: ",").map(String.init))
    if values.contains(id) { values.remove(id) } else { values.insert(id) }
    projectIdsValue = values.sorted().joined(separator: ",")
  }
  private func toggleStatus(_ id: String) {
    var values = Set(statusesValue.split(separator: ",").map(String.init))
    if values.contains(id) {
      if values.count > 1 { values.remove(id) }
    } else { values.insert(id) }
    statusesValue = Self.filterStatuses.map { $0.id }.filter { values.contains($0) }.joined(separator: ",")
  }
  private func moveAnchor(_ direction: Int) {
    let component: Calendar.Component = mode == .month ? .month : mode == .week ? .weekOfYear : .day
    anchorDate = Calendar.current.date(byAdding: component, value: direction, to: anchorDate) ?? anchorDate
  }
  private func prepareQuickAdd(_ date: Date) {
    Task {
      quickAddKanbanId = await model.calendarCreationKanban(projectIds: selectedProjectIds)
      quickAddStart = date
    }
  }

  private func scheduleText(_ card: BoardCard) -> String? {
    let start = card.planningStart.flatMap(Self.parseDate)
    let due = card.dueAt.flatMap(Self.parseDate)
    if let start, let due { return "\(Self.display(start)) – \(Self.display(due))" }
    if let start { return "开始 \(Self.display(start))" }
    if let due { return "截止 \(Self.display(due))" }
    return nil
  }

  private func kanbanColor(_ card: BoardCard) -> Color {
    guard let value = model.kanbans.first(where: { $0.id == card.boardId })?.color else {
      return .accentColor
    }
    return .yishankanban(hex: value)
  }

  nonisolated private static func parseDate(_ value: String) -> Date? {
    return WorkspaceTime.parse(value)
  }

  private static func display(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = Calendar.current.isDateInToday(date) ? "HH:mm" : "M月d日 HH:mm"
    return formatter.string(from: date)
  }

  private static func timeOnly(_ value: String?) -> String {
    guard let value, let date = parseDate(value) else { return " " }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "HH:mm"
    return formatter.string(from: date)
  }

  nonisolated private static func scheduleDate(_ card: BoardCard) -> Date {
    card.planningStart.flatMap(parseDate) ?? card.dueAt.flatMap(parseDate) ?? .distantFuture
  }

  private static func dayHeader(_ date: Date) -> String {
    guard date != .distantFuture else { return "未设置日期" }
    if Calendar.current.isDateInToday(date) { return "今天" }
    if Calendar.current.isDateInTomorrow(date) { return "明天" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = "M月d日 EEEE"
    return formatter.string(from: date)
  }

  private static func compactDayHeader(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = Calendar.current.isDateInToday(date) ? "今天" : "M/d E"
    return formatter.string(from: date)
  }

  private static func displayDay(_ card: BoardCard) -> Date {
    let calendar = Calendar.current
    let start = card.planningStart.flatMap(parseDate)
    let due = card.dueAt.flatMap(parseDate)
    if let start, let due, !calendar.isDate(start, inSameDayAs: due) {
      return calendar.startOfDay(for: due)
    }
    return calendar.startOfDay(for: start ?? due ?? .distantFuture)
  }

  private static func laidOutEvents(_ cards: [BoardCard]) -> [CalendarTimelineEvent] {
    let calendar = Calendar.current
    var events = cards.compactMap { card -> CalendarTimelineEvent? in
      let start = card.planningStart.flatMap(parseDate)
      let due = card.dueAt.flatMap(parseDate)
      let crossesDay: Bool
      if let start, let due { crossesDay = !calendar.isDate(start, inSameDayAs: due) }
      else { crossesDay = false }
      guard let anchor = crossesDay ? due : (start ?? due) else { return nil }
      let components = calendar.dateComponents([.hour, .minute, .second], from: anchor)
      let minute = CGFloat((components.hour ?? 0) * 60 + (components.minute ?? 0))
        + CGFloat(components.second ?? 0) / 60
      let y = minute / 60 * hourHeight
      var height: CGFloat = 42
      if let start, let due, calendar.isDate(start, inSameDayAs: due) {
        height = max(42, CGFloat(due.timeIntervalSince(start) / 3600) * hourHeight)
      }
      return CalendarTimelineEvent(card: card, y: y, height: height, lane: 0, laneCount: 1,
        cluster: 0)
    }.sorted { $0.y == $1.y ? $0.height > $1.height : $0.y < $1.y }

    var laneEnds: [CGFloat] = []
    var cluster = -1
    var clusterEnd: CGFloat = -1
    var clusterMembers: [Int] = []
    func finishCluster() {
      guard !clusterMembers.isEmpty else { return }
      let count = max(1, clusterMembers.map { events[$0].lane }.max().map { $0 + 1 } ?? 1)
      for member in clusterMembers { events[member].laneCount = count }
      clusterMembers.removeAll(keepingCapacity: true)
    }
    for index in events.indices {
      if events[index].y >= clusterEnd {
        finishCluster()
        cluster += 1
        clusterEnd = -1
        laneEnds.removeAll(keepingCapacity: true)
      }
      let lane = laneEnds.firstIndex(where: { $0 <= events[index].y }) ?? laneEnds.count
      if lane == laneEnds.count { laneEnds.append(events[index].y + events[index].height) }
      else { laneEnds[lane] = events[index].y + events[index].height }
      events[index].lane = lane
      events[index].cluster = cluster
      clusterEnd = max(clusterEnd, events[index].y + events[index].height)
      clusterMembers.append(index)
    }
    finishCluster()
    return events
  }
}

private struct CalendarTimelineEvent {
  let card: BoardCard
  let y: CGFloat
  let height: CGFloat
  var lane: Int
  var laneCount: Int
  var cluster: Int
}

private struct CalendarEventSummary: View {
  let card: BoardCard

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 3) {
        Text(card.title).font(.caption.weight(.medium)).lineLimit(1)
        Spacer(minLength: 2)
        if let count = card.reminderCount, count > 0 {
          HStack(spacing: 1) {
            Image(systemName: "bell.fill")
            Text("\(count)")
          }
          .font(.system(size: 8, weight: .semibold))
          .foregroundStyle(.secondary)
          .accessibilityLabel("\(count) 个提醒")
        }
      }
      HStack(spacing: 3) {
        Text(time(card.planningStart)).frame(minWidth: 32, alignment: .leading)
        Text("–").foregroundStyle(.tertiary)
        Text(time(card.dueAt)).frame(minWidth: 32, alignment: .leading)
      }.font(.caption2).foregroundStyle(.secondary).lineLimit(1)
    }
    .padding(.horizontal, 5).padding(.vertical, 4)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
    .overlay(alignment: .leading) {
      RoundedRectangle(cornerRadius: 2).fill(Color.accentColor).frame(width: 3)
    }
  }

  private func time(_ value: String?) -> String {
    guard let value else { return " " }
    guard let date = WorkspaceTime.parse(value) else { return " " }
    let formatter = DateFormatter()
    formatter.dateFormat = "HH:mm"
    return formatter.string(from: date)
  }
}

private struct CalendarDayCardList: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let day: Date
  let projectIds: [String]
  let statuses: [String]
  let flaggedOnly: Bool
  @Environment(\.dismiss) private var dismiss
  @State private var cards: [BoardCard] = []
  @State private var cursor: GlobalCardPageCursor?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var selectedCard: BoardCard?

  var body: some View {
    NavigationStack {
      List {
        ForEach(cards, id: \.id) { card in
          Button { selectedCard = card } label: {
            CalendarEventSummary(card: card)
              .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
          }.buttonStyle(.plain)
        }
        if cursor != nil {
          ProgressView().frame(maxWidth: .infinity).task { await loadMore() }
        }
      }
      .navigationTitle(Self.title(day))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
      .overlay { if loading { ProgressView() } }
      .task { await reload() }
      .sheet(isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } })) {
        if let card = selectedCard {
          CardDetailSheet(model: model, card: card, kanbans: model.kanbans,
            presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
        }
      }
    }
  }

  @MainActor private func reload() async {
    loading = true
    defer { loading = false }
    guard let interval = Calendar.current.dateInterval(of: .day, for: day) else { return }
    let page = await model.loadCalendarPage(from: interval.start,
      to: interval.end.addingTimeInterval(-0.001), projectIds: projectIds,
      statuses: statuses, flaggedOnly: flaggedOnly)
    cards = page?.cards ?? []
    cursor = page?.nextCursor
  }

  @MainActor private func loadMore() async {
    guard !loadingMore, let cursor,
          let interval = Calendar.current.dateInterval(of: .day, for: day) else { return }
    loadingMore = true
    defer { loadingMore = false }
    guard let page = await model.loadCalendarPage(from: interval.start,
      to: interval.end.addingTimeInterval(-0.001), projectIds: projectIds,
      statuses: statuses, flaggedOnly: flaggedOnly, cursor: cursor) else { return }
    var known = Set(cards.map(\.id))
    cards.append(contentsOf: page.cards.filter { known.insert($0.id).inserted })
    self.cursor = page.nextCursor
  }

  private static func title(_ day: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = "M月d日 EEEE"
    return formatter.string(from: day)
  }
}

private struct PlanningDayGroup {
  let day: Date
  let cards: [BoardCard]
}

private struct ProjectTagViewManager: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let projectId: String
  @Binding var presented: Bool
  @State private var tags: [Tag] = []
  @State private var editingView: IOSProjectTagView?
  @State private var editorPresented = false
  @State private var pendingDelete: IOSProjectTagView?

  private var views: [IOSProjectTagView] {
    model.projectTagViewSettings[projectId]?.views ?? []
  }

  private var settings: IOSProjectTagViewSettings? {
    model.projectTagViewSettings[projectId]
  }

  var body: some View {
    NavigationStack {
      List {
        Section {
          builtInPinToggle("任务视图", keyPath: \.taskViewPinned)
          builtInPinToggle("状态视图", keyPath: \.statusViewPinned)
          builtInPinToggle("笔记视图", keyPath: \.notesViewPinned)
        } header: { Text("常驻视图") }
          footer: { Text("常驻视图显示在项目顶部的快捷栏中；至少保留一个内置视图。") }
        Section("项目收件箱") {
          Toggle("显示项目收件箱", isOn: Binding(
            get: { settings?.projectInboxVisible != false },
            set: { visible in
              Task { _ = await model.saveProjectInboxVisibility(
                projectId: projectId, visible: visible) }
            }
          ))
        }
        if views.isEmpty {
          VStack(spacing: 8) {
            Image(systemName: "tag").font(.title2).foregroundStyle(.secondary)
            Text("暂无自定义视图").font(.headline)
            Text("使用具有子标签的标签作为分类，生成标签组合视图。")
              .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
          }.frame(maxWidth: .infinity).padding(.vertical, 28)
        }
        ForEach(views) { view in
          Button {
            editingView = view
            editorPresented = true
          } label: {
            HStack {
              Image(systemName: "tag")
              VStack(alignment: .leading, spacing: 3) {
                Text(view.title).foregroundStyle(.primary)
                Text("\(view.categoryTagIds.count) 个标签分类")
                  .font(.caption).foregroundStyle(.secondary)
              }
              Spacer()
              Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
            }
          }
          .swipeActions {
            Button(role: .destructive) { pendingDelete = view } label: {
              Label("删除", systemImage: "trash")
            }
          }
        }
        .onMove(perform: moveViews)
      }
      .navigationTitle("视图管理")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("关闭") { presented = false } }
        ToolbarItem(placement: .secondaryAction) { EditButton() }
        ToolbarItem(placement: .primaryAction) {
          Button {
            editingView = nil
            editorPresented = true
          } label: { Image(systemName: "plus") }
        }
      }
      .task { tags = await model.loadTags() }
      .sheet(isPresented: $editorPresented) {
        ProjectTagViewEditor(tags: tags, value: editingView) { value in
          var next = views
          if let index = next.firstIndex(where: { $0.id == value.id }) { next[index] = value }
          else { next.append(value) }
          return await model.saveProjectTagViews(projectId: projectId, views: next)
        }
      }
      .confirmationDialog("确认删除自定义视图", isPresented: Binding(
        get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }
      ), titleVisibility: .visible) {
        Button("删除", role: .destructive) {
          guard let target = pendingDelete else { return }
          pendingDelete = nil
          Task { _ = await model.saveProjectTagViews(projectId: projectId,
            views: views.filter { $0.id != target.id }) }
        }
        Button("取消", role: .cancel) { pendingDelete = nil }
      } message: {
        Text("只删除视图配置，不会删除标签或卡片。")
      }
    }
  }

  private func moveViews(from offsets: IndexSet, to destination: Int) {
    var next = views
    next.move(fromOffsets: offsets, toOffset: destination)
    Task { _ = await model.saveProjectTagViews(projectId: projectId, views: next) }
  }

  private func builtInPinToggle(
    _ title: String, keyPath: KeyPath<IOSProjectTagViewSettings, Bool?>
  ) -> some View {
    let task = settings?.taskViewPinned ?? true
    let status = settings?.statusViewPinned ?? true
    let notes = settings?.notesViewPinned ?? true
    let current = settings?[keyPath: keyPath] ?? true
    return Toggle(title, isOn: Binding(
      get: { current },
      set: { enabled in
        let nextTask = keyPath == \.taskViewPinned ? enabled : task
        let nextStatus = keyPath == \.statusViewPinned ? enabled : status
        let nextNotes = keyPath == \.notesViewPinned ? enabled : notes
        guard nextTask || nextStatus || nextNotes else { return }
        Task { _ = await model.saveProjectViewPins(projectId: projectId,
          task: nextTask, status: nextStatus, notes: nextNotes) }
      }
    ))
  }
}

private struct ProjectTagViewEditor: View {
  @Environment(\.dismiss) private var dismiss
  let tags: [Tag]
  let value: IOSProjectTagView?
  let save: (IOSProjectTagView) async -> Bool
  @State private var title: String
  @State private var categoryIds: [String]
  @State private var statuses: Set<String>
  @State private var statusMappings: [String: String]
  @State private var pinned: Bool
  @State private var saving = false

  init(tags: [Tag], value: IOSProjectTagView?,
       save: @escaping (IOSProjectTagView) async -> Bool) {
    self.tags = tags
    self.value = value
    self.save = save
    _title = State(initialValue: value?.title ?? "新标签视图")
    _categoryIds = State(initialValue: value?.categoryTagIds ?? [])
    _statuses = State(initialValue: value == nil
      ? Set(["waiting", "staged", "in_progress", "done", "abandoned"])
      : Set((value?.statuses ?? [:]).compactMap { $0.value ? $0.key : nil }))
    _statusMappings = State(initialValue: value?.statusMappings ?? [:])
    _pinned = State(initialValue: value?.pinned ?? false)
  }

  private var categories: [Tag] {
    let parentIds = Set(tags.compactMap(\.parentId))
    return tags.filter { parentIds.contains($0.id) }
      .sorted { $0.sort == $1.sort ? $0.createdAt < $1.createdAt : $0.sort < $1.sort }
  }

  private let statusOptions: [(String, String)] = [
    ("waiting", "等待中"), ("staged", "未开始"), ("in_progress", "进行中"),
    ("done", "已完成"), ("abandoned", "已暂停")
  ]

  private struct MappingCombination: Identifiable {
    let id: String
    let title: String
  }

  private var mappingCombinations: [MappingCombination] {
    let dimensions: [(category: Tag, values: [Tag?])] = categoryIds.compactMap { categoryId in
      guard let category = tags.first(where: { $0.id == categoryId }) else { return nil }
      let values = tags.filter { $0.parentId == categoryId }
        .sorted { $0.sort == $1.sort ? $0.createdAt < $1.createdAt : $0.sort < $1.sort }
      guard !values.isEmpty else { return nil }
      return (category, [nil] + values.map(Optional.some))
    }
    guard dimensions.count == categoryIds.count else { return [] }
    let seed: [[Tag?]] = [[]]
    let combinations = dimensions.reduce(seed) { partial, dimension in
      Array(partial.flatMap { current in dimension.values.map { current + [$0] } }.prefix(120))
    }
    return combinations.map { values in
      MappingCombination(id: values.map { $0?.id ?? "unassigned" }.joined(separator: "|"),
        title: values.enumerated().map { index, value in
          value?.title ?? "无\(dimensions[index].category.title)标签"
        }.joined(separator: " · "))
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("视图名称") { TextField("视图名称", text: $title) }
        Section { Toggle("置顶视图", isOn: $pinned) }
        Section {
          if categories.isEmpty { Text("暂无包含子标签的标签分类").foregroundStyle(.secondary) }
          ForEach(categories, id: \.id) { category in
            Toggle(isOn: Binding(
              get: { categoryIds.contains(category.id) },
              set: { enabled in
                if enabled, !categoryIds.contains(category.id) { categoryIds.append(category.id) }
                else if !enabled { categoryIds.removeAll { $0 == category.id } }
              }
            )) {
              HStack {
                Text(category.title)
                if let index = categoryIds.firstIndex(of: category.id) {
                  Text("\(index + 1)").font(.caption2).foregroundStyle(.secondary)
                }
              }
            }
          }
        } header: { Text("标签分类（可多选）") }
          footer: { Text("选择顺序决定组合顺序；更深层的标签归入直属标签项。") }
        Section("卡片状态") {
          ForEach(statusOptions, id: \.0) { key, label in
            Toggle(label, isOn: Binding(
              get: { statuses.contains(key) },
              set: { enabled in
                if enabled { statuses.insert(key) } else { statuses.remove(key) }
              }
            ))
          }
        }
        if !mappingCombinations.isEmpty {
          Section {
            ForEach(mappingCombinations) { combination in
              Picker(combination.title, selection: Binding(
                get: { statusMappings[combination.id] ?? "" },
                set: { value in
                  if value.isEmpty { statusMappings.removeValue(forKey: combination.id) }
                  else { statusMappings[combination.id] = value }
                }
              )) {
                Text("不联动").tag("")
                Text("未开始").tag("staged")
                Text("进行中").tag("in_progress")
                Text("已完成").tag("done")
                Text("已暂停").tag("abandoned")
              }
            }
          } header: { Text("标签变化 · 自动设置状态") }
            footer: { Text("只在此视图中主动移动卡片并改变标签组合时生效。") }
        }
      }
      .navigationTitle(value == nil ? "新建自定义视图" : "编辑自定义视图")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("保存") { Task { await persist() } }
            .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              || categoryIds.isEmpty || statuses.isEmpty)
        }
      }
      .overlay { if saving { ProgressView() } }
    }
  }

  @MainActor private func persist() async {
    saving = true
    defer { saving = false }
    let statusValues = Dictionary(uniqueKeysWithValues: statusOptions.map { ($0.0, statuses.contains($0.0)) })
      .merging(["deleted": false]) { current, _ in current }
    let validCombinationIds = Set(mappingCombinations.map(\.id))
    let validMappings = statusMappings.filter { validCombinationIds.contains($0.key) }
    let updated = IOSProjectTagView(id: value?.id ?? UUID().uuidString.lowercased(),
      title: title.trimmingCharacters(in: .whitespacesAndNewlines), titleAutoGenerated: false,
      pinned: pinned, categoryTagIds: categoryIds, statuses: statusValues,
      mergeRepeats: false, statusMappings: validMappings,
      boardHeights: value?.categoryTagIds == categoryIds ? value?.boardHeights : [:],
      boardOrder: value?.categoryTagIds == categoryIds ? value?.boardOrder : [])
    if await save(updated) { dismiss() }
  }
}

private struct ProjectCustomTagView: View {
  private struct Dimension {
    let category: Tag
    let values: [Tag?]
    let allValueIds: [String]
    let descendantIdsByValue: [String: [String]]
  }

  private struct Combination: Identifiable {
    let values: [Tag?]
    let dimensions: [Dimension]
    var id: String { values.map { $0?.id ?? "unassigned" }.joined(separator: "|") }
    var title: String {
      values.enumerated().map { index, value in
        value?.title ?? "无\(dimensions[index].category.title)标签"
      }.joined(separator: " · ")
    }
    var tagGroups: [[String]] {
      values.enumerated().compactMap { index, value in
        value.flatMap { dimensions[index].descendantIdsByValue[$0.id] }
      }
    }
    var excludedTagGroups: [[String]] {
      values.enumerated().compactMap { index, value in value == nil ? dimensions[index].allValueIds : nil }
    }

  }

  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let projectId: String
  let config: IOSProjectTagView
  @State private var tags: [Tag] = []
  @State private var selectedCombinationId = ""
  @State private var cards: [BoardCard] = []
  @State private var cursor: GlobalCardPageCursor?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var selectedCard: BoardCard?
  @State private var movingCard: BoardCard?
  @State private var showingAddCard = false

  private var combinations: [Combination] {
    let dimensions = tagDimensions
    guard !dimensions.isEmpty, dimensions.allSatisfy({ $0.values.count > 1 }) else { return [] }
    let generated = dimensions.reduce([Combination(values: [], dimensions: dimensions)]) { partial, dimension in
      Array(partial.flatMap { item in
        dimension.values.map { Combination(values: item.values + [$0], dimensions: dimensions) }
      }.prefix(120))
    }
    let order = Dictionary(uniqueKeysWithValues: (config.boardOrder ?? []).enumerated().map { ($0.element, $0.offset) })
    return generated.enumerated().sorted { left, right in
      let leftOrder = order[virtualKanbanId(for: left.element)] ?? Int.max
      let rightOrder = order[virtualKanbanId(for: right.element)] ?? Int.max
      return leftOrder == rightOrder ? left.offset < right.offset : leftOrder < rightOrder
    }.map(\.element)
  }

  private func virtualKanbanId(for combination: Combination) -> String {
    if combination.values.count == 1 {
      return "__tag_view__:\(projectId):\(combination.id)"
    }
    let encoded = combination.values.map { value in
      (value?.id ?? "unassigned").addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "unassigned"
    }.joined(separator: "|")
    return "__tag_view__:\(projectId):combo:\(encoded)"
  }

  private var tagDimensions: [Dimension] {
    config.categoryTagIds.compactMap { categoryId in
      guard let category = tags.first(where: { $0.id == categoryId }) else { return nil }
      let values = tags.filter { $0.parentId == categoryId }
        .sorted { $0.sort == $1.sort ? $0.createdAt < $1.createdAt : $0.sort < $1.sort }
      let descendants = Dictionary(uniqueKeysWithValues: values.map { ($0.id, descendantTagIds(rootId: $0.id)) })
      let allValueIds = values.flatMap { descendants[$0.id] ?? [$0.id] }
      return Dimension(category: category, values: [nil] + values.map(Optional.some),
        allValueIds: Array(Set(allValueIds)), descendantIdsByValue: descendants)
    }
  }

  private func descendantTagIds(rootId: String) -> [String] {
    var result: [String] = []
    var pending = [rootId]
    while let next = pending.popLast() {
      guard !result.contains(next) else { continue }
      result.append(next)
      pending.append(contentsOf: tags.filter { $0.parentId == next }.map(\.id))
    }
    return result
  }

  private var selectedCombination: Combination? {
    combinations.first(where: { $0.id == selectedCombinationId }) ?? combinations.first
  }

  private var statuses: [String] {
    let order = ["waiting", "staged", "in_progress", "done", "abandoned"]
    let selected = order.filter { config.statuses[$0] != false }
    return selected.isEmpty ? order : selected
  }

  var body: some View {
    VStack(spacing: 0) {
      if !combinations.isEmpty { combinationSwitcher }
      Divider()
      List {
        if cards.isEmpty && !loading {
          Text(combinations.isEmpty ? "该视图的标签类别没有可用子标签" : "这个标签组合中没有卡片")
            .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
        }
        ForEach(cards, id: \.id) { card in
          YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
            Task { await model.toggleCardCompletion(card.id, sourceCard: card); await reload() }
          }, toggleFlagged: {
            Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await reload() }
          })
          .contentShape(Rectangle()).onTapGesture { selectedCard = card }
          .cardManagementMenu(card: card, edit: { selectedCard = card },
            toggleCompletion: { Task {
              await model.toggleCardCompletion(card.id, sourceCard: card); await reload()
            } }, toggleFlagged: { Task {
              _ = await model.toggleCardFlagged(card.id, sourceCard: card); await reload()
            } })
          .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button { movingCard = card } label: { Label("移动组合", systemImage: "tag") }
              .tint(.accentColor)
          }
        }
        if cursor != nil {
          ProgressView().frame(maxWidth: .infinity).task { await loadMore() }
        }
      }
      .refreshable { await refreshFromCloud(); await reload() }
    }
    .overlay { if loading { ProgressView() } }
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button { showingAddCard = true } label: { Image(systemName: "plus") }
          .disabled(selectedCombination == nil)
      }
    }
    .task(id: model.remoteChangeVersion) { await loadConfiguration() }
    .onChange(of: selectedCombinationId) { value in
      UserDefaults.standard.set(value, forKey: combinationPreferenceKey)
      Task { await reload() }
    }
    .sheet(isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } })) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
    .confirmationDialog("移动到标签组合", isPresented: Binding(
      get: { movingCard != nil }, set: { if !$0 { movingCard = nil } }
    ), titleVisibility: .visible) {
      if let card = movingCard {
        ForEach(combinations) { combination in
          Button(combination.title) {
            movingCard = nil
            Task { await move(card: card, to: combination) }
          }
        }
      }
      Button("取消", role: .cancel) { movingCard = nil }
    } message: {
      Text("只在这次移动确实改变标签组合时应用该组合的状态映射。")
    }
    .sheet(isPresented: $showingAddCard) {
      if let combination = selectedCombination {
        TagCombinationNewCardSheet(combinationTitle: combination.title) { title, content in
          let status = config.statusMappings?[combination.id].flatMap(CardStatus.init(rawValue:))
            ?? .inProgress
          let saved = await model.addTaskInTagCombination(title: title, content: content,
            projectId: projectId, tagIds: combination.values.compactMap { $0?.id }, status: status)
          if saved { await reload() }
          return saved
        }
      }
    }
  }

  private var combinationSwitcher: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(combinations) { combination in
          Button {
            selectedCombinationId = combination.id
          } label: {
            Text(combination.title).lineLimit(1).font(.subheadline)
              .foregroundStyle(combination.id == selectedCombination?.id ? Color.primary : Color.secondary)
              .padding(.horizontal, 11).frame(height: 34)
              .background(combination.id == selectedCombination?.id ? Color.accentColor.opacity(0.13) : .clear,
                in: Capsule())
              .overlay { Capsule().stroke(combination.id == selectedCombination?.id
                ? Color.accentColor.opacity(0.45) : Color.secondary.opacity(0.18)) }
          }.buttonStyle(.plain)
        }
      }.padding(.horizontal, 12).padding(.vertical, 9)
    }.background(.bar)
  }

  @MainActor private func loadConfiguration() async {
    tags = await model.loadTags()
    if selectedCombinationId.isEmpty {
      selectedCombinationId = UserDefaults.standard.string(forKey: combinationPreferenceKey) ?? ""
    }
    if !combinations.contains(where: { $0.id == selectedCombinationId }) {
      selectedCombinationId = combinations.first?.id ?? ""
    }
    await reload()
  }

  private var combinationPreferenceKey: String {
    "yishankanban.ios.tag-view-combination.\(projectId).\(config.id)"
  }

  @MainActor private func reload() async {
    guard let combination = selectedCombination else { cards = []; cursor = nil; return }
    loading = true; cursor = nil
    defer { loading = false }
    guard let page = await model.loadTagCombinationCards(tagGroups: combination.tagGroups,
      excludedTagGroups: combination.excludedTagGroups,
      projectId: projectId, statuses: statuses) else { return }
    cards = page.cards; cursor = page.nextCursor
  }

  @MainActor private func loadMore() async {
    guard !loadingMore, let cursor, let combination = selectedCombination else { return }
    loadingMore = true; defer { loadingMore = false }
    guard let page = await model.loadTagCombinationCards(tagGroups: combination.tagGroups,
      excludedTagGroups: combination.excludedTagGroups,
      projectId: projectId, statuses: statuses, cursor: cursor) else { return }
    let known = Set(cards.map(\.id))
    cards.append(contentsOf: page.cards.filter { !known.contains($0.id) })
    self.cursor = page.nextCursor
  }

  @MainActor private func move(card: BoardCard, to combination: Combination) async {
    let categoryTagIds = Set(tagDimensions.flatMap { [$0.category.id] + $0.allValueIds })
    var nextTagIds = card.tagIds.filter { !categoryTagIds.contains($0) }
    nextTagIds.append(contentsOf: combination.values.compactMap { $0?.id })
    nextTagIds = Array(Set(nextTagIds)).sorted()
    let currentTagIds = Array(Set(card.tagIds)).sorted()
    guard nextTagIds != currentTagIds else { return }
    let mappedStatus = config.statusMappings?[combination.id].flatMap(CardStatus.init(rawValue:))
    let saved = await model.updateCard(card.id, title: card.title, content: card.content,
      status: mappedStatus ?? card.status, flagged: card.flagged, tagIds: nextTagIds,
      sourceCard: card)
    if saved { await reload() }
  }
}

private struct TagCombinationNewCardSheet: View {
  @Environment(\.dismiss) private var dismiss
  let combinationTitle: String
  let save: (String, String) async -> Bool
  @State private var title = ""
  @State private var content = ""
  @State private var saving = false

  var body: some View {
    NavigationStack {
      Form {
        Section("标签组合") { Text(combinationTitle).foregroundStyle(.secondary) }
        Section("标题") { TextField("卡片标题", text: $title) }
        Section("内容") {
          TextEditor(text: $content).frame(minHeight: 120)
        }
      }
      .navigationTitle("添加卡片")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("添加") { Task { await persist() } }
            .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
      .overlay { if saving { ProgressView() } }
    }
  }

  @MainActor private func persist() async {
    saving = true
    defer { saving = false }
    if await save(title, content) { dismiss() }
  }
}

private struct ProjectStatusView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let projectId: String
  @State private var page: GlobalCardPage?
  @State private var selectedCard: BoardCard?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var statusesValue = "waiting,staged,in_progress,done,abandoned"
  @State private var mergeRepeats = true

  private let statuses: [(CardStatus, String)] = [
    (.staged, "未开始"), (.inProgress, "进行中"),
    (.done, "已完成"), (.abandoned, "已暂停")
  ]

  var body: some View {
    VStack(spacing: 0) {
      if !visibleKanbans.isEmpty { kanbanSwitcher }
      Divider()
      if visibleKanbans.isEmpty {
        VStack(spacing: 12) {
          Image(systemName: "rectangle.3.group").font(.system(size: 38)).foregroundStyle(.secondary)
          Text("没有看板").font(.title3.bold())
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        TabView(selection: kanbanSelection) {
          ForEach(visibleKanbans, id: \.id) { kanban in
            statusList(for: kanban).tag(kanban.id)
          }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .background(Color.secondary.opacity(0.035))
      }
    }
    .navigationTitle("状态视图")
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Menu {
          ForEach(statusFilterOptions, id: \.id) { option in
            Button("\(selectedStatuses.contains(option.id) ? "✓ " : "")\(option.title)") {
              toggleStatus(option.id)
            }
          }
          Divider()
          Toggle("合并重复", isOn: Binding(
            get: { mergeRepeats },
            set: { enabled in
              mergeRepeats = enabled
              Task { _ = await model.saveProjectStatusViewMergeRepeats(
                projectId: projectId, enabled: enabled) }
            }
          ))
        } label: {
          Image(systemName: selectedStatuses.count == statusFilterOptions.count && !mergeRepeats
            ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
      }
    }
    .overlay { if loading { ProgressView() } }
    .task(id: projectId) {
      statusesValue = UserDefaults.standard.string(forKey: statusPreferenceKey)
        ?? "waiting,staged,in_progress,done,abandoned"
      mergeRepeats = model.projectTagViewSettings[projectId]?.statusViewWaitingMergeRepeats != false
    }
    .task(id: "\(projectId)|\(statusesValue)|\(mergeRepeats)|\(model.remoteChangeVersion)") {
      await reload()
    }
    .onChange(of: configuredMergeRepeats) { mergeRepeats = $0 }
    .onChange(of: projectInboxVisible) { _ in ensureVisibleKanbanSelection() }
    .onChange(of: model.kanbans.map(\.id)) { _ in ensureVisibleKanbanSelection() }
    .sheet(isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: { Task { await reload() } }) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: page?.boards ?? model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
  }

  private var projectInboxVisible: Bool {
    model.projectTagViewSettings[projectId]?.projectInboxVisible != false
  }

  private var visibleKanbans: [KanbanShell] {
    let projectKanbans = model.kanbans.filter { $0.projectId == projectId }
    return projectInboxVisible ? projectKanbans
      : projectKanbans.filter { !$0.id.hasPrefix("__yishankanban_project_inbox__:") }
  }

  private var kanbanSelection: Binding<String> {
    Binding(get: {
      model.selectedKanbanId.flatMap { selected in
        visibleKanbans.contains(where: { $0.id == selected }) ? selected : nil
      } ?? visibleKanbans.first?.id ?? ""
    }, set: { id in
      guard !id.isEmpty, id != model.selectedKanbanId else { return }
      Task { await model.selectKanban(id) }
    })
  }

  private var kanbanSwitcher: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(visibleKanbans, id: \.id) { kanban in
            Button { Task { await model.selectKanban(kanban.id) } } label: {
              HStack(spacing: 6) {
                Circle().fill(Color.yishankanban(hex: kanban.color)).frame(width: 7, height: 7)
                Text(kanban.displayTitle).lineLimit(1)
                Text("\(kanban.cardCount)").font(.caption2).foregroundStyle(.secondary)
              }
              .font(.subheadline.weight(kanban.id == model.selectedKanbanId ? .semibold : .regular))
              .foregroundStyle(kanban.id == model.selectedKanbanId ? Color.primary : Color.secondary)
              .padding(.horizontal, 11).frame(height: 34)
              .background(kanban.id == model.selectedKanbanId
                ? Color.accentColor.opacity(0.13) : Color.clear, in: Capsule())
              .overlay {
                Capsule().stroke(kanban.id == model.selectedKanbanId
                  ? Color.accentColor.opacity(0.45) : Color.secondary.opacity(0.18), lineWidth: 1)
              }
            }
            .buttonStyle(.plain)
            .id(kanban.id)
          }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
      }
      .onChange(of: model.selectedKanbanId) { id in
        guard let id else { return }
        withAnimation(.easeInOut(duration: 0.22)) { proxy.scrollTo(id, anchor: .center) }
      }
    }
    .background(.bar)
  }

  private func ensureVisibleKanbanSelection() {
    if let selected = model.selectedKanbanId,
       visibleKanbans.contains(where: { $0.id == selected }) { return }
    if let first = visibleKanbans.first {
      Task { await model.selectKanban(first.id) }
    } else {
      model.clearKanbanSelection()
    }
  }

  private func statusList(for kanban: KanbanShell) -> some View {
    let cards = page?.cards.filter { $0.boardId == kanban.id } ?? []
    return List {
      if let waiting = page?.statusCounts?.waiting, waiting > 0 {
        Section("项目等待中 · \(waiting)") {
          Text("等待状态由开始时间、依赖关系或顺序执行动态产生，卡片仍保留在其执行状态分组中。")
            .font(.caption).foregroundStyle(.secondary)
        }
      }
      if cards.isEmpty && !loading {
        Text("此看板没有符合条件的卡片").foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
      }
      ForEach(statuses, id: \.0) { status, title in
        let statusCards = cards.filter { $0.status == status }
        if !statusCards.isEmpty {
          Section("\(title) · \(statusCards.count)") {
            ForEach(statusCards, id: \.id) { card in
              YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
                Task {
                  await model.toggleCardCompletion(card.id, sourceCard: card)
                  await reload()
                }
              }, toggleFlagged: {
                Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await reload() }
              })
              .contentShape(Rectangle()).onTapGesture { selectedCard = card }
              .cardManagementMenu(card: card, edit: { selectedCard = card },
                toggleCompletion: { Task {
                  await model.toggleCardCompletion(card.id, sourceCard: card)
                  await reload()
                } }, toggleFlagged: { Task {
                  _ = await model.toggleCardFlagged(card.id, sourceCard: card)
                  await reload()
                } })
            }
          }
        }
      }
      if page?.nextCursor != nil {
        ProgressView().frame(maxWidth: .infinity).task { await loadMore() }
      }
    }
    .refreshable { await refreshFromCloud(); await reload() }
  }

  @MainActor private func reload() async {
    loading = true
    page = await model.loadProjectStatusCards(projectId: projectId,
      statuses: selectedStatuses, mergeWaitingRepeats: mergeRepeats)
    loading = false
  }

  @MainActor private func loadMore() async {
    guard !loadingMore, let cursor = page?.nextCursor else { return }
    loadingMore = true
    defer { loadingMore = false }
    guard let next = await model.loadProjectStatusCards(projectId: projectId,
      statuses: selectedStatuses, mergeWaitingRepeats: mergeRepeats, cursor: cursor) else { return }
    page = mergeGlobalCardPages(page, next)
  }

  private func statusCount(_ status: CardStatus) -> Int64 {
    guard let counts = page?.statusCounts else { return Int64(page?.cards.filter { $0.status == status }.count ?? 0) }
    switch status {
    case .staged: return counts.staged
    case .inProgress: return counts.in_progress
    case .done: return counts.done
    case .abandoned: return counts.abandoned
    case .deleted: return 0
    }
  }

  private var statusFilterOptions: [(id: String, title: String)] {
    [("waiting", "等待中"), ("staged", "未开始"), ("in_progress", "进行中"),
      ("done", "已完成"), ("abandoned", "已暂停")]
  }
  private var selectedStatuses: [String] {
    let values = Set(statusesValue.split(separator: ",").map(String.init))
    return statusFilterOptions.map { $0.id }.filter { values.contains($0) }
  }
  private func toggleStatus(_ id: String) {
    var values = Set(selectedStatuses)
    if values.contains(id) {
      if values.count > 1 { values.remove(id) }
    } else { values.insert(id) }
    statusesValue = statusFilterOptions.map { $0.id }.filter { values.contains($0) }.joined(separator: ",")
    UserDefaults.standard.set(statusesValue, forKey: statusPreferenceKey)
  }

  private var statusPreferenceKey: String { "yishankanban.ios.status.statuses.\(projectId)" }
  private var configuredMergeRepeats: Bool {
    model.projectTagViewSettings[projectId]?.statusViewWaitingMergeRepeats != false
  }
}

private struct TagListView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var tags: [Tag] = []
  @State private var query = ""
  @State private var loading = false
  @State private var showingEditor = false
  @State private var editingTag: Tag?
  @State private var deletingTag: Tag?

  private var filteredTags: [Tag] {
    guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return tags }
    return tags.filter { $0.title.localizedCaseInsensitiveContains(query) }
  }

  var body: some View {
    NavigationStack {
      List {
        if filteredTags.isEmpty && !loading {
          Text(query.isEmpty ? "暂无 Tag" : "没有匹配的 Tag")
            .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
        }
        ForEach(filteredTags, id: \.id) { tag in
          HStack(spacing: 8) {
            NavigationLink {
              TagCardListView(model: model, tag: tag)
            } label: {
              HStack(spacing: 8) {
                Image(systemName: "tag")
                Text(tag.title)
              }
              .padding(.leading, CGFloat(tagDepth(tag)) * 16)
            }
            Menu {
              Button("重命名 Tag") { editingTag = tag; showingEditor = true }
              Button("删除 Tag", role: .destructive) { deletingTag = tag }
            } label: { Image(systemName: "ellipsis").frame(width: 30, height: 30) }
          }
        }
      }
      .navigationTitle("Tag")
      .searchable(text: $query, prompt: "搜索 Tag")
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          Button { editingTag = nil; showingEditor = true } label: { Image(systemName: "plus") }
        }
      }
      .overlay { if loading { ProgressView() } }
      .task(id: model.remoteChangeVersion) { await reload() }
      .refreshable { await refreshFromCloud(); await reload() }
      .sheet(isPresented: $showingEditor, onDismiss: { Task { await reload() } }) {
        TagEditorSheet(model: model, tag: editingTag, tags: tags, presented: $showingEditor)
      }
      .confirmationDialog("确认删除 Tag", isPresented: Binding(
        get: { deletingTag != nil }, set: { if !$0 { deletingTag = nil } }), titleVisibility: .visible) {
          Button("删除", role: .destructive) {
            guard let tag = deletingTag else { return }
            deletingTag = nil
            Task { if await model.deleteTag(tag) { await reload() } }
          }
          Button("取消", role: .cancel) { deletingTag = nil }
        } message: { Text("删除 Tag 不会删除使用它的卡片。") }
    }
  }

  @MainActor private func reload() async {
    loading = true
    tags = await model.loadTags()
    loading = false
  }

  private func tagDepth(_ tag: Tag) -> Int {
    let byId = Dictionary(uniqueKeysWithValues: tags.map { ($0.id, $0) })
    var parentId = tag.parentId
    var visited = Set<String>()
    var depth = 0
    while let id = parentId, let parent = byId[id], visited.insert(id).inserted, depth < 6 {
      depth += 1
      parentId = parent.parentId
    }
    return depth
  }
}

private struct TagEditorSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tag: Tag?
  let tags: [Tag]
  @Binding var presented: Bool
  @State private var title: String
  @State private var parentId: String
  @State private var saving = false

  init(model: YishanKanbanWorkspaceModel, tag: Tag?, tags: [Tag], presented: Binding<Bool>) {
    self.model = model
    self.tag = tag
    self.tags = tags
    _presented = presented
    _title = State(initialValue: tag?.title ?? "")
    _parentId = State(initialValue: tag?.parentId ?? "")
  }

  var body: some View {
    NavigationStack {
      Form {
        TextField("Tag 名称", text: $title)
        if tag == nil {
          Picker("上级 Tag", selection: $parentId) {
            Text("无").tag("")
            ForEach(tags, id: \.id) { Text($0.title).tag($0.id) }
          }
        }
      }
      .navigationTitle(tag == nil ? "新增 Tag" : "重命名 Tag")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false } }
        ToolbarItem(placement: .confirmationAction) {
          Button("保存") {
            saving = true
            Task {
              let saved = if let tag { await model.renameTag(tag, title: title) }
                else { await model.createTag(title: title, parentId: parentId.isEmpty ? nil : parentId,
                  sort: Double(tags.count)) }
              saving = false
              if saved { presented = false }
            }
          }.disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
    }
  }
}

private struct TagSelectionSheet: View {
  let tags: [Tag]
  @Binding var selection: Set<String>
  @Binding var presented: Bool
  @State private var query = ""

  private var filteredTags: [Tag] {
    guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return tags }
    return tags.filter { $0.title.localizedCaseInsensitiveContains(query) }
  }

  var body: some View {
    NavigationStack {
      List(filteredTags, id: \.id) { tag in
        Button {
          if selection.contains(tag.id) { selection.remove(tag.id) } else { selection.insert(tag.id) }
        } label: {
          HStack {
            Text(tag.title).foregroundStyle(.primary)
            Spacer()
            if selection.contains(tag.id) { Image(systemName: "checkmark").foregroundStyle(.tint) }
          }.contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
      .searchable(text: $query, prompt: "搜索 Tag")
      .navigationTitle("选择 Tag")
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("完成") { presented = false } }
      }
    }
  }
}

private struct ProjectNotesView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let projectId: String
  var initialNoteId: String? = nil
  @State private var page: GlobalCardPage?
  @State private var selectedNote: BoardCard?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var query = ""
  @State private var showingNewNote = false
  @State private var newNoteTitle = ""
  @State private var newNoteKanbanId: String?
  @State private var newNoteParentId: String?
  @State private var showingNewDirectory = false
  @State private var newDirectoryTitle = ""
  @State private var newDirectoryKanbanId: String?
  @State private var newDirectoryParentId: String?
  @State private var workspaceEditor: WorkspaceEditorTarget?
  @State private var deletingKanban: KanbanShell?
  @State private var movingEntry: BoardCard?
  @State private var renamingEntry: BoardCard?
  @State private var renameEntryTitle = ""
  @State private var deletingEntry: BoardCard?
  @State private var temporarilyVisibleContainerIds = Set<String>()
  @State private var kanbanIdsBeforeEditor = Set<String>()
  @State private var collapsedDirectoryIds = Set<String>()

  private var filteredEntries: [BoardCard] {
    let entries = page?.cards ?? []
    let normalizedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
    var visibleIds: Set<String>
    if normalizedQuery.isEmpty {
      visibleIds = Set(entries.map(\.id))
    } else {
      visibleIds = Set(entries.filter {
        $0.title.localizedCaseInsensitiveContains(normalizedQuery)
          || $0.content.localizedCaseInsensitiveContains(normalizedQuery)
      }.map(\.id))
      includeAncestors(of: visibleIds, entries: entries, in: &visibleIds)
    }
    if hideEmptyContainers {
      let noteIds = Set(entries.filter { visibleIds.contains($0.id) && $0.cardType == .note }.map(\.id))
      var noteTreeIds = noteIds
      includeAncestors(of: noteIds, entries: entries, in: &noteTreeIds)
      noteTreeIds.formUnion(temporarilyVisibleContainerIds)
      includeAncestors(of: temporarilyVisibleContainerIds, entries: entries, in: &noteTreeIds)
      visibleIds.formIntersection(noteTreeIds)
    }
    return entries.filter { visibleIds.contains($0.id) }
  }

  private var groupedNotes: [(KanbanShell, [BoardCard])] {
    let byKanban = Dictionary(grouping: filteredEntries, by: \.boardId)
    return (page?.boards ?? model.kanbans)
      .map { kanban in (kanban, orderedOutline(byKanban[kanban.id] ?? [])) }
      .filter { !hideEmptyContainers || !$0.1.isEmpty || temporarilyVisibleContainerIds.contains($0.0.id) }
  }

  private var hideEmptyContainers: Bool {
    model.projectTagViewSettings[projectId]?.notesHideEmptyContainers == true
  }

  var body: some View {
    List {
      if filteredEntries.isEmpty && !loading {
        Text(query.isEmpty ? "项目中没有活动笔记" : "没有匹配的笔记")
          .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
      }
      ForEach(groupedNotes, id: \.0.id) { kanban, notes in
        Section {
          if notes.isEmpty {
            Button("添加笔记到此看板", systemImage: "plus") {
              prepareNewNote(kanbanId: kanban.id)
            }.foregroundStyle(.secondary)
          }
          ForEach(notes, id: \.id) { entry in
            if entry.cardType == .directory || entry.isDirectory {
              Button {
                if collapsedDirectoryIds.contains(entry.id) {
                  collapsedDirectoryIds.remove(entry.id)
                } else {
                  collapsedDirectoryIds.insert(entry.id)
                }
              } label: {
                HStack(alignment: .center, spacing: 9) {
                  Image(systemName: collapsedDirectoryIds.contains(entry.id)
                    ? "chevron.right" : "chevron.down")
                    .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                  Image(systemName: "folder").foregroundStyle(.tint)
                  Text(entry.title).font(.body.weight(.semibold)).foregroundStyle(.primary)
                  Spacer()
                }
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .padding(.leading, CGFloat(noteDepth(entry, among: notes)) * 18)
              .padding(.vertical, 4)
              .contextMenu {
                Button("添加子笔记", systemImage: "note.text.badge.plus") {
                  prepareNewNote(kanbanId: entry.boardId, parentId: entry.id)
                }
                Button("添加子目录", systemImage: "folder.badge.plus") {
                  prepareNewDirectory(kanbanId: entry.boardId, parentId: entry.id)
                }
                Button("移动目录", systemImage: "folder") { movingEntry = entry }
                Button("上移", systemImage: "arrow.up") { moveEntry(entry, offset: -1) }
                  .disabled(!canMoveEntry(entry, offset: -1))
                Button("下移", systemImage: "arrow.down") { moveEntry(entry, offset: 1) }
                  .disabled(!canMoveEntry(entry, offset: 1))
                Button("重命名目录", systemImage: "pencil") {
                  renameEntryTitle = entry.title
                  renamingEntry = entry
                }
                Divider()
                Button("删除目录", systemImage: "trash", role: .destructive) {
                  deletingEntry = entry
                }
              }
            } else {
              Button { selectedNote = entry } label: {
                HStack(alignment: .top, spacing: 11) {
                  Image(systemName: "note.text").foregroundStyle(.tint).padding(.top, 2)
                  VStack(alignment: .leading, spacing: 4) {
                    Text(entry.title).font(.body.weight(.medium)).foregroundStyle(.primary)
                    if !entry.content.isEmpty {
                      Text(entry.content).font(.caption).foregroundStyle(.secondary).lineLimit(3)
                    }
                  }
                }
                .padding(.leading, CGFloat(noteDepth(entry, among: notes)) * 18)
                .padding(.vertical, 4)
              }
              .buttonStyle(.plain)
              .contextMenu {
                Button("添加子笔记", systemImage: "note.text.badge.plus") {
                  prepareNewNote(kanbanId: entry.boardId, parentId: entry.id)
                }
                Button("移动笔记", systemImage: "folder") { movingEntry = entry }
                Button("上移", systemImage: "arrow.up") { moveEntry(entry, offset: -1) }
                  .disabled(!canMoveEntry(entry, offset: -1))
                Button("下移", systemImage: "arrow.down") { moveEntry(entry, offset: 1) }
                  .disabled(!canMoveEntry(entry, offset: 1))
                Button("重命名笔记", systemImage: "pencil") {
                  renameEntryTitle = entry.title
                  renamingEntry = entry
                }
                Divider()
                Button("删除笔记", systemImage: "trash", role: .destructive) {
                  deletingEntry = entry
                }
              }
            }
          }
        } header: {
          HStack {
            Text(kanban.displayTitle)
            Spacer()
            if !kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
              Menu {
                Button("重命名看板") {
                  temporarilyVisibleContainerIds.insert(kanban.id)
                  workspaceEditor = .renameKanban(kanban)
                }
                Button("归档看板") {
                  Task { if await model.setKanbanLifecycle(kanban, deleted: false) { await reload() } }
                }
                Button("删除看板", role: .destructive) { deletingKanban = kanban }
              } label: { Image(systemName: "ellipsis") }
            }
          }
        }
      }
      if page?.nextCursor != nil {
        ProgressView().frame(maxWidth: .infinity).task { await loadMore() }
      }
    }
    .navigationTitle("笔记视图")
    .searchable(text: $query, prompt: "查找笔记")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Menu {
          Button("添加笔记", systemImage: "note.text.badge.plus") {
            prepareNewNote(kanbanId: preferredNoteKanbanId)
          }
          Button("添加看板", systemImage: "rectangle.3.group.badge.plus") {
            kanbanIdsBeforeEditor = Set((page?.boards ?? model.kanbans).map(\.id))
            workspaceEditor = .createKanban
          }
          Button("添加目录", systemImage: "folder.badge.plus") {
            prepareNewDirectory(kanbanId: preferredNoteKanbanId)
          }
          Divider()
          Button {
            Task {
              _ = await model.saveProjectNotesHideEmptyContainers(
                projectId: projectId, hidden: !hideEmptyContainers)
            }
          } label: {
            Label("隐藏空看板", systemImage: hideEmptyContainers ? "checkmark" : "rectangle")
          }
        } label: { Image(systemName: "plus") }
      }
    }
    .overlay { if loading { ProgressView() } }
    .task(id: "\(projectId)|\(model.remoteChangeVersion)") { await reload() }
    .refreshable { await refreshFromCloud(); await reload() }
    .sheet(isPresented: Binding(get: { selectedNote != nil }, set: { if !$0 { selectedNote = nil } }),
      onDismiss: { Task { await reload() } }) {
      if let note = selectedNote {
        CardDetailSheet(model: model, card: note, kanbans: page?.boards ?? model.kanbans,
          presented: Binding(get: { selectedNote != nil }, set: { if !$0 { selectedNote = nil } }))
      }
    }
    .sheet(item: $workspaceEditor, onDismiss: { Task { await finishWorkspaceEditor() } }) { target in
      WorkspaceEntityEditor(model: model, target: target,
        presented: Binding(get: { workspaceEditor != nil }, set: { if !$0 { workspaceEditor = nil } }))
    }
    .sheet(isPresented: Binding(get: { movingEntry != nil }, set: { if !$0 { movingEntry = nil } })) {
      if let entry = movingEntry {
        HierarchyMoveSheet(model: model, entry: entry, kanbans: page?.boards ?? model.kanbans,
          notes: page?.cards ?? []) {
            movingEntry = nil
            Task { await reload() }
          }
      }
    }
    .confirmationDialog("确认删除看板", isPresented: Binding(
      get: { deletingKanban != nil }, set: { if !$0 { deletingKanban = nil } }), titleVisibility: .visible) {
        Button("删除", role: .destructive) {
          guard let kanban = deletingKanban else { return }
          deletingKanban = nil
          Task { if await model.setKanbanLifecycle(kanban, deleted: true) { await reload() } }
        }
        Button("取消", role: .cancel) { deletingKanban = nil }
      } message: { Text("看板及其中的内容会移到已删除，可在数据管理中恢复。") }
    .alert("新增笔记", isPresented: $showingNewNote) {
      TextField("笔记标题", text: $newNoteTitle)
      Button("取消", role: .cancel) {}
      Button("创建") {
        let title = newNoteTitle
        Task {
          guard let kanbanId = newNoteKanbanId ?? preferredNoteKanbanId,
                let note = await model.addNote(
                  title: title, kanbanId: kanbanId, parentId: newNoteParentId) else { return }
          await reload()
          selectedNote = note
        }
      }.disabled(newNoteTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    } message: {
      Text(newNoteParentId == nil
        ? "新笔记会放入所选看板，并直接使用块编辑文档格式。"
        : "新笔记会成为当前笔记的子笔记，并直接使用块编辑文档格式。")
    }
    .alert("新增目录", isPresented: $showingNewDirectory) {
      TextField("目录名称", text: $newDirectoryTitle)
      Button("取消", role: .cancel) {}
      Button("创建") {
        let title = newDirectoryTitle
        Task {
          guard let kanbanId = newDirectoryKanbanId ?? preferredNoteKanbanId,
                let directory = await model.addDirectory(title: title, kanbanId: kanbanId,
                  parentId: newDirectoryParentId) else { return }
          temporarilyVisibleContainerIds.insert(directory.id)
          await reload()
        }
      }.disabled(newDirectoryTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    } message: {
      Text(newDirectoryParentId == nil ? "目录会放入所选看板。" : "目录会放在当前目录下面。")
    }
    .alert(renamingEntryIsDirectory ? "重命名目录" : "重命名笔记", isPresented: Binding(
      get: { renamingEntry != nil }, set: { if !$0 { renamingEntry = nil } })) {
        TextField(renamingEntryIsDirectory ? "目录名称" : "笔记标题", text: $renameEntryTitle)
        Button("取消", role: .cancel) { renamingEntry = nil }
        Button("保存") {
          guard let entry = renamingEntry else { return }
          let title = renameEntryTitle
          renamingEntry = nil
          if entry.cardType == .directory || entry.isDirectory {
            temporarilyVisibleContainerIds.insert(entry.id)
          }
          Task {
            if await model.updateCard(entry.id, title: title, content: entry.content,
              status: entry.status, flagged: entry.flagged, sourceCard: entry) {
              await reload()
            }
          }
        }.disabled(renameEntryTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      } message: { Text("名称会同步到其他设备。") }
    .confirmationDialog(deletingEntryIsDirectory ? "确认删除目录" : "确认删除笔记", isPresented: Binding(
      get: { deletingEntry != nil }, set: { if !$0 { deletingEntry = nil } }),
      titleVisibility: .visible) {
        Button("删除", role: .destructive) {
          guard let entry = deletingEntry else { return }
          deletingEntry = nil
          Task {
            if await model.deleteCard(entry.id, sourceCard: entry) { await reload() }
          }
        }
        Button("取消", role: .cancel) { deletingEntry = nil }
      } message: {
        Text(deletingEntryIsDirectory
          ? "目录及其后代会进入已删除，可在数据管理中恢复。"
          : "笔记会进入已删除，可在数据管理中恢复。")
      }
  }

  @MainActor private func reload() async {
    loading = true
    page = await model.loadProjectNotes(projectId: projectId)
    if selectedNote == nil, let initialNoteId {
      if let resident = page?.cards.first(where: { $0.id == initialNoteId }) { selectedNote = resident }
      else { selectedNote = await model.loadCardEntity(initialNoteId) }
    }
    loading = false
  }

  @MainActor private func loadMore() async {
    guard !loadingMore, let cursor = page?.nextCursor else { return }
    loadingMore = true
    defer { loadingMore = false }
    guard let next = await model.loadProjectNotes(projectId: projectId, cursor: cursor) else { return }
    page = mergeGlobalCardPages(page, next)
  }

  @MainActor private func finishWorkspaceEditor() async {
    await reload()
    guard !kanbanIdsBeforeEditor.isEmpty else { return }
    let currentIds = Set((page?.boards ?? model.kanbans).map(\.id))
    temporarilyVisibleContainerIds.formUnion(currentIds.subtracting(kanbanIdsBeforeEditor))
    kanbanIdsBeforeEditor = []
  }

  private var preferredNoteKanbanId: String? {
    let boards = page?.boards ?? model.kanbans
    return boards.first(where: { $0.id.hasPrefix("__yishankanban_project_inbox__:") })?.id ?? boards.first?.id
  }

  private var renamingEntryIsDirectory: Bool {
    renamingEntry.map { $0.cardType == .directory || $0.isDirectory } == true
  }

  private var deletingEntryIsDirectory: Bool {
    deletingEntry.map { $0.cardType == .directory || $0.isDirectory } == true
  }

  private func prepareNewNote(kanbanId: String?, parentId: String? = nil) {
    if let parentId { collapsedDirectoryIds.remove(parentId) }
    newNoteKanbanId = kanbanId
    newNoteParentId = parentId
    newNoteTitle = ""
    showingNewNote = true
  }

  private func prepareNewDirectory(kanbanId: String?, parentId: String? = nil) {
    if let parentId { collapsedDirectoryIds.remove(parentId) }
    newDirectoryKanbanId = kanbanId
    newDirectoryParentId = parentId
    newDirectoryTitle = ""
    showingNewDirectory = true
  }

  private func includeAncestors(of ids: Set<String>, entries: [BoardCard], in result: inout Set<String>) {
    let byId = Dictionary(uniqueKeysWithValues: entries.map { ($0.id, $0) })
    for id in ids {
      var parentId = byId[id]?.parentId
      var visited = Set<String>()
      while let current = parentId, let parent = byId[current], visited.insert(current).inserted {
        result.insert(current)
        parentId = parent.parentId
      }
    }
  }

  private func orderedOutline(_ entries: [BoardCard]) -> [BoardCard] {
    let ids = Set(entries.map(\.id))
    let children = Dictionary(grouping: entries, by: { $0.parentId })
    func sorted(_ values: [BoardCard]) -> [BoardCard] {
      values.sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
    }
    var result: [BoardCard] = []
    var visited = Set<String>()
    func append(_ entry: BoardCard) {
      guard visited.insert(entry.id).inserted else { return }
      result.append(entry)
      if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
         collapsedDirectoryIds.contains(entry.id) { return }
      for child in sorted(children[entry.id] ?? []) { append(child) }
    }
    for root in sorted(entries.filter { $0.parentId == nil || !ids.contains($0.parentId!) }) { append(root) }
    for orphan in sorted(entries) { append(orphan) }
    return result
  }

  private func noteDepth(_ note: BoardCard, among notes: [BoardCard]) -> Int {
    let byId = Dictionary(uniqueKeysWithValues: notes.map { ($0.id, $0) })
    var parentId = note.parentId
    var visited = Set([note.id])
    var depth = 0
    while let id = parentId, let parent = byId[id], visited.insert(id).inserted {
      depth += 1
      parentId = parent.parentId
    }
    return min(depth, 8)
  }

  private func siblings(of entry: BoardCard) -> [BoardCard] {
    (page?.cards ?? []).filter { $0.boardId == entry.boardId && $0.parentId == entry.parentId }
      .sorted { $0.sort == $1.sort ? $0.id < $1.id : $0.sort < $1.sort }
  }

  private func canMoveEntry(_ entry: BoardCard, offset: Int) -> Bool {
    let values = siblings(of: entry)
    guard let index = values.firstIndex(where: { $0.id == entry.id }) else { return false }
    return values.indices.contains(index + offset)
  }

  private func moveEntry(_ entry: BoardCard, offset: Int) {
    let values = siblings(of: entry)
    guard let index = values.firstIndex(where: { $0.id == entry.id }),
          values.indices.contains(index + offset) else { return }
    let destinationIndex = index + offset
    let newSort: Double
    if offset < 0 {
      let target = values[destinationIndex]
      newSort = destinationIndex > 0
        ? (values[destinationIndex - 1].sort + target.sort) / 2
        : target.sort - 1
    } else {
      let target = values[destinationIndex]
      newSort = destinationIndex + 1 < values.count
        ? (target.sort + values[destinationIndex + 1].sort) / 2
        : target.sort + 1
    }
    Task {
      if await model.moveCard(entry.id, to: entry.boardId, parentId: entry.parentId,
        sort: newSort, sourceCard: entry) { await reload() }
    }
  }
}

private struct HierarchyMoveSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let entry: BoardCard
  let kanbans: [KanbanShell]
  let notes: [BoardCard]
  let onComplete: () -> Void
  @State private var kanbanId: String
  @State private var parentId: String
  @State private var saving = false

  init(model: YishanKanbanWorkspaceModel, entry: BoardCard, kanbans: [KanbanShell],
       notes: [BoardCard], onComplete: @escaping () -> Void) {
    self.model = model
    self.entry = entry
    self.kanbans = kanbans
    self.notes = notes
    self.onComplete = onComplete
    _kanbanId = State(initialValue: entry.boardId)
    _parentId = State(initialValue: entry.parentId ?? "")
  }

  private var invalidParentIds: Set<String> {
    var result = Set([entry.id])
    var changed = true
    while changed {
      changed = false
      for candidate in notes where candidate.parentId.map(result.contains) == true {
        if result.insert(candidate.id).inserted { changed = true }
      }
    }
    return result
  }

  private var availableParents: [BoardCard] {
    notes.filter {
      $0.boardId == kanbanId && !invalidParentIds.contains($0.id)
        && (!(entry.cardType == .directory || entry.isDirectory)
          || $0.cardType == .directory || $0.isDirectory)
    }
  }

  private var isDirectory: Bool { entry.cardType == .directory || entry.isDirectory }

  var body: some View {
    NavigationStack {
      Form {
        Picker("看板", selection: $kanbanId) {
          ForEach(kanbans, id: \.id) { Text($0.displayTitle).tag($0.id) }
        }
        Picker(isDirectory ? "上级目录" : "上级笔记或目录", selection: $parentId) {
          Text("无（看板根层级）").tag("")
          ForEach(availableParents, id: \.id) { Text($0.title).tag($0.id) }
        }
      }
      .navigationTitle(isDirectory ? "移动目录" : "移动笔记")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { onComplete() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("移动") {
            saving = true
            Task {
              let success = await model.moveCard(entry.id, to: kanbanId,
                parentId: parentId.isEmpty ? nil : parentId, sourceCard: entry)
              saving = false
              if success { onComplete() }
            }
          }.disabled(saving || kanbanId.isEmpty)
        }
      }
      .onChange(of: kanbanId) { _ in
        if !parentId.isEmpty && !availableParents.contains(where: { $0.id == parentId }) {
          parentId = ""
        }
      }
    }
    .presentationDetents([.medium, .large])
  }
}

private struct TagCardListView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tag: Tag
  @State private var page: GlobalCardPage?
  @State private var selectedCard: BoardCard?
  @State private var loading = false
  @State private var loadingMore = false
  @AppStorage("yishankanban.ios.tag.project-id") private var selectedProjectId = ""
  @AppStorage("yishankanban.ios.tag.statuses") private var statusesValue = "waiting,staged,in_progress,done,abandoned"

  var body: some View {
    List {
      if page?.cards.isEmpty == true && !loading {
        Text("该 Tag 下没有卡片").foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
      }
      ForEach(page?.cards ?? [], id: \.id) { card in
        YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
          Task {
            await model.toggleCardCompletion(card.id, sourceCard: card)
            await reload()
          }
        }, toggleFlagged: {
          Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await reload() }
        })
        .contentShape(Rectangle()).onTapGesture { selectedCard = card }
        .cardManagementMenu(card: card, edit: { selectedCard = card },
          toggleCompletion: { Task {
            await model.toggleCardCompletion(card.id, sourceCard: card)
            await reload()
          } }, toggleFlagged: { Task {
            _ = await model.toggleCardFlagged(card.id, sourceCard: card)
            await reload()
          } })
      }
      if page?.nextCursor != nil {
        ProgressView().frame(maxWidth: .infinity).task { await loadMore() }
      }
    }
    .navigationTitle(tag.title)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Menu {
          Section("项目") {
            Button(selectedProjectId.isEmpty ? "✓ 全部项目" : "全部项目") { selectedProjectId = "" }
            ForEach(model.projects, id: \.id) { project in
              Button("\(selectedProjectId == project.id ? "✓ " : "")\(project.title)") {
                selectedProjectId = project.id
              }
            }
          }
          Section("状态") {
            ForEach(statusOptions, id: \.id) { option in
              Button("\(selectedStatuses.contains(option.id) ? "✓ " : "")\(option.title)") {
                toggleStatus(option.id)
              }
            }
          }
        } label: {
          Image(systemName: selectedProjectId.isEmpty && selectedStatuses.count == statusOptions.count
            ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
      }
    }
    .overlay { if loading { ProgressView() } }
    .task(id: "\(tag.id)|\(selectedProjectId)|\(statusesValue)|\(model.remoteChangeVersion)") { await reload() }
    .refreshable { await refreshFromCloud(); await reload() }
    .sheet(isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: { Task { await reload() } }) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: page?.boards ?? model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
  }

  @MainActor private func reload() async {
    loading = true
    page = await model.loadTagCards(tagId: tag.id,
      projectId: selectedProjectId.isEmpty ? nil : selectedProjectId, statuses: selectedStatuses)
    loading = false
  }

  @MainActor private func loadMore() async {
    guard !loadingMore, let cursor = page?.nextCursor else { return }
    loadingMore = true
    defer { loadingMore = false }
    guard let next = await model.loadTagCards(tagId: tag.id,
      projectId: selectedProjectId.isEmpty ? nil : selectedProjectId,
      statuses: selectedStatuses, cursor: cursor) else { return }
    page = mergeGlobalCardPages(page, next)
  }

  private var statusOptions: [(id: String, title: String)] {
    [("waiting", "等待中"), ("staged", "未开始"), ("in_progress", "进行中"),
      ("done", "已完成"), ("abandoned", "已暂停")]
  }
  private var selectedStatuses: [String] {
    let values = Set(statusesValue.split(separator: ",").map(String.init))
    return statusOptions.map { $0.id }.filter { values.contains($0) }
  }
  private func toggleStatus(_ id: String) {
    var values = Set(selectedStatuses)
    if values.contains(id) {
      if values.count > 1 { values.remove(id) }
    } else { values.insert(id) }
    statusesValue = statusOptions.map { $0.id }.filter { values.contains($0) }.joined(separator: ",")
  }
}

private func mergeGlobalCardPages(_ current: GlobalCardPage?, _ next: GlobalCardPage) -> GlobalCardPage {
  guard let current else { return next }
  var cardIds = Set(current.cards.map(\.id))
  let cards = current.cards + next.cards.filter { cardIds.insert($0.id).inserted }
  var boardIds = Set(current.boards.map(\.id))
  let boards = current.boards + next.boards.filter { boardIds.insert($0.id).inserted }
  return GlobalCardPage(cards: cards, boards: boards, total: next.total,
    nextCursor: next.nextCursor, statusCounts: next.statusCounts ?? current.statusCounts,
    calendarDayCounts: next.calendarDayCounts ?? current.calendarDayCounts)
}

private struct HabitListView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var page: HabitPage?
  @State private var loading = false
  @State private var showingEditor = false
  @State private var editingHabit: HabitWithStats?
  @State private var deletingHabit: HabitWithStats?
  @State private var checkingHabit: HabitWithStats?
  @AppStorage("ios.habits.statisticsRange") private var statisticsRangeValue = IOSHabitStatisticsRange.all.rawValue

  var body: some View {
    NavigationStack {
      List {
        if let page, page.habits.isEmpty && !loading {
          Text("暂无习惯").foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        ForEach(page?.habits ?? [], id: \.id) { habit in
          let completed = todayCheckin(for: habit.id)?.completed == true
          HStack(spacing: 12) {
            Button {
              if habit.kind == "boolean" {
                Task { if await model.setHabitCompleted(habit, completed: !completed) { await reload() } }
              } else {
                checkingHabit = habit
              }
            } label: {
              Image(systemName: completed ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(completed ? Color.accentColor : Color.secondary)
            }.buttonStyle(.plain)
            Button {
              editingHabit = habit
              showingEditor = true
            } label: {
              VStack(alignment: .leading, spacing: 4) {
                Text(habit.title).foregroundStyle(.primary)
                Text(statisticsRange.summary(for: habit))
                  .font(.caption).foregroundStyle(.secondary)
                  .lineLimit(2)
              }
            }.buttonStyle(.plain)
            Spacer()
            if habit.targetValue > 1 {
              Text("\(habit.targetValue, specifier: "%g") \(habit.unit)")
                .font(.caption).foregroundStyle(.secondary)
            }
            Menu {
              Button("编辑习惯") { editingHabit = habit; showingEditor = true }
              Button("归档习惯") {
                Task { if await model.setHabitLifecycle(habit, archived: true) { await reload() } }
              }
              Button("删除习惯", role: .destructive) { deletingHabit = habit }
            } label: {
              Image(systemName: "ellipsis").frame(width: 30, height: 30)
            }
          }
        }
      }
      .navigationTitle("习惯")
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Menu {
            Picker("统计时间范围", selection: $statisticsRangeValue) {
              ForEach(IOSHabitStatisticsRange.allCases) { range in
                Text(range.title).tag(range.rawValue)
              }
            }
          } label: {
            Label(statisticsRange.title, systemImage: "calendar.badge.clock")
          }
        }
        ToolbarItem(placement: .primaryAction) {
          Button { editingHabit = nil; showingEditor = true } label: { Image(systemName: "plus") }
        }
      }
      .overlay { if loading { ProgressView() } }
      .task(id: "\(model.remoteChangeVersion)|\(statisticsRangeValue)") { await reload() }
      .refreshable { await refreshFromCloud(); await reload() }
      .sheet(isPresented: $showingEditor, onDismiss: { Task { await reload() } }) {
        HabitEditorSheet(model: model, habit: editingHabit, projects: model.projects,
          presented: $showingEditor)
      }
      .sheet(isPresented: Binding(get: { checkingHabit != nil }, set: { if !$0 { checkingHabit = nil } }),
        onDismiss: { Task { await reload() } }) {
        if let habit = checkingHabit {
          HabitCheckinSheet(model: model, habit: habit, checkin: todayCheckin(for: habit.id),
            presented: Binding(get: { checkingHabit != nil }, set: { if !$0 { checkingHabit = nil } }))
        }
      }
      .confirmationDialog("确认删除习惯", isPresented: Binding(
        get: { deletingHabit != nil }, set: { if !$0 { deletingHabit = nil } }), titleVisibility: .visible) {
          Button("删除", role: .destructive) {
            guard let habit = deletingHabit else { return }
            deletingHabit = nil
            Task { if await model.setHabitLifecycle(habit, archived: false) { await reload() } }
          }
          Button("取消", role: .cancel) { deletingHabit = nil }
        } message: {
          Text("习惯会移到已删除，打卡记录会保留。")
        }
    }
  }

  @MainActor private func reload() async {
    loading = true
    page = await model.loadHabits(statisticsRange: statisticsRange)
    loading = false
  }

  private var statisticsRange: IOSHabitStatisticsRange {
    IOSHabitStatisticsRange(rawValue: statisticsRangeValue) ?? .all
  }

  private func todayCheckin(for habitId: String) -> HabitCheckin? {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    let today = formatter.string(from: Date())
    return page?.checkins.first { $0.habitId == habitId && $0.date == today }
  }
}

private struct HabitCheckinSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let habit: HabitWithStats
  let checkin: HabitCheckin?
  @Binding var presented: Bool
  @State private var value: Double
  @State private var note: String
  @State private var saving = false

  init(model: YishanKanbanWorkspaceModel, habit: HabitWithStats, checkin: HabitCheckin?,
       presented: Binding<Bool>) {
    self.model = model
    self.habit = habit
    self.checkin = checkin
    _presented = presented
    _value = State(initialValue: checkin?.value ?? habit.targetValue)
    _note = State(initialValue: checkin?.note ?? "")
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("今日进度") {
          TextField("完成值", value: $value, format: .number)
            .keyboardType(.decimalPad)
          LabeledContent("目标", value: "\(String(format: "%g", habit.targetValue)) \(habit.unit)")
          TextField("备注（可选）", text: $note, axis: .vertical).lineLimit(2...5)
        }
        if checkin != nil {
          Section {
            Button("清除今日记录", role: .destructive) { save(value: 0, note: "") }
          }
        }
      }
      .navigationTitle(habit.title)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false } }
        ToolbarItem(placement: .confirmationAction) {
          Button("保存") { save(value: value, note: note) }.disabled(saving || value < 0)
        }
      }
    }
    .interactiveDismissDisabled(saving)
  }

  private func save(value: Double, note: String) {
    saving = true
    Task {
      if await model.setHabitCheckin(habit, value: value,
        note: note.trimmingCharacters(in: .whitespacesAndNewlines)) { presented = false }
      saving = false
    }
  }
}

private struct HabitEditorSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let habit: HabitWithStats?
  let projects: [Project]
  @Binding var presented: Bool
  @State private var title: String
  @State private var kind: String
  @State private var targetValue: Double
  @State private var unit: String
  @State private var projectId: String
  @State private var schedule: String
  @State private var weekdays: Set<Int64>
  @State private var monthDays: Set<Int64>
  @State private var startDate: Date
  @State private var hasEndDate: Bool
  @State private var endDate: Date
  @State private var saving = false

  init(model: YishanKanbanWorkspaceModel, habit: HabitWithStats?, projects: [Project],
       presented: Binding<Bool>) {
    self.model = model
    self.habit = habit
    self.projects = projects
    _presented = presented
    _title = State(initialValue: habit?.title ?? "")
    _kind = State(initialValue: habit?.kind ?? "boolean")
    _targetValue = State(initialValue: habit?.targetValue ?? 1)
    _unit = State(initialValue: habit?.unit ?? "")
    _projectId = State(initialValue: habit?.projectId ?? "")
    let savedWeekdays = Set(habit?.weekdays ?? [0, 1, 2, 3, 4, 5, 6])
    let savedMonthDays = Set(habit?.monthDays ?? [])
    _schedule = State(initialValue: !savedMonthDays.isEmpty ? "monthly"
      : savedWeekdays == Set((0...6).map(Int64.init)) ? "daily" : "weekly")
    _weekdays = State(initialValue: savedWeekdays)
    _monthDays = State(initialValue: savedMonthDays)
    _startDate = State(initialValue: Self.parseDay(habit?.startDate) ?? Date())
    let savedEnd = Self.parseDay(habit?.endDate)
    _hasEndDate = State(initialValue: savedEnd != nil)
    _endDate = State(initialValue: savedEnd ?? Date())
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("习惯") {
          TextField("习惯名称", text: $title)
          Picker("执行方式", selection: $kind) {
            Text("每日一次").tag("boolean")
            Text("每日计数").tag("count")
            Text("每日计量").tag("duration")
          }
          if kind != "boolean" {
            TextField("目标值", value: $targetValue, format: .number)
            if kind == "duration" {
              TextField("计量单位", text: $unit)
            }
          }
          Picker("所属项目", selection: $projectId) {
            Text("不关联项目").tag("")
            ForEach(projects, id: \.id) { Text($0.title).tag($0.id) }
          }
        }
        Section("执行日期") {
          Picker("周期", selection: $schedule) {
            Text("每天").tag("daily")
            Text("每周").tag("weekly")
            Text("每月").tag("monthly")
          }.pickerStyle(.segmented)
          if schedule == "weekly" { weekdayControls }
          if schedule == "monthly" { monthDayControls }
          DatePicker("开始日期", selection: $startDate, displayedComponents: .date)
          Toggle("设置结束日期", isOn: $hasEndDate)
          if hasEndDate { DatePicker("结束日期", selection: $endDate, in: startDate..., displayedComponents: .date) }
          if !scheduleIsValid {
            Text("请至少选择一个执行日期。")
              .font(.caption).foregroundStyle(.red)
          }
        }
      }
      .navigationTitle(habit == nil ? "添加习惯" : "编辑习惯")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false } }
        ToolbarItem(placement: .confirmationAction) {
          Button("保存") { save() }
            .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              || kind == "duration" && unit.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              || !scheduleIsValid)
        }
      }
    }
  }

  private func save() {
    saving = true
    let normalizedKind = kind == "boolean" ? "boolean" : kind
    let normalizedUnit = normalizedKind == "count" ? "次"
      : normalizedKind == "duration" ? unit.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    let input = HabitInput(title: title.trimmingCharacters(in: .whitespacesAndNewlines),
      kind: normalizedKind, targetValue: normalizedKind == "boolean" ? 1 : max(1, targetValue),
      unit: normalizedUnit, color: habit?.color ?? "#4f9688",
      weekdays: schedule == "daily" ? Array(0...6).map(Int64.init)
        : schedule == "weekly" ? weekdays.sorted() : [],
      monthDays: schedule == "monthly" ? monthDays.sorted() : [],
      startDate: Self.day(startDate), endDate: hasEndDate ? Self.day(endDate) : nil,
      projectId: projectId.isEmpty ? nil : projectId)
    Task {
      let saved = if let habit { await model.updateHabit(habit, input: input) }
        else { await model.createHabit(input) }
      saving = false
      if saved { presented = false }
    }
  }

  private var scheduleIsValid: Bool {
    (schedule != "weekly" || !weekdays.isEmpty) && (schedule != "monthly" || !monthDays.isEmpty)
  }

  private var weekdayControls: some View {
    let labels = ["日", "一", "二", "三", "四", "五", "六"]
    return HStack(spacing: 5) {
      ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
        Button(label) {
          let day = Int64(index)
          if weekdays.contains(day) { weekdays.remove(day) } else { weekdays.insert(day) }
        }.buttonStyle(.bordered).tint(weekdays.contains(Int64(index)) ? .accentColor : .secondary)
      }
    }
  }

  private var monthDayControls: some View {
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5), count: 7), spacing: 5) {
      ForEach(1...31, id: \.self) { value in
        Button("\(value)") {
          let day = Int64(value)
          if monthDays.contains(day) { monthDays.remove(day) } else { monthDays.insert(day) }
        }.buttonStyle(.bordered).tint(monthDays.contains(Int64(value)) ? .accentColor : .secondary)
      }
    }
  }

  private static func day(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.string(from: date)
  }

  private static func parseDay(_ value: String?) -> Date? {
    guard let value else { return nil }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    return formatter.date(from: value)
  }
}

private struct WorkspaceStatisticsView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var summary: WorkspaceSummary?
  @State private var projectStatistics: IOSProjectStatistics?
  @AppStorage("yishankanban.ios.statistics.project-id") private var projectId = ""
  @State private var loading = false

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 18) {
          Picker("项目", selection: $projectId) {
            ForEach(model.projects, id: \.id) { Text($0.title).tag($0.id) }
          }.pickerStyle(.menu).frame(maxWidth: .infinity, alignment: .leading)
          LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 14) {
            metric(title: "项目", value: summary?.projectCount, symbol: "folder")
            metric(title: "看板", value: summary?.boardCount, symbol: "rectangle.3.group")
            metric(title: "卡片", value: summary?.cardCount, symbol: "square.stack.3d.up")
            metric(title: "等待", value: projectStatistics?.statusCounts.waiting, symbol: "hourglass")
            metric(title: "未开始", value: projectStatistics?.statusCounts.staged, symbol: "circle")
            metric(title: "进行中", value: projectStatistics?.statusCounts.in_progress, symbol: "play.circle")
            metric(title: "已完成", value: projectStatistics?.statusCounts.done, symbol: "checkmark.circle")
            metric(title: "已暂停", value: projectStatistics?.statusCounts.abandoned, symbol: "minus.circle")
          }
          if let statistics = projectStatistics {
            HStack(spacing: 14) {
              focusMetric(title: "专注时长", value: "\(Int(statistics.focusMinutes.rounded())) 分钟", symbol: "timer")
              focusMetric(title: "番茄", value: pomodoroText(statistics.pomodoroCount), symbol: "stopwatch")
            }
          }
        }.padding()
      }
      .navigationTitle("统计")
      .overlay { if loading { ProgressView() } }
      .task(id: model.remoteChangeVersion) {
        if projectId.isEmpty || !model.projects.contains(where: { $0.id == projectId }) {
          projectId = model.selectedProjectId ?? model.projects.first?.id ?? ""
        }
        await reload()
      }
      .task(id: projectId) { await reloadProject() }
      .refreshable { await refreshFromCloud(); await reload() }
    }
  }

  private func focusMetric(title: String, value: String, symbol: String) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Image(systemName: symbol).foregroundStyle(.tint)
      Text(value).font(.headline)
      Text(title).font(.caption).foregroundStyle(.secondary)
    }.frame(maxWidth: .infinity, minHeight: 100, alignment: .leading)
      .padding(14).background(Color.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
  }

  private func pomodoroText(_ value: Double) -> String {
    if value == 0 { return "0" }
    if value < 0.1 { return "<0.1" }
    return String(format: "%.1f", value)
  }

  private func metric(title: String, value: Int64?, symbol: String) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      Image(systemName: symbol).foregroundStyle(.tint)
      Text(value.map(String.init) ?? "—").font(.system(size: 30, weight: .semibold, design: .rounded))
      Text(title).font(.subheadline).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, minHeight: 120, alignment: .leading)
    .padding(16).background(Color.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
  }

  @MainActor private func reload() async {
    loading = true
    summary = await model.loadWorkspaceSummary()
    if !projectId.isEmpty { projectStatistics = await model.loadProjectStatistics(projectId: projectId) }
    loading = false
  }

  @MainActor private func reloadProject() async {
    guard !projectId.isEmpty else { projectStatistics = nil; return }
    projectStatistics = await model.loadProjectStatistics(projectId: projectId)
  }
}

private struct SyncConflictListView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var page: IOSSyncConflictPage?
  @State private var resolvingId: String?
  @State private var loading = false
  @State private var pendingConflict: IOSSyncConflictItem?
  @State private var pendingUseRemote = false
  @State private var status: IOSSyncStatus?

  var body: some View {
    List {
      if let status {
        Section("同步队列") {
          LabeledContent("待上传", value: String(status.pendingUploadCount))
          LabeledContent("待应用下载", value: String(status.downloadedPendingCount))
          LabeledContent("正在重试", value: String(status.retryingCount))
          LabeledContent("未解决冲突", value: String(status.unresolvedConflictCount))
          if let error = status.lastError, !error.isEmpty {
            Label(error, systemImage: "exclamationmark.triangle")
              .font(.footnote).foregroundStyle(.orange)
          }
        }
      }
      if page?.items.isEmpty == true && !loading {
        VStack(spacing: 8) {
          Image(systemName: "checkmark.icloud").font(.title).foregroundStyle(.secondary)
          Text("没有同步冲突").font(.headline)
          Text("Mac 与 iPhone 的数据修改没有需要人工选择的冲突。")
            .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }.frame(maxWidth: .infinity).padding(.vertical, 28)
      }
      ForEach(page?.items ?? [], id: \.id) { conflict in
        VStack(alignment: .leading, spacing: 9) {
          HStack {
            Text(conflict.entityTitle.isEmpty ? conflict.entityId : conflict.entityTitle).font(.headline)
            Spacer()
            Text(entityName(conflict.entityType)).font(.caption).foregroundStyle(.secondary)
          }
          if !conflict.conflictingFields.isEmpty {
            Text("冲突字段：\(conflict.conflictingFields.joined(separator: "、"))")
              .font(.caption).foregroundStyle(.secondary)
          }
          if let local = conflict.localPreview, !local.isEmpty {
            preview(title: "本机", value: local)
          }
          if let remote = conflict.remotePreview, !remote.isEmpty {
            preview(title: "远端", value: remote)
          }
          HStack {
            Button("保留本机") { pendingConflict = conflict; pendingUseRemote = false }
              .buttonStyle(.bordered).disabled(resolvingId != nil)
            Button("使用远端") { pendingConflict = conflict; pendingUseRemote = true }
              .buttonStyle(.borderedProminent).disabled(resolvingId != nil)
            if resolvingId == conflict.id { ProgressView().controlSize(.small) }
          }
        }.padding(.vertical, 5)
      }
    }
    .navigationTitle("同步冲突")
    .overlay { if loading { ProgressView() } }
    .task(id: model.remoteChangeVersion) { await reload() }
    .refreshable { await refreshFromCloud(); await reload() }
    .confirmationDialog(pendingUseRemote ? "确认使用远端版本" : "确认保留本机版本",
      isPresented: Binding(get: { pendingConflict != nil }, set: { if !$0 { pendingConflict = nil } }),
      titleVisibility: .visible) {
        Button(pendingUseRemote ? "使用远端" : "保留本机",
          role: pendingUseRemote ? .destructive : nil) {
          guard let conflict = pendingConflict else { return }
          let useRemote = pendingUseRemote
          pendingConflict = nil
          Task { await resolve(conflict.id, useRemote: useRemote) }
        }
        Button("取消", role: .cancel) { pendingConflict = nil }
      } message: {
        Text(pendingUseRemote
          ? "远端内容会覆盖这条数据的本机冲突字段，此操作不能通过撤销恢复。"
          : "本机内容会作为最终版本继续同步到其他设备。")
      }
  }

  private func preview(title: String, value: String) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(title).font(.caption.bold()).foregroundStyle(.secondary)
      Text(value).font(.caption).lineLimit(4)
    }
    .padding(8).frame(maxWidth: .infinity, alignment: .leading)
    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
  }

  @MainActor private func reload() async {
    loading = true
    async let statusResult = model.loadSyncStatus()
    async let pageResult = model.loadSyncConflicts()
    status = await statusResult
    page = await pageResult
    loading = false
  }

  @MainActor private func resolve(_ id: String, useRemote: Bool) async {
    resolvingId = id
    if await model.resolveSyncConflict(id: id, useRemote: useRemote) { await reload() }
    resolvingId = nil
  }

  private func entityName(_ type: String) -> String {
    switch type {
    case "project": return "项目"
    case "board": return "看板"
    case "card": return "卡片"
    case "reminder_settings": return "提醒设置"
    case "note_document", "note_block": return "笔记"
    case "tag": return "Tag"
    case "habit", "habit_checkin": return "习惯"
    default: return type
    }
  }
}

private struct DataManagementView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let locateType: String
  let locateId: String
  @State private var lifecycle: String
  @State private var page: DataManagementPage?
  @State private var loading = false
  @State private var requestedLimit = 60
  @State private var permanentlyDeleting: DataManagementRecord?

  init(model: YishanKanbanWorkspaceModel, initialLifecycle: String = "archived",
       locateType: String = "", locateId: String = "") {
    self.model = model
    self.locateType = locateType
    self.locateId = locateId
    _lifecycle = State(initialValue: initialLifecycle)
  }

  var body: some View {
    List {
      Section {
        Picker("类型", selection: $lifecycle) {
          Text("已归档").tag("archived")
          Text("已删除").tag("deleted")
        }.pickerStyle(.segmented)
      }
      if page?.records.isEmpty == true && !loading {
        Text(lifecycle == "archived" ? "没有已归档数据" : "没有已删除数据")
          .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
      }
      if let located = page?.located,
         !(page?.records.contains(where: { $0.type == located.type && $0.id == located.id }) ?? false) {
        Section("定位结果") { managementRow(located) }
      }
      ForEach(page?.records ?? [], id: \.id) { record in
        managementRow(record)
      }
      if Int64(page?.records.count ?? 0) < (page?.total ?? 0) {
        ProgressView().frame(maxWidth: .infinity).task { await loadMore() }
      }
    }
    .navigationTitle("数据管理")
    .overlay { if loading { ProgressView() } }
    .task(id: "\(lifecycle)|\(model.remoteChangeVersion)") { requestedLimit = 60; await reload() }
    .refreshable { await refreshFromCloud(); await reload() }
    .confirmationDialog("确认永久删除\(permanentlyDeleting.map { typeName($0.type) } ?? "项目")", isPresented: Binding(
      get: { permanentlyDeleting != nil }, set: { if !$0 { permanentlyDeleting = nil } }),
      titleVisibility: .visible) {
        Button("永久删除", role: .destructive) {
          guard let record = permanentlyDeleting else { return }
          permanentlyDeleting = nil
          Task { if await model.permanentlyDeleteManagementRecord(record) { await reload() } }
        }
        Button("取消", role: .cancel) { permanentlyDeleting = nil }
      } message: { Text("永久删除后无法恢复。") }
  }

  @ViewBuilder private func managementRow(_ record: DataManagementRecord) -> some View {
    VStack(alignment: .leading, spacing: 6) {
          HStack {
            Text(typeName(record.type)).font(.caption).foregroundStyle(.secondary)
            Text(record.title).font(.body.weight(.medium))
            Spacer()
            if supportsRestore(record) {
              Menu {
                Button("恢复") { Task {
                  if await model.restoreManagementRecord(record) { await reload() }
                } }
                if supportsPermanentDeletion(record) {
                  Button("永久删除", role: .destructive) { permanentlyDeleting = record }
                }
              } label: { Image(systemName: "ellipsis").frame(width: 30, height: 30) }
            }
          }
          if !record.projectName.isEmpty || !record.boardName.isEmpty {
            Text([record.projectName, record.boardName].filter { !$0.isEmpty }.joined(separator: " / "))
              .font(.caption).foregroundStyle(.secondary)
          }
          Text("\(lifecycle == "archived" ? "归档时间" : "删除时间")：\(displayDate(record.changedAt))")
            .font(.caption2).foregroundStyle(.secondary)
    }.padding(.vertical, 3)
  }

  @MainActor private func reload() async {
    loading = true
    page = await model.loadDataManagement(lifecycle: lifecycle, limit: requestedLimit,
      locateType: locateType, locateId: locateId)
    loading = false
  }

  @MainActor private func loadMore() async {
    guard !loading else { return }
    requestedLimit += 60
    await reload()
  }

  private func typeName(_ type: String) -> String {
    switch type {
    case "project": return "项目"
    case "board": return "看板"
    case "tag": return "Tag"
    case "habit": return "习惯"
    case "note", "note_document", "note_block": return "笔记"
    case "card": return "卡片"
    default: return "卡片"
    }
  }

  private func supportsRestore(_ record: DataManagementRecord) -> Bool {
    ["project", "board", "card", "tag", "habit"].contains(record.type)
  }

  private func supportsPermanentDeletion(_ record: DataManagementRecord) -> Bool {
    ["project", "board", "card", "tag", "habit"].contains(record.type)
  }

  private func displayDate(_ raw: String) -> String {
    guard let date = WorkspaceTime.parse(raw) else { return raw }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = "yyyy年M月d日 HH:mm:ss"
    return formatter.string(from: date)
  }
}

private struct YishanKanbanTaskRow: View {
  private enum DetailPopover: String, Identifiable { case waiting, recurrence; var id: String { rawValue } }
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let toggleCompletion: () -> Void
  let toggleFlagged: () -> Void
  @State private var detailPopover: DetailPopover?
  @AppStorage("yishankanban.ios.display.compact-cards") private var compactCards = false
  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      Button(action: toggleCompletion) {
        Image(systemName: card.status == .done ? "checkmark.circle.fill" : "circle")
          .foregroundStyle(card.status == .done ? .green : .secondary)
      }.buttonStyle(.plain)
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text(card.title).font(.body.weight(.medium))
          if isWaiting {
            Button { detailPopover = .waiting } label: {
              Image(systemName: "hourglass").font(.caption).foregroundStyle(.yellow)
            }.buttonStyle(.plain).accessibilityLabel("查看等待原因")
          }
          if card.repeatInstance || card.generatedByRuleId != nil {
            Button { detailPopover = .recurrence } label: {
              Image(systemName: "arrow.triangle.2.circlepath").font(.caption).foregroundStyle(.tint)
            }.buttonStyle(.plain).accessibilityLabel("查看重复实例信息")
          }
        }
        if (card.repeatInstance || card.generatedByRuleId != nil),
           let instanceId = YishanKanbanWorkspaceModel.recurrenceInstanceId(card: card) {
          Text(instanceId)
            .font(.caption)
            .foregroundStyle(.secondary)
            .accessibilityLabel("重复任务实例")
        }
        if !card.content.isEmpty { Text(card.content).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
      }
      Spacer(minLength: 4)
      if IOSCardActionPolicy.canToggleImportance(card) {
        Button(action: toggleFlagged) {
          Image(systemName: card.flagged ? "flag.fill" : "flag")
            .font(.body)
            .foregroundStyle(card.flagged ? .orange : .secondary)
            .frame(width: 30, height: 30)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(card.flagged ? "取消重要" : "标记为重要")
      }
    }
    .padding(.vertical, compactCards ? 0 : 4)
    .popover(item: $detailPopover) { kind in
      VStack(alignment: .leading, spacing: 8) {
        if kind == .waiting {
          Label("等待中", systemImage: "hourglass").font(.headline)
          ForEach(waitingReasons, id: \.self) { reason in
            Text(reason).font(.subheadline)
          }
        } else {
          Label("重复任务实例", systemImage: "arrow.triangle.2.circlepath").font(.headline)
          Text("这张卡片由重复规则自动生成，不能脱离所属规则单独移动。")
            .font(.subheadline)
          if let details = model.recurrenceDetailsByCardId[card.id] {
            VStack(alignment: .leading, spacing: 3) {
              Text("对应重复规则卡片").font(.caption).foregroundStyle(.secondary)
              Text(details.rulePath).font(.subheadline.weight(.semibold))
              Text("触发实例").font(.caption).foregroundStyle(.secondary).padding(.top, 3)
              Text(details.triggerAt.flatMap(Self.parseDate).map(Self.display) ?? "未知")
                .font(.subheadline.weight(.semibold))
            }
          } else {
            Text("正在加载重复规则信息…").font(.caption).foregroundStyle(.secondary)
          }
        }
      }.padding().frame(maxWidth: 320, alignment: .leading)
    }
    .task(id: "\(card.id)|\(card.recordVersion ?? 0)|\(model.remoteChangeVersion)") {
      model.enqueueWaitingReasonLoad(for: card)
    }
  }

  private var futureStart: Date? {
    guard let raw = card.availableAt, let date = Self.parseDate(raw), date > Date() else { return nil }
    return date
  }
  private var waitingReasons: [String] { model.waitingReasonsByCardId[card.id] ?? [] }
  private var isWaiting: Bool { !waitingReasons.isEmpty }
  private static func parseDate(_ raw: String) -> Date? {
    return WorkspaceTime.parse(raw)
  }
  private static func display(_ date: Date) -> String {
    let formatter = DateFormatter(); formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = "yyyy年M月d日 HH:mm"
    return formatter.string(from: date)
  }
}

#if os(iOS)
@MainActor
private final class IOSBlockNoteEditorBridge: ObservableObject {
  weak var webView: WKWebView?

  func snapshot() async -> [String: JSONValue]? {
    guard let webView else { return nil }
    do {
      let result = try await webView.evaluateJavaScript("JSON.stringify(doc)")
      guard let raw = result as? String, let data = raw.data(using: .utf8) else { return nil }
      return try JSONDecoder().decode([String: JSONValue].self, from: data)
    } catch {
      return nil
    }
  }
}

private struct IOSBlockNoteEditor: UIViewRepresentable {
  @Binding var document: [String: JSONValue]
  let bridge: IOSBlockNoteEditorBridge

  func makeCoordinator() -> Coordinator { Coordinator(document: $document) }

  func makeUIView(context: Context) -> WKWebView {
    let controller = WKUserContentController()
    controller.add(context.coordinator, name: "yishankanbanDocument")
    let configuration = WKWebViewConfiguration()
    configuration.userContentController = controller
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.isOpaque = false
    view.backgroundColor = .clear
    view.scrollView.backgroundColor = .clear
    bridge.webView = view
    context.coordinator.load(document, in: view)
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {
    context.coordinator.document = $document
    context.coordinator.loadIfNeeded(document, in: view)
  }

  static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanDocument")
  }

  final class Coordinator: NSObject, WKScriptMessageHandler {
    var document: Binding<[String: JSONValue]>
    private var loadedDigest = ""

    init(document: Binding<[String: JSONValue]>) { self.document = document }

    func loadIfNeeded(_ value: [String: JSONValue], in view: WKWebView) {
      guard let data = try? JSONEncoder().encode(value) else { return }
      let digest = data.base64EncodedString()
      guard digest != loadedDigest else { return }
      load(value, in: view)
    }

    func load(_ value: [String: JSONValue], in view: WKWebView) {
      guard let data = try? JSONEncoder().encode(value) else { return }
      loadedDigest = data.base64EncodedString()
      view.loadHTMLString(Self.html(payload: loadedDigest), baseURL: nil)
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
      guard let raw = message.body as? String, let data = raw.data(using: .utf8),
            let value = try? JSONDecoder().decode([String: JSONValue].self, from: data) else { return }
      if let encoded = try? JSONEncoder().encode(value) { loadedDigest = encoded.base64EncodedString() }
      document.wrappedValue = value
    }

    private static func html(payload: String) -> String {
      #"""
      <!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>
      <style>
      :root{color-scheme:light dark}*{box-sizing:border-box}body{margin:0;padding:10px;background:transparent;font:-apple-system-body;color:CanvasText}
      #toolbar{position:sticky;top:0;z-index:2;padding:6px 0;background:Canvas;display:flex;gap:5px;overflow-x:auto}button{font:inherit;color:inherit;background:color-mix(in srgb,CanvasText 8%,Canvas);border:0;border-radius:7px;padding:6px 9px;white-space:nowrap}
      .block{position:relative;margin:4px 0;padding:8px 38px 8px 10px;border-radius:8px}.block:focus-within{background:color-mix(in srgb,Highlight 10%,transparent)}
      .text{outline:none;min-height:1.35em;white-space:pre-wrap}.heading .text{font-size:1.25em;font-weight:650}.blockquote{border-left:3px solid GrayText}.code_block{font-family:ui-monospace,monospace;background:color-mix(in srgb,CanvasText 7%,Canvas)}
      .task_list_item{display:grid;grid-template-columns:22px minmax(0,1fr);align-items:start}.task_list_item>.actions,.task_list_item>.children{grid-column:2}.task_list_item>input{margin-top:3px}
      .children{padding-left:18px}.actions{position:absolute;right:4px;top:4px;display:flex;gap:2px}.actions button{padding:3px 5px;color:GrayText}.readonly{color:GrayText;font-size:.9em}
      </style></head><body><div id='toolbar'>
      <button onclick="addBlock('paragraph')">＋ 段落</button><button onclick="addBlock('heading')">标题</button>
      <button onclick="addBlock('bullet_list_item')">列表</button><button onclick="addBlock('task_list_item')">待办</button>
      </div><main id='root'></main>
      <script>
      const bytes=Uint8Array.from(atob('\#(payload)'),c=>c.charCodeAt(0));let doc=JSON.parse(new TextDecoder().decode(bytes));
      const editableTypes=new Set(['paragraph','heading','blockquote','code_block','list_item','bullet_list_item','ordered_list_item','task_list_item','details_summary','details_content','table_cell','table_header']);
      function find(list,id){for(const b of list||[]){if(b.id===id)return b;const v=find(b.children,id);if(v)return v}return null}
      function textOf(b){return(b.content||[]).map(n=>n.type==='text'?n.text:n.type==='line_break'?'\n':n.type==='entity_reference'?(n.label||'引用'):n.type==='math_inline'?n.latex:'').join('')}
      function safelyEditable(b){return editableTypes.has(b.type)&&(b.content||[]).every(n=>n.type==='text'&&!n.marks||n.type==='line_break')}
      function renderBlock(b,parent,index){const el=document.createElement('div');el.className='block '+b.type;el.dataset.id=b.id;
        if(b.type==='task_list_item'){const check=document.createElement('input');check.type='checkbox';check.checked=!!b.props?.checked;check.onchange=()=>{b.props={...(b.props||{}),checked:check.checked};emit()};el.appendChild(check)}
        const t=document.createElement('div');t.className='text';t.textContent=textOf(b)||'';
        if(safelyEditable(b)){t.contentEditable='true';t.oninput=()=>{b.content=t.innerText.split('\n').flatMap((line,i,a)=>i<a.length-1?[{type:'text',text:line},{type:'line_break'}]:[{type:'text',text:line}]);emit()}}
        else{t.classList.add('readonly');t.textContent=t.textContent||('['+b.type+'] 此块会被完整保留')};el.appendChild(t);
        const a=document.createElement('div');a.className='actions';[['↑',-1],['↓',1],['×',0]].forEach(([label,dir])=>{const x=document.createElement('button');x.textContent=label;x.onclick=()=>{if(dir===0)parent.splice(index,1);else{const to=index+dir;if(to<0||to>=parent.length)return;[parent[index],parent[to]]=[parent[to],parent[index]]}render();emit()};a.appendChild(x)});el.appendChild(a);
        if(b.children?.length){const c=document.createElement('div');c.className='children';b.children.forEach((child,i)=>c.appendChild(renderBlock(child,b.children,i)));el.appendChild(c)}return el}
      function render(){const root=document.getElementById('root');root.replaceChildren();(doc.blocks||[]).forEach((b,i)=>root.appendChild(renderBlock(b,doc.blocks,i)))}
      function addBlock(type){doc.blocks=doc.blocks||[];const block={id:crypto.randomUUID(),type,content:[{type:'text',text:''}]};if(type==='heading')block.props={level:2};if(type==='task_list_item')block.props={checked:false};doc.blocks.push(block);render();emit();setTimeout(()=>document.querySelector('.block:last-child .text')?.focus(),0)}
      let timer;function emit(){clearTimeout(timer);timer=setTimeout(()=>window.webkit.messageHandlers.yishankanbanDocument.postMessage(JSON.stringify(doc)),180)}
      document.body.addEventListener('click',event=>{if(event.target!==document.body&&event.target.id!=='root')return;const texts=document.querySelectorAll('.block .text[contenteditable=true]');const last=texts[texts.length-1];if(last){last.focus();const range=document.createRange();range.selectNodeContents(last);range.collapse(false);const selection=getSelection();selection.removeAllRanges();selection.addRange(range)}});render();
      </script></body></html>
      """#
    }
  }
}
#endif

private struct CardDetailSheet: View {
  @Environment(\.scenePhase) private var scenePhase
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let kanbans: [KanbanShell]
  @Binding var presented: Bool
  @State private var title: String
  @State private var content: String
  @State private var status: CardStatus
  @State private var flagged: Bool
  @State private var saving = false
  @State private var confirmingDelete = false
  @State private var hasStart: Bool
  @State private var start: Date
  @State private var hasDue: Bool
  @State private var due: Date
  @State private var destinationKanbanId: String
  @State private var children: [BoardCard] = []
  @State private var childTitle = ""
  @State private var addingChild = false
  @State private var selectedChild: BoardCard?
  @State private var directory: Bool
  @State private var availableTags: [Tag] = []
  @State private var selectedTagIds: Set<String>
  @State private var showingTagPicker = false
  @State private var repeatInterval: Int
  @State private var repeatUnit: RepeatUnit
  @State private var repeatStart: Date
  @State private var repeatWeekdays: Set<Int64>
  @State private var repeatMonthDays: Set<Int64>
  @State private var repeatPaused: Bool
  @State private var repeatDueEnabled: Bool
  @State private var repeatDueInterval: Int
  @State private var repeatDueUnit: RepeatDueUnit
  @State private var repeatAutoPause: Bool
  @State private var repeatAutoPauseAfter: Int
  @State private var noteDocument: NoteDocument?
  @State private var noteDraft: [String: JSONValue]?
  @State private var noteSaveTask: Task<Void, Never>?
  @State private var noteSaveInFlight = false
  @State private var noteSaveStatus = ""
  @State private var confirmingDiscardNote = false
#if os(iOS)
  @StateObject private var noteEditorBridge = IOSBlockNoteEditorBridge()
#endif
  @State private var references: [CardReference] = []
  @State private var backlinks: [EntityBacklink] = []
  @State private var waitingReasons: [String] = []
  @State private var selectedReferenceCard: BoardCard?
  @State private var selectedReferenceNote: NoteHistoryTarget?
  @State private var showingBatchAddChildren = false
  @State private var reminderSpecs: Set<IOSReminderSpec> = []

  init(model: YishanKanbanWorkspaceModel, card: BoardCard, kanbans: [KanbanShell], presented: Binding<Bool>) {
    self.model = model
    self.card = card
    self.kanbans = kanbans
    _presented = presented
    _title = State(initialValue: card.title)
    _content = State(initialValue: card.content)
    _status = State(initialValue: card.status == .deleted ? .inProgress : card.status)
    _flagged = State(initialValue: card.flagged)
    let startDate = card.availableAt.flatMap(Self.parseDate)
    let dueDate = card.dueAt.flatMap(Self.parseDate)
    _hasStart = State(initialValue: startDate != nil)
    _start = State(initialValue: startDate ?? Date())
    _hasDue = State(initialValue: dueDate != nil)
    _due = State(initialValue: dueDate ?? Calendar.current.date(byAdding: .hour, value: 1,
      to: startDate ?? Date()) ?? Date())
    _destinationKanbanId = State(initialValue: card.boardId)
    _directory = State(initialValue: card.isDirectory)
    _selectedTagIds = State(initialValue: Set(card.tagIds))
    _repeatInterval = State(initialValue: max(1, Int(card.repeatInterval)))
    _repeatUnit = State(initialValue: card.repeatUnit)
    _repeatStart = State(initialValue: card.repeatStart.flatMap(Self.parseDate) ?? Date())
    _repeatWeekdays = State(initialValue: Set(card.repeatWeekdays))
    _repeatMonthDays = State(initialValue: Set(card.repeatMonthDays))
    _repeatPaused = State(initialValue: card.repeatPaused)
    _repeatDueEnabled = State(initialValue: card.repeatDueEnabled)
    _repeatDueInterval = State(initialValue: max(1, Int(card.repeatDueInterval)))
    _repeatDueUnit = State(initialValue: card.repeatDueUnit)
    _repeatAutoPause = State(initialValue: card.repeatAutoAbandonEnabled)
    _repeatAutoPauseAfter = State(initialValue: max(1, Int(card.repeatAutoAbandonAfter)))
    _noteDocument = State(initialValue: nil)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section(card.cardType == .note ? "笔记" : "卡片") {
          TextField("标题", text: $title)
          if card.cardType == .note {
            if let noteDraft {
#if os(iOS)
              IOSBlockNoteEditor(document: Binding(get: { noteDraft }, set: { self.noteDraft = $0 }),
                bridge: noteEditorBridge)
                .frame(minHeight: 320)
#else
              TextEditor(text: $content).frame(minHeight: 220)
#endif
            } else if noteDocument == nil {
              Text("正在加载块文档…").font(.caption).foregroundStyle(.secondary)
            }
            if !noteSaveStatus.isEmpty {
              Text(noteSaveStatus).font(.caption2)
                .foregroundStyle(noteSaveStatus == "保存失败" ? Color.red : .secondary)
            }
          } else {
            TextField("内容", text: $content, axis: .vertical).lineLimit(5...14)
          }
          if canChangeDirectory { Toggle("作为目录", isOn: $directory) }
        }
        if !directory {
          Section("状态") {
          Picker("执行状态", selection: $status) {
            Text("未开始").tag(CardStatus.staged)
            Text("进行中").tag(CardStatus.inProgress)
            Text("已完成").tag(CardStatus.done)
            Text("已暂停").tag(CardStatus.abandoned)
          }
          Toggle("重要", isOn: $flagged)
          }
        }
        if card.cardType != .directory && !directory {
          Section("Tag") {
            if selectedTagIds.isEmpty {
              Text("未添加 Tag").foregroundStyle(.secondary)
            } else {
              ForEach(availableTags.filter { selectedTagIds.contains($0.id) }, id: \.id) { tag in
                HStack {
                  Label(tag.title, systemImage: "tag")
                  Spacer()
                  Button { selectedTagIds.remove(tag.id) } label: { Image(systemName: "xmark.circle") }
                    .buttonStyle(.plain).accessibilityLabel("移除 \(tag.title)")
                }
              }
            }
            Button("添加或管理 Tag") { showingTagPicker = true }
          }
        }
        if !waitingReasons.isEmpty {
          Section("等待原因") {
            ForEach(waitingReasons, id: \.self) { reason in
              Label(reason, systemImage: "hourglass").foregroundStyle(.orange)
            }
            Button("现在执行", systemImage: "play.fill") {
              Task {
                if await model.startCardNow(card) {
                  waitingReasons = await model.loadWaitingReasons(card)
                }
              }
            }
            Button("强行完成", systemImage: "checkmark.circle") {
              Task {
                if await model.toggleCardCompletion(card.id, sourceCard: card,
                  bypassWaitingPrompt: true) {
                  status = .done
                  waitingReasons = []
                }
              }
            }
          }
        }
        if IOSCardReferencePolicy.showsReadOnlySection(
          referenceCount: references.count, backlinkCount: backlinks.count) {
          Section("引用") {
          ForEach(references, id: \.targetId) { reference in
            HStack {
              Button {
                Task {
                  guard let target = await model.resolveReferenceCard(
                    targetType: reference.targetType, targetId: reference.targetId) else { return }
                  await openReferenceTarget(target)
                }
              } label: {
                VStack(alignment: .leading, spacing: 2) {
                  Text(reference.title.isEmpty ? "未命名" : reference.title).foregroundStyle(.primary)
                  if !reference.preview.isEmpty {
                    Text(reference.preview).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                  }
                }
              }.buttonStyle(.plain)
              Spacer()
              Button {
                Task {
                  let target = ReferenceTarget(targetType: reference.targetType,
                    targetId: reference.targetId, noteId: reference.noteId,
                    title: reference.title, preview: reference.preview)
                  if await model.setCardReference(cardId: card.id, target: target, add: false) {
                    references = await model.loadCardReferences(card.id)
                  }
                }
              } label: { Image(systemName: "xmark.circle") }.buttonStyle(.plain)
            }
          }
            if !backlinks.isEmpty {
              DisclosureGroup("反向链接 · \(backlinks.count)") {
                ForEach(backlinks, id: \.sourceId) { backlink in
                  Button {
                    Task {
                      guard let target = await model.loadCardEntity(backlink.sourceId) else { return }
                      await openReferenceTarget(target)
                    }
                  } label: {
                    VStack(alignment: .leading, spacing: 2) {
                      Text(backlink.sourceTitle.isEmpty ? "未命名" : backlink.sourceTitle)
                      if !backlink.sourcePreview.isEmpty {
                        Text(backlink.sourcePreview).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                      }
                    }
                  }.buttonStyle(.plain)
                }
              }
            }
          }
        }
        if card.cardType == .recurrenceRule || card.repeatEnabled {
          Section("重复规则") {
            Toggle("暂停生成新实例", isOn: $repeatPaused)
            Stepper("每 \(repeatInterval) 个周期", value: $repeatInterval, in: 1...999)
            Picker("周期", selection: $repeatUnit) {
              Text("分钟").tag(RepeatUnit.minute)
              Text("小时").tag(RepeatUnit.hour)
              Text("天").tag(RepeatUnit.day)
              Text("周").tag(RepeatUnit.week)
              Text("月").tag(RepeatUnit.month)
            }
            DatePicker("开始时间", selection: $repeatStart)
            if repeatUnit == .minute {
              Stepper("触发后第 \(Calendar.current.component(.second, from: repeatStart)) 秒",
                value: repeatStartSecond, in: 0...59)
            }
            if repeatUnit == .week {
              repeatWeekdayControls
              if repeatWeekdays.isEmpty {
                Text("至少选择一个星期。前往其他周期不会修改已保存的星期设置。")
                  .font(.caption).foregroundStyle(.red)
              }
            }
            if repeatUnit == .month {
              repeatMonthDayControls
              if repeatMonthDays.isEmpty {
                Text("至少选择一个日期。不存在该日期的月份不会生成任务。")
                  .font(.caption).foregroundStyle(.red)
              }
            }
          }
          Section("重复实例截止时间") {
            Toggle("设置截止时间", isOn: $repeatDueEnabled)
            if repeatDueEnabled {
              Stepper("开始时间后 \(repeatDueInterval)", value: $repeatDueInterval, in: 1...9999)
              if repeatUnit == .minute {
                LabeledContent("单位", value: "秒")
              } else {
                Picker("单位", selection: $repeatDueUnit) {
                  Text("分钟").tag(RepeatDueUnit.minute)
                  Text("小时").tag(RepeatDueUnit.hour)
                  Text("天").tag(RepeatDueUnit.day)
                  Text("周").tag(RepeatDueUnit.week)
                  Text("月").tag(RepeatDueUnit.month)
                }
              }
            }
          }
          Section("过期处理") {
            Toggle("过期自动暂停", isOn: $repeatAutoPause)
            if repeatAutoPause {
              Stepper("\(repeatAutoPauseAfter) 个周期后暂停", value: $repeatAutoPauseAfter, in: 1...999)
            }
          }
        }
        if card.cardType == .task && !directory {
          Section("时间") {
            Toggle("开始时间", isOn: $hasStart)
            if hasStart { DatePicker("开始", selection: $start) }
            Toggle("截止时间", isOn: $hasDue)
            if hasDue { DatePicker("截止", selection: $due) }
            if !scheduleIsValid {
              Text("截止时间必须晚于开始时间。").font(.footnote).foregroundStyle(.red)
            }
          }
          Section("提醒") {
            if reminderSpecs.isEmpty {
              Text("未设置提醒").foregroundStyle(.secondary)
            } else {
              ForEach(reminderSpecs.sorted(by: Self.reminderOrder), id: \.self) { spec in
                HStack {
                  Text(Self.reminderLabel(spec))
                  Spacer()
                  Button { reminderSpecs.remove(spec) } label: { Image(systemName: "xmark.circle") }
                    .buttonStyle(.plain).accessibilityLabel("移除提醒")
                }
              }
            }
            Menu("添加提醒", systemImage: "bell.badge") {
              if hasStart {
                reminderChoices(anchor: "start", title: "开始时间")
              }
              if hasDue {
                reminderChoices(anchor: "due", title: "截止时间")
              }
              if !hasStart && !hasDue { Text("请先设置开始时间或截止时间") }
            }
          }
        }
        if !card.repeatInstance && card.generatedByRuleId == nil
            && card.cardType != .recurrenceRule && !card.repeatEnabled {
          Section("位置") {
            Picker("看板", selection: $destinationKanbanId) {
              ForEach(kanbans, id: \.id) { Text($0.displayTitle).tag($0.id) }
            }
            if destinationKanbanId != card.boardId && card.parentId != nil {
              Text("移动到其他看板后，这张卡片会成为根卡片。")
                .font(.footnote).foregroundStyle(.secondary)
            }
          }
        }
        if canAddChild || !children.isEmpty {
          Section("子卡片") {
            ForEach(children, id: \.id) { child in
              YishanKanbanTaskRow(model: model, card: child, toggleCompletion: {
                Task {
                  await model.toggleCardCompletion(child.id, sourceCard: child)
                  children = await model.loadChildren(of: card.id)
                }
              }, toggleFlagged: {
                Task {
                  _ = await model.toggleCardFlagged(child.id, sourceCard: child)
                  children = await model.loadChildren(of: card.id)
                }
              })
              .contentShape(Rectangle()).onTapGesture { selectedChild = child }
            }
            if canAddChild {
              HStack {
                TextField("添加子卡片", text: $childTitle)
                Button("添加") { Task {
                  addingChild = true
                  if let child = await model.addChild(to: card, title: childTitle) {
                    children.append(child)
                    childTitle = ""
                  }
                  addingChild = false
                } }.disabled(addingChild || childTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
              }
            }
          }
        }
        if card.cardType == .task && !directory {
          Section("专注") {
            if let focus = model.focusState, focus.cardId == card.id, focus.targetType == "card" {
              LabeledContent(focus.running ? "正在专注" : "已暂停",
                value: Self.focusDuration(focus.remainingMs))
              Button(focus.running ? "暂停" : "继续") { Task { await model.toggleFocusPause() } }
              Button("完成本次专注") { Task { await model.completeFocus() } }
              Button("取消本次专注", role: .destructive) { Task { await model.cancelFocus() } }
            } else {
              Button("开始 25 分钟专注", systemImage: "timer") {
                Task { await model.startFocus(targetId: card.id, targetType: "card") }
              }
            }
          }
        }
        Section {
          Button("删除卡片", role: .destructive) { confirmingDelete = true }
        }
      }
      .navigationTitle(card.cardType == .note ? "笔记详情" : "卡片详情")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button {
            if card.cardType == .note {
              Task { await flushNoteAndDismiss() }
            } else {
              presented = false
            }
          } label: {
            Label("返回", systemImage: "chevron.left")
          }
        }
        ToolbarItemGroup(placement: .confirmationAction) {
          if canAddChild {
            Menu {
              Button("批量添加子卡片", systemImage: "text.badge.plus") {
                showingBatchAddChildren = true
              }
            } label: { Image(systemName: "ellipsis.circle") }
          }
          Button("保存") {
            Task {
              saving = true
              let recurrenceRule = card.cardType == .recurrenceRule || card.repeatEnabled
              let note = card.cardType == .note
              let updated = recurrenceRule
                ? await model.updateRecurrenceRule(card, title: title, content: content,
                    status: status, flagged: flagged, tagIds: Array(selectedTagIds).sorted(),
                    interval: Int64(repeatInterval), unit: repeatUnit, start: repeatStart,
                    weekdays: repeatWeekdays.sorted(), monthDays: repeatMonthDays.sorted(),
                    paused: repeatPaused, dueEnabled: repeatDueEnabled,
                    dueInterval: Int64(repeatDueInterval),
                    dueUnit: repeatUnit == .minute ? .second : repeatDueUnit,
                    autoPause: repeatAutoPause, autoPauseAfter: Int64(repeatAutoPauseAfter))
                : await model.updateCard(card.id, title: title, content: note ? card.content : content,
                    status: status, flagged: flagged,
                    availableAt: hasStart ? WorkspaceTime.encode(start, original: card.availableAt) : nil,
                    dueAt: hasDue ? WorkspaceTime.encode(due, original: card.dueAt) : nil,
                    updateSchedule: card.cardType == .task && !card.isDirectory,
                    directory: canChangeDirectory ? directory : nil,
                    tagIds: Array(selectedTagIds).sorted(), sourceCard: card)
              let documentSaved: Bool
              if note {
                noteSaveTask?.cancel()
                let captured = await captureLatestNoteDraft()
                if captured { await saveNoteDraftIfNeeded() }
                documentSaved = captured && noteDocument != nil && noteDraft != nil
                  && digest(noteDraft!) == digest(noteDocument!.document)
              } else {
                documentSaved = true
              }
              let remindersSaved = if updated && card.cardType == .task && !directory {
                await model.saveReminderSettings(cardId: card.id, title: title,
                  specs: Array(reminderSpecs))
              } else { true }
              let moved = recurrenceRule || !updated ? updated : (destinationKanbanId == card.boardId
                ? true : await model.moveCard(card.id, to: destinationKanbanId, sourceCard: card))
              if updated && documentSaved && remindersSaved && moved { presented = false }
              saving = false
            }
          }.disabled(saving || noteSaveInFlight
            || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !scheduleIsValid || !recurrenceIsValid)
        }
      }
      .confirmationDialog(card.cardType == .note ? "确认删除笔记" : "确认删除卡片",
        isPresented: $confirmingDelete, titleVisibility: .visible) {
        Button("删除", role: .destructive) { Task {
          if await model.deleteCard(card.id, sourceCard: card) { presented = false }
        } }
        Button("取消", role: .cancel) {}
      } message: { Text("“\(card.title)”将移到已删除。") }
      .confirmationDialog("笔记尚未保存", isPresented: $confirmingDiscardNote,
        titleVisibility: .visible) {
        Button("继续编辑", role: .cancel) {}
        Button("不保存并返回", role: .destructive) { presented = false }
      } message: {
        Text("当前修改未能保存。你可以继续编辑并重试，或者放弃这次尚未保存的修改后返回。")
      }
      .confirmationDialog(detailCompletionPromptTitle, isPresented: Binding(
        get: { selectedChild == nil && model.completionPrompt != nil },
        set: { visible in
          if !visible, model.completionPrompt != nil { model.resolveCompletionPrompt(confirmed: false) }
        }), titleVisibility: .visible) {
          if let prompt = model.completionPrompt {
            switch prompt.kind {
            case .unfinishedDescendants:
              Button("仍然完成") { model.resolveCompletionPrompt(confirmed: true) }
              Button("取消", role: .cancel) { model.resolveCompletionPrompt(confirmed: false) }
            case .completeParent:
              Button("完成父卡片") { model.resolveCompletionPrompt(confirmed: true) }
              Button("保留父卡片", role: .cancel) { model.resolveCompletionPrompt(confirmed: false) }
            }
          }
        } message: { Text(detailCompletionPromptMessage) }
      .confirmationDialog(detailWaitingPromptTitle, isPresented: Binding(
        get: { selectedChild == nil && model.waitingPrompt != nil },
        set: { visible in
          if !visible, model.waitingPrompt != nil { model.resolveWaitingPrompt(.cancel) }
        }), titleVisibility: .visible) {
          Button("现在执行") { model.resolveWaitingPrompt(.startNow) }
          Button("强行完成") { model.resolveWaitingPrompt(.completeAnyway) }
          Button("取消", role: .cancel) { model.resolveWaitingPrompt(.cancel) }
        } message: { Text(detailWaitingPromptMessage) }
    }
    .task {
      async let loadedChildren = model.loadChildren(of: card.id)
      async let loadedTags = model.loadTags()
      async let loadedReferences = model.loadCardReferences(card.id)
      async let loadedBacklinks = model.loadBacklinks(
        targetType: card.cardType == .note ? "note" : "card", targetId: card.id)
      async let loadedWaitingReasons = model.loadWaitingReasons(card)
      children = await loadedChildren
      availableTags = await loadedTags
      references = await loadedReferences
      backlinks = await loadedBacklinks
      waitingReasons = await loadedWaitingReasons
      if card.cardType == .task && !card.isDirectory {
        reminderSpecs = Set(await model.loadReminderSettings(cardId: card.id))
      }
      if card.cardType == .note, let document = await model.loadNoteDocument(noteId: card.id) {
        noteDocument = document
        noteDraft = document.document
        content = document.markdownProjection
        noteSaveStatus = "已保存"
      }
    }
    .onChange(of: noteDraftDigest) { _ in scheduleNoteAutosave() }
    .onChange(of: scenePhase) { phase in
      guard card.cardType == .note, phase != .active else { return }
      noteSaveTask?.cancel()
      Task {
        guard await captureLatestNoteDraft() else { return }
        await saveNoteDraftIfNeeded()
      }
    }
    // WebView edits may not have crossed the debounce bridge yet. Every note
    // dismissal must use the explicit snapshot/save handshake, even if Swift
    // currently considers the draft clean.
    .interactiveDismissDisabled(card.cardType == .note)
    .onDisappear {
      guard card.cardType == .note else { return }
      noteSaveTask?.cancel()
      Task { await saveNoteDraftIfNeeded() }
    }
    .sheet(isPresented: $showingTagPicker) {
      TagSelectionSheet(tags: availableTags, selection: $selectedTagIds, presented: $showingTagPicker)
    }
    .sheet(isPresented: $showingBatchAddChildren, onDismiss: {
      Task { children = await model.loadChildren(of: card.id) }
    }) {
      BatchAddChildCardsSheet(model: model, parent: card, presented: $showingBatchAddChildren)
    }
    .sheet(isPresented: Binding(get: { selectedChild != nil }, set: { if !$0 { selectedChild = nil } }),
      onDismiss: { Task { children = await model.loadChildren(of: card.id) } }) {
      if let child = selectedChild {
        CardDetailSheet(model: model, card: child, kanbans: kanbans,
          presented: Binding(get: { selectedChild != nil }, set: { if !$0 { selectedChild = nil } }))
      }
    }
    .sheet(isPresented: Binding(get: { selectedReferenceCard != nil },
      set: { if !$0 { selectedReferenceCard = nil } })) {
      if let target = selectedReferenceCard {
        CardDetailSheet(model: model, card: target, kanbans: kanbans,
          presented: Binding(get: { selectedReferenceCard != nil },
            set: { if !$0 { selectedReferenceCard = nil } }))
      }
    }
    .sheet(item: $selectedReferenceNote) { target in
      NavigationStack {
        ProjectNotesView(model: model, projectId: target.projectId, initialNoteId: target.noteId)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("关闭") { selectedReferenceNote = nil }
            }
          }
      }
    }
  }

  @MainActor private func openReferenceTarget(_ target: BoardCard) async {
    let located = await model.locateCard(target.id) ?? target
    switch IOSCardNavigationDestination.resolve(card: located, projectId: model.selectedProjectId) {
    case .card:
      selectedReferenceCard = located
    case .note(let projectId, let noteId):
      selectedReferenceCard = nil
      selectedReferenceNote = NoteHistoryTarget(projectId: projectId, noteId: noteId)
    }
  }

  private var detailCompletionPromptTitle: String {
    switch model.completionPrompt?.kind {
    case .unfinishedDescendants: return "仍有未完成的子卡片"
    case .completeParent: return "子卡片已全部完成"
    case nil: return "确认完成卡片"
    }
  }

  private var detailCompletionPromptMessage: String {
    guard let prompt = model.completionPrompt else { return "" }
    switch prompt.kind {
    case .unfinishedDescendants:
      let title = prompt.cardTitle.isEmpty ? "未命名" : prompt.cardTitle
      return "“\(title)”还有 \(prompt.unfinishedCount) 张未完成的后代卡片。完成父卡片后，这些后代会被隐藏并停止操作。"
    case .completeParent:
      let parent = (prompt.relatedTitle?.isEmpty == false ? prompt.relatedTitle : nil) ?? "未命名"
      let title = prompt.cardTitle.isEmpty ? "未命名" : prompt.cardTitle
      return "“\(title)”完成后，“\(parent)”已经没有未完成的后代。是否同时完成父卡片？"
    }
  }

  private var detailWaitingPromptTitle: String {
    let title = model.waitingPrompt?.cardTitle.isEmpty == false
      ? model.waitingPrompt?.cardTitle ?? "" : "未命名"
    return "“\(title)”正在等待"
  }

  private var detailWaitingPromptMessage: String {
    guard let prompt = model.waitingPrompt else { return "" }
    return "等待原因：\n" + prompt.reasons.map { "• \($0)" }.joined(separator: "\n")
  }

  private var noteDraftDigest: String {
    guard let noteDraft else { return "" }
    return digest(noteDraft)
  }

  private var noteIsDirty: Bool {
    guard let noteDraft, let noteDocument else { return false }
    return digest(noteDraft) != digest(noteDocument.document)
  }

  private func digest(_ value: [String: JSONValue]) -> String {
    guard let data = try? JSONEncoder().encode(value) else { return "" }
    return data.base64EncodedString()
  }

  @MainActor private func scheduleNoteAutosave() {
    guard card.cardType == .note, let noteDraft, let noteDocument,
          digest(noteDraft) != digest(noteDocument.document) else { return }
    noteSaveStatus = "尚未保存"
    guard !noteSaveInFlight else { return }
    noteSaveTask?.cancel()
    noteSaveTask = Task {
      try? await Task.sleep(nanoseconds: 650_000_000)
      guard !Task.isCancelled else { return }
      await saveNoteDraftIfNeeded()
    }
  }

  @MainActor private func saveNoteDraftIfNeeded() async {
    guard !noteSaveInFlight, let currentDocument = noteDocument, let draft = noteDraft,
          digest(draft) != digest(currentDocument.document) else { return }
    noteSaveInFlight = true
    noteSaveStatus = "正在保存…"
    let saved = await model.saveNoteDocument(currentDocument, payload: draft)
    noteSaveInFlight = false
    if let saved {
      noteDocument = saved
      noteSaveStatus = "已保存"
      if let latest = noteDraft, digest(latest) != digest(saved.document) { scheduleNoteAutosave() }
    } else {
      noteSaveStatus = "保存失败"
    }
  }

  @MainActor private func captureLatestNoteDraft() async -> Bool {
#if os(iOS)
    guard card.cardType == .note else { return true }
    guard let snapshot = await noteEditorBridge.snapshot() else {
      noteSaveStatus = "保存失败，请重试"
      return false
    }
    noteDraft = snapshot
#endif
    return true
  }

  @MainActor private func flushNoteAndDismiss() async {
    noteSaveTask?.cancel()
    guard await captureLatestNoteDraft() else {
      confirmingDiscardNote = true
      return
    }
    // The debounce may already have submitted a write. Wait for that exact write
    // before comparing the latest editor draft, otherwise a quick close can miss
    // characters typed while the previous request was in flight.
    var attempts = 0
    while noteSaveInFlight && attempts < 160 {
      try? await Task.sleep(nanoseconds: 50_000_000)
      attempts += 1
    }
    guard !noteSaveInFlight else {
      noteSaveStatus = "保存超时"
      confirmingDiscardNote = true
      return
    }
    await saveNoteDraftIfNeeded()
    if !noteSaveInFlight && !noteIsDirty {
      presented = false
    } else {
      noteSaveStatus = "保存失败，请重试"
      confirmingDiscardNote = true
    }
  }

  private static func focusDuration(_ milliseconds: Double) -> String {
    let seconds = max(0, Int(milliseconds / 1_000))
    return String(format: "%02d:%02d", seconds / 60, seconds % 60)
  }

  @ViewBuilder
  private func reminderChoices(anchor: String, title: String) -> some View {
    ForEach([0, 5, 10, 30, 60, 1440], id: \.self) { offset in
      let spec = IOSReminderSpec(anchor: anchor, offsetMinutes: Int64(offset))
      if !reminderSpecs.contains(spec) {
        Button(Self.reminderChoiceLabel(anchorTitle: title, offset: offset)) { reminderSpecs.insert(spec) }
      }
    }
  }

  private static func reminderOrder(_ lhs: IOSReminderSpec, _ rhs: IOSReminderSpec) -> Bool {
    lhs.anchor == rhs.anchor ? lhs.offsetMinutes < rhs.offsetMinutes : lhs.anchor < rhs.anchor
  }

  private static func reminderLabel(_ spec: IOSReminderSpec) -> String {
    reminderChoiceLabel(anchorTitle: spec.anchor == "start" ? "开始时间" : "截止时间",
      offset: Int(spec.offsetMinutes))
  }

  private static func reminderChoiceLabel(anchorTitle: String, offset: Int) -> String {
    if offset == 0 { return anchorTitle + "时" }
    if offset == 1440 { return anchorTitle + "前 1 天" }
    if offset == 60 { return anchorTitle + "前 1 小时" }
    return "\(anchorTitle)前 \(offset) 分钟"
  }

  private var repeatStartSecond: Binding<Int> {
    Binding(get: { Calendar.current.component(.second, from: repeatStart) }, set: { value in
      if let date = Calendar.current.date(bySetting: .second, value: value, of: repeatStart) { repeatStart = date }
    })
  }

  private var repeatWeekdayControls: some View {
    let labels = ["日", "一", "二", "三", "四", "五", "六"]
    return HStack(spacing: 5) {
      ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
        Button(label) {
          let day = Int64(index)
          if repeatWeekdays.contains(day) { repeatWeekdays.remove(day) } else { repeatWeekdays.insert(day) }
        }
        .buttonStyle(.bordered)
        .tint(repeatWeekdays.contains(Int64(index)) ? .accentColor : .secondary)
      }
    }
  }

  private var repeatMonthDayControls: some View {
    Menu {
      ForEach(1...31, id: \.self) { day in
        Button("\(repeatMonthDays.contains(Int64(day)) ? "✓ " : "")\(day) 日") {
          let value = Int64(day)
          if repeatMonthDays.contains(value) { repeatMonthDays.remove(value) } else { repeatMonthDays.insert(value) }
        }
      }
    } label: {
      LabeledContent("每月日期", value: repeatMonthDays.isEmpty
        ? "未选择" : repeatMonthDays.sorted().map(String.init).joined(separator: "、"))
    }
  }

  private var canAddChild: Bool {
    (card.cardType == .task || card.cardType == .directory) && !card.repeatInstance
      && card.generatedByRuleId == nil && !card.repeatEnabled
  }
  private var canChangeDirectory: Bool {
    (card.cardType == .task || card.cardType == .directory) && card.parentId == nil
      && !card.repeatEnabled && !card.repeatInstance && card.generatedByRuleId == nil
  }
  private var scheduleIsValid: Bool { !hasStart || !hasDue || due > start }
  private var recurrenceIsValid: Bool {
    guard card.cardType == .recurrenceRule || card.repeatEnabled else { return true }
    if repeatUnit == .week { return !repeatWeekdays.isEmpty }
    if repeatUnit == .month { return !repeatMonthDays.isEmpty }
    return true
  }
  private static func parseDate(_ value: String) -> Date? { WorkspaceTime.parse(value) }
}

private struct ReferencePickerSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let cardId: String
  @Binding var presented: Bool
  @State private var query = ""
  @State private var results: [ReferenceTarget] = []
  @State private var savingTargetId: String?

  var body: some View {
    NavigationStack {
      List(results, id: \.targetId) { target in
        Button {
          Task {
            savingTargetId = target.targetId
            if await model.setCardReference(cardId: cardId, target: target, add: true) {
              presented = false
            }
            savingTargetId = nil
          }
        } label: {
          HStack {
            Image(systemName: target.targetType == "card" ? "square" : "note.text")
            VStack(alignment: .leading, spacing: 3) {
              Text(target.title.isEmpty ? "未命名" : target.title).foregroundStyle(.primary)
              if !target.preview.isEmpty {
                Text(target.preview).font(.caption).foregroundStyle(.secondary).lineLimit(2)
              }
            }
            Spacer()
            if savingTargetId == target.targetId { ProgressView().controlSize(.small) }
          }
        }.disabled(savingTargetId != nil)
      }
      .navigationTitle("添加引用")
      .searchable(text: $query, prompt: "搜索卡片、笔记或笔记块")
      .overlay {
        if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          Text("输入关键词查找引用目标").foregroundStyle(.secondary)
        } else if results.isEmpty {
          Text("没有匹配的目标").foregroundStyle(.secondary)
        }
      }
      .task(id: query) {
        try? await Task.sleep(nanoseconds: 250_000_000)
        guard !Task.isCancelled else { return }
        results = await model.searchReferenceTargets(query)
      }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false } }
      }
    }
  }
}

private struct BatchAddChildCardsSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let parent: BoardCard
  @Binding var presented: Bool
  @State private var text = ""
  @State private var saving = false

  var body: some View {
    BatchCardInput(title: "批量添加子卡片", text: $text, saving: saving,
      cancel: { presented = false }, submit: {
        let payload = parseBatchCardEntries(text)
        Task {
          saving = true
          let created = await model.addChildren(to: parent, entries: payload)
          saving = false
          if created == payload.count { presented = false }
        }
      })
  }
}

private struct BatchAddCardsSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let kanbanId: String
  @Binding var presented: Bool
  @State private var text = ""
  @State private var saving = false

  var body: some View {
    BatchCardInput(title: "批量添加卡片", text: $text, saving: saving,
      cancel: { presented = false }, submit: {
        let payload = parseBatchCardEntries(text)
        Task {
          saving = true
          let created = await model.addTasks(payload, kanbanId: kanbanId)
          saving = false
          if created == payload.count { presented = false }
        }
      })
  }
}

private struct BatchCardInput: View {
  let title: String
  @Binding var text: String
  let saving: Bool
  let cancel: () -> Void
  let submit: () -> Void

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 12) {
        Text("每行创建一张卡片。使用 | 分隔标题和内容。")
          .font(.footnote).foregroundStyle(.secondary)
        TextEditor(text: $text)
          .font(.body.monospaced()).padding(8)
          .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
          .overlay { RoundedRectangle(cornerRadius: 10).stroke(Color.secondary.opacity(0.18)) }
        Text("将创建 \(parseBatchCardEntries(text).count) 张卡片")
          .font(.caption).foregroundStyle(.secondary)
      }
      .padding().navigationTitle(title)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消", action: cancel) }
        ToolbarItem(placement: .confirmationAction) {
          Button("添加", action: submit).disabled(saving || parseBatchCardEntries(text).isEmpty)
        }
      }
    }
    .interactiveDismissDisabled(saving)
  }
}

private func parseBatchCardEntries(_ text: String) -> [(title: String, content: String)] {
  text.components(separatedBy: .newlines).compactMap { line in
    let value = line.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return nil }
    let pieces = value.split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false)
    let title = String(pieces[0]).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty else { return nil }
    let content = pieces.count > 1
      ? String(pieces[1]).trimmingCharacters(in: .whitespacesAndNewlines) : ""
    return (title: title, content: content)
  }
}

private struct NewTaskSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let destinationKanbanId: String?
  let initialStart: Date?
  @Binding var presented: Bool
  @State private var title = ""
  @State private var content = ""
  @State private var saving = false
  @State private var status = CardStatus.inProgress
  @State private var flagged = false
  @State private var directory = false
  @State private var repeatRule = false
  @State private var repeatInterval = 1
  @State private var repeatUnit = RepeatUnit.day
  @State private var repeatStart = Date()
  @State private var hasStart = false
  @State private var start = Date()
  @State private var hasDue = false
  @State private var due = Calendar.current.date(byAdding: .hour, value: 1, to: Date()) ?? Date()

  init(model: YishanKanbanWorkspaceModel, destinationKanbanId: String? = nil,
       initialStart: Date? = nil, presented: Binding<Bool>) {
    func timeToday(_ value: String, fallback: Date) -> Date {
      let pieces = value.split(separator: ":").compactMap { Int($0) }
      guard pieces.count == 2 else { return fallback }
      return Calendar.current.date(bySettingHour: pieces[0], minute: pieces[1], second: 0,
        of: fallback) ?? fallback
    }
    let now = Date()
    let defaultStart = timeToday(model.cardDefaults.defaultStartTime, fallback: now)
    let defaultDue = timeToday(model.cardDefaults.defaultDueTime,
      fallback: Calendar.current.date(byAdding: .hour, value: 1, to: defaultStart) ?? now)
    let defaultRepeatStart = timeToday(model.cardDefaults.repeatDefaultStartTime, fallback: now)
    self.model = model
    self.destinationKanbanId = destinationKanbanId
    self.initialStart = initialStart
    _presented = presented
    _repeatStart = State(initialValue: initialStart ?? defaultRepeatStart)
    _hasStart = State(initialValue: initialStart != nil)
    _start = State(initialValue: initialStart ?? defaultStart)
    _hasDue = State(initialValue: initialStart != nil)
    _due = State(initialValue: initialStart.flatMap {
      Calendar.current.date(byAdding: .minute, value: 30, to: $0)
    } ?? defaultDue)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("卡片") {
          TextField("标题", text: $title)
          TextField("内容", text: $content, axis: .vertical).lineLimit(4...10)
          Picker("类型", selection: cardType) {
            Text("任务").tag("task")
            Text("目录").tag("directory")
            Text("重复规则").tag("recurrence")
          }
        }
        if repeatRule {
          Section("重复") {
            Stepper("每 \(repeatInterval) 个周期", value: $repeatInterval, in: 1...999)
            Picker("周期", selection: $repeatUnit) {
              Text("分钟").tag(RepeatUnit.minute)
              Text("小时").tag(RepeatUnit.hour)
              Text("天").tag(RepeatUnit.day)
              Text("周").tag(RepeatUnit.week)
              Text("月").tag(RepeatUnit.month)
            }
            DatePicker("首次开始时间", selection: $repeatStart)
            Text("创建后可在卡片详情中设置多个星期或月份日期、截止偏移和过期自动暂停。")
              .font(.caption).foregroundStyle(.secondary)
          }
        } else if !directory {
          Section("状态") {
            Picker("执行状态", selection: $status) {
              Text("未开始").tag(CardStatus.staged)
              Text("进行中").tag(CardStatus.inProgress)
              Text("已完成").tag(CardStatus.done)
              Text("已暂停").tag(CardStatus.abandoned)
            }
            Toggle("重要", isOn: $flagged)
          }
          Section("时间") {
            Toggle("开始时间", isOn: $hasStart)
            if hasStart { DatePicker("开始", selection: $start) }
            Toggle("截止时间", isOn: $hasDue)
            if hasDue { DatePicker("截止", selection: $due) }
            if !scheduleIsValid {
              Text("截止时间必须晚于开始时间。").font(.footnote).foregroundStyle(.red)
            }
          }
        }
      }
      .navigationTitle("添加卡片")
#if os(iOS)
      .navigationBarItems(leading: cancelButton, trailing: addButton)
#else
      .toolbar { formToolbar }
#endif
    }
    .onChange(of: repeatUnit) { unit in
      guard repeatRule else { return }
      let calendar = Calendar.current
      if unit == .hour {
        repeatStart = calendar.date(bySetting: .minute,
          value: Int(model.cardDefaults.repeatHourlyStartMinute), of: repeatStart) ?? repeatStart
      } else if unit == .day || unit == .week || unit == .month {
        let parts = model.cardDefaults.repeatDefaultStartTime.split(separator: ":").compactMap { Int($0) }
        if parts.count == 2 {
          repeatStart = calendar.date(bySettingHour: parts[0], minute: parts[1], second: 0,
            of: repeatStart) ?? repeatStart
        }
      }
    }
  }

  @ToolbarContentBuilder
  private var formToolbar: some ToolbarContent {
    ToolbarItem(placement: .cancellationAction) { cancelButton }
    ToolbarItem(placement: .confirmationAction) { addButton }
  }

  private var cancelButton: some View { Button("取消") { presented = false } }
  private var addButton: some View {
    Button("添加") { Task {
      saving = true
      let created = repeatRule
        ? await model.addRecurrenceRule(title: title, content: content,
            interval: Int64(repeatInterval), unit: repeatUnit, start: repeatStart,
            kanbanId: destinationKanbanId)
        : await model.addTask(title: title, content: content, status: status,
            flagged: directory ? false : flagged,
            availableAt: !directory && hasStart ? ISO8601DateFormatter().string(from: start) : nil,
            dueAt: !directory && hasDue ? ISO8601DateFormatter().string(from: due) : nil,
            directory: directory, kanbanId: destinationKanbanId)
      if created { presented = false }
      saving = false
    }}.disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !scheduleIsValid)
  }
  private var cardType: Binding<String> {
    Binding(get: { repeatRule ? "recurrence" : directory ? "directory" : "task" }, set: { value in
      directory = value == "directory"
      repeatRule = value == "recurrence"
    })
  }
  private var scheduleIsValid: Bool { directory || repeatRule || !hasStart || !hasDue || due > start }
}

private struct VisitHistoryView: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var presented: Bool
  let open: (IOSVisitHistoryEntry) -> Void
  @State private var mode = "visits"
  @State private var events: [KernelChangeEvent] = []

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        Picker("历史类型", selection: $mode) {
          Text("访问足迹").tag("visits")
          Text("操作记录").tag("events")
        }.pickerStyle(.segmented).padding(.horizontal).padding(.vertical, 10)
        if mode == "visits" && model.visitHistory.isEmpty || mode == "events" && events.isEmpty {
          VStack(spacing: 12) {
            Image(systemName: mode == "visits" ? "shoeprints.fill" : "clock.arrow.circlepath")
              .font(.system(size: 38)).foregroundStyle(.secondary)
            Text(mode == "visits" ? "暂无访问记录" : "暂无操作记录").font(.headline)
            Text(mode == "visits" ? "访问项目、看板、卡片或其他页面后会显示在这里。" : "数据变更后会显示在这里。")
              .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
          }.padding(28).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if mode == "visits" {
          List(model.visitHistory) { entry in
            Button { open(entry) } label: {
              HStack(spacing: 11) {
                Image(systemName: symbol(entry)).foregroundStyle(.tint).frame(width: 22)
                VStack(alignment: .leading, spacing: 3) {
                  Text(entry.label).foregroundStyle(.primary).lineLimit(2)
                  HStack(spacing: 6) {
                    if let detail = entry.detail { Text(detail) }
                    Text(Date(timeIntervalSince1970: entry.visitedAt), style: .relative)
                  }.font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
              }
            }.buttonStyle(.plain)
          }
        } else {
          List(events, id: \.eventId) { event in
            HStack(alignment: .top, spacing: 11) {
              Image(systemName: eventSymbol(event)).foregroundStyle(.tint).frame(width: 22)
              VStack(alignment: .leading, spacing: 3) {
                Text(eventLabel(event)).foregroundStyle(.primary)
                if !event.changedFields.isEmpty {
                  Text(event.changedFields.joined(separator: "、"))
                    .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
                if let date = eventDate(event.occurredAt) {
                  Text(date, style: .relative).font(.caption2).foregroundStyle(.tertiary)
                }
              }
            }.padding(.vertical, 2)
          }
        }
      }
      .navigationTitle("历史")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("关闭") { presented = false } }
        if mode == "visits" && !model.visitHistory.isEmpty {
          ToolbarItem(placement: .primaryAction) {
            Button("清空", role: .destructive) { model.clearVisitHistory() }
          }
        }
      }
      .task { events = await model.loadRecentEvents() }
    }
  }

  private func eventLabel(_ event: KernelChangeEvent) -> String {
    let type: String
    switch event.entityType.rawValue {
    case "project": type = "项目"
    case "kanban": type = "看板"
    case "tag": type = "Tag"
    case "habit": type = "习惯"
    case "focus_record": type = "专注记录"
    default: type = "卡片"
    }
    let operation: String
    switch event.operation {
    case "created": operation = "已创建"
    case "deleted": operation = "已删除"
    case "restored": operation = "已恢复"
    default: operation = "已更新"
    }
    return "\(type)\(operation)"
  }

  private func eventSymbol(_ event: KernelChangeEvent) -> String {
    switch event.entityType.rawValue {
    case "project": return "folder"
    case "kanban": return "rectangle.3.group"
    case "tag": return "tag"
    case "habit": return "checkmark.circle"
    case "focus_record": return "timer"
    default: return "rectangle"
    }
  }

  private func eventDate(_ value: String) -> Date? {
    return WorkspaceTime.parse(value)
  }

  private func symbol(_ entry: IOSVisitHistoryEntry) -> String {
    if entry.cardId != nil { return entry.detail == "笔记" ? "note.text" : "rectangle" }
    if entry.kanbanId != nil { return "rectangle.3.group" }
    if entry.projectId != nil { return "folder" }
    switch entry.page {
    case "inbox": return "tray"
    case "planning": return "calendar"
    case "search": return "magnifyingglass"
    case "important": return "flag"
    case "habits": return "checkmark.circle"
    case "tags": return "tag"
    case "statistics": return "chart.bar"
    default: return "gearshape"
    }
  }
}

private struct FocusTimerBanner: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let state: IOSFocusState

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { context in
      let remaining = state.running
        ? max(0, state.endsAt - context.date.timeIntervalSince1970 * 1_000)
        : max(0, state.remainingMs)
      HStack(spacing: 10) {
        Image(systemName: state.running ? "timer" : "pause.circle")
          .foregroundStyle(Color.accentColor)
        VStack(alignment: .leading, spacing: 1) {
          Text(model.focusTargetTitle(state)).font(.caption.weight(.semibold)).lineLimit(1)
          Text(state.running ? "专注进行中" : "专注已暂停")
            .font(.caption2).foregroundStyle(.secondary)
        }
        Spacer(minLength: 4)
        Text(Self.duration(remaining)).font(.system(.body, design: .monospaced).weight(.semibold))
        Button { Task { await model.toggleFocusPause() } } label: {
          Image(systemName: state.running ? "pause.fill" : "play.fill")
        }.buttonStyle(.borderless).accessibilityLabel(state.running ? "暂停" : "继续")
        Menu {
          Button("完成本次专注", systemImage: "checkmark") { Task { await model.completeFocus() } }
          Button("取消本次专注", systemImage: "xmark", role: .destructive) {
            Task { await model.cancelFocus() }
          }
        } label: { Image(systemName: "ellipsis.circle") }
      }
      .padding(.horizontal, 13).frame(height: 48)
      .background(.bar)
      .overlay(alignment: .bottom) { Divider() }
      .task(id: state.running && remaining <= 0) {
        if state.running && remaining <= 0 { await model.finishFocusIfNeeded(at: context.date) }
      }
    }
  }

  private static func duration(_ milliseconds: Double) -> String {
    let seconds = max(0, Int(ceil(milliseconds / 1_000)))
    return String(format: "%02d:%02d", seconds / 60, seconds % 60)
  }
}

private extension View {
  func cardManagementMenu(card: BoardCard, edit: @escaping () -> Void,
                          toggleCompletion: @escaping () -> Void,
                          toggleFlagged: @escaping () -> Void) -> some View {
    contextMenu {
      Button("编辑卡片", systemImage: "pencil", action: edit)
      if card.cardType != .directory && !card.isDirectory {
        Button(card.status == .done ? "重新打开" : "标记为完成",
          systemImage: card.status == .done ? "arrow.uturn.backward" : "checkmark.circle",
          action: toggleCompletion)
      }
      if IOSCardActionPolicy.canToggleImportance(card) {
        Button(card.flagged ? "取消重要" : "标记为重要",
          systemImage: card.flagged ? "flag.slash" : "flag", action: toggleFlagged)
      }
    }
  }
}

private extension KanbanShell {
  var displayTitle: String {
    let normalizedId = id.lowercased()
    let normalizedTitle = title.lowercased()
    if normalizedId == "__yishankanban_inbox__"
        || normalizedId.hasPrefix("__yishankanban_project_inbox__:")
        || normalizedTitle == "__yishankanban_inbox__" {
      return "收件箱"
    }
    return title
  }
}

private extension Color {
  static func yishankanban(hex: String) -> Color {
    let value = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    guard value.count == 6, let number = UInt64(value, radix: 16) else { return .accentColor }
    return Color(red: Double((number >> 16) & 255) / 255, green: Double((number >> 8) & 255) / 255,
      blue: Double(number & 255) / 255)
  }
}
#endif
