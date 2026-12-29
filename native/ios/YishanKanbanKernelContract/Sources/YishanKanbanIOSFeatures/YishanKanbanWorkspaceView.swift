#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import SwiftUI

#if os(iOS)
import StoreKit

enum IOSStoreProducts {
  static let pro = "com.seanran.yishankanban.ios.pro"
  static let tips = (1...5).map { "com.seanran.yishankanban.ios.tip.\($0)" }

  static func availableTips() async throws -> [Product] {
    let products = try await Product.products(for: tips + [pro])
    guard let unlock = products.first(where: { $0.id == pro && $0.type == .nonConsumable }) else { return [] }
    return products.filter {
      tips.contains($0.id) && $0.type == .consumable && $0.price > 0 && $0.price < unlock.price
        && $0.priceFormatStyle.currencyCode == unlock.priceFormatStyle.currencyCode
    }.sorted { $0.price < $1.price }
  }
}

public struct YishanPrivacyPolicy: View {
  @Environment(\.locale) private var locale
  public init() {}
  public var body: some View {
    let suffix = locale.language.languageCode?.identifier == "zh" ? "zh" : "en"
    ScrollView {
      if let url = Bundle.main.url(forResource: "privacy-" + suffix, withExtension: "txt"),
         let text = try? String(contentsOf: url, encoding: .utf8) {
        Text(verbatim: text).textSelection(.enabled).padding()
      } else {
        Text("隐私政策暂不可用。")
      }
    }.navigationTitle("隐私政策").navigationBarTitleDisplayMode(.inline)
  }
}

private struct DeveloperTips: View {
  @State private var offers: [Product] = []
  @State private var busy = false
  @State private var message = ""

  var body: some View {
    DisclosureGroup("支持作者") {
      Text("自愿打赏，可重复购买。").font(.caption).foregroundStyle(.secondary)
      if offers.isEmpty {
        Button("查看打赏选项") { Task { await submit(nil) } }.disabled(busy)
      }
      ForEach(offers, id: \.id) { product in
        Button { Task { await submit(product) } } label: {
          HStack { Text(product.displayName); Spacer(); Text(product.displayPrice) }
        }.disabled(busy)
      }
      if busy { ProgressView() }
      if !message.isEmpty { Text(message).font(.callout) }
    }
  }

  @MainActor private func submit(_ selected: Product?) async {
    guard !busy else { return }
    busy = true
    message = ""
    defer { busy = false }
    do {
      offers = try await IOSStoreProducts.availableTips()
      guard !offers.isEmpty else { message = String(localized: "暂时无法获取打赏价格。"); return }
      guard let selected else { return }
      guard let current = offers.first(where: {
        $0.id == selected.id && $0.price == selected.price && $0.displayPrice == selected.displayPrice &&
          $0.priceFormatStyle.currencyCode == selected.priceFormatStyle.currencyCode
      }) else { message = String(localized: "价格已更新，请重新选择。"); return }
      switch try await current.purchase() {
      case .success(.verified(let payment)) where payment.productID == current.id &&
        payment.productType == .consumable && payment.revocationDate == nil:
        await payment.finish()
        message = String(localized: "感谢你的支持！一步一石，终可移山。")
      case .pending: message = String(localized: "正在等待 Apple 批准。")
      case .userCancelled: break
      default: message = String(localized: "打赏未完成。")
      }
    } catch { message = String(localized: "打赏未完成。") }
  }
}
#endif

enum IOSSyncIndicator: String {
  case idle = "Nav-synchronize"
  case syncing = "Nav-SyncOutlined"
  case success = "Nav-synchronized"
  case failed = "Nav-syncFailed"

  static func resolve(syncing: Bool, quietPoll: Bool, completed: Bool, failed: Bool) -> Self {
    if syncing && !quietPoll { return .syncing }
    if failed { return .failed }
    return completed ? .success : .idle
  }

  var color: Color {
    switch self {
    case .success: return Color(red: 0.086, green: 0.561, blue: 0.514)
    case .failed: return .red
    case .syncing: return .accentColor
    case .idle: return .primary
    }
  }
}

private extension View {
  func mobilePageTitle() -> some View {
    font(.title2.bold()).foregroundStyle(Color.primary).accessibilityAddTraits(.isHeader)
  }

  func rootPage() -> some View {
#if os(iOS)
    toolbar(.hidden, for: .navigationBar)
#else
    self
#endif
  }

#if os(iOS)
  func belowFocusBanner(_ model: YishanKanbanWorkspaceModel) -> some View {
    VStack(spacing: 0) {
      if model.showTimerBanner, !model.untimedBannerHidden, let state = model.focusState {
        FocusTimerBanner(model: model, state: state)
          .fixedSize(horizontal: false, vertical: true)
      }
      self
    }
  }

  func rootPage<Controls: View>(_ model: YishanKanbanWorkspaceModel, @ViewBuilder controls: () -> Controls) -> some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) { controls() }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(.bar)
      Divider()
      self.belowFocusBanner(model)
    }.rootPage()
  }

  @ViewBuilder func inboxListStyle(_ enabled: Bool) -> some View {
    if enabled {
      listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Color(uiColor: .systemGroupedBackground))
    } else {
      self
    }
  }

#endif

  func detailTitleStyle() -> some View {
#if os(iOS)
    navigationBarTitleDisplayMode(.inline)
#else
    self
#endif
  }
}

private extension Button where Label == SwiftUI.Label<Text, Image> {
  init(_ title: String, glyph: String, role: ButtonRole? = nil, action: @escaping () -> Void) {
    self.init(role: role, action: action) { SwiftUI.Label(title, image: glyph) }
  }
}

#if os(iOS)
import PhotosUI
import UniformTypeIdentifiers
import WebKit
import UIKit

enum IOSQuickSidebarAction: String, CaseIterable, Identifiable {
  case search, visitHistory, projectFocus, reminders, synchronize, globalFocus, privacy

  var id: String { rawValue }
  var title: String {
    switch self {
    case .search: return String(localized: "搜索")
    case .visitHistory: return String(localized: "足迹")
    case .projectFocus: return String(localized: "聚焦")
    case .reminders: return String(localized: "提醒")
    case .synchronize: return String(localized: "同步")
    case .globalFocus: return String(localized: "快速推进")
    case .privacy: return String(localized: "隐私空间")
    }
  }
  var symbol: String {
    switch self {
    case .search: return "Nav-SearchIcon"
    case .visitHistory: return "Nav-visitHistory"
    case .projectFocus: return "Nav-projectFocus"
    case .reminders: return "Nav-reminders"
    case .synchronize: return "Nav-synchronize"
    case .globalFocus: return "Nav-globalFocus"
    case .privacy: return "Nav-privacy"
    }
  }
}


private struct YishanKanbanRefreshFromCloudKey: EnvironmentKey {
  static let defaultValue: @MainActor @Sendable () async -> Void = {}
}

private struct FocusLocationKey: EnvironmentKey {
  static let defaultValue: @MainActor (String) async -> Void = { _ in }
}

private extension EnvironmentValues {
  var locateFocusCard: @MainActor (String) async -> Void {
    get { self[FocusLocationKey.self] }
    set { self[FocusLocationKey.self] = newValue }
  }
  var yishankanbanRefreshFromCloud: @MainActor @Sendable () async -> Void {
    get { self[YishanKanbanRefreshFromCloudKey.self] }
    set { self[YishanKanbanRefreshFromCloudKey.self] = newValue }
  }
}

private struct ProjectFocusPicker: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Environment(\.dismiss) private var dismiss
  @State private var ids = Set<String>()
  @State private var saving = false
  @State private var failed = false

  var body: some View {
    NavigationStack {
      List {
        Button("取消聚焦") { ids.removeAll() }.disabled(ids.isEmpty)
        ForEach(model.projects, id: \.id) { project in
          Button {
            if !ids.insert(project.id).inserted { ids.remove(project.id) }
          } label: {
            AppMenuRow(title: project.title, dot: Color.yishankanban(hex: project.color),
              selected: ids.contains(project.id), literal: true)
          }.accessibilityAddTraits(ids.contains(project.id) ? .isSelected : [])
        }
        if model.canLoadMoreProjects {
          Button("加载更多项目") { Task { try? await model.loadMoreProjects() } }
        }
      }
      .disabled(saving)
      .navigationTitle("聚焦").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
          Button("完成") {
            saving = true
            Task {
              if await model.saveProjectFocus(ids) { dismiss() } else { failed = true }
              saving = false
            }
          }.disabled(saving)
        }
      }
      .onAppear { ids = model.projectFocusIds }
      .alert("聚焦设置未保存，请重试。", isPresented: $failed) { Button("知道了", role: .cancel) {} }
    }
    .interactiveDismissDisabled(saving)
  }
}

private struct DataManagementTarget: Identifiable {
  let lifecycle: String
  let type: String
  let entityId: String
  var id: String { "\(lifecycle):\(type):\(entityId)" }
}

private struct MobileSearchIdentity: Equatable {
  let value: String
  let options: MobileSearchOptions
  let focus: Set<String>
  let generation: UInt64
  let version: String
}

// Popover contents share a leading column policy. The accessory never consumes title space.
private struct AppMenuRow: View {
  let title: String
  var glyph: String? = nil
  var dot: Color? = nil
  var selected = false
  var destructive = false
  var literal = false
  @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = 15

  var body: some View {
    HStack(spacing: 10) {
      if let glyph {
        Image(glyph).resizable().scaledToFit().frame(width: 18, height: 18)
          .foregroundStyle(destructive ? Color.red : Color.secondary)
          .frame(width: 22).accessibilityHidden(true)
      } else if let dot {
        Circle().fill(dot).frame(width: 10, height: 10).frame(width: 22).accessibilityHidden(true)
      }
      (literal ? Text(verbatim: title) : Text(LocalizedStringKey(title)))
        .font(.system(size: size)).multilineTextAlignment(.leading)
        .foregroundStyle(destructive ? Color.red : Color.primary)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      Image("Nav-CheckOutlined").resizable().scaledToFit().frame(width: 16, height: 16)
        .foregroundStyle(.tint).opacity(selected ? 1 : 0).accessibilityHidden(true)
    }
    .padding(.vertical, 6).frame(minHeight: 44).contentShape(Rectangle())
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

private struct MenuHeight: PreferenceKey {
  static let defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

private final class MenuCommand: ObservableObject {
  var pending: (() -> Void)?
  func finish() {
    let action = pending
    pending = nil
    action?()
  }
}

public struct AppMenu<Content: View, Trigger: View>: View {
  @ViewBuilder let content: () -> Content
  @ViewBuilder let label: () -> Trigger
  @State private var presented = false
  @State private var height: CGFloat = 280
  @StateObject private var command = MenuCommand()

  public init(@ViewBuilder content: @escaping () -> Content, @ViewBuilder label: @escaping () -> Trigger) {
    self.content = content
    self.label = label
  }

  private var panel: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0, content: content)
        .font(.subheadline).buttonStyle(.plain)
        .toggleStyle(.switch)
        .padding(.horizontal, 16).padding(.vertical, 6)
        .background(GeometryReader { proxy in
          Color.clear.preference(key: MenuHeight.self, value: proxy.size.height)
        })
    }
    .environmentObject(command)
    .onPreferenceChange(MenuHeight.self) { if $0 > 0 { height = ceil($0) } }
    .onDisappear { command.finish() }
    .lineLimit(nil)
    .textCase(nil)
  }

  public var body: some View {
    Button { presented = true } label: { label().contentShape(Rectangle()) }
      .buttonStyle(.plain)
      .popover(isPresented: $presented) {
        if #available(iOS 16.4, *) {
          panel.frame(idealWidth: 292, maxWidth: 320, idealHeight: min(height, 460), maxHeight: 460)
            .presentationCompactAdaptation(.popover)
        } else {
          panel.presentationDetents([.height(min(height + 20, 460)), .large])
        }
      }
  }
}

public struct AppMenuAction: View {
  let title: String
  let glyph: String?
  let dot: Color?
  let role: ButtonRole?
  let selected: Bool
  let action: () -> Void
  @EnvironmentObject private var command: MenuCommand
  @Environment(\.dismiss) private var dismiss

  public init(_ title: String, glyph: String? = nil, dot: Color? = nil, role: ButtonRole? = nil, selected: Bool = false,
       action: @escaping () -> Void) {
    self.title = title
    self.glyph = glyph
    self.dot = dot
    self.role = role
    self.selected = selected
    self.action = action
  }

  public var body: some View {
    Button(role: role) {
      // Finish dismissing this popover before an action opens a form or confirmation.
      command.pending = action
      dismiss()
    } label: {
      AppMenuRow(title: title, glyph: glyph, dot: dot, selected: selected, destructive: role == .destructive)
    }
  }
}

private struct AppMultiSelect: View {
  let title: String
  let selected: Bool
  var dot: Color? = nil
  var glyph: String? = nil
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      AppMenuRow(title: title, glyph: glyph, dot: dot, selected: selected, literal: dot != nil)
    }
  }
}

private struct AppMenuGroup<Content: View>: View {
  let title: LocalizedStringKey
  @ViewBuilder let content: () -> Content
  init(_ title: LocalizedStringKey, @ViewBuilder content: @escaping () -> Content) {
    self.title = title
    self.content = content
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title).font(.caption.weight(.medium)).foregroundStyle(.secondary).padding(.vertical, 8)
      content()
    }
  }
}

private func taskMenuIcon(_ id: String) -> String? {
  switch id {
  case "waiting": return "Nav-TaskWaiting"
  case "in_progress": return "Nav-TaskActive"
  case "done": return "Nav-TaskDone"
  case "abandoned", "paused": return "Nav-TaskPaused"
  case "staged": return "Nav-TaskSomeday"
  default: return nil
  }
}

private struct AppSelect<Value: Hashable>: View {
  let title: String
  @Binding var selection: Value
  let options: [(Value, String)]
  let compact: Bool
  let icon: (Value) -> String?
  let dot: (Value) -> Color?

  init(_ title: String, selection: Binding<Value>, options: [(Value, String)], compact: Bool = false,
       icon: @escaping (Value) -> String? = { _ in nil }, dot: @escaping (Value) -> Color? = { _ in nil }) {
    self.title = title
    _selection = selection
    self.options = options
    self.compact = compact
    self.icon = icon
    self.dot = dot
  }

  var body: some View {
    let current = options.first { $0.0 == selection }?.1 ?? ""
    AppMenu {
      ForEach(Array(options.enumerated()), id: \.offset) { _, item in
        AppMenuAction(item.1, glyph: icon(item.0), dot: dot(item.0), selected: selection == item.0) {
          if selection != item.0 { selection = item.0 }
        }
      }
    } label: {
      HStack(spacing: 6) {
        if !compact {
          Text(LocalizedStringKey(title)).foregroundStyle(.primary)
          Spacer(minLength: 8)
        }
        Text(LocalizedStringKey(current)).foregroundStyle(.tint).lineLimit(1)
        Image("Nav-DownOutlined").resizable().scaledToFit().frame(width: 12, height: 12)
          .foregroundStyle(.secondary).accessibilityHidden(true)
      }
      .frame(minHeight: compact ? 32 : 40)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(LocalizedStringKey(title)))
      .accessibilityValue(Text(LocalizedStringKey(current)))
    }.disabled(options.isEmpty)
  }
}

private struct MobileSearchMenu: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var options: MobileSearchOptions
  let catalog: NoteCatalog
  let total: Int64?
  @State private var tool: SearchTool?
  @State private var draft = MobileSearchOptions()

  private typealias Choice = (String,String)
  private let scopes = [("", "全部"), ("task", "任务"), ("note", "笔记"), ("board", "看板"), ("project", "项目")]
  private let states = [("active","正常"),("archived","已归档"),("deleted","已删除")]
  private let statuses = [("waiting","等待中"),("in_progress","进行中"),("staged","将来某时"),("done","已完成"),("abandoned","已暂停")]
  private let dates = [(0,"不限"),(1,"今天"),(-1,"昨天"),(7,"近7天"),(30,"近30天"),(-2,"自定义")]
  private let fields = [("updated","更新时间"),("created","创建时间"),("start","开始时间"),("due","截止时间"),("completed","完成时间")]
  private let orders = [("relevance","相关性"),("updated","更新时间"),("created","创建时间"),("due","截止时间")]
  private var projects: [Choice] {
    model.visibleProjects.filter { model.projectFocusIds.isEmpty || model.projectFocusIds.contains($0.id) }.map { ($0.id,$0.title) }
  }
  private var tags: [Choice] { let tree = IOSTagTree(catalog.tags); return tree.rows.map { ($0.id,tree.paths[$0.id] ?? $0.title) } }
  private var scope: String { options.selectedScope }
  private func summary(_ key: SearchTool) -> String? {
    func names(_ ids: Set<String>, _ items: [Choice], translate: Bool = false) -> String? {
      guard !ids.isEmpty else { return nil }
      guard let first = items.first(where: { ids.contains($0.0) }) else { return String(ids.count) }
      let label = translate ? String(localized: String.LocalizationValue(first.1)) : first.1
      return ids.count == 1 ? label : "\(label) +\(ids.count - 1)"
    }
    switch key {
    case .project: return names(options.projects,projects)
    case .lifecycle: return options.lifecycle == ["active"] ? nil : names(options.lifecycle,states,translate:true)
    case .status: return names(options.statuses,statuses,translate:true)
    case .tag:
      if !options.tag.isEmpty { return tags.first { $0.0 == options.tag }?.1 ?? options.tag }
      return names(options.tagIds,tags)
    case .board: return catalog.boards[options.board]
    case .folder: return catalog.folders.first { $0.id == options.folder }?.title
    case .date:
      guard options.range != 0, let date = dates.first(where: { $0.0 == options.range }) else { return nil }
      return String(localized: String.LocalizationValue(date.1))
    case .more: return nil
    }
  }
  private func show(_ key: SearchTool) {
    draft = options
    tool = key
  }
  private func chip(_ key: SearchTool) -> some View {
    let label = summary(key)
    return HStack(spacing: 0) {
      Button { show(key) } label: {
        HStack(spacing: 4) {
          if let label { Text(verbatim: label).lineLimit(1).frame(maxWidth: 108) }
          else {
            Text(LocalizedStringKey(key.rawValue))
            Image("Nav-DownOutlined").resizable().scaledToFit().frame(width: 10,height: 10)
          }
        }.padding(.leading,10).padding(.trailing,label == nil ? 9 : 0).frame(minHeight: 32).contentShape(Rectangle())
      }.accessibilityIdentifier("search.filter." + key.rawValue)
      if label != nil {
        Button { options.reset(key) } label: {
          Image("Nav-Close").resizable().scaledToFit().frame(width: 12,height: 12)
            .frame(width: 30,height: 32).contentShape(Rectangle())
        }.accessibilityLabel(Text("清除") + Text(LocalizedStringKey(key.rawValue)))
      }
    }
    .foregroundStyle(label == nil ? Color.secondary : Color.accentColor)
    .background(label == nil ? Color.secondary.opacity(0.09) : Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
  }
  var body: some View {
    VStack(spacing: 5) {
      HStack(spacing: 0) {
        ForEach(scopes,id: \.0) { item in
          Button {
            options.selectScope(item.0)
          } label: {
            Text(LocalizedStringKey(item.1)).frame(maxWidth: .infinity,minHeight: 34)
              .foregroundStyle(scope == item.0 ? Color.accentColor : Color.secondary)
              .overlay(alignment: .bottom) { if scope == item.0 { Capsule().fill(Color.accentColor).frame(width: 28,height: 2) } }
              .contentShape(Rectangle())
          }.accessibilityAddTraits(scope == item.0 ? .isSelected : [])
        }
      }
      HStack(spacing: 6) {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 6) { ForEach(options.quickTools) { chip($0) } }
        }
        let active = options != MobileSearchOptions(notes: options.notes, scope: options.scope)
        Button { show(.more) } label: {
          Image(active ? "Nav-FilterActive" : "Nav-projectFocus").frame(width: 36,height: 34)
            .foregroundStyle(active ? Color.accentColor : Color.secondary)
        }.accessibilityLabel("更多筛选").accessibilityIdentifier("search.filters")
      }.font(.footnote)
      if let total {
        HStack {
          Text("共 \(total) 项")
          Spacer()
          Menu {
            Picker("排序", selection: $options.order) {
              ForEach(orders,id: \.0) { Text(LocalizedStringKey($0.1)).tag($0.0) }
            }
          } label: {
            HStack(spacing: 4) {
              Text(LocalizedStringKey(orders.first { $0.0 == options.order }?.1 ?? "相关性"))
              Image("Nav-DownOutlined").resizable().scaledToFit().frame(width: 10,height: 10)
            }.frame(minHeight: 26)
          }
        }.font(.caption).foregroundStyle(.secondary)
      }
    }.buttonStyle(.plain).padding(.bottom, 5)
    .sheet(item: $tool) { key in
      NavigationStack {
        Form {
          if key == .project || key == .more {
            Section("项目") {
              if key == .more {
                DisclosureGroup { projectChoices } label: {
                  if let name = summary(.project), draft.projects == options.projects { Text(verbatim: name) }
                  else { Text("选择项目") }
                }
              } else { projectChoices }
            }
          }
          if key == .lifecycle || key == .more {
            Section("数据范围") { choices(states,$draft.lifecycle,translated:true, fallback: ["active"]) }
          }
          if key == .status || key == .more && (scope == "" || scope == "task") {
            Section("卡片状态") { choices(statuses,$draft.statuses,translated:true) }
          }
          if options.notes { noteChoices(key) }
          if (key == .tag && !options.notes) || (key == .more && (scope == "" || scope == "task" || options.notes)) {
            Section("同时包含标签") {
              if tags.isEmpty { Text("暂无标签").foregroundStyle(.secondary) }
              else if key == .more { DisclosureGroup("选择标签") { choices(tags,$draft.tagIds) } }
              else { choices(tags,$draft.tagIds) }
            }
          }
          if key == .date || key == .more { dateChoices }
          if key == .more {
            if scope.isEmpty {
              Section("类型") { choices([("project","项目"),("board","看板"),("card","卡片和笔记")],$draft.types,translated:true) }
            }
            Section {
              Picker("排序",selection: $draft.order) {
                ForEach(orders,id: \.0) { Text(LocalizedStringKey($0.1)).tag($0.0) }
              }
              if scope == "" || scope == "task" {
                Toggle("仅重要",isOn:$draft.important)
                Toggle("合并重复",isOn:$draft.merge)
              }
            }
          }
        }
        .onChange(of: draft.projects) { _ in draft.reset(.board); draft.tag = "" }
        .onChange(of: draft.lifecycle) { _ in draft.reset(.board); draft.tag = "" }
        .navigationTitle(LocalizedStringKey(key.rawValue)).navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("重置") { draft.reset(key) } }
          ToolbarItem(placement: .confirmationAction) {
            Button("完成") {
              if draft.range == 0 { draft.reset(.date) }
              options = draft
              tool = nil
            }
          }
        }
      }.presentationDetents([.medium,.large]).presentationDragIndicator(.visible)
    }
  }
  @ViewBuilder private var projectChoices: some View {
    choices(projects,$draft.projects)
    if model.canLoadMoreProjects { Button("加载更多项目") { Task { try? await model.loadMoreProjects() } } }
  }
  private func choices(_ values: [Choice], _ selection: Binding<Set<String>>, translated: Bool = false, fallback: Set<String> = []) -> some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: translated ? 82 : 124))], spacing: 8) {
      ForEach(values,id: \.0) { item in
        let selected = selection.wrappedValue.contains(item.0)
        Button {
          var ids = selection.wrappedValue
          if !ids.insert(item.0).inserted { ids.remove(item.0) }
          if ids.isEmpty { ids = fallback }
          selection.wrappedValue = ids
        } label: {
          Group {
            if translated { Text(LocalizedStringKey(item.1)) } else { Text(verbatim: item.1) }
          }.font(.subheadline).lineLimit(2).padding(.horizontal,5).frame(maxWidth: .infinity,minHeight: 40)
            .foregroundStyle(selected ? Color.accentColor : Color.primary)
            .background(selected ? Color.accentColor.opacity(0.13) : Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 9))
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }
  private var dateChoices: some View {
    Section("时间") {
      Picker("时间字段",selection: $draft.dateField) {
        ForEach(fields,id: \.0) { Text(LocalizedStringKey($0.1)).tag($0.0) }
      }
      Picker("时间范围",selection: $draft.range) {
        ForEach(dates,id: \.0) { Text(LocalizedStringKey($0.1)).tag($0.0) }
      }.pickerStyle(.inline)
      if draft.range == -2 {
        DatePicker("从",selection: $draft.from,in: ...draft.through,displayedComponents: .date)
        DatePicker("至",selection: $draft.through,in: draft.from...,displayedComponents: .date)
      }
    }.onChange(of: draft.range) { range in
      if range == -2 && draft.from.timeIntervalSince1970 == 0 { draft.from = Date(); draft.through = draft.from }
    }
  }
  @ViewBuilder private func noteChoices(_ key: SearchTool) -> some View {
    if key == .more && (draft.projects != options.projects || draft.lifecycle != options.lifecycle) {
      Text("应用项目或数据范围后，可重新选择看板、目录和标签。").font(.caption).foregroundStyle(.secondary)
    } else if key == .more {
      DisclosureGroup("看板、目录和标签") { notePickers(key) }
    } else { notePickers(key) }
  }
  @ViewBuilder private func notePickers(_ key: SearchTool) -> some View {
    if key == .board || key == .more {
      Picker("看板",selection: $draft.board) {
        Text("全部看板").tag("")
        ForEach(catalog.boards.keys.sorted(),id: \.self) { id in Text(verbatim: catalog.boards[id] ?? "").tag(id) }
      }.pickerStyle(.inline).onChange(of: draft.board) { _ in draft.folder = "" }
    }
    if key == .folder || key == .more {
      Picker("目录",selection: $draft.folder) {
        Text("全部目录").tag("")
        ForEach(catalog.folders.filter { draft.board.isEmpty || $0.boardId == draft.board },id: \.id) { item in
          Text(verbatim: item.title).tag(item.id)
        }
      }.pickerStyle(.inline)
    }
    if key == .tag || key == .more {
      Picker("标签",selection: $draft.tag) {
        Text("全部标签").tag("")
        ForEach(Set(catalog.noteTags.values.flatMap { $0 }).sorted(),id: \.self) { tag in Text(verbatim: tag).tag(tag) }
        ForEach(tags,id: \.0) { tag in Text(verbatim: tag.1).tag(tag.0) }
      }.pickerStyle(.inline)
    }
  }
}

private struct PageSearchField: View {
  let prompt: LocalizedStringKey
  @Binding var query: String
  var autofocus = false
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 6) {
      Image("Nav-SearchIcon").foregroundStyle(.secondary)
      TextField(prompt, text: $query).submitLabel(.search)
        .focused($focused)
        .task {
          guard autofocus else { return }
          await Task.yield()
          if !Task.isCancelled { focused = true }
        }
      if !query.isEmpty {
        Button { query = "" } label: {
          Image("Nav-Close").frame(width: 44, height: 44)
        }.accessibilityLabel("清空")
      }
    }
  }
}


/// A visible list footer may survive any number of page changes. Advance on
/// cursor changes, and leave a retry button if a read makes no progress.
private struct ListContinuation: View {
  let position: ListPagePosition
  let load: @MainActor () async -> Void
  @State private var stopped: ListPagePosition?
  @State private var retry = false

  var body: some View {
    Group {
      if stopped == position {
        Button("重试") { stopped = nil; retry.toggle() }
      } else {
        ProgressView()
      }
    }
    .frame(maxWidth: .infinity, minHeight: 44)
    .task(id: Attempt(position: position, retry: retry)) {
      guard stopped != position else { return }
      await load()
      if !Task.isCancelled { stopped = position }
    }
  }

  private struct Attempt: Equatable {
    let position: ListPagePosition
    let retry: Bool
  }
}

// Only the outgoing frame is retained. The destination remains a single live SwiftUI
// hierarchy, so paging never creates a second owner for editing or list requests.
private struct SwipePageReady: PreferenceKey {
  static let defaultValue: String? = nil
  static func reduce(value: inout String?, nextValue: () -> String?) {
    if let next = nextValue() { value = next }
  }
}

private struct PageEdges {
  var previous = true
  var next = true

  static func at(_ index: Int?, count: Int, more: Bool = false) -> Self {
    guard let index else { return Self(previous: false, next: false) }
    return Self(previous: index > 0, next: index + 1 < count || more)
  }
}

@MainActor private final class PageSlide: ObservableObject {
  weak var host: UIView?
  var edges = PageEdges()
  @Published private(set) var direction: CGFloat = 0
  @Published private(set) var revealed = false
  private var cleanup: Task<Void, Never>?
  private var frame: UIView?
  private(set) var releaseOffset: CGFloat = 0
  private var returning = false
  var isMoving: Bool { frame != nil || direction != 0 }

  // Move just the captured layer. Dragging must not invalidate a list or start a query.
  private func snapshot() {
    guard frame == nil, let host, let window = host.window, !host.bounds.isEmpty,
          let image = window.resizableSnapshotView(from: host.convert(host.bounds, to: window),
            afterScreenUpdates: false, withCapInsets: .zero) else { return }
    image.frame = host.bounds
    host.backgroundColor = .systemGroupedBackground
    host.addSubview(image)
    frame = image
  }

  func track(_ dx: CGFloat) {
    guard direction == 0, !UIAccessibility.isReduceMotionEnabled, let host else { return }
    if returning { reset() }
    snapshot()
    guard let frame else { return }
    let edge = dx < 0 ? !edges.next : !edges.previous
    releaseOffset = PagePanMotion.offset(dx: dx, width: host.bounds.width, atEdge: edge)
    frame.transform = CGAffineTransform(translationX: releaseOffset, y: 0)
  }

  func rebound() {
    guard direction == 0, !returning, let frame else { return }
    returning = true
    UIView.animate(withDuration: 0.2, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
      frame.transform = .identity
    } completion: { [weak self, weak frame] _ in
      guard let self, let frame, self.frame === frame else { return }
      self.reset()
    }
  }

  func capture(_ step: Int) {
    guard direction == 0 else { return }
    if returning { reset() }
    snapshot()
    guard frame != nil else { return }
    direction = CGFloat(step)
    // A failed or cancelled fetch must not leave an inert image over the page.
    scheduleRemoval(after: 1_200_000_000)
  }

  func reveal(reduceMotion: Bool) {
    guard direction != 0, !revealed else { return }
    if reduceMotion { reset(); return }
    host?.backgroundColor = .clear
    withAnimation(.easeOut(duration: 0.22)) { revealed = true }
    scheduleRemoval(after: 240_000_000)
  }

  private func scheduleRemoval(after delay: UInt64) {
    cleanup?.cancel()
    cleanup = Task { @MainActor [weak self] in
      do { try await Task.sleep(nanoseconds: delay) } catch { return }
      self?.reset()
    }
  }

  func reset() {
    cleanup?.cancel()
    frame?.removeFromSuperview()
    frame = nil
    host?.backgroundColor = .clear
    releaseOffset = 0
    returning = false
    direction = 0
    revealed = false
  }
}

private struct OutgoingPageFrame: UIViewRepresentable {
  let slide: PageSlide
  let edges: PageEdges
  func makeUIView(context: Context) -> UIView {
    let host = UIView()
    host.isUserInteractionEnabled = false
    host.accessibilityElementsHidden = true
    slide.host = host
    return host
  }
  func updateUIView(_ view: UIView, context: Context) { slide.edges = edges }
}

private struct SwipeViewport<Content: View>: View {
  @ObservedObject var slide: PageSlide
  var waiting = false
  var edges = PageEdges()
  @ViewBuilder var content: () -> Content
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var phase
  @State private var readyPage: String?

  var body: some View {
    GeometryReader { proxy in
      let distance = slide.direction == 0 ? 0 : proxy.size.width * slide.direction + slide.releaseOffset
      ZStack { content() }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onPreferenceChange(SwipePageReady.self) { readyPage = $0 }
        .offset(x: slide.revealed ? 0 : distance)
        .overlay {
          OutgoingPageFrame(slide: slide, edges: edges)
            .offset(x: slide.revealed ? -distance : 0)
            .allowsHitTesting(false)
        }
        .clipped()
        .allowsHitTesting(slide.direction == 0)
        .onDisappear { slide.reset() }
        .onChange(of: phase) { if $0 != .active { slide.reset() } }
        .onChange(of: proxy.size) { _ in slide.reset() }
        .task(id: waiting ? nil : readyPage) {
          guard !waiting, readyPage != nil, slide.direction != 0 else { return }
          await Task.yield()
          guard !Task.isCancelled else { return }
          slide.reveal(reduceMotion: reduceMotion)
        }
    }
  }
}

private extension View {
  @MainActor @ViewBuilder func slidingContent(_ slide: PageSlide?, edges: PageEdges) -> some View {
    if let slide {
      SwipeViewport(slide: slide, edges: edges) { self }
    } else {
      self
    }
  }
}

#if os(iOS)
private struct DeviceAboutRows: View {
  let code: String
  @AppStorage(LocalDeviceProfile.key) private var savedName = ""
  @State private var editing = false
  @State private var draft = ""
  private var type: String { UIDevice.current.model }

  var body: some View {
    LabeledContent("设备类型", value: type)
    Button {
      draft = LocalDeviceProfile.name(savedName, fallback: type)
      editing = true
    } label: {
      HStack {
        Text("设备名称").foregroundStyle(.primary)
        Spacer()
        Text(LocalDeviceProfile.name(savedName, fallback: type)).lineLimit(1)
        Image("Nav-FormOutlined")
      }
    }
    .alert("设备名称", isPresented: $editing) {
      TextField("设备名称", text: $draft)
      Button("取消", role: .cancel) {}
      Button("保存") { savedName = LocalDeviceProfile.name(draft, fallback: type) }
    } message: { Text("名称和编号会随新建工作空间同步，已有空间的创建来源保持不变。") }
    HStack {
      Text("本机编号")
      Spacer()
      Text(code).monospaced().textSelection(.enabled)
      Button("复制") { UIPasteboard.general.string = code }.buttonStyle(.borderless)
    }
  }
}
#endif

public struct WorkspaceInfoLabel<Label: View>: View {
  private let details: () async -> String
  private let tap: (() -> Void)?
  private let label: Label
  @State private var message: String?

  public init(details: @escaping () async -> String, tap: (() -> Void)? = nil, @ViewBuilder label: () -> Label) {
    self.details = details
    self.tap = tap
    self.label = label()
  }

  private func show() {
    Task { message = await details() }
  }

  public var body: some View {
    label.contentShape(Rectangle())
      .gesture(LongPressGesture(minimumDuration: 0.45).exclusively(before: TapGesture()).onEnded { result in
        switch result {
        case .first: show()
        case .second: tap?()
        }
      })
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { if let tap { tap() } else { show() } }
      .accessibilityAction(named: Text("工作空间信息")) { show() }
      .alert("工作空间信息", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
        Button("关闭", role: .cancel) { message = nil }
      } message: { Text(message ?? "") }
  }
}

public struct YishanKanbanWorkspaceView: View {
  @Environment(\.scenePhase) private var recurrencePhase
  private typealias AppSection = IOSAppSection
  private enum ProjectSurface: Hashable {
    case tasks, status, notes, custom(String)

    func title(customViews: [IOSProjectTagView]) -> String {
      switch self {
      case .tasks: return String(localized: "任务视图")
      case .status: return String(localized: "状态视图")
      case .notes: return String(localized: "笔记视图")
      case .custom(let id): return customViews.first(where: { $0.id == id })?.title ?? String(localized: "Tag 视图")
      }
    }

    var symbol: String {
      switch self {
      case .tasks: return "Nav-boards"
      case .status: return "Nav-ViewManagementIcon"
      case .notes: return "Nav-FileTextOutlined"
      case .custom: return "Nav-TagOutlined"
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
    case data, display, shortcuts, cards, reminders, system
    var id: String { rawValue }
    var title: String {
      switch self {
      case .data: return String(localized: "数据")
      case .display: return String(localized: "显示")
      case .shortcuts: return String(localized: "快捷键")
      case .cards: return String(localized: "卡片")
      case .reminders: return String(localized: "提醒")
      case .system: return String(localized: "系统")
      }
    }
  }
  enum IOSAppearanceMode: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var title: String {
      switch self { case .system: return String(localized: "跟随系统"); case .light: return String(localized: "浅色"); case .dark: return String(localized: "深色") }
    }
    var colorScheme: ColorScheme? {
      switch self { case .system: return nil; case .light: return .light; case .dark: return .dark }
    }
  }
  enum IOSTextSize: String, CaseIterable, Identifiable {
    case small, standard, large, extraLarge
    var id: String { rawValue }
    var title: String {
      switch self { case .small: return String(localized: "小"); case .standard: return String(localized: "标准"); case .large: return String(localized: "大"); case .extraLarge: return String(localized: "超大") }
    }
    var dynamicTypeSize: DynamicTypeSize {
      switch self { case .small: return .small; case .standard: return .medium; case .large: return .large; case .extraLarge: return .xLarge }
    }
  }
  @ObservedObject private var model: YishanKanbanWorkspaceModel
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass
  @Environment(\.openURL) private var openURL
  private let syncing: Bool
  private let syncIndicator: IOSSyncIndicator
  private let isPro: Bool
  private let purchasePrice: String?
  private let deviceCode: String?
  private let workspaceName: String?
  private let workspaceDetails: (() async -> String)?
  private let lastSyncAt: Date?
  private let lastSyncError: String?
  private let chooseWorkspace: () -> Void
  private let openSyncSettings: () -> Void
  private let synchronize: () -> Void
  private let refreshFromCloud: @MainActor @Sendable () async -> Void
  private let purchasePro: () -> Void
  private let restorePurchases: () -> Void
  @Binding private var notificationCardId: String?
  @State private var privacyPrompt = false
  @State private var privacyTarget: (id: String, generation: UInt64)?
  @State private var privacyPassword = ""
  @State private var confirmPassword = ""
  @State private var showingNewTask = false
  @State private var newTaskKanbanId: String?
  @State private var bulkAddKanbanId: String?
  @State private var selectedCard: BoardCard?
  #if YISHAN_LIVE_TIMING
  @State private var appSection: AppSection = .projects
  #else
  // Launch arguments override persisted defaults for the entire process.
  // Read the initial destination once and let navigation own the live selection.
  @State private var appSection: AppSection = .initialSelection()
  #endif
  @AppStorage("yishankanban.ios.pinned-more-section") private var pinnedMoreSection: AppSection?
  @State private var showingProjectFocus = false
  @State private var showingMoreMenu = false
  @State private var showingSectionMenu = false
  @State private var showingProjectPicker = false
  @State private var showingWideSettings = false
  @AppStorage("yishankanban.ios.quick-sidebar-lift") private var sidebarLift = 0.0
  @GestureState private var sidebarTranslation: CGFloat = 0
  @AppStorage("yishankanban.ios.quick-sidebar-expanded") private var quickSidebarExpanded = false
  @AppStorage("yishankanban.ios.bottom-layout") private var bottomLayoutValue = ""
  @State private var editingBottomBar = false
  @State private var createAfterBottomMenu = false
  private var bottomLayout: IOSBottomLayout { IOSBottomLayout(saved: bottomLayoutValue) }
  private var moreSlot: AppSection { bottomLayout.remembered(pinnedMoreSection) }
  @State private var calendarAnchor = Date()
  @State private var scheduleAnchor = Date()
  private enum SettingsDataPage: String, CaseIterable { case workspace, cloud, management }
  @State private var settingsDataPage: SettingsDataPage = .workspace
  @FocusState private var settingsSearchFocused: Bool
  @State private var settingsSearch = ""
  @State private var managementLifecycle = "archived"
  @State private var settingsSection: SettingsSection = .data
  @StateObject private var reportNavigation = StatisticsNavigation()
  @State private var locationPage: AppSection = .now
  @State private var focusPanel = false
  @State private var todayLocation: ProjectCardPath?
  @State private var restoringLocation = false
  @State private var openedProjectSurfaces = Set<ProjectSurface>()
  @State private var compactProjectSurface: ProjectSurface = .tasks
  @State private var showingTagViewManager = false
  @State private var showingVisitHistory = false
  @State private var showingReminderCenter = false
  @AppStorage("yishankanban.ios.inbox.statuses") private var inboxSelection = IOSPageStatusDefaults.activeSelection
  @State private var inboxTotal: Int64 = 0
  @State private var importantTotal: Int64 = 0
  private var inboxStatuses: [String] {
    let ids = Set(inboxSelection.components(separatedBy: ","))
    let valid = Self.collectionStatusOptions.map(\.id).filter(ids.contains)
    return valid
  }
  private var inboxFilter: some View {
    AppMenu {
      ForEach(Self.collectionStatusOptions, id: \.id) { option in
        AppMultiSelect(title: option.title, selected: inboxStatuses.contains(option.id), glyph: taskMenuIcon(option.id)) {
          var ids = Set(inboxStatuses)
          if ids.contains(option.id) {
            ids.remove(option.id)
          } else { ids.insert(option.id) }
          inboxSelection = ids.sorted().joined(separator: ",")
        }
      }
      Divider()
      AppMenuAction("重置筛选", glyph: "Nav-UndoOutlined") { inboxSelection = IOSPageStatusDefaults.activeSelection }
    } label: {
      Image("Nav-EyeIcon").foregroundStyle(inboxStatuses == IOSPageStatusDefaults.active ? Color.primary : Color.accentColor)
        .frame(width: 44, height: 44)
    }.accessibilityLabel("卡片状态").accessibilityIdentifier("inbox.statusFilter")
  }
  @State private var inboxCards: [BoardCard] = []
  @State private var inboxCursor: CardPageCursor?
  @State private var importantCards: [BoardCard] = []
  @State private var importantCursor: GlobalCardPageCursor?
  @State private var todayGeneration: UInt64?
  @State private var suggestions = TodaySuggestions()
  @State private var nowPage: NowCardPage?
  @State private var nowPreferences = IOSNowPreferences()
  @State private var loadingNow = false
  @State private var todayRequest = UUID()
  @State private var changingSuggestions = false
  @State private var pendingTodayRefresh = false
  @State private var suggestionQueue = "smart"
  @State private var savingToday = false
  @State private var loadingCollectionPage = false
  @State private var collectionRequest = UUID()
  @AppStorage("yishankanban.ios.important.project-ids") private var regularImportantProjectIdsValue = ""
  @AppStorage("yishankanban.ios.important.project-ids.focused") private var focusedImportantProjectIdsValue = ""
  private var approvingPrivacy: Bool {
    model.privacy?.pending == true && (model.privacy?.configured != true || model.privacy?.unlocked == true)
  }

  private var importantProjectIdsValue: String {
    get { model.projectFocusIds.isEmpty ? regularImportantProjectIdsValue : focusedImportantProjectIdsValue }
    nonmutating set {
      if model.projectFocusIds.isEmpty { regularImportantProjectIdsValue = newValue } else { focusedImportantProjectIdsValue = newValue }
    }
  }
  @AppStorage("yishankanban.ios.important.statuses") private var importantStatusesValue = IOSPageStatusDefaults.activeSelection
  @AppStorage("yishankanban.ios.important.hide-repeats") private var importantHideRepeats = false
  private struct SearchLocation {
    let section: AppSection
    let origin: YishanKanbanWorkspaceModel.ProjectSelection
    let surface: ProjectSurface
    let opened: Set<ProjectSurface>
    let result: SearchResult
    let note: Bool
  }
  @State private var searchLocation: SearchLocation?
  @State private var searchAnchor: String?
  @State private var searchOpening = false
  @State private var globalSearchPresented = false
  private var searchVisible: Bool { globalSearchPresented || appSection == .search }
  @State private var searchQuery = ""
  @State private var searchOptions = MobileSearchOptions()
  @State private var noteCatalog = NoteCatalog()
  @State private var catalogKey = ""
  @State private var expandedResults = Set<String>()
  @State private var searchFailed = false
  private var searchIdentity: MobileSearchIdentity {
    MobileSearchIdentity(value: searchQuery, options: searchOptions, focus: model.projectFocusIds,
      generation: model.workspaceCacheGeneration, version: String(describing: model.cardListRevision))
  }
  private var showSearchHistory: Bool {
    searchQuery.isEmpty && searchOptions == MobileSearchOptions(notes: searchOptions.notes)
  }
  private var searchEnabled: Bool {
    !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || searchOptions != MobileSearchOptions()
  }
  @State private var searchResults: [SearchResult] = []
  @State private var searchCursor: SearchPageCursor?
  @State private var searchTotal: Int64 = 0
  @State private var loadingSearchPage = false
  @State private var searchRequest = UUID()
  @State private var workspaceEditor: WorkspaceEditorTarget?
  @State private var projectPendingDeletion: Project?
  @State private var kanbanPendingDeletion: KanbanShell?
  @State private var deletionImpact: DeletionImpact?
  @State private var projectBoardRefreshVersion = 0
  @State private var dataManagementTarget: DataManagementTarget?
  @State private var noteHistoryTarget: NoteHistoryTarget?
  @State private var syncStatus: IOSSyncStatus?
  @AppStorage("ios.theme.accent") private var accent = ""
  @AppStorage("yishankanban.ios.display.appearance") private var appearanceValue = IOSAppearanceMode.system.rawValue
  @AppStorage("yishankanban.ios.display.text-size") private var textSizeValue = IOSTextSize.standard.rawValue
  @AppStorage("yishankanban.ios.display.compact-cards") private var compactCards = false

  public init(model: YishanKanbanWorkspaceModel, syncing: Bool = false, quietSyncPoll: Bool = false, isPro: Bool = false,
              purchasePrice: String? = nil,
              workspaceName: String? = nil, lastSyncAt: Date? = nil, lastSyncError: String? = nil,
              deviceCode: String? = nil,
              workspaceDetails: (() async -> String)? = nil,
              chooseWorkspace: @escaping () -> Void = {},
              openSyncSettings: @escaping () -> Void = {},
              synchronize: @escaping () -> Void = {},
              refreshFromCloud: @escaping @MainActor @Sendable () async -> Void = {},
              purchasePro: @escaping () -> Void = {},
              restorePurchases: @escaping () -> Void = {},
              notificationCardId: Binding<String?> = .constant(nil)) {
    self.model = model
    self.syncing = syncing
    self.syncIndicator = .resolve(syncing: syncing, quietPoll: quietSyncPoll,
      completed: lastSyncAt != nil, failed: lastSyncError != nil)
    self.isPro = isPro
    self.purchasePrice = purchasePrice
    self.deviceCode = deviceCode
    self.workspaceName = workspaceName
    self.workspaceDetails = workspaceDetails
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

  // Overlay the page, never the layout stack: transient messages must not resize lists.
  @ViewBuilder private var floatingNotice: some View {
    if let notice = model.importantNotice {
      HStack(spacing: 10) {
        Text(notice).font(.subheadline.weight(.medium))
          .fixedSize(horizontal: false, vertical: true)
        if notice.hasPrefix("已撤销"), model.canRedo {
          Button("取消撤销") { Task { await model.redo() } }
            .fixedSize().frame(minHeight: 44)
        } else if model.canUndo {
          Button("撤销") { Task { await model.undo() } }
            .fixedSize().frame(minHeight: 44)
        }
        Button("关闭") { model.dismissImportantNotice() }
          .fixedSize().frame(minHeight: 44)
      }
      .font(.caption.weight(.semibold))
      .buttonStyle(.plain)
      .foregroundStyle(Color.white)
      .padding(.horizontal, 12).padding(.vertical, 2)
      .background(Color.yishankanban(hex: "363b3a").opacity(0.92), in: RoundedRectangle(cornerRadius: 8))
      .shadow(color: .black.opacity(0.17), radius: 10, y: 5)
      .frame(maxWidth: 360)
      .padding(.horizontal, 16).padding(.bottom, 2)
      .accessibilityIdentifier("workspace.floatingNotice")
      .transition(.opacity)
      .task(id: model.noticeRevision) {
        try? await Task.sleep(nanoseconds: 3_000_000_000)
        guard !Task.isCancelled, model.importantNotice == notice else { return }
        model.dismissImportantNotice()
      }
    }
  }

  public var body: some View {
    Group {
#if os(iOS)
      if horizontalSizeClass == .compact {
        compactNavigation
      } else {
        projectWorkspace.overlay(alignment: .bottom) { floatingNotice }
          .sheet(isPresented: $showingWideSettings) {
            settingsPage.overlay(alignment: .bottom) { floatingNotice }
          }
      }
#else
      projectWorkspace.overlay(alignment: .bottom) { floatingNotice }
#endif
    }
    .id(model.privacyRevision)
    .onChange(of: model.privacyRevision) { _ in
      privacyTarget = nil; privacyPassword = ""; confirmPassword = ""; privacyPrompt = false
      searchRequest = UUID(); collectionRequest = UUID()
      loadingSearchPage = false; loadingCollectionPage = false
      globalSearchPresented = false
      searchLocation = nil; searchAnchor = nil
      searchResults = []; searchCursor = nil; searchTotal = 0; searchQuery = ""
      searchOptions = MobileSearchOptions(); noteCatalog = NoteCatalog(); catalogKey = ""; expandedResults = []
      importantCards = []; importantCursor = nil; nowPage = nil
      workspaceEditor = nil; selectedCard = nil; showingProjectPicker = false
      projectPendingDeletion = nil; kanbanPendingDeletion = nil
    }
    .alert(approvingPrivacy ? "输入同步后的密码并应用隐私设置" : model.privacy?.configured == true ? "解锁隐私空间" : "设置隐私密码", isPresented: $privacyPrompt) {
      SecureField("隐私密码", text: $privacyPassword)
      if !approvingPrivacy && model.privacy?.configured != true { SecureField("再次输入密码", text: $confirmPassword) }
      Button("取消", role: .cancel) { privacyTarget = nil; privacyPassword = ""; confirmPassword = "" }
      Button("确定") {
        let password = privacyPassword
        let action = approvingPrivacy ? "approve" : model.privacy?.configured == true ? "unlock" : "setup"
        privacyPassword = ""; confirmPassword = ""
        let target = privacyTarget
        privacyTarget = nil
        Task {
          if let target, target.generation != model.workspaceCacheGeneration { return }
          await model.changePrivacy(action, password: password, projectId: target?.id, isPrivate: target == nil ? nil : true)
        }
      }.disabled(privacyPassword.isEmpty || (!approvingPrivacy && model.privacy?.configured != true &&
        (privacyPassword.utf16.count < 8 || confirmPassword != privacyPassword)))
    } message: {
      if !approvingPrivacy && model.privacy?.configured != true { Text("至少 8 个字符。同一工作空间使用同一密码。请妥善保存密码。")
        Text("隐私空间仅隐藏项目，不会加密数据库文件。") }
    }
    .environment(\.locateFocusCard, { id in await locateTodayCard(id) })
    .sheet(isPresented: $focusPanel) { FocusSessionPanel(model: model) }
    .environment(\.yishankanbanRefreshFromCloud, { await refreshFromCloud() })
    .environment(\.defaultMinListRowHeight, compactCards ? 34 : 44)
    .dynamicTypeSize(textSize.dynamicTypeSize)
    .preferredColorScheme(appearanceMode.colorScheme)
    .sheet(isPresented: $showingNewTask, onDismiss: {
      newTaskKanbanId = nil
      projectBoardRefreshVersion += 1
      Task { await refreshActiveCollection() }
    }) {
      NewTaskSheet(model: model, destinationKanbanId: newTaskKanbanId, presented: $showingNewTask)
    }
    .sheet(isPresented: Binding(get: { bulkAddKanbanId != nil }, set: { if !$0 { bulkAddKanbanId = nil } }),
      onDismiss: { projectBoardRefreshVersion += 1; Task { await refreshActiveCollection() } }) {
      if let kanbanId = bulkAddKanbanId {
        BatchAddCardsSheet(model: model, kanbanId: kanbanId,
          presented: Binding(get: { bulkAddKanbanId != nil }, set: { if !$0 { bulkAddKanbanId = nil } }))
      }
    }
    .sheet(isPresented: $showingMoreMenu, onDismiss: {
      editingBottomBar = false
      if createAfterBottomMenu {
        createAfterBottomMenu = false
        workspaceEditor = .createProject
      }
    }) { moreMenu }
    .sheet(isPresented: $showingSectionMenu) { sectionMenu }
    .sheet(isPresented: $showingVisitHistory) {
      VisitHistoryView(model: model, presented: $showingVisitHistory, open: openVisitHistoryEntry)
    }
    .sheet(isPresented: $showingProjectFocus) { ProjectFocusPicker(model: model) }
    .sheet(isPresented: $showingReminderCenter) {
      ReminderCenterView(model: model, presented: $showingReminderCenter) { activity in
        showingReminderCenter = false
        notificationCardId = activity.cardId
      }
    }
    .task(id: "\(model.workspaceCacheGeneration):\(model.tagCatalogRevision):\(model.workspaceReady)") {
      if model.workspaceReady { await model.refreshCardTagTitles() }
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
    .linkedNotePresentation($noteHistoryTarget) { target in
      NavigationStack {
        ProjectNotesView(model: model, projectId: target.projectId, initialNoteId: target.noteId, initialBlockId: target.blockId)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("关闭") { noteHistoryTarget = nil }
            }
          }
      }
    }
    .cardPresentation(selectedCard, isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: {
        Task {
          await model.showDetailFeedback()
          projectBoardRefreshVersion += 1
          await refreshActiveCollection()
        }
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
        Button("立即开始") { model.resolveWaitingPrompt(.startNow) }
        Button("仍然完成") { model.resolveWaitingPrompt(.completeAnyway) }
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
    #if YISHAN_LIVE_TIMING
    .task(id: model.liveTiming && recurrencePhase == .active) {
      if model.liveTiming && recurrencePhase == .active { await runLiveTiming() }
    }
    #endif
    .onChange(of: appSection) { section in
      #if !YISHAN_LIVE_TIMING
      section.remember()
      #endif
      if section != .search && !globalSearchPresented { catalogKey = ""; noteCatalog = NoteCatalog() }
      if searchLocation != nil && section != .projects && section != .inbox {
        searchLocation = nil
        Task { await model.returnFromTodayLocation() }
      }
      if section != .projects, todayLocation != nil {
        todayLocation = nil
        Task { await model.returnFromTodayLocation() }
      }
      if section != .projects { reportNavigation.away = nil }
      recordSectionVisit(section)
      if section == .settings { Task { syncStatus = await model.loadSyncStatus() } }
    }
    .onChange(of: syncing) { active in
      if !active, appSection == .settings { Task { syncStatus = await model.loadSyncStatus() } }
    }
    .onChange(of: model.cardListRevision) { _ in
      // Search already observes this revision in its debounced task.
      guard appSection != .search else { return }
      Task { await refreshActiveCollection() }
    }
    .onChange(of: selectedCard?.id) { id in
      if id != nil, let card = selectedCard { model.recordCardVisit(card) }
    }
    .task(id: recurrencePhase == .active ? model.recurrenceEpoch : nil, priority: .utility) {
      if recurrencePhase == .active {
        await KernelWork.$maintenance.withValue(true) { await model.maintainRecurrenceWhileActive() }
      }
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

  private var privacyControl: some View {
    Button {
      if !approvingPrivacy && model.privacy?.unlocked == true { Task { await model.changePrivacy("lock") } }
      else { privacyTarget = nil; privacyPassword = ""; confirmPassword = ""; privacyPrompt = true }
    } label: {
      Label(approvingPrivacy ? "确认同步的隐私设置" : model.privacy?.unlocked == true ? "锁定隐私空间" :
        model.privacy?.configured == true ? "解锁隐私空间" : "设置隐私密码", image: "Nav-privacy")
    }.disabled(model.changingPrivacy)
  }

  @ViewBuilder private func projectPrivacyControl(_ id: String) -> some View {
    let hidden = model.privacy?.privateProjectIds.contains(id) == true
    AppMenuAction(hidden ? "移出隐私空间" : "设为隐私项目", glyph: "Nav-privacy") {
      if model.privacy?.unlocked == true && model.privacy?.pending != true {
        let generation = model.workspaceCacheGeneration
        Task {
          guard generation == model.workspaceCacheGeneration else { return }
          await model.changePrivacy("set", projectId: id, isPrivate: !hidden)
        }
      } else {
        privacyTarget = (id, model.workspaceCacheGeneration)
        privacyPassword = ""; confirmPassword = ""; privacyPrompt = true
      }
    }
    .disabled(model.changingPrivacy || model.privacy == nil)
    .accessibilityIdentifier("project.privacy")
  }

  private var projectWorkspace: some View {
    NavigationSplitView {
      List(model.visibleProjects, id: \.id, selection: $model.selectedProjectId) { project in
        HStack {
          Label(project.title, image: "Nav-FolderOutlined")
          Spacer()
          AppMenu {
            projectPrivacyControl(project.id)
            AppMenuAction("重命名项目", glyph: "Nav-FormOutlined") { workspaceEditor = .renameProject(project) }
            AppMenuAction("归档项目", glyph: "Nav-Archive") { Task { _ = await model.setProjectLifecycle(project, archived: true) } }
            AppMenuAction("删除项目", glyph: "Nav-Delete", role: .destructive) {
              Task { await prepareProjectDeletion(project) }
            }
            let inboxVisible = model.projectTagViewSettings[project.id]?.projectInboxVisible != false
            AppMenuAction(inboxVisible ? "隐藏项目收件箱" : "显示项目收件箱", glyph: "Nav-inbox") {
              let visible = !inboxVisible
              Task { _ = await model.saveProjectInboxVisibility(projectId: project.id, visible: visible) }
            }
          } label: { Image("Nav-MoreIcon").frame(width: 28, height: 28) }
        }.tag(project.id)
      }
      .navigationTitle("项目")
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          privacyControl
          Button { workspaceEditor = .createProject } label: { Image("Nav-PlusOutlined") }
        }
      }
    } content: {
      List(selection: $model.selectedKanbanId) {
        if let projectId = model.selectedProjectId {
          Section("视图") {
            NavigationLink {
              ProjectStatusView(model: model, projectId: projectId)
            } label: {
              Label("状态视图", image: "Nav-ViewManagementIcon")
            }
            Group {
              NavigationLink {
                ProjectNotesView(model: model, projectId: projectId)
              } label: {
                Label("笔记视图", image: "Nav-FileTextOutlined")
              }
            }
            ForEach(model.projectTagViewSettings[projectId]?.views ?? []) { view in
              NavigationLink {
                ProjectCustomTagView(model: model, projectId: projectId, config: view)
              } label: {
                Label(view.title, image: "Nav-TagOutlined")
              }
            }
            viewManagerButton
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
                AppMenu {
                  AppMenuAction("重命名看板", glyph: "Nav-FormOutlined") { workspaceEditor = .renameKanban(kanban) }
                  AppMenuAction("归档看板", glyph: "Nav-Archive") { Task { _ = await model.setKanbanLifecycle(kanban, deleted: false) } }
                  AppMenuAction("删除看板", glyph: "Nav-Delete", role: .destructive) {
                    Task { await prepareKanbanDeletion(kanban) }
                  }
                } label: { Image("Nav-MoreIcon").frame(width: 28, height: 28) }
              }
            }
            .tag(kanban.id)
          }
        }
      }
      .navigationTitle("看板")
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          Button { workspaceEditor = .createKanban } label: { Image("Nav-PlusOutlined") }
            .disabled(model.selectedProjectId == nil)
        }
      }
    } detail: {
      List {
        ForEach(model.cards, id: \.id) { card in
          HierarchicalCardItem(model: model, card: card, depth: 0,
            selectedCard: $selectedCard, changed: { await model.refreshSelectedKanban() },
            siblings: model.cards, hasMore: model.canLoadMoreCards,
            moved: { await model.refreshSelectedKanban() })
        }
        if let cursor = model.cardCursor {
          ListContinuation(position: .init(cursor)) { await model.loadMoreCards() }
        }
      }
      .belowFocusBanner(model)
      .navigationTitle(model.kanbans.first(where: { $0.id == model.selectedKanbanId })?.displayTitle ?? "卡片")
#if os(iOS)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          privacyControl
          Button(action: chooseWorkspace) { Label("切换工作空间", image: "Nav-FolderOutlined") }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          historyButtons
          addTaskButton
          Button { showingWideSettings = true } label: {
            Label("设置", image: "Nav-settings")
          }
          AppMenu {
            AppMenuAction("立即同步", glyph: syncIndicator.rawValue, action: synchronize)
            AppMenuAction("同步设置", glyph: "Nav-Storage", action: openSyncSettings)
          } label: { Image("Nav-MoreIcon") }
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
    model.kanbans.filter {
      projectInboxVisible || todayLocation?.boardId == $0.id || searchLocation?.result.boardId == $0.id || !$0.id.hasPrefix("__yishankanban_project_inbox__:")
    }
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
        if let location = searchLocation { searchLocationBar(location) }
        compactSectionContent.frame(maxWidth: .infinity, maxHeight: .infinity)
        Divider()
        compactBottomBar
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
    .overlay {
      GeometryReader { geometry in
        quickSidebar(height: geometry.size.height)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
      }
    }
    .animation(.snappy(duration: 0.24), value: quickSidebarExpanded)
    .allowsHitTesting(!globalSearchPresented)
    .accessibilityHidden(globalSearchPresented)
    .ignoresSafeArea(.keyboard, edges: globalSearchPresented ? .bottom : [])
    .overlay {
      if globalSearchPresented {
        searchPage.background(Color(uiColor: .systemBackground).ignoresSafeArea())
      }
    }
    .overlay(alignment: .bottom) { floatingNotice }
  }

  private func quickSidebar(height: CGFloat) -> some View {
    let placement = { (translation: CGFloat) in
      SidebarPlacement(height: height, saved: sidebarLift, translation: translation,
        expanded: quickSidebarExpanded, actions: IOSQuickSidebarAction.allCases.count)
    }
    let position = placement(sidebarTranslation)
    return VStack(spacing: 6) {
      if quickSidebarExpanded {
        ScrollView(.vertical, showsIndicators: false) {
          VStack(spacing: 4) {
            ForEach(IOSQuickSidebarAction.allCases) { action in
              quickSidebarButton(action)
            }
          }
          .padding(.vertical, 7)
          .frame(width: 48)
        }
        .frame(width: 48, height: position.panelHeight)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 15, style: .continuous)
            .stroke(Color.secondary.opacity(0.18), lineWidth: 0.5)
        }
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .transition(.scale(scale: 0.9, anchor: .bottom).combined(with: .opacity))
      }

      SidebarHandle(expanded: $quickSidebarExpanded, translation: $sidebarTranslation,
        placement: placement, label: quickSidebarExpanded ? "隐藏快捷侧边栏" : "显示快捷侧边栏")
    }
    .frame(width: 48)
    .padding(.trailing, 3)
    .padding(.bottom, 64 + position.lift)
    .zIndex(30)
  }

  private func quickSidebarButton(_ action: IOSQuickSidebarAction) -> some View {
    Button {
      performQuickSidebarAction(action)
    } label: {
      ZStack(alignment: .topTrailing) {
        Group {
          if action == .globalFocus {
            Image("FocusTomato")
          } else if action == .synchronize {
            syncGlyph
          } else {
            Image(quickSidebarSymbol(for: action))
          }
        }
          .font(.system(size: 17, weight: .medium))
          .frame(width: 38, height: 38)
          .contentShape(Rectangle())
        if action == .globalFocus, let count = model.focusState?.sessions.count, count > 1 {
          Text(String(count)).font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
            .padding(.horizontal, 3).frame(minWidth: 14, minHeight: 14)
            .background(Color.accentColor, in: Capsule()).offset(x: 3, y: 1)
        }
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
    .disabled((action == .privacy && model.changingPrivacy))
    .accessibilityLabel(Text(LocalizedStringKey(action.title)))
    .contextMenu {
      if action == .globalFocus {
        Button("推进面板") { focusPanel = true }
      }
    }
  }

  private var syncGlyph: some View {
    Image(syncIndicator.rawValue)
      .renderingMode(.template)
      .resizable().scaledToFit().frame(width: 22, height: 22)
      .foregroundStyle(syncIndicator.color)
  }

  private func quickSidebarSymbol(for action: IOSQuickSidebarAction) -> String {
    return action.symbol
  }

  private func quickSidebarActionActive(_ action: IOSQuickSidebarAction) -> Bool {
    if action == .projectFocus { return !model.projectFocusIds.isEmpty }
    if action == .privacy { return model.privacy?.unlocked == true }
    guard model.focusState != nil else { return action == .synchronize && syncIndicator == .syncing }
    switch action {
    case .globalFocus:
      return true
    case .synchronize:
      return syncIndicator == .syncing
    default:
      return false
    }
  }

  private func performQuickSidebarAction(_ action: IOSQuickSidebarAction) {
    switch action {
    case .search:
      quickSidebarExpanded = false
      showingProjectPicker = false
      guard appSection != .search else { return }
      searchQuery = ""
      searchAnchor = nil
      searchOptions = MobileSearchOptions(notes: appSection == .projects && compactProjectSurface == .notes)
      globalSearchPresented = true
    case .privacy:
      if !approvingPrivacy && model.privacy?.unlocked == true { Task { await model.changePrivacy("lock") } }
      else { privacyTarget = nil; privacyPassword = ""; confirmPassword = ""; privacyPrompt = true }
    case .visitHistory:
      showingVisitHistory = true
    case .projectFocus:
      showingProjectFocus = true
    case .reminders:
      showingReminderCenter = true
    case .synchronize:
      synchronize()
    case .globalFocus:
      focusPanel = true
    }
  }

  @ViewBuilder private var compactSectionContent: some View {
    switch appSection {
    case .now: nowPageView
    case .inbox:
      cardCollectionPage(title: "收件箱", cards: inboxCards, emptyMessage: "收件箱中没有卡片")
        .task(id: inboxSelection) { await reloadCardCollection(.inbox) }
    case .projects: compactProjectWorkspace
    case .planning: planningLanding
    case .search:
      searchPage
    case .important:
      cardCollectionPage(title: "重要", cards: importantCards, emptyMessage: "没有重要卡片")
        .task { await reloadCardCollection(.important) }
    case .habits:
      HabitListView(model: model, key: model.habitDisplayKey).id(model.habitDisplayKey)
    case .tags:
      TagListView(model: model)
    case .statistics:
      WorkspaceStatisticsView(locate: { id in
        await locateTodayCard(id)
        return todayLocation?.cardId == id
      }, model: model).environmentObject(reportNavigation)
    case .settings:
      settingsPage
    }
  }

  private func cardCollectionPage(title: String, cards: [BoardCard], emptyMessage: String) -> some View {
    NavigationStack {
      List {
        if cards.isEmpty {
          Text(emptyMessage).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
            .listRowSeparator(appSection == .inbox ? .hidden : .automatic)
            .listRowBackground(appSection == .inbox ? Color.clear : nil)
        } else {
          ForEach(cards, id: \.id) { card in
            if appSection == .inbox {
              HierarchicalCardItem(model: model, card: card, depth: 0,
                selectedCard: $selectedCard, changed: { await refreshActiveCollection() },
                siblings: cards, hasMore: inboxCursor != nil, moved: { await refreshActiveCollection() }, columnStatuses: inboxStatuses)
                .listRowInsets(EdgeInsets(top: card.id == cards.first?.id ? 12 : 4, leading: 12, bottom: 4, trailing: 12))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            } else {
              YishanKanbanTaskRow(model: model, card: card,
                toggleCompletion: {
                  Task {
                    await model.toggleVisibleCard(card, statuses: importantStatuses)
                  }
                }, changed: { await refreshActiveCollection() })
                .contentShape(Rectangle())
                .cardManagementMenu(model: model, card: card, edit: { selectedCard = card }, changed: { await refreshActiveCollection() })
            }
          }
        }
        if let position = title == "收件箱" ? inboxCursor.map(ListPagePosition.init) : importantCursor.map(ListPagePosition.init) {
          ListContinuation(position: position) {
            await loadMoreCardCollection(title == "收件箱" ? .inbox : .important)
          }
            .listRowSeparator(appSection == .inbox ? .hidden : .automatic)
        }
      }
      .inboxListStyle(appSection == .inbox)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if appSection == .inbox {
          Button {
            newTaskKanbanId = "__yishankanban_inbox__"
            showingNewTask = true
          } label: {
            Label("添加卡片", image: "Nav-PlusOutlined")
              .font(.headline).frame(maxWidth: .infinity, minHeight: 32)
          }
          .buttonStyle(.borderedProminent)
          .accessibilityIdentifier("inbox.addCard")
          .padding(.horizontal, 56).padding(.vertical, 8)
          .background(.bar)
        }
      }
      .rootPage(model) {
        if appSection == .inbox {
          Text("收件箱").mobilePageTitle()
          Text(String(inboxTotal)).foregroundStyle(.secondary)
          Spacer()
          inboxFilter
          AppMenu {
            AppMenuAction("批量添加", glyph: "Nav-UnorderedListOutlined") { bulkAddKanbanId = "__yishankanban_inbox__" }
              .accessibilityIdentifier("inbox.batchAdd")
            if let count = model.batchHistoryCount(board: "__yishankanban_inbox__", redo: false) {
              AppMenuAction(String(localized: "撤销批量添加（\(count)）"), glyph: "Nav-UndoOutlined") { Task { await model.undo() } }
            }
            if let count = model.batchHistoryCount(board: "__yishankanban_inbox__", redo: true) {
              AppMenuAction(String(localized: "重做批量添加（\(count)）"), glyph: "Nav-RedoOutlined") { Task { await model.redo() } }
            }
          } label: {
            Image("Nav-MoreIcon").frame(width: 44, height: 44).contentShape(Rectangle())
          }
          .accessibilityLabel("更多")
          .accessibilityIdentifier("inbox.more")
        } else {
          todaySwitcher
          Text(String(importantTotal)).foregroundStyle(.secondary)
          Spacer()
          importantFilterMenu.accessibilityLabel("筛选")
        }
      }
      .refreshable {
        await refreshFromCloud()
        await reloadCardCollection(title == "收件箱" ? .inbox : .important)
      }
    }
  }

  private var todaySwitcher: some View {
    Button { showingSectionMenu = true } label: {
      HStack(spacing: 5) {
        Text(appSection == .important ? "重要" : "今天").mobilePageTitle()
        Image("Nav-DownOutlined").font(.caption)
      }.frame(minHeight: 44)
    }.buttonStyle(.plain)
  }

  private var nowPageView: some View {
    NavigationStack {
      List {
        Section {
          let cards = nowTodayCards
          if cards.isEmpty {
            Text("从建议中选择今天真正要推进的事情。").foregroundStyle(.secondary)
          } else {
            ForEach(cards, id: \.id) { card in
              todayCardRow(card)
            }
            .onMove { offsets, destination in
              var ids = cards.map(\.id)
              ids.move(fromOffsets: offsets, toOffset: destination)
              Task { await persistToday(.reorder(before: cards.map(\.id), after: ids)) }
            }
          }
        } header: {
          HStack { Text("今天要做"); Spacer(); Text("\(nowTodayCards.count)").foregroundStyle(.secondary) }
        }

        Section {
          HStack {
            AppSelect("推荐类型", selection: $suggestionQueue,
              options: [("smart", "智能推荐")] + nowSuggestionGroups.map { ($0.queue, "\($0.title) · \($0.cards.count)") }, compact: true)
            Spacer()
            if suggestionQueue == "smart" {
              Button("换一批") { Task { await reloadNowPage(rotate: true) } }.buttonStyle(.bordered)
            }
          }
          if visibleSuggestions.isEmpty {
            Text("暂无符合条件的任务").foregroundStyle(.secondary)
          }
          ForEach(visibleSuggestions, id: \.id) { card in suggestionRow(card) }
        } header: {
          HStack {
            Text("为你推荐")
            Spacer()
            if suggestions.undo != nil {
              Button("撤销跳过") { Task { await reloadNowPage(undoSkip: true) } }
            }
            if !nowPreferences.skippedUntil.isEmpty || nowPage?.hasBatchSkips == true {
              Button("重置跳过") {
                Task { await persistToday(.resetSkips) }
              }
            }
          }
        }

        if !nowRecentNotes.isEmpty {
          Section("最近编辑的笔记") {
            ForEach(nowRecentNotes, id: \.id) { card in
              Button { openCard(card, projectId: nowPage?.boards.first(where: { $0.id == card.boardId })?.projectId) } label: {
                Label(card.title.isEmpty ? "未命名笔记" : card.title, image: "Nav-FileTextOutlined")
                  .foregroundStyle(.primary)
              }
            }
          }
        }
      }
      // Keep scroll and button appearance stable. The mutation handlers guard concurrent edits.
      .rootPage(model) {
        todaySwitcher
        Text(Date.now, format: .dateTime.month().day().weekday()).foregroundStyle(.secondary)
        Spacer()
        if nowTodayCards.count > 1 { EditButton() }
      }
      .overlay { if loadingNow && nowPage == nil { ProgressView().allowsHitTesting(false) } }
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
    return (nowPage?.smartIds ?? []).compactMap { cards[$0] }
  }

  private var nowSuggestionGroups: [(queue: String, title: String, cards: [BoardCard])] {
    let cards = Dictionary(uniqueKeysWithValues: (nowPage?.cards ?? []).map { ($0.id, $0) })
    let today = Set(nowPreferences.date == Self.todayKey ? nowPreferences.cardIds : [])
    let skipped = nowPreferences.skippedUntil.filter { Self.isFutureTimestamp($0.value) }.keys
    let hidden = today.union(skipped)
    let candidates = nowPage?.candidates ?? []
    let definitions = [("focused_unfinished", String(localized: "继续推进")), ("quadrant_1", String(localized: "重要且紧急")),
      ("quadrant_2", String(localized: "重要但不紧急")), ("quadrant_3", String(localized: "临近截止")),
      ("backlog", String(localized: "待处理较久")), ("quadrant_4", String(localized: "长期未处理"))]
    return definitions.map { queue, title in
      (queue, title, candidates.filter { $0.queue == queue && !hidden.contains($0.cardId) }.compactMap { cards[$0.cardId] })
    }
  }

  private func recommendationText(_ reasons: [TodayReason]) -> AttributedString {
    var result = AttributedString()
    for reason in reasons {
      if !result.characters.isEmpty { result.append(AttributedString("  ·  ")) }
      var label = AttributedString(reason.text)
      switch reason.tone {
      case .late: label.foregroundColor = Color.red
      case .soon: label.foregroundColor = Color.orange
      case .active: label.foregroundColor = Color.accentColor
      case .normal: break
      }
      result.append(label)
    }
    return result
  }



  private func suggestionRow(_ card: BoardCard) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(card.title).font(.body.weight(.medium))
      if !card.content.isEmpty {
        Text(card.content).font(.caption).foregroundStyle(.secondary).lineLimit(2)
      }
      CardTagLabels(card: card, titles: model.cardTagTitles, model: model)
      let candidate = nowPage?.candidates.first { $0.cardId == card.id }
      let focus = model.focusState?.targetType == "card" ? model.focusState?.cardId : nil
      TimelineView(.periodic(from: .now, by: 60)) { clock in
        let reasons = TodayReason.reasons(for: card, candidate: candidate, currentFocus: focus, now: clock.date)
        Text(recommendationText(reasons))
          .font(.caption).foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityLabel(Text("推荐理由，\(reasons.map(\.text).joined(separator: " · "))"))
      }
      HStack(spacing: 8) {
        Button("加入今天") { Task { await persistToday(.add(card.id)) } }.buttonStyle(.borderedProminent)
        AppMenu {
          if suggestionQueue == "smart" {
            AppMenuAction("本次跳过") { Task { await reloadNowPage(skip: card.id) } }
          }
          AppMenuAction("今天跳过") { Task { await skipNowCard(card.id, days: 1) } }
          AppMenuAction("跳过 7 天") { Task { await skipNowCard(card.id, days: 7) } }
          AppMenuAction("不再推荐") { Task { await skipNowCard(card.id, days: nil) } }
        } label: { Text("跳过") }.buttonStyle(.bordered)
      }.font(.caption)
    }
  }

  @State private var todayFocusCard: BoardCard?
  private func todayCardRow(_ card: BoardCard) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
        Task { await model.toggleCardCompletion(card.id, sourceCard: card) }
      }, changed: { await reloadNowPage() })
      HStack(spacing: 8) {
        Button("移出今天") { Task { await persistToday(.remove(card.id)) } }.buttonStyle(.bordered)
        if nowPage?.boards.contains(where: { $0.id == card.boardId && !$0.projectId.isEmpty }) == true {
          Button("在项目中定位") { Task { await locateTodayCard(card.id) } }.buttonStyle(.borderless)
        }
        Spacer()
        if IOSCardActionPolicy.canStartFocus(card) {
          Button { todayFocusCard = card } label: { Label("推进", image: "FocusTomato") }
            .sheet(isPresented: Binding(get: { todayFocusCard?.id == card.id }, set: { if !$0 { todayFocusCard = nil } })) {
              NavigationStack {
                Form { TaskFocusControls(model: model, card: card) }.navigationTitle(card.title).detailTitleStyle()
                  .toolbar { Button("关闭") { todayFocusCard = nil } }
              }.presentationDetents([.medium,.large])
              .onChange(of: model.focusState?.isActiveCardFocus(card.id) == true) { active in if active { todayFocusCard = nil } }
            }
            .buttonStyle(.bordered)
            .disabled(!(model.waitingReasonsByCardId[card.id] ?? []).isEmpty)
        }
      }.font(.caption)
      if let reasons = model.waitingReasonsByCardId[card.id], !reasons.isEmpty {
        Text(reasons.joined(separator: "\n")).font(.caption).foregroundStyle(.secondary)
      }
    }
    .contentShape(Rectangle())
    .cardManagementMenu(model: model, card: card, edit: { selectedCard = card }, changed: { await reloadNowPage() })
  }

  @MainActor private func reloadNowPage(rotate: Bool = false, skip: String? = nil, undoSkip: Bool = false, reset: Bool = false) async {
    let generation = model.workspaceCacheGeneration
    if todayGeneration != generation {
      todayGeneration = generation
      savingToday = false
      nowPage = nil
      suggestions = TodaySuggestions()
      nowPreferences = IOSNowPreferences()
      loadingNow = false
      changingSuggestions = false
      pendingTodayRefresh = false
    }
    let action = rotate || skip != nil || undoSkip || reset
    guard !savingToday, !Task.isCancelled else { return }
    if loadingNow && !action {
      pendingTodayRefresh = true
      return
    }
    guard !changingSuggestions else { return }
    let request = UUID()
    todayRequest = request
    changingSuggestions = action
    loadingNow = true
    defer {
      if todayRequest == request {
        loadingNow = false
        changingSuggestions = false
        if pendingTodayRefresh {
          pendingTodayRefresh = false
          if appSection == .now && generation == model.workspaceCacheGeneration {
            Task { await reloadNowPage() }
          }
        }
      }
    }
    let day = Self.todayKey
    guard let result = await model.resolveToday(day: day, rotate: rotate, skip: skip,
      undo: undoSkip ? suggestions.undo : nil, reset: reset),
      todayRequest == request, generation == model.workspaceCacheGeneration, day == Self.todayKey, !Task.isCancelled else { return }
    let previousUndo = suggestions.undo
    suggestions = result.suggestions
    if suggestions.hasSkips && !undoSkip && !rotate && skip == nil && !reset {
      suggestions.undo = previousUndo
    }
    nowPreferences = result.preferences
    nowPage = result.page
  }

  @MainActor private func persistToday(_ edit: YishanKanbanWorkspaceModel.TodayEdit) async {
    let generation = model.workspaceCacheGeneration
    guard !savingToday, !changingSuggestions, generation == todayGeneration else { return }
    todayRequest = UUID()
    loadingNow = false
    pendingTodayRefresh = false
    savingToday = true
    let applied = await model.editToday(edit, day: Self.todayKey)
    guard generation == model.workspaceCacheGeneration else { return }
    savingToday = false
    if case .resetSkips = edit, applied { await reloadNowPage(reset: true) }
    else { await reloadNowPage() }
  }

  @MainActor private func skipNowCard(_ id: String, days: Int?) async {
    let start = days == 1 ? Calendar.current.startOfDay(for: Date()) : Date()
    let until = days.flatMap { Calendar.current.date(byAdding: .day, value: $0, to: start) }
    let stamp = until.map { ISO8601DateFormatter().string(from: $0) } ?? "9999-12-31T00:00:00.000Z"
    await persistToday(.skip(id, until: stamp))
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
    let matches = SearchMatches(searchQuery)
    return NavigationStack {
      ScrollViewReader { proxy in
      List {
        if showSearchHistory && model.privacy?.configured == false && model.privacy?.pending != true && !model.visitHistory.isEmpty {
          Section("最近访问") {
            ForEach(Array(model.visitHistory.filter { $0.page != "search" }.prefix(20))) { entry in
              Button(SearchDisplay.path(entry.label)) { globalSearchPresented = false; openVisitHistoryEntry(entry) }
            }
          }
        }
        if showSearchHistory && !model.recentSearches.isEmpty {
          Section("最近搜索") {
            ForEach(model.recentSearches,id: \.self) { term in Button(term) { searchQuery = term } }
            Button("清空记录") { model.rememberSearch(""); searchRequest = UUID() }
          }
        }
        ForEach(searchResults, id: \.id) { result in
          Button {
            Task { await openSearchResult(result) }
          } label: {
            HStack(spacing: 12) {
              Image(result.type == "project" ? "Nav-FolderOutlined" : result.type == "board"
                ? "Nav-boards" : "Nav-CardTextIcon")
              VStack(alignment: .leading, spacing: 3) {
                Text(searchHighlight(result.displayTitle, matches)).foregroundStyle(.primary)
                if let path = result.locationPath {
                  Text(searchHighlight(SearchDisplay.path(path), matches)).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                Text([result.cardKind == "note" ? "笔记" : ["done":"已完成","waiting":"等待中","in_progress":"进行中","staged":"将来某时","abandoned":"已暂停"][result.cardStatus ?? ""],result.updatedAt.map { String($0.prefix(10)) }].compactMap { $0 }.joined(separator:" · ")).font(.caption2).foregroundStyle(.secondary)
                if result.lifecycle != "active" {
                  Text(result.lifecycle == "archived" ? "已归档" : "已删除")
                    .font(.caption2).foregroundStyle(result.lifecycle == "archived" ? .orange : .red)
                }
                let preview = matches.preview(result.content, blocks: result.blockExcerpts ?? [])
                if !preview.isEmpty {
                  Text(searchHighlight(expandedResults.contains(result.id) ? result.content : preview, matches)).font(.caption).foregroundStyle(.secondary).lineLimit(expandedResults.contains(result.id) ? nil : 2)
                }
              }
            }
          }.disabled((!result.navigable && result.lifecycle == "active") || searchOpening)
          .contextMenu {
            if result.type == "card" && result.lifecycle == "active" {
              if result.cardKind == "task" {
                Button("编辑卡片", glyph: "Nav-FormOutlined") { Task {
                  let generation = model.workspaceCacheGeneration
                  if let card = await model.loadCardEntity(result.id), generation == model.workspaceCacheGeneration, searchVisible {
                    selectedCard = card
                  }
                } }
              }
              Button("切换重要标记", glyph: "Nav-FlagIcon") { Task {
                if let card = await model.loadCardEntity(result.id), !card.isDirectory {
                  _ = await model.toggleCardFlagged(card.id, sourceCard: card)
                  await reloadSearchResults()
                }
              } }
              if result.cardKind == "task" {
                Button("加入今天", glyph: "Nav-now") { Task {
                  if let card = await model.loadCardEntity(result.id), card.cardType == .task, card.status != .done {
                    await persistToday(.add(card.id))
                  }
                } }
              }
              if let ids = result.blockIds, let excerpts = result.blockExcerpts {
                ForEach(Array(ids.indices),id: \.self) { i in
                  if i < excerpts.count { Button { Task { await openSearchResult(result, targetBlock: ids[i]) } } label: {
                    Label { Text(searchHighlight(matches.preview(excerpts[i]), matches)) } icon: { Image("Nav-FileTextOutlined") }
                  } }
                }
              }
            }
            if !result.content.isEmpty {
              Button(expandedResults.contains(result.id) ? "收起正文" : "展开正文", glyph: "Nav-CardTextIcon") {
                if !expandedResults.insert(result.id).inserted { expandedResults.remove(result.id) }
              }
            }
          }
        }
        if searchFailed && !searchResults.isEmpty { Button("重试") { Task { await loadMoreSearchResults() } } } else if let cursor = searchCursor {
          ListContinuation(position: .init(cursor)) { await loadMoreSearchResults() }
        }
      }
      .rootPage(model) {
        VStack(spacing: 0) {
          HStack(spacing: 8) {
            Button("返回") {
              if globalSearchPresented { globalSearchPresented = false }
              else { appSection = .projects }
            }.frame(minWidth: 44, minHeight: 44)
            PageSearchField(prompt: searchOptions.notes ? "搜索笔记" : "搜索项目、看板和卡片", query: $searchQuery, autofocus: searchAnchor == nil)
          }
          MobileSearchMenu(model: model, options: $searchOptions, catalog: noteCatalog,
            total: searchEnabled && !searchFailed ? searchTotal : nil)
        }
      }
      .overlay {
        if loadingSearchPage && searchResults.isEmpty { ProgressView() }
        else if searchFailed && searchResults.isEmpty { Button("重试") { Task { await reloadSearchResults() } } }
        else if !searchEnabled {
          if model.recentSearches.isEmpty && (model.visitHistory.isEmpty || model.privacy?.configured != false) { Text("输入关键词开始搜索").foregroundStyle(.secondary) }
        } else if searchResults.isEmpty && !showSearchHistory {
          Text("没有找到结果").foregroundStyle(.secondary)
        }
      }
      .scrollDismissesKeyboard(.interactively)
      .task(id: searchIdentity) {
        if let anchor = searchAnchor {
          searchAnchor = nil
          await Task.yield()
          proxy.scrollTo(anchor, anchor: .center)
          return
        }
        searchRequest = UUID()
        loadingSearchPage = searchEnabled; searchCursor = nil; searchResults = []; expandedResults = []; searchFailed = false
        if noteCatalog.tags.isEmpty { noteCatalog.tags = await model.loadTags() }
        try? await Task.sleep(nanoseconds: 250_000_000)
        guard !Task.isCancelled else { return }
        await reloadSearchResults()
      }
      }
    }
  }

  private var importantProjectIds: [String] {
    let valid = Set(model.visibleProjects.map(\.id))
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
    AppMenu {
      AppMenuGroup("项目") {
        AppMultiSelect(title: "全部项目", selected: importantProjectIds.isEmpty, dot: .clear) {
          importantProjectIdsValue = ""
          Task { await reloadCardCollection(.important) }
        }
        ForEach(model.visibleProjects, id: \.id) { project in
          AppMultiSelect(title: project.title, selected: importantProjectIds.contains(project.id), dot: Color.yishankanban(hex: project.color)) {
            var ids = Set(importantProjectIds)
            if !ids.insert(project.id).inserted { ids.remove(project.id) }
            importantProjectIdsValue = ids.sorted().joined(separator: ",")
            Task { await reloadCardCollection(.important) }
          }
        }
      }
      AppMenuGroup("状态") {
        ForEach(Self.collectionStatusOptions, id: \.id) { option in
          AppMultiSelect(title: option.title, selected: importantStatuses.contains(option.id), glyph: taskMenuIcon(option.id)) {
            var values = Set(importantStatuses)
            if !values.insert(option.id).inserted { values.remove(option.id) }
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
      AppMenuAction("重置筛选") {
        importantProjectIdsValue = ""
        importantStatusesValue = IOSPageStatusDefaults.activeSelection
        importantHideRepeats = false
        Task { await reloadCardCollection(.important) }
      }
    } label: {
      Image(importantProjectIds.isEmpty && importantStatuses == IOSPageStatusDefaults.active
        && !importantHideRepeats ? "Nav-projectFocus"
        : "Nav-FilterActive")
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

  private var searchFilters: SearchFilters {
    let o = searchOptions
    let types = o.notes || o.scope == "task" ? ["card"] : o.scope.isEmpty ? o.types.sorted() : [o.scope]
    let (start,end) = o.dates
    let isTag = noteCatalog.tags.contains { $0.id == o.tag }
    return SearchFilters(cardScope: o.notes ? "note" : o.scope == "task" ? "task" : nil, sortBy:o.order,
      dateField:o.dateField,dateFrom:start,dateUntil:end,tagIds:o.tagIds.sorted() + (o.notes && isTag ? [o.tag] : []),
      kanbanId:o.notes ? o.board : nil,folderId:o.notes ? o.folder : nil,noteTag:o.notes && !isTag ? o.tag : nil,
      projectIds:model.scopedProjectIds(o.projects.sorted()),resultTypes:types,lifecycles:o.lifecycle.sorted(),
      cardStatuses:o.notes ? [] : o.statuses.sorted(),flaggedOnly:o.important,mergeRepeats:o.merge,projectId:nil)
  }

  @MainActor private func reloadSearchResults() async {
    let request = UUID()
    searchRequest = request
    let generation = model.workspaceCacheGeneration
    loadingSearchPage = false
    let value = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard searchEnabled else {
      searchResults = []; searchCursor = nil; searchTotal = 0
      return
    }
    loadingSearchPage = true
    searchCursor = nil
    defer { if request == searchRequest { loadingSearchPage = false } }
    let identity = searchIdentity
    searchFailed = false
    let page: SearchPage?
    if searchOptions.notes {
      do {
        let key = String(describing: [identity.options.projects.sorted(), identity.focus.sorted(), identity.options.lifecycle.sorted()]) + identity.version + String(identity.generation)
        if key != catalogKey {
          let filters = SearchFilters(cardScope:"noteFacets",sortBy:nil,dateField:nil,dateFrom:nil,dateUntil:nil,tagIds:nil,
            kanbanId:nil,folderId:nil,noteTag:nil,projectIds:model.scopedProjectIds(searchOptions.projects.sorted()),
            resultTypes:[],lifecycles:searchOptions.lifecycle.isEmpty ? ["active","archived","deleted"] : searchOptions.lifecycle.sorted(),cardStatuses:[],flaggedOnly:false,mergeRepeats:false,projectId:nil)
          guard let menu = await model.searchPage("",filters:filters) else { throw CancellationError() }
          var loaded = NoteCatalog()
          loaded.tags = noteCatalog.tags
          for facet in menu.facets ?? [] {
            switch facet.kind {
            case "board": loaded.boards[facet.id] = SearchDisplay.title(facet.title, boardID: facet.id)
            case "directory": loaded.folders.append(facet)
            case "tag": loaded.noteTags[facet.id] = [facet.title]
            default: break
            }
          }
          guard request == searchRequest, identity == searchIdentity, !Task.isCancelled else { return }
          noteCatalog = loaded; catalogKey = key
        }
        page = await model.searchPage(value, filters: searchFilters)
      } catch { page = nil }
    } else { page = await model.searchPage(value, filters: searchFilters) }
    guard !Task.isCancelled, request == searchRequest, generation == model.workspaceCacheGeneration,
          value == searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
    searchFailed = page == nil
    searchResults = page?.results ?? []
    searchCursor = page?.nextCursor
    searchTotal = page?.total ?? 0
  }

  @MainActor private func loadMoreSearchResults() async {
    guard !loadingSearchPage, let cursor = searchCursor else { return }
    let request = searchRequest
    let generation = model.workspaceCacheGeneration
    let value = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard searchEnabled else { return }
    loadingSearchPage = true
    defer { if request == searchRequest { loadingSearchPage = false } }
    let response = await model.searchPage(value, cursor: cursor, filters: searchFilters)
    guard
          !Task.isCancelled, request == searchRequest, generation == model.workspaceCacheGeneration,
          value == searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
    searchFailed = response == nil
    guard let next = response else { return }
    var existing = Set(searchResults.map { [$0.type,$0.id] })
    searchResults.append(contentsOf: next.results.filter { existing.insert([$0.type,$0.id]).inserted })
    searchCursor = next.nextCursor
  }

  @MainActor private func reloadCardCollection(_ section: AppSection) async {
    let request = UUID()
    collectionRequest = request
    let generation = model.workspaceCacheGeneration
    loadingCollectionPage = true
    defer { if request == collectionRequest { loadingCollectionPage = false } }
    switch section {
    case .inbox:
      inboxCursor = nil
      guard !inboxStatuses.isEmpty else { inboxCards = []; inboxTotal = 0; return }
      let page = await model.loadSystemInboxPage(statuses: inboxStatuses)
      guard !Task.isCancelled, request == collectionRequest, generation == model.workspaceCacheGeneration else { return }
      inboxTotal = page?.rootCount ?? 0
      inboxCards = page?.cards ?? []
      inboxCursor = page?.nextCursor
    case .important:
      importantCursor = nil
      let page = await model.loadImportantPage(projectIds: importantProjectIds,
        statuses: importantStatuses, mergeRepeats: importantHideRepeats)
      guard !Task.isCancelled, request == collectionRequest, generation == model.workspaceCacheGeneration else { return }
      importantTotal = page?.total ?? 0
      importantCards = page?.cards ?? []
      importantCursor = page?.nextCursor
    default:
      break
    }
  }

  @MainActor private func loadMoreCardCollection(_ section: AppSection) async {
    guard !loadingCollectionPage else { return }
    let request = collectionRequest
    let generation = model.workspaceCacheGeneration
    loadingCollectionPage = true
    defer { if request == collectionRequest { loadingCollectionPage = false } }
    switch section {
    case .inbox:
      guard let cursor = inboxCursor, let page = await model.loadSystemInboxPage(cursor: cursor, statuses: inboxStatuses),
            !Task.isCancelled, request == collectionRequest, generation == model.workspaceCacheGeneration else { return }
      var known = Set(inboxCards.map(\.id))
      inboxCards.append(contentsOf: page.cards.filter { known.insert($0.id).inserted })
      inboxCursor = page.nextCursor
    case .important:
      guard let cursor = importantCursor,
            let page = await model.loadImportantPage(cursor: cursor, projectIds: importantProjectIds,
              statuses: importantStatuses, mergeRepeats: importantHideRepeats),
            !Task.isCancelled, request == collectionRequest, generation == model.workspaceCacheGeneration else { return }
      var known = Set(importantCards.map(\.id))
      importantCards.append(contentsOf: page.cards.filter { known.insert($0.id).inserted })
      importantCursor = page.nextCursor
    default:
      break
    }
  }

  private func searchLocationBar(_ location: SearchLocation) -> some View {
    HStack {
      Button("留在此页") {
        model.keepTodayLocation()
        searchLocation = nil
        if appSection == .projects { selectCompactProjectSurface(location.note ? .notes : .tasks) }
      }
      Spacer()
      Text(location.result.displayTitle).lineLimit(1).font(.caption)
      Spacer()
      Button("返回搜索") {
        Task {
          guard !restoringLocation else { return }
          restoringLocation = true
          defer { restoringLocation = false }
          guard await model.restoreLocation(location.origin), searchLocation?.result.id == location.result.id else { return }
          compactProjectSurface = location.surface
          openedProjectSurfaces = location.opened
          searchAnchor = location.result.id
          searchLocation = nil
          appSection = location.section
          globalSearchPresented = location.section != .search
        }
      }
    }.font(.subheadline).padding(.horizontal).frame(minHeight: 44).background(.bar)
  }

  @MainActor private func openSearchResult(_ result: SearchResult, targetBlock: String? = nil) async {
    guard result.navigable || result.lifecycle == "archived" || result.lifecycle == "deleted", !searchOpening else { return }
    model.rememberSearch(searchQuery)
    if result.lifecycle == "archived" || result.lifecycle == "deleted" {
      dataManagementTarget = DataManagementTarget(lifecycle: result.lifecycle,
        type: result.type, entityId: result.id)
      return
    }
    searchOpening = true
    defer { searchOpening = false }
    let generation = model.workspaceCacheGeneration
    let query = searchQuery
    let options = searchOptions
    var blockId: String? = targetBlock ?? result.blockIds?.first
    let origin = model.projectSelection
    var card: BoardCard?
    if result.type == "card" {
      guard let loaded = await model.loadCardEntity(result.id) else { return }
      card = loaded
      let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
      if blockId == nil, options.notes, loaded.cardType == .note, !term.isEmpty, !NoteCatalog.matches(loaded.title, term),
         generation == model.workspaceCacheGeneration, let doc = await model.loadNoteDocument(noteId: loaded.id) {
        blockId = NoteCatalog.firstBlock(doc.document, matching: term)
      }
    }
    guard options == searchOptions, generation == model.workspaceCacheGeneration, searchVisible, query == searchQuery else { return }
    let location = SearchLocation(section: appSection, origin: origin, surface: compactProjectSurface,
      opened: openedProjectSurfaces, result: result, note: card?.cardType == .note)
    if let project = result.type == "project" ? result.id : result.projectId {
      let board = result.type == "board" ? result.id : result.boardId
      guard await model.beginLocation(project: project, board: board) else { return }
      guard searchVisible, generation == model.workspaceCacheGeneration, query == searchQuery else {
        if generation == model.workspaceCacheGeneration { await model.returnFromTodayLocation() }
        return
      }
      globalSearchPresented = false
      searchLocation = location
      compactProjectSurface = location.note ? .notes : .tasks
      appSection = .projects
      if let card { openCard(card, projectId: project, blockId: blockId) }
    } else if let card, card.boardId == "__yishankanban_inbox__" {
      globalSearchPresented = false
      searchLocation = location
      appSection = .inbox
      selectedCard = card
    }
  }

  private func saveBottomLayout(_ layout: IOSBottomLayout) {
    bottomLayoutValue = layout.saved
    pinnedMoreSection = layout.remembered(pinnedMoreSection)
  }

  private func toggleBottomPin(_ section: AppSection) {
    var layout = bottomLayout
    layout.toggle(section)
    saveBottomLayout(layout)
  }

  private func editBottomBar() {
    editingBottomBar = true
    showingMoreMenu = true
  }

  private func activateBottomSection(_ section: AppSection) {
    if section == .projects && appSection == .projects {
      showingProjectPicker = true
    } else if appSection.bottomSection == section && section == .now {
      showingSectionMenu = true
    } else {
      appSection = section
    }
  }

  private var compactBottomBar: some View {
    let layout = bottomLayout
    let slot = layout.remembered(pinnedMoreSection)
    let visible = layout.bar(slot).dropLast()
    let selected = slot == appSection.bottomSection
    return GeometryReader { bounds in
      let width = bounds.size.width / CGFloat(min(5, visible.count + 1))
      HStack(spacing: 0) {
        ForEach(visible, id: \.self) { section in
          Button { activateBottomSection(section) } label: {
            bottomLabel(section.moreTitle ?? "", symbol: section.bottomIcon,
              selected: appSection.bottomSection == section)
          }
          .buttonStyle(.plain).frame(width: width)
          .contextMenu {
            Button("取消固定", glyph: "Nav-PushpinFilled") { toggleBottomPin(section) }
          }
        }
        Button(action: tapMoreTab) {
          bottomLabel(slot.moreTitle ?? "", symbol: slot.bottomIcon, selected: selected)
        }
        .buttonStyle(.plain).frame(width: width)
        .keyboardShortcut("m", modifiers: [.command, .shift])
        .contextMenu {
          if layout.pinned.count > 1 {
            Button("取消固定", glyph: "Nav-PushpinFilled") { toggleBottomPin(slot) }
          }
        }
      }
      .background {
        // Hardware shortcuts remain available even when their destination is hidden.
        ForEach(IOSBottomLayout.primary, id: \.self) { section in
          Button { activateBottomSection(section) } label: { Color.clear.frame(width: 1, height: 1) }
            .buttonStyle(.plain)
            .keyboardShortcut(primaryShortcut(for: section), modifiers: [.command, .shift])
        }
        .accessibilityHidden(true).allowsHitTesting(false)
      }
    }.frame(height: 46)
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
      Image(symbol).resizable().scaledToFit().frame(width: 20, height: 20)
      Text(LocalizedStringKey(title)).font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
    }
    .foregroundStyle(selected ? Color.accentColor : Color.secondary)
    .frame(maxWidth: .infinity, minHeight: 44)
    .contentShape(Rectangle())
  }

  private func tapMoreTab() {
    if let destination = appSection.moreDestination(pinned: moreSlot) {
      appSection = destination
    } else {
      editingBottomBar = false
      showingMoreMenu = true
    }
  }

  private func selectMoreItem(_ section: AppSection) {
    pinnedMoreSection = section
    appSection = section
    showingMoreMenu = false
  }

  private var planningLanding: some View {
    PlanningCardList(model: model, mode: $model.planningMode,
      anchorDate: model.planningMode == .schedule ? $scheduleAnchor : $calendarAnchor)
      .id(model.planningKey(model.planningMode))
  }

  @MainActor private func locateTodayCard(_ id: String) async {
    let generation = model.workspaceCacheGeneration
    let origin = appSection
    guard let card = await model.loadCardEntity(id), generation == model.workspaceCacheGeneration,
          origin == appSection else { return }
    if card.boardId == "__yishankanban_inbox__" || card.boardId.isEmpty {
      guard origin != .statistics else { return }
      appSection = .inbox
      selectedCard = card
      return
    }
    if todayLocation != nil || searchLocation != nil {
      selectedCard = card
      return
    }
    guard let path = await model.projectPath(id), appSection == origin else { return }
    guard await model.beginTodayLocation(path) else { return }
    guard generation == model.workspaceCacheGeneration, appSection == origin else {
      if generation == model.workspaceCacheGeneration { await model.returnFromTodayLocation() }
      return
    }
    locationPage = origin
    todayLocation = path
    appSection = .projects
    if origin == .statistics { return }
    if let card = await model.loadCardEntity(id), todayLocation?.cardId == id,
       card.boardId == path.boardId, generation == model.workspaceCacheGeneration {
      openCard(card, projectId: path.projectId)
    }
  }

  @MainActor private func returnToToday() async {
    guard !restoringLocation else { return }
    restoringLocation = true
    defer { restoringLocation = false }
    guard let path = todayLocation, await model.returnFromTodayLocation(),
          appSection == .projects, todayLocation?.cardId == path.cardId else { return }
    todayLocation = nil
    if locationPage == .statistics { reportNavigation.restore = reportNavigation.away }
    reportNavigation.away = nil
    appSection = locationPage
  }

  private func stayInProject() {
    reportNavigation.away = nil
    todayLocation = nil
    model.keepTodayLocation()
    ensureVisibleKanbanSelection()
  }

  private func todayLocationBar(_ path: ProjectCardPath) -> some View {
    let board = path.boardId.hasPrefix("__yishankanban_project_inbox__:") ? "项目收件箱" : path.boardTitle
    let parents = [path.projectTitle, board] + path.titles.dropLast()
    return VStack(alignment: .leading, spacing: 6) {
      Text(parents.map { $0.isEmpty ? "未命名" : $0 }.joined(separator: " › "))
        .font(.caption).foregroundStyle(.secondary).lineLimit(2)
      Button {
        Task {
          if let card = await model.loadCardEntity(path.cardId), todayLocation?.cardId == path.cardId,
             card.boardId == path.boardId { openCard(card, projectId: path.projectId) }
        }
      } label: {
        Label(path.titles.last.flatMap { $0.isEmpty ? nil : $0 } ?? "未命名任务", image: "Nav-AimOutlined")
          .font(.subheadline.weight(.semibold)).lineLimit(2)
      }
      HStack {
        Button("留在项目") { stayInProject() }
        Spacer()
        Button(locationPage == .now ? "返回今天" : "返回原位置") { Task { await returnToToday() } }
      }.font(.caption)
    }
    .padding(12).background(Color.accentColor.opacity(0.09))
    .task(id: "\(model.cardListRevision)|\(model.hierarchyVersion)|\(selectedCard?.id ?? "")") {
      guard selectedCard == nil else { return }
      let fresh = await model.projectPath(path.cardId)
      guard !Task.isCancelled, todayLocation?.cardId == path.cardId else { return }
      if let fresh, fresh.boardId == path.boardId, fresh.projectId == path.projectId {
        todayLocation = fresh
      } else {
        await returnToToday()
      }
    }
  }

  private var columnStatisticsKey: String {
    let revision = "\(model.cardListRevision):\(model.hierarchyVersion):\(projectBoardRefreshVersion)"
    return revision + "|" + model.kanbans.map(\.id).joined(separator: "|")
  }

  @StateObject private var projectSlide = PageSlide()
  @StateObject private var kanbanSlide = PageSlide()
  @State private var switchingPage = false
  @State private var outlineStep = 0
  @State private var tagStep = 0
  @State private var statusStep = 0

  private func swipeProjectPage(_ value: PagePan) {
    let height = value.height
    let surface: ProjectSurface = todayLocation == nil ? compactProjectSurface : .tasks
    guard !switchingPage, projectSlide.direction == 0, kanbanSlide.direction == 0,
          value.startY > (surface == .notes ? 44 : 98) else { return }
    let slide = value.startY < height / 2 ? projectSlide : kanbanSlide
    if value.tracking { slide.track(value.dx); return }
    guard let route = ProjectSwipeRoute.resolve(y: value.startY, height: height,
            dx: value.release, dy: value.dy) else { slide.rebound(); return }
    switchingPage = true
    Task { @MainActor in
      defer { switchingPage = false }
      switch route {
      case .project(let step):
        defer { projectSlide.rebound() }
        guard let id = model.selectedProjectId,
              let index = model.visibleProjects.firstIndex(where: { $0.id == id }) else { return }
        let next = index + step
        while next >= model.visibleProjects.count && model.canLoadMoreProjects {
          do { try await model.loadMoreProjects() } catch { return }
        }
        guard id == model.selectedProjectId, model.visibleProjects.indices.contains(next) else { return }
        projectSlide.capture(step)
        await model.selectProject(model.visibleProjects[next].id)
      case .kanban(let step):
        if surface == .notes { outlineStep += step; return }
        if case .custom = surface { tagStep += step; return }
        if surface == .status { statusStep += step; return }
        guard surface == .tasks,
              let index = visibleProjectKanbans.firstIndex(where: { $0.id == compactKanbanSelection.wrappedValue }),
              visibleProjectKanbans.indices.contains(index + step) else { kanbanSlide.rebound(); return }
        let target = visibleProjectKanbans[index + step].id
        kanbanSlide.capture(step)
        if todayLocation != nil { selectCompactProjectSurface(.tasks) }
        await model.selectKanban(target)
      }
    }
  }

  private var compactProjectWorkspace: some View {
    NavigationStack {
      VStack(spacing: 0) {
        HStack(spacing: 0) {
          compactProjectSurfaceMenu.frame(width: 36, height: 44)
          Text(verbatim: selectedProjectTitle)
            .mobilePageTitle()
            .lineLimit(nil)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 6)
          historyButtons.frame(width: 34, height: 44)
          Button { workspaceEditor = .createKanban } label: { Image("Nav-PlusOutlined").frame(width: 36, height: 44) }
          AppMenu {
            if let project = model.visibleProjects.first(where: { $0.id == model.selectedProjectId }) {
              projectPrivacyControl(project.id)
              AppMenuAction("重命名项目", glyph: "Nav-FormOutlined") { workspaceEditor = .renameProject(project) }
              AppMenuAction("归档项目", glyph: "Nav-Archive") { Task { _ = await model.setProjectLifecycle(project, archived: true) } }
              AppMenuAction("删除项目", glyph: "Nav-Delete", role: .destructive) {
                Task { await prepareProjectDeletion(project) }
              }
              AppMenuAction(projectInboxVisible ? "隐藏项目收件箱" : "显示项目收件箱", glyph: "Nav-inbox") {
                let visible = !projectInboxVisible
                Task { _ = await model.saveProjectInboxVisibility(projectId: project.id, visible: visible) }
              }
            }
          } label: { Image("Nav-MoreIcon").frame(width: 36, height: 44) }
        }
        .padding(.horizontal, 8)
        .background(.bar)
        Divider()
        GeometryReader { _ in
          SwipeViewport(slide: projectSlide, waiting: switchingPage,
            edges: .at(model.visibleProjects.firstIndex { $0.id == model.selectedProjectId },
              count: model.visibleProjects.count, more: model.canLoadMoreProjects)) {
            compactProjectSurfaceContent
          }
          .onChange(of: model.workspaceCacheGeneration) { _ in projectSlide.reset(); kanbanSlide.reset() }
          .onChange(of: model.lockedFocusProjects) { _ in projectSlide.reset(); kanbanSlide.reset() }
          .contentShape(Rectangle())
          .background(HorizontalPagePan(move: swipeProjectPage))
        }
        .belowFocusBanner(model)
      }
      .rootPage()
    }
    .onAppear { restoreCompactProjectSurface() }
    .task(id: columnStatisticsKey) { await model.refreshColumnStatistics() }
    .onChange(of: model.selectedKanbanId) { id in
      guard !restoringLocation else { return }
      if let path = todayLocation, path.boardId != id {
        todayLocation = nil
        if path.projectId == model.selectedProjectId { compactProjectSurface = .tasks }
      }
      if let result = searchLocation?.result,
         let board = result.type == "board" ? result.id : result.boardId, board != id {
        searchLocation = nil
      }
    }
    .onChange(of: model.selectedProjectId) { id in
      guard !restoringLocation else { return }
      if let path = todayLocation, path.projectId != id { todayLocation = nil }
      if let result = searchLocation?.result,
         (result.type == "project" ? result.id : result.projectId) != id { searchLocation = nil }
      openedProjectSurfaces.removeAll()
      restoreCompactProjectSurface()
    }
    .onChange(of: builtInPins) { _ in openedProjectSurfaces.removeAll() }
    .onChange(of: compactProjectTagViews) { _ in
      openedProjectSurfaces = openedProjectSurfaces.filter { if case .custom = $0 { return false }; return true }
    }
    .onChange(of: compactPersistedActiveViewId) { _ in restoreCompactProjectSurface() }
    .onChange(of: projectInboxVisible) { _ in ensureVisibleKanbanSelection() }
    .onChange(of: model.kanbans.map(\.id)) { _ in ensureVisibleKanbanSelection() }
  }

  @ViewBuilder private var compactProjectSurfaceContent: some View {
    switch todayLocation == nil ? compactProjectSurface : .tasks {
    case .tasks:
      VStack(spacing: 0) {
        compactProjectSurfaceSwitcher
        Divider()
        if let path = todayLocation { todayLocationBar(path) }
        if !visibleProjectKanbans.isEmpty { compactKanbanSwitcher }
        Divider()
        if visibleProjectKanbans.isEmpty {
          VStack(spacing: 12) {
            Image("Nav-boards").font(.system(size: 38)).foregroundStyle(.secondary)
            Text("没有看板").font(.title3.bold())
              .preference(key: SwipePageReady.self, value: "empty:\(model.selectedProjectId ?? "")")
            Text("添加看板后即可开始拆分和安排任务。")
              .font(.subheadline).foregroundStyle(.secondary)
          }.frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          SwipeViewport(slide: kanbanSlide, waiting: switchingPage,
            edges: .at(visibleProjectKanbans.firstIndex { $0.id == compactKanbanSelection.wrappedValue },
              count: visibleProjectKanbans.count)) {
            if let kanban = visibleProjectKanbans.first(where: { $0.id == compactKanbanSelection.wrappedValue }) {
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
                .id(kanban.id)
                .background(Color.secondary.opacity(0.035))
            }
          }
        }
      }
    case .status:
      if let projectId = model.selectedProjectId {
        ProjectStatusView(model: model, projectId: projectId, projectHeader: AnyView(compactProjectSurfaceSwitcher), swipePosition: statusStep, contentSlide: kanbanSlide).id("status:\(projectId)")
      } else { compactProjectPlaceholder }
    case .notes:
      if let projectId = model.selectedProjectId {
        ProjectNotesView(model: model, projectId: projectId, projectHeader: AnyView(compactProjectSurfaceSwitcher), swipePosition: outlineStep, contentSlide: kanbanSlide).id("notes:\(projectId)")
      } else { compactProjectPlaceholder }
    case .custom(let viewId):
      if let projectId = model.selectedProjectId,
         let view = compactProjectTagViews.first(where: { $0.id == viewId }) {
        ProjectCustomTagView(model: model, projectId: projectId, config: view, projectHeader: AnyView(compactProjectSurfaceSwitcher), swipePosition: tagStep, contentSlide: kanbanSlide)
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

  private var viewManagerButton: some View {
    Button { showingTagViewManager = true } label: {
      Label("视图管理", image: "Nav-ViewManagementIcon")
        .labelStyle(.iconOnly)
        .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .accessibilityIdentifier("project.manageViews")
  }

  private var compactProjectSurfaceSwitcher: some View {
    HStack(spacing: 4) {
      ScrollViewReader { proxy in
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 4) {
            builtInTabs()
            ForEach(visibleCustomSurfaces, id: \.self) { compactSurfaceButton($0) }
          }.padding(.horizontal, 10)
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .onAppear { proxy.scrollTo(compactProjectSurface) }
        .onChange(of: compactProjectSurface) { proxy.scrollTo($0) }
      }
      viewManagerButton.padding(.trailing, 4)
    }
    .background(.bar)
  }

  private var builtInPins: [Bool] {
    [compactProjectViewSettings?.taskViewPinned != false,
     compactProjectViewSettings?.statusViewPinned == true,
     compactProjectViewSettings?.notesViewPinned == true]
  }

  private var visibleCustomSurfaces: [ProjectSurface] {
    compactProjectTagViews.map { ($0, ProjectSurface.custom($0.id)) }.compactMap { view, surface in
      view.pinned == true || compactProjectSurface == surface || openedProjectSurfaces.contains(surface) ? surface : nil
    }
  }

  private func builtInTabs() -> some View {
    HStack(spacing: 2) {
      ForEach(Array(zip([ProjectSurface.tasks, .status, .notes], builtInPins)), id: \.0) { surface, pinned in
        if pinned || compactProjectSurface == surface || (surface == .notes ? model.selectedProjectHasNotes : openedProjectSurfaces.contains(surface)) {
          compactSurfaceButton(surface)
        }
      }
    }
  }

  private func compactSurfaceButton(_ surface: ProjectSurface) -> some View {
    let title = surface.title(customViews: compactProjectTagViews)
    return Button { selectCompactProjectSurface(surface) } label: {
      Text(title)
        .font(.subheadline.weight(compactProjectSurface == surface ? .semibold : .regular))
        .foregroundStyle(compactProjectSurface == surface ? Color.accentColor : Color.secondary)
        .lineLimit(1)
        .minimumScaleFactor(0.75)
        .padding(.horizontal, 6).frame(height: 32)
        .background(compactProjectSurface == surface ? Color.accentColor.opacity(0.12) : .clear,
          in: Capsule())
    }.buttonStyle(.plain).accessibilityLabel(title).id(surface)
  }

  private var compactPersistedActiveViewId: String {
    guard let projectId = model.selectedProjectId else { return "" }
    return model.projectTagViewSettings[projectId]?.activeViewId ?? "__tasks_view__"
  }

  private var compactProjectSurfaceMenu: some View {
    AppMenu {
      AppMenuAction("任务视图", glyph: "Nav-boards", selected: compactProjectSurface == .tasks) { selectCompactProjectSurface(.tasks) }
      AppMenuAction("状态视图", glyph: "Nav-ViewManagementIcon", selected: compactProjectSurface == .status) { selectCompactProjectSurface(.status) }
      AppMenuAction("笔记视图", glyph: "Nav-FileTextOutlined", selected: compactProjectSurface == .notes) { selectCompactProjectSurface(.notes) }
      if !compactProjectTagViews.isEmpty {
        AppMenuGroup("自定义视图") {
          ForEach(compactProjectTagViews.sorted {
            ($0.pinned == true ? 0 : 1, compactProjectTagViews.firstIndex(of: $0) ?? 0)
              < ($1.pinned == true ? 0 : 1, compactProjectTagViews.firstIndex(of: $1) ?? 0)
          }) { view in
            AppMenuAction(view.title, glyph: view.pinned == true ? "Nav-PushpinFilled" : "Nav-TagOutlined",
              selected: compactProjectSurface == .custom(view.id)) { selectCompactProjectSurface(.custom(view.id)) }
          }
        }
      }
      Divider()
      AppMenuAction("视图管理", glyph: "Nav-ViewManagementIcon") { showingTagViewManager = true }
    } label: {
      Label(compactProjectSurface.title(customViews: compactProjectTagViews), image: compactProjectSurface.symbol)
        .labelStyle(.iconOnly).font(.subheadline.weight(.semibold))
    }
  }

  private var compactProjectPlaceholder: some View {
    VStack(spacing: 12) {
      Image("Nav-FolderOutlined").font(.system(size: 38)).foregroundStyle(.secondary)
      Text("请选择项目").font(.title3.bold())
      Text("选择项目后可打开任务、状态和笔记视图。")
        .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
    }
    .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func selectCompactProjectSurface(_ surface: ProjectSurface) {
    if searchLocation != nil { model.keepTodayLocation(); searchLocation = nil }
    if todayLocation != nil { stayInProject() }
    openedProjectSurfaces.formUnion([compactProjectSurface, surface])
    compactProjectSurface = surface
    guard let projectId = model.selectedProjectId else { return }
    UserDefaults.standard.set(surface.persistedValue, forKey: "yishankanban.ios.project-surface.\(projectId)")
    Task { _ = await model.saveProjectActiveView(projectId: projectId,
      activeViewId: surface.workspaceViewId) }
  }

  private func restoreCompactProjectSurface() {
    if searchLocation != nil { return }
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
    compactProjectSurface = restored
  }

  private var selectedProjectTitle: String {
    guard let project = model.visibleProjects.first(where: { $0.id == model.selectedProjectId }) else {
      return String(localized: "选择项目")
    }
    return project.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? String(localized: "未命名") : project.title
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
                ZStack {
                  // Reserve the selected width so changing weight cannot shift adjacent tabs.
                  Text(kanban.displayTitle).fontWeight(.semibold).hidden()
                  Text(kanban.displayTitle)
                    .fontWeight(kanban.id == model.selectedKanbanId ? .semibold : .regular)
                }.lineLimit(1)
                Text("\(kanban.cardCount)").font(.caption2).foregroundStyle(.secondary)
              }
              .font(.subheadline)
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
              if kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
                Button("隐藏项目收件箱", glyph: "Nav-inbox") {
                  Task { _ = await model.saveProjectInboxVisibility(projectId: kanban.projectId, visible: false) }
                }
              } else {
                Button("重命名看板", glyph: "Nav-FormOutlined") { workspaceEditor = .renameKanban(kanban) }
                Button("归档看板", glyph: "Nav-Archive") {
                  Task { _ = await model.setKanbanLifecycle(kanban, deleted: false) }
                }
              }
            }
          }
          Button { workspaceEditor = .createKanban } label: {
            Image("Nav-PlusOutlined").frame(width: 32, height: 32)
          }
          .buttonStyle(.plain)
          .background(Color.secondary.opacity(0.08), in: Circle())
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
      }
      .onChange(of: model.selectedKanbanId) { id in
        guard let id else { return }
        withAnimation(.easeInOut(duration: 0.22)) { proxy.scrollTo(id) }
      }
    }
    .background(.bar)
  }

  @ViewBuilder private var sectionOptions: some View {
    if appSection == .now || appSection == .important {
      sectionMenuButton("今天", symbol: "Nav-now", selected: appSection == .now) { appSection = .now }
      sectionMenuButton("重要", symbol: "Nav-FlagIcon", selected: appSection == .important) { appSection = .important }
    }
  }

  @ViewBuilder private var bottomOptions: some View {
    if moreSlot == .projects {
      ProjectPickerOverlay(model: model, presented: $showingMoreMenu,
        createProject: { createAfterBottomMenu = true }, embedded: true)
    } else if moreSlot == .now {
      ScrollView {
        VStack(spacing: 3) { sectionOptions }
      }.padding(.horizontal, 12)
    }
  }

  private var sectionMenu: some View {
    VStack(spacing: 14) {
      Capsule().fill(Color.secondary.opacity(0.35)).frame(width: 36, height: 5).padding(.top, 9)
      sectionOptions
      Spacer(minLength: 8)
    }
    .padding(.horizontal, 18)
    .presentationDetents([.height(280)])
    .presentationDragIndicator(.visible)
  }

  private func sectionMenuButton(_ title: String, symbol: String, selected: Bool,
                                 action: @escaping () -> Void) -> some View {
    Button {
      action()
      showingSectionMenu = false
      showingMoreMenu = false
    } label: {
      AppMenuRow(title: title, glyph: symbol, selected: selected)
      .padding(.horizontal, 14).frame(minHeight: 46)
      .background(selected ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.07),
        in: RoundedRectangle(cornerRadius: 12))
    }
    .buttonStyle(.plain)
  }

  private var moreMenu: some View {
    let layout = bottomLayout
    let editing = editingBottomBar
    let overflow = layout.overflow(moreSlot)
    let hasOptions = moreSlot == .projects || moreSlot == .now
    let topHeight: CGFloat = moreSlot == .projects ? 380 : 106
    let height = CGFloat(overflow.count / 4 + 1) * 88 + 38 + (hasOptions ? topHeight : 0)
    return VStack(spacing: 8) {
      if editing {
        HStack {
          Text("编辑底栏").font(.headline)
          Spacer()
          Button("恢复默认") {
            pinnedMoreSection = .settings
            saveBottomLayout(IOSBottomLayout())
          }
          .disabled(layout == IOSBottomLayout() && moreSlot == .settings)
          Button("完成") { showingMoreMenu = false }.fontWeight(.semibold)
        }.padding(.horizontal, 20).padding(.top, 20)
        List {
          Section {
            ForEach(layout.order, id: \.self) { section in
              let pinned = layout.pinned.contains(section)
              HStack(spacing: 12) {
                Image(section.bottomIcon).frame(width: 24).foregroundStyle(pinned ? Color.accentColor : .secondary)
                Text(LocalizedStringKey(section.moreTitle ?? ""))
                Spacer()
                Button { toggleBottomPin(section) } label: {
                  Image(pinned ? "Nav-PushpinFilled" : "Nav-PushpinOutlined")
                    .foregroundStyle(pinned ? Color.accentColor : .secondary)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(pinned && layout.pinned.count == 1)
                .accessibilityLabel(pinned ? "取消固定" : "固定到底栏")
                .accessibilityValue(Text(LocalizedStringKey(section.moreTitle ?? "")))
              }
              .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 4))
            }
            .onMove { indices, destination in
              var updated = bottomLayout
              updated.move(indices, to: destination)
              pinnedMoreSection = updated.visible.prefix(5).last
              saveBottomLayout(updated)
            }
          } footer: {
            Text("点图钉选择入口，拖动手柄排序。底栏最多显示五项，再点当前末位可查看其余已选入口。")
          }
        }
        .environment(\.editMode, .constant(.active))
      } else {
        if hasOptions {
          bottomOptions.padding(.top, 16)
          Divider().opacity(0.45).padding(.horizontal, 16)
        }
        ScrollView {
          LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4)) {
            ForEach(overflow, id: \.self) { section in
              overflowButton(title: section.moreTitle ?? "", section: section)
            }
            Button(action: editBottomBar) {
              VStack(spacing: 10) {
                Image("Nav-more").resizable().scaledToFit().frame(width: 24, height: 24)
                Text("编辑底栏").font(.footnote).lineLimit(1).minimumScaleFactor(0.75)
              }
              .frame(maxWidth: .infinity, minHeight: 80)
              .contentShape(Rectangle())
            }.buttonStyle(.plain)
          }.padding(.horizontal, 12)
        }.frame(maxHeight: CGFloat(overflow.count / 4 + 1) * 88).layoutPriority(1)
          .padding(.top, hasOptions ? 0 : 18)
      }
    }
    .presentationDetents(editing ? [.large] : [.height(height)])
    .presentationDragIndicator(.visible)
  }

  private struct SettingsResult: Identifiable {
    let title: String
    let section: SettingsSection
    var page: SettingsDataPage? = nil
    var lifecycle = "archived"
    var keywords = ""
    var id: String { title }
  }

  private var settingsMatches: [SettingsResult] {
    let entries: [SettingsResult] = [
      .init(title: "工作空间 · 切换工作空间、操作历史", section: .data, page: .workspace),
      .init(title: "云端同步 · S3、同步设置、状态与冲突", section: .data, page: .cloud),
      .init(title: "数据管理 · 已归档与恢复", section: .data, page: .management),
      .init(title: "数据管理 · 已删除、恢复与永久删除", section: .data, page: .management, lifecycle: "deleted", keywords: "回收站 trash"),
      .init(title: "卡片 · 默认开始时间、截止时间、重复任务、执行时长与提前结束", section: .cards, keywords: "卡片与推进 小时 分钟 天 周 月 重复卡片"),
      .init(title: "推进 · 计时器、时长与横幅", section: .cards),
      .init(title: "提醒 · 通知权限、默认开始提醒、截止提醒、隐藏标题、分组与勿扰时段", section: .reminders, keywords: "系统提醒 默认提醒 通知分组 隐私"),
      .init(title: "显示 · 主题色、外观模式、文字大小、紧凑卡片列表与恢复侧边栏按钮位置", section: .display, keywords: "字体大小 深色 浅色 dark light font"),
      .init(title: "快捷键 · 外接键盘、收件箱、项目与日历", section: .shortcuts),
      .init(title: "系统 · 版本、构建号、专业版与恢复购买", section: .system, keywords: "关于 about 设备名称 设备类型 本机编号 device"),
      .init(title: "系统 · 隐私政策", section: .system, keywords: "关于 about privacy policy"),
      .init(title: "系统 · 支持作者与打赏", section: .system, keywords: "关于 about 支持开发者 tip tips support developer")
    ]
    let words = settingsSearch.split(whereSeparator: { $0.isWhitespace })
    return entries.filter { entry in
      let label = NSLocalizedString(entry.title, comment: "")
      let text = [entry.section.title, label, entry.title, entry.keywords].joined(separator: " ")
      return words.allSatisfy { text.localizedCaseInsensitiveContains(String($0)) }
    }
  }

  private var settingsResults: some View {
    let matches = settingsMatches
    return List {
      if matches.isEmpty { Text("没有匹配的设置").foregroundStyle(.secondary) }
      ForEach(matches) { item in
        Button {
          if let page = item.page {
            settingsDataPage = page
            managementLifecycle = item.lifecycle
          }
          settingsSearchFocused = false
          settingsSection = item.section
          settingsSearch = ""
        } label: {
          Text(LocalizedStringKey(item.title)).foregroundStyle(.primary)
        }
      }
    }
  }

  private var settingsPage: some View {
    NavigationStack {
      VStack(spacing: 0) {
        HStack(spacing: 4) {
          TextField("搜索设置", text: $settingsSearch)
            .focused($settingsSearchFocused).textFieldStyle(.roundedBorder)
            .submitLabel(.search)

            if !settingsSearch.isEmpty {
              Button("清除") { settingsSearch = "" }.frame(minWidth: 44, minHeight: 44)
            }
        }.padding(.horizontal, 16)
        if settingsSearch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          settingsTabs(selectedPage: settingsSection)
          Divider()
          TabView(selection: $settingsSection) {
            ForEach(SettingsSection.allCases) { section in
              settingsDetail(section).tag(section)
            }
          }
          .tabViewStyle(.page(indexDisplayMode: .never))
          .modifier(SettingsEdgePaging(advance: advanceSettings))
          .belowFocusBanner(model)
        } else {
          settingsResults
        }
      }
      .rootPage()
      .task(id: settingsSection) {
        if settingsSection == .reminders { await model.reloadReminderAuthorization() }
      }
    }
  }

  private func advanceSettings(_ step: Int) {
    let pages = SettingsSection.allCases
    let children = SettingsDataPage.allCases
    guard let index = pages.firstIndex(of: settingsSection),
          let child = children.firstIndex(of: settingsDataPage) else { return }
    let current = SettingsPagePosition(section: index, child: settingsSection == .data ? child : 0)
    let counts = pages.map { $0 == .data ? children.count : 1 }
    guard let target = current.next(step, counts: counts) else { return }
    withAnimation {
      if pages[target.section] == .data { settingsDataPage = children[target.child] }
      settingsSection = pages[target.section]
    }
  }

  private func settingsTabs(selectedPage: SettingsSection) -> some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(SettingsSection.allCases) { section in
            let selected = section == selectedPage
            Button {
              withAnimation { settingsSection = section }
            } label: {
              Text(section.title)
                .font(.subheadline.weight(selected ? .semibold : .medium))
                .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(selected ? Color.accentColor.opacity(0.12) : Color.clear,
                  in: RoundedRectangle(cornerRadius: 10))
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .id(section.rawValue)
          }
        }.padding(.horizontal, 16)
      }
      .task(id: selectedPage) {
        // Center the new selection after the pager transaction has laid out the strip.
        await Task.yield()
        guard !Task.isCancelled else { return }
        withAnimation(.easeInOut(duration: 0.22)) {
          reader.scrollTo(selectedPage.rawValue, anchor: .center)
        }
      }
    }
  }

  @ViewBuilder private func settingsDetail(_ settingsSection: SettingsSection) -> some View {
    if settingsSection == .data {
      VStack(spacing: 0) {
        Picker("数据", selection: $settingsDataPage) {
          Text("工作空间").tag(SettingsDataPage.workspace)
          Text("云端同步").tag(SettingsDataPage.cloud)
          Text("数据管理").tag(SettingsDataPage.management)
        }.pickerStyle(.segmented).padding(.horizontal, 16).padding(.vertical, 6)
        switch settingsDataPage {
        case .workspace:
          List {
            Section {
              NavigationLink("操作历史") { WorkspaceHistoryList(model: model) }
            }
            Section("工作空间") {
              if let workspaceName, !workspaceName.isEmpty {
                if let workspaceDetails {
                  WorkspaceInfoLabel(details: workspaceDetails) {
                    LabeledContent("当前工作空间", value: workspaceName)
                  }
                } else {
                  LabeledContent("当前工作空间", value: workspaceName)
                }
              }
              Button(action: chooseWorkspace) { Text("切换工作空间") }
            }
          }
        case .management:
          DataManagementView(model: model, initialLifecycle: managementLifecycle, embedded: true)
        case .cloud:
          cloudSettings
        }
      }
    } else {
      ordinarySettings(settingsSection)
    }
  }

  private var cloudSettings: some View {
    List {
        Section("云端同步") {
          Button(action: synchronize) { Text(syncIndicator == .syncing ? "正在同步" : "立即同步") }
          Button(action: openSyncSettings) { Text("同步设置") }
          NavigationLink { SyncConflictListView(model: model) } label: {
            Text(verbatim: "同步冲突")
          }
        }
        Section("同步状态") {
          if syncIndicator == .syncing {
            Text("正在同步")
          } else if let lastSyncError, !lastSyncError.isEmpty {
            Text(lastSyncError)
              .foregroundStyle(.orange)
            Button("重新同步", action: synchronize)
          } else if let lastSyncAt {
            LabeledContent {
              Text(lastSyncAt.formatted(date: .abbreviated, time: .standard))
            } label: {
              Text("上次成功同步")
            }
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
    .task { syncStatus = await model.loadSyncStatus() }
  }

  private func ordinarySettings(_ settingsSection: SettingsSection) -> some View {
      List {
        if settingsSection == .display {
          Section {
            AppSelect("主题色", selection: $accent,
              options: [("", "默认"), ("#00796B", "松绿"), ("#2874BA", "海蓝"), ("#8854CB", "紫罗兰"), ("#B66818", "琥珀")], dot: { Color.yishankanban(hex: $0.isEmpty ? "#168F83" : $0) })
            AppSelect("外观模式", selection: $appearanceValue,
              options: IOSAppearanceMode.allCases.map { ($0.rawValue, $0.title) })
            AppSelect("文字大小", selection: $textSizeValue,
              options: IOSTextSize.allCases.map { ($0.rawValue, $0.title) })
            Toggle("紧凑卡片列表", isOn: $compactCards)
            Button("恢复侧边栏按钮位置") { sidebarLift = 0 }.disabled(sidebarLift == 0)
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
            shortcutRow("日历", keys: "⌘⇧L")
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
            Text("已解锁专业版").foregroundStyle(.green)
          } else {
            VStack(alignment: .leading, spacing: 4) {
              Text("免费版")
              Text("2 个工作空间，每个空间最多 3 个项目（含已归档项目），卡片和笔记数量不限。")
                .font(.caption).foregroundStyle(.secondary)
              Text("每个项目 5 个看板，每个空间 3 个活跃习惯。隐私空间和云同步需单独购买本平台专业版。")
                .font(.caption).foregroundStyle(.secondary)
            }
            Button("买断专业版\(purchasePrice.map { " · \($0)" } ?? "")", action: purchasePro)
            Button("恢复购买", action: restorePurchases)
          }
#if os(iOS)
          DeveloperTips()
          NavigationLink("隐私政策") { YishanPrivacyPolicy() }
#endif
        }
        }
        if settingsSection == .cards {
        Section("推进") {
          FocusSettingsRows(model: model)
          if !model.showTimerBanner, let state = model.focusState {
            FocusTimerBanner(model: model, state: state)
          }
        }

        Section("习惯") {
          Toggle("允许未来打卡", isOn: Binding(get: { model.allowFutureHabitCheckins }, set: { enabled in
            Task { await model.setFutureHabitCheckins(enabled) }
          })).disabled(model.savingHabitPolicy)
          Text("仅限计划内的日期，统计仍截至今天。").font(.caption).foregroundStyle(.secondary)
        }
        Section("卡片") {
          NavigationLink {
            CardDefaultsSettingsView(model: model, remindersOnly: false)
          } label: {
            Text("默认时间与重复任务")
          }
        }
        }
        if settingsSection == .reminders {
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
        Section {
          NavigationLink {
            CardDefaultsSettingsView(model: model, remindersOnly: true)
          } label: {
            Text("默认提醒")
          }
        }
        ReminderPreferences(model: model)
        }
        if settingsSection == .system {
        Section {
#if os(iOS)
          if let deviceCode { DeviceAboutRows(code: deviceCode) }
#endif
          LabeledContent("版本", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—")
          LabeledContent("构建号", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—")
          LabeledContent("数据内核", value: "Go Kernel")
          LabeledContent("同步方式", value: "S3")
        } header: { Text("关于") }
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

  private func overflowButton(title: String, section: AppSection) -> some View {
    Button {
      selectMoreItem(section)
    } label: {
      VStack(spacing: 10) {
        Image(section.bottomIcon).resizable().scaledToFit().frame(width: 24, height: 24)
        Text(LocalizedStringKey(title)).font(.footnote).lineLimit(1).minimumScaleFactor(0.75)
      }
      .frame(maxWidth: .infinity, minHeight: 80)
      .foregroundStyle(appSection.bottomSection == section ? Color.accentColor : Color.primary)
      .background(appSection.bottomSection == section ? Color.accentColor.opacity(0.1) : Color.clear,
        in: RoundedRectangle(cornerRadius: 12))
      .contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  #if YISHAN_LIVE_TIMING
  @MainActor private func runLiveTiming() async {
    let t = LiveTiming.shared
    let generation = model.workspaceCacheGeneration
    let original = model.planningMode
    let idle = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    defer { UIApplication.shared.isIdleTimerDisabled = idle }
    let monitor = Task { @MainActor in
      while !Task.isCancelled {
        let start = t.ms
        try? await Task.sleep(for: .milliseconds(10))
        let gap = t.ms - start
        if gap >= 25 { t.log("tick \(gap)") }
      }
    }
    defer {
      monitor.cancel()
      if generation == model.workspaceCacheGeneration { model.planningMode = original; appSection = .projects }
      t.flush()
    }
    var dwell = 1100
    func page(_ name: String, _ action: () -> Void) async throws {
      guard generation == model.workspaceCacheGeneration, recurrencePhase == .active else { throw CancellationError() }
      t.log("page " + name)
      action()
      try await Task.sleep(for: .milliseconds(dwell))
      if model.errorMessage != nil { t.log("notice") }
      t.flush()
    }
    do {
      try await Task.sleep(for: .milliseconds(600))
      for round in 0..<3 {
        dwell = round == 1 ? 3200 : 1100
        for section in [AppSection.now,.inbox,.important,.search,.projects] {
          try await page(section.rawValue) {
            if section == .search { searchQuery = "任务" }
            appSection = section
          }
        }
        for surface in [ProjectSurface.tasks,.status,.notes] {
          try await page("project-" + surface.persistedValue) { compactProjectSurface = surface }
        }
        if let item = compactProjectTagViews.first {
          try await page("project-tag") { compactProjectSurface = .custom(item.id) }
        }
        for mode in PlanningListMode.allCases {
          try await page(mode.rawValue) { model.planningMode = mode; appSection = .planning }
        }
        for section in [AppSection.habits,.tags,.statistics] {
          try await page(section.rawValue) { appSection = section }
        }
        try await Task.sleep(for: .seconds(6))
        dwell = 1100
        for section in SettingsSection.allCases {
          try await page("settings-" + section.rawValue) { settingsSection = section; appSection = .settings }
        }
      }
      t.log("complete")
    } catch { t.log("interrupted") }
  }
  #endif

  private func recordSectionVisit(_ section: AppSection) {
    #if YISHAN_LIVE_TIMING
    if model.liveTiming { return }
    #endif
    let labels: [AppSection: String] = [.now: "现在", .inbox: "收件箱", .projects: "项目", .planning: "日历",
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

  private func openCard(_ card: BoardCard, projectId: String?, blockId: String? = nil) {
    switch IOSCardNavigationDestination.resolve(card: card, projectId: projectId) {
    case .card:
      selectedCard = card
    case .note(let projectId, let noteId):
      selectedCard = nil
      appSection = .projects
      noteHistoryTarget = NoteHistoryTarget(projectId: projectId, noteId: noteId, blockId: blockId)
    }
  }

  private func featureLanding(title: String, message: String, symbol: String,
                              actionTitle: String?, action: @escaping () -> Void) -> some View {
    NavigationStack {
      VStack(spacing: 16) {
        Image(symbol).font(.system(size: 42, weight: .light)).foregroundStyle(.tint)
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
    } label: { Image("Nav-PlusOutlined") }
      .disabled(model.selectedKanbanId == nil)
  }

  @ViewBuilder private var historyButtons: some View {
    Button { showingReminderCenter = true } label: {
      ZStack(alignment: .topTrailing) {
        Image("Nav-reminders")
        if model.unreadReminderCount > 0 {
          Circle().fill(Color.red).frame(width: 7, height: 7).offset(x: 3, y: -2)
        }
      }
    }.accessibilityLabel(model.unreadReminderCount > 0 ? "提醒，\(model.unreadReminderCount) 条未读" : "提醒")
    Button { Task { await model.undo() } } label: { Image("Nav-UndoOutlined") }
      .disabled(!model.canUndo)
      .accessibilityLabel("撤销")
    Button { Task { await model.redo() } } label: { Image("Nav-RedoOutlined") }
      .disabled(!model.canRedo)
      .accessibilityLabel("取消撤销")
  }
}

private struct WorkspaceHistoryList: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var clearing = false
  @State private var selection: Selection?
  private struct Selection: Identifiable {
    let id = UUID()
    let redo: Bool
    let count, revision: Int
  }
  var body: some View {
    List {
      if !model.canUndo && !model.canRedo { Text("暂无操作历史").foregroundStyle(.secondary) }
      entries(false)
      entries(true)
      if model.canUndo || model.canRedo {
        Section {
          Button("清空操作历史", role: .destructive) { clearing = true }
        } footer: {
          Text("仅限本机，最多保留 100 步。启用隐私空间后仅在当前会话保留。遇到冲突时停止，已执行的步骤仍然生效。")
        }
      }
    }
    .disabled(model.applyingHistory)
    .navigationTitle("操作历史").detailTitleStyle()
    .confirmationDialog("清空后无法恢复操作历史，工作空间内容不变。", isPresented: $clearing) {
      Button("清空操作历史", role: .destructive) { model.clearHistory() }
    }
    .alert(item: $selection) { target in
      Alert(title: target.redo ? Text("重做 \(target.count) 步？") : Text("撤销 \(target.count) 步？"),
        primaryButton: .default(Text("确认")) {
          Task { await model.replayHistory(redo: target.redo, count: target.count, revision: target.revision) }
        }, secondaryButton: .cancel())
    }
  }
  @ViewBuilder private func entries(_ redo: Bool) -> some View {
    let labels = model.historyLabels(redo: redo)
    let revision = model.historyRevision
    if !labels.isEmpty {
      Section(LocalizedStringKey(redo ? "重做到此处" : "撤销到此处")) {
        ForEach(labels.indices, id: \.self) { i in
          Button { selection = Selection(redo: redo, count: i + 1, revision: revision) } label: {
            HStack { Text(labels[i]); Spacer(); Text("\(i + 1) 步").foregroundStyle(.secondary) }
          }
        }
      }
    }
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
            Image("Nav-BellOff").font(.system(size: 38)).foregroundStyle(.secondary)
            Text("暂无提醒记录").font(.headline)
            Text("已经送达、错过或稍后的提醒会显示在这里。")
              .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
          }.padding(28).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          List(model.reminderActivity) { item in
            Button { open(item) } label: {
              HStack(alignment: .top, spacing: 11) {
                Image(symbol(item.kind)).foregroundStyle(color(item.kind)).frame(width: 22)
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
                Image("Nav-RightOutlined").font(.caption).foregroundStyle(.tertiary)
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
    case "missed": return "Nav-OverdueIcon"
    case "snoozed": return "Nav-VersionHistoryIcon"
    default: return "Nav-reminders"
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
    let anchor = item.anchor == "at" ? "指定时间" : item.anchor == "start" ? "开始" : "截止"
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

private struct ReminderPreferences: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @AppStorage(LocalReminderPolicy.hideKey) private var hide = false
  @AppStorage(LocalReminderPolicy.groupKey) private var group = false
  @AppStorage(LocalReminderPolicy.quietKey) private var quiet = false
  @AppStorage(LocalReminderPolicy.startKey) private var start = 1320
  @AppStorage(LocalReminderPolicy.endKey) private var end = 480

  private func time(_ minutes: Binding<Int>) -> Binding<Date> {
    Binding(get: {
      let value = minutes.wrappedValue
      return Calendar.current.date(bySettingHour: value / 60, minute: value % 60, second: 0, of: Date()) ?? Date()
    }, set: { date in
      let calendar = Calendar.current
      minutes.wrappedValue = calendar.component(.hour, from: date) * 60 + calendar.component(.minute, from: date)
    })
  }

  var body: some View {
    Section {
      Toggle("隐藏通知中的任务标题", isOn: $hide)
      Toggle("同一时刻的提醒分组显示", isOn: $group)
      Toggle("勿扰时段", isOn: $quiet)
      if quiet {
        DatePicker("从", selection: time($start), displayedComponents: .hourAndMinute)
        DatePicker("至", selection: time($end), displayedComponents: .hourAndMinute)
        if start == end { Text("起止时间相同，勿扰时段不生效。").foregroundStyle(.secondary) }
      }
    } header: {
      Text("本机通知")
    } footer: {
      Text("勿扰期间的提醒延至结束时送达。通知分组由 iOS 控制，每条提醒仍可单独打开或稍后提醒。")
    }
    .onChange(of: [hide ? 1 : 0, group ? 1 : 0, quiet ? 1 : 0, start, end]) { _ in
      Task { await model.updatePendingNotificationPreferences() }
    }
  }
}

private struct CardDefaultsSettingsView: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var value: IOSCardDefaults
  @State private var saving = false
  @Environment(\.dismiss) private var dismiss
  let remindersOnly: Bool

  init(model: YishanKanbanWorkspaceModel, remindersOnly: Bool) {
    self.remindersOnly = remindersOnly
    self.model = model
    _value = State(initialValue: model.cardDefaults)
  }

  var body: some View {
    Form {
      if remindersOnly {
        Section("默认提醒") {
          defaultReminderPicker("默认开始提醒", $value.defaultStartReminderMinutes)
          defaultReminderPicker("默认截止提醒", $value.defaultDueReminderMinutes)
          Text("只在普通任务新增对应时间时添加，保留已有提醒。").font(.caption).foregroundStyle(.secondary)
        }
      } else {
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
      }
    }
    .disabled(saving)
    .navigationTitle(remindersOnly ? Text("默认提醒") : Text("卡片默认设置")).detailTitleStyle()
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button("保存") {
          saving = true
          Task {
            if await model.saveCardDefaults(value, remindersOnly: remindersOnly) { dismiss() }
            saving = false
          }
        }.disabled(saving)
      }
    }
  }

  private func defaultReminderPicker(_ title: String, _ selection: Binding<Int64>) -> some View {
    AppSelect(title, selection: selection,
      options: IOSCardDefaults.reminderChoices.map { minutes in
      (minutes, minutes < 0 ? "不提醒" : minutes == 0 ? "准时" : String(localized: "提前 \(minutes) 分钟"))
    })
  }

  private func timeBinding(_ keyPath: WritableKeyPath<IOSCardDefaults, String>) -> Binding<Date> {
    Binding(get: { Self.date(value[keyPath: keyPath]) }, set: { date in
      value[keyPath: keyPath] = Self.time(date)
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
    guard !value.isEmpty else { return model.visibleProjects }
    return model.visibleProjects.filter { $0.title.localizedCaseInsensitiveContains(value) }
  }

  private var recentProjects: [Project] {
    let ids = recentProjectValue.split(separator: ",").map(String.init)
    return ids.compactMap { id in model.visibleProjects.first(where: { $0.id == id }) }
  }

  var embedded = false
  @ViewBuilder var body: some View {
    if embedded { pickerContent } else { floatingPicker }
  }

  private var floatingPicker: some View {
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
          pickerContent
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

  private var pickerContent: some View {
    VStack(spacing: 0) {
      HStack {
        Text("切换项目").font(.headline)
        Spacer()
        Button { presented = false } label: {
          Image("Nav-Close").foregroundStyle(.secondary)
        }.buttonStyle(.plain)
      }
      .padding(.horizontal, 14).padding(.top, 13).padding(.bottom, 10)

      HStack(spacing: 8) {
        Image("Nav-SearchIcon").foregroundStyle(.secondary)
        TextField("搜索项目", text: $query).textInputAutocapitalization(.never)
        if !query.isEmpty {
          Button { query = "" } label: {
            Image("Nav-Close").foregroundStyle(.secondary)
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
        Label("添加项目", image: "Nav-PlusOutlined").frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 14).frame(height: 44)
      }
      .buttonStyle(.plain)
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
      AppMenuRow(title: project.title, dot: Color.yishankanban(hex: project.color),
        selected: project.id == model.selectedProjectId, literal: true)
      .padding(.horizontal, 8)
      .frame(minHeight: 42)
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
  @State private var showGroups = false
  @State private var groups: [KernelClient.NoteTaskGroup]?
  @State private var groupLoadFailed = false
  @State private var cards: [BoardCard] = []
  @State private var cursor: CardPageCursor?
  @State private var loading = true
  @State private var loadingMore = false
  @State private var dropTargeted = false

  @State private var choosingDestination = false
  @State private var savingColumn = false
  @State private var requestID = UUID()
  private var statuses: [String] { YishanKanbanWorkspaceModel.columnStatuses(kanban.filter) }
  private var filterID: String { statuses.joined(separator: ",") }

  private var taskSections: [NoteTaskSection<BoardCard>] {
    NoteTaskSection.ordered(cards, active: Set((groups ?? []).map(\.noteId)), identity: { $0.id },
      origin: { $0.sourceNoteMissing == true ? nil : $0.sourceNoteId })
  }

  private var columnHeader: some View {
    HStack(spacing: 9) {
      Circle().fill(Color.yishankanban(hex: kanban.color)).frame(width: 9, height: 9)
      Text(kanban.displayTitle).font(.headline).lineLimit(1)
      Spacer()
      Text("\(kanban.cardCount)").font(.caption).foregroundStyle(.secondary)
      Image(kanban.executionMode == "serial" ? "Nav-Serial" : "Nav-Parallel")
        .accessibilityLabel(kanban.executionMode == "serial" ? "顺序执行" : "并行执行")
      if model.columnMinutes(kanban) > 0 || !kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
        HStack(spacing: 2) {
          Image("Nav-globalFocus").resizable().scaledToFit().frame(width: 15, height: 15)
          Text(YishanKanbanWorkspaceModel.columnDuration(model.columnMinutes(kanban))).font(.caption.monospacedDigit())
        }.fixedSize().accessibilityElement(children: .ignore)
          .accessibilityLabel("累计推进 \(model.columnMinutes(kanban).formatted(.number.precision(.fractionLength(0...1)))) 分钟")
      }
      AppMenu {
        ForEach(YishanKanbanWorkspaceModel.columnOptions, id: \.0) { option in
          AppMultiSelect(title: option.1, selected: statuses.contains(option.0), glyph: taskMenuIcon(option.0)) {
            guard !savingColumn else { return }
            savingColumn = true
            Task {
              await model.toggleColumnStatus(option.0, in: kanban)
              savingColumn = false
            }
          }
        }
      } label: { Image("Nav-EyeIcon").frame(width: 36, height: 44) }
      .disabled(savingColumn)
      .accessibilityLabel("卡片状态")
      .accessibilityValue("已选 \(statuses.count) 项")
      .accessibilityIdentifier("kanban.statusFilter")
      AppMenu {
          AppMenuAction("笔记任务分组", glyph: "Nav-Branch") { groups = nil; groupLoadFailed = false; showGroups = true }
          AppMenuAction("批量添加卡片", glyph: "Nav-UnorderedListOutlined", action: batchAdd)
          if kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
            AppMenuAction("隐藏项目收件箱", glyph: "Nav-EyeIcon") {
              Task { _ = await model.saveProjectInboxVisibility(projectId: kanban.projectId, visible: false) }
            }
          } else {
            AppMenuAction(kanban.executionMode == "serial" ? "切换为并行执行" : "切换为顺序执行", glyph: kanban.executionMode == "serial" ? "Nav-Parallel" : "Nav-Serial") {
              savingColumn = true
              Task {
                await model.toggleColumnExecution(kanban)
                savingColumn = false
              }
            }.disabled(savingColumn)
            AppMenuAction("重命名看板", glyph: "Nav-FormOutlined", action: rename)
            AppMenuAction("移动到项目", glyph: "Nav-AssignIcon") { choosingDestination = true }.disabled(savingColumn)
            AppMenuAction("归档看板", glyph: "Nav-Archive", action: archive)
            AppMenuAction("删除看板", glyph: "Nav-Delete", role: .destructive, action: delete)
          }
      } label: { Image("Nav-MoreIcon").frame(width: 28, height: 28) }
    }.padding(.horizontal, 13).frame(height: 48)
      .modifier(WorkspaceDrag(payload: kanban.id.hasPrefix("__yishankanban_project_inbox__:")
        ? nil : model.dragScope + ":kanban:" + kanban.id))

  }

  var body: some View {
    VStack(spacing: 0) {
      columnHeader
      Divider()
      ScrollView {
        LazyVStack(spacing: 9) {
          if cards.isEmpty && !loading {
            Text("暂无卡片").font(.footnote).foregroundStyle(.secondary)
              .frame(maxWidth: .infinity).padding(.vertical, 28)
          }
          ForEach(taskSections) { section in
            if let source = section.note, let group = groups?.first(where: { $0.noteId == source }) {
              Button {
                Task {
                  let generation = model.workspaceCacheGeneration
                  if let note = await model.loadAuthoritativeCard(source), generation == model.workspaceCacheGeneration {
                    selectedCard = note
                  }
                }
              } label: {
                HStack {
                  Label(group.title, image: "Nav-FileTextOutlined").font(.headline).lineLimit(2)
                  Spacer()
                  Text("\(group.completedDescendantCount) / \(group.descendantCount)").font(.caption)
                }.padding(.horizontal, 8)
              }.buttonStyle(.borderless)
            }
            ForEach(section.items, id: \.id) { card in
              HierarchicalCardItem(model: model, card: card, depth: 0,
                selectedCard: $selectedCard, changed: { await reload() },
                siblings: cards, hasMore: cursor != nil, moved: { didMoveCard() }, columnStatuses: statuses)
                .padding(.leading, section.note == nil ? 0 : 12)
            }
          }
          if !loading, let cursor {
            ListContinuation(position: .init(cursor)) { await loadMore() }
          }
          Button(action: addCard) { Label("添加卡片", image: "Nav-PlusOutlined") }
            .buttonStyle(.borderless).padding(.vertical, 10)
        }
        .frame(maxWidth: .infinity)
        .padding(10)
      }
    }
    .preference(key: SwipePageReady.self, value: loading ? nil : kanban.id)
    .id(filterID)
    .frame(maxWidth: .infinity)
    .frame(maxHeight: .infinity, alignment: .top)
    .background(Color(uiColor: .systemGroupedBackground), in: RoundedRectangle(cornerRadius: 15))
    .overlay {
      RoundedRectangle(cornerRadius: 15)
        .stroke(dropTargeted ? Color.accentColor : Color.secondary.opacity(0.16),
          lineWidth: dropTargeted ? 2 : 1)
    }
    .sheet(isPresented: $choosingDestination) {
      NavigationStack {
        List {
          let destinations = model.visibleProjects.filter { $0.id != kanban.projectId }
          ForEach(destinations, id: \.id) { project in
            Button(project.title) {
              savingColumn = true
              Task {
                await model.moveColumn(kanban, to: project.id)
                savingColumn = false
                choosingDestination = false
              }
            }.disabled(savingColumn)
          }
          if model.canLoadMoreProjects {
            ProgressView().task {
              await model.loadMoreDestinations()
            }.id(model.projects.count)
          } else if destinations.isEmpty {
            Text("没有其他可选项目").foregroundStyle(.secondary)
          }
        }
        .navigationTitle("移动到项目")
        .toolbar { Button("取消") { choosingDestination = false } }
      }
    }
    .sheet(isPresented: $showGroups) {
      NavigationStack {
        List {
          if let groups {
            if groups.isEmpty { Text("暂无未完成的笔记任务") }
            ForEach(groups, id: \.noteId) { group in
              Button {
                Task {
                  guard let note = await model.loadAuthoritativeCard(group.noteId) else { return }
                  showGroups = false
                  selectedCard = note
                }
              } label: {
                VStack(alignment: .leading) {
                  Text(group.title)
                  Text("共 \(group.descendantCount) · 完成 \(group.completedDescendantCount) · 逾期 \(group.overdueDescendantCount)")
                    .font(.caption).foregroundStyle(.secondary)
                }
              }
            }
          } else if groupLoadFailed { Text("读取失败，请关闭后重试。") }
          else { ProgressView() }
        }
        .navigationTitle("笔记任务分组")
        .toolbar { Button("关闭") { showGroups = false } }
      }
    }
    .task(id: "\(kanban.id):\(refreshVersion):\(model.hierarchyVersion):\(model.columnRevision(kanban.id)):\(model.noteTaskGroupsVersion)") {
      let result = try? await model.noteTaskGroups(boardId: kanban.id)
      guard !Task.isCancelled else { return }
      groups = result
      groupLoadFailed = result == nil
    }
    .dropDestination(for: String.self, action: { cardIds, _ in
        let prefix = model.dragScope + ":"
        guard cardIds.count == 1, let raw = cardIds.first, raw.hasPrefix(prefix) else { return false }
        let payload = String(raw.dropFirst(prefix.count))
        Task {
          if payload.hasPrefix("kanban:") {
            if await model.moveKanban(String(payload.dropFirst(7)), before: kanban.id) { didMoveCard() }
          } else if payload.hasPrefix("card:") {
            if await model.moveCard(String(payload.dropFirst(5)), to: kanban.id) { didMoveCard() }
          }
        }
        return true
      }, isTargeted: { dropTargeted = $0 })
    .task(id: "\(kanban.id):\(filterID):\(refreshVersion):\(model.hierarchyVersion):\(model.columnRevision(kanban.id))") { await reload() }

  }

  @MainActor private func reload() async {
    let id = UUID()
    requestID = id
    loadingMore = false
    loading = true
    let page = await model.loadKanbanPage(kanban.id, statuses: statuses)
    guard requestID == id else { return }
    loading = false
    guard !Task.isCancelled, let page else { return }
    cards = page.cards
    cursor = page.nextCursor
  }

  @MainActor private func loadMore() async {
    guard !loading && !loadingMore, let cursor else { return }
    loadingMore = true
    let id = requestID
    defer { if id == requestID { loadingMore = false } }
    guard let page = await model.loadKanbanPage(kanban.id, cursor: cursor, statuses: statuses), id == requestID, !Task.isCancelled else { return }
    let known = Set(cards.map(\.id))
    cards.append(contentsOf: page.cards.filter { !known.contains($0.id) })
    self.cursor = page.nextCursor
  }
}

private struct WorkspaceDrag: ViewModifier {
  let payload: String?
  @ViewBuilder func body(content: Content) -> some View {
    if let payload { content.draggable(payload) } else { content }
  }
}

private struct InboxAssignment: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  var moving = false
  let moved: () async -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var project = ""
  @State private var boards: [KanbanShell] = []
  @State private var saving = false
  @State private var loading = true
  @State private var issue: String?
  private var system: Bool { card.boardId == "__yishankanban_inbox__" }
  private var projectId: String {
    system || moving ? project : String(card.boardId.dropFirst("__yishankanban_project_inbox__:".count))
  }

  var body: some View {
    NavigationStack {
      List {
        if moving && card.parentId != nil {
          Text("移动到其他看板后，这张卡片会成为根卡片。").font(.footnote).foregroundStyle(.secondary)
        }
        if system || moving {
          AppSelect("项目", selection: $project,
            options: [("", "请选择")] + model.visibleProjects.map { ($0.id, $0.title) }, dot: { id in model.visibleProjects.first { $0.id == id }.map { Color.yishankanban(hex: $0.color) } ?? .clear })
          if model.canLoadMoreProjects {
            Button("加载更多项目") { Task { try? await model.loadMoreProjects() } }
          }
        }
        if !projectId.isEmpty {
          Section("选择目标看板") {
            if loading { ProgressView() }
            else if boards.isEmpty && issue == nil { Text("该项目暂无可分配的看板。") }
            ForEach(boards, id: \.id) { board in
              Button(board.displayTitle) { assign(board) }
            }
          }
        }
        if let issue { Text(issue).foregroundStyle(.red) }
      }
      .disabled(saving)
      .navigationTitle(moving ? "移动到" : (system ? "分配项目" : "分配看板"))
      .onAppear {
        if moving && project.isEmpty { project = model.kanbans.first { $0.id == card.boardId }?.projectId ?? "" }
      }.detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
      }
      .task(id: projectId) {
        let id = projectId
        boards = []
        issue = nil
        loading = true
        guard !id.isEmpty else { return }
        do {
          let results = try await model.noteTaskBoards(id)
          guard !Task.isCancelled, id == projectId else { return }
          boards = results.filter { $0.id != card.boardId }
        } catch {
          guard !Task.isCancelled else { return }
          issue = "读取看板失败，请重新打开。"
        }
        loading = false
      }
    }.interactiveDismissDisabled(saving)
  }

  private func assign(_ board: KanbanShell) {
    guard !saving, board.projectId == projectId else { return }
    saving = true
    Task {
      defer { saving = false }
      guard await model.moveCard(card.id, to: board.id, sourceCard: card, assigningInbox: !moving) else {
        issue = moving ? "移动失败，请刷新后重试。" : "未能分配卡片，请刷新收件箱后重试。"
        return
      }
      dismiss()
      await moved()
    }
  }
}

#if YISHAN_PERF
@MainActor func hierarchyTimingView(_ model: YishanKanbanWorkspaceModel, parent: BoardCard, probe: StatusFrameProbe) -> some View {
  ScrollView {
    HierarchicalCardItem(model: model, card: parent, depth: 0, selectedCard: .constant(nil),
      changed: {}, siblings: [parent], hasMore: false, moved: {})
      .environment(\.childFrameProbe, probe)
  }
}

private struct ChildProbeKey: EnvironmentKey {
  static let defaultValue: StatusFrameProbe? = nil
}
private extension EnvironmentValues {
  var childFrameProbe: StatusFrameProbe? {
    get { self[ChildProbeKey.self] }
    set { self[ChildProbeKey.self] = newValue }
  }
}
#endif

private struct HierarchicalCardItem: View {
  #if YISHAN_PERF
  @Environment(\.childFrameProbe) private var childFrameProbe
  #endif
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let depth: Int
  @Binding var selectedCard: BoardCard?
  let changed: () async -> Void
  let siblings: [BoardCard]
  let hasMore: Bool
  let moved: () async -> Void
  var columnStatuses: [String]? = nil
  @State private var childFilter: [String]?
  private var childStatuses: [String] { childFilter ?? model.childStatuses(for: card) }
  @State private var assigning = false
  @State private var incomingId: String?
  @State private var targeted = false
  @State private var expanded = true
  @StateObject private var childPages = ChildCardPages()
  private var children: [BoardCard] { childPages.rows }
  @State private var childrenLoaded = false
  private var canAcceptChildren: Bool {
    card.cardType == .directory || card.isDirectory || card.cardType == .recurrenceRule
      || (card.cardType == .task && !card.repeatEnabled)
  }
  private var hasChildren: Bool { card.status != .done && ((card.directChildCount ?? 0) > 0 || !children.isEmpty) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 0) {
        Color.clear.frame(width: 14, height: 44)
          .contentShape(Rectangle())
          .modifier(WorkspaceDrag(payload: IOSCardActionPolicy.movable(card)
            ? model.dragScope + ":card:" + card.id : nil))
        YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
          Task {
            await model.toggleVisibleCard(card, statuses: columnStatuses)
            // Compact columns and the inbox already observe the committed revision.
            if columnStatuses == nil { await changed() }
          }
        }, changed: changed, hierarchyDepth: depth, showsChildDisclosure: hasChildren)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .modifier(CardManagementMenu(model: model, card: card,
          edit: { selectedCard = card }, changed: changed, childrenChanged: {
            expanded = true
            await loadChildrenIfNeeded(force: true)
          }, additional: { orderActions }))
      }
      .padding(.trailing, 12)
      .padding(.vertical, depth == 0 ? 7 : 4)
      #if YISHAN_PERF
      .background {
        if let childFrameProbe { StatusRowMarker(probe: childFrameProbe, card: card) }
      }
      #endif
      .contentShape(Rectangle())
      .sheet(isPresented: $assigning) {
        InboxAssignment(model: model, card: card, moved: moved)
      }
      .overlay {
        if targeted {
          RoundedRectangle(cornerRadius: 11).stroke(Color.accentColor, lineWidth: 2)
            .allowsHitTesting(false)
        }
      }
      .dropDestination(for: String.self, action: { values, _ in
        let prefix = model.dragScope + ":card:"
        guard values.count == 1, let raw = values.first, raw.hasPrefix(prefix) else { return false }
        let id = String(raw.dropFirst(prefix.count))
        guard !id.isEmpty, id != card.id else { return true }
        incomingId = id
        return true
      }, isTargeted: { targeted = $0 })
      .confirmationDialog("移动到“\(card.title)”附近", isPresented: Binding(
        get: { incomingId != nil }, set: { if !$0 { incomingId = nil } }
      ), titleVisibility: .visible, presenting: incomingId) { id in
        if !card.repeatInstance && card.generatedByRuleId == nil {
          if let before = insertion(false) {
            Button("移到上方") { move(id, parent: card.parentId, sort: before) }
          }
          if let after = insertion(true) {
            Button("移到下方") { move(id, parent: card.parentId, sort: after) }
          }
        }
        if IOSCardActionPolicy.movable(card) {
          Button("设为子卡片") { move(id, parent: card.id) }
        }
        Button("移到看板顶层") { move(id, parent: nil) }
        Button("取消", role: .cancel) {}
      }

      if hasChildren {
        disclosure
        if expanded {
          if !children.isEmpty || childPages.failed || childPages.hasMore {
            childrenContent
              .padding(.leading, depth < 2 ? 12 : 0)
          } else if childPages.loading {
            ProgressView().frame(maxWidth: .infinity, minHeight: 44)
          }
        }
      }
    }
    .background {
      if depth == 0 {
        RoundedRectangle(cornerRadius: 13, style: .continuous)
          .fill(Color(uiColor: .secondarySystemGroupedBackground))
          .overlay {
            if hasChildren {
              RoundedRectangle(cornerRadius: 13, style: .continuous).fill(Color.accentColor.opacity(0.065))
            }
          }
      }
    }
    .task(id: hasChildren ? "\(model.hierarchyVersion):\(model.columnRevision(card.boardId)):\(card.directChildCount ?? 0)" : nil) {
      childrenLoaded = false
      if expanded && hasChildren { await loadChildrenIfNeeded(force: true) }
      else { childPages.reset() }
    }
  }

  private var disclosure: some View {
    let total = card.directChildCount ?? Int64(children.count)
    let done = IOSCardActionPolicy.completedChildren(children, total: total)
    return Button {
      expanded.toggle()
      if expanded { Task { await loadChildrenIfNeeded() } }
    } label: {
      HStack(spacing: 8) {
        Image(expanded ? "Nav-DownOutlined" : "Nav-RightOutlined")
          .resizable().scaledToFit().frame(width: 12, height: 12).accessibilityHidden(true)
        Text("子卡片")
        if let done {
          Text(verbatim: "\(done) / \(total)").monospacedDigit()
        } else {
          Text(total.formatted()).monospacedDigit()
        }
        Rectangle().fill(Color(uiColor: .separator).opacity(0.55)).frame(height: 0.5)
      }
      .font(.caption).foregroundStyle(.secondary)
      .padding(.horizontal, 16).frame(minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityHint(expanded ? Text("收起子卡片") : Text("展开子卡片"))
  }

  private var childrenContent: some View {
    ChildCardWindow(rows: children) { child in
      HierarchicalCardItem(model: model, card: child, depth: depth + 1,
        selectedCard: $selectedCard, changed: {
          childrenLoaded = false
          await loadChildrenIfNeeded(force: true)
        }, siblings: children, hasMore: childPages.hasMore, moved: moved, columnStatuses: childStatuses)
    } footer: {
      ChildPageFooter(pages: childPages) {
        await childPages.load(model, parent: card.id, statuses: childStatuses)
      }
    }
  }

  private func insertion(_ after: Bool) -> Double? {
    IOSCardActionPolicy.insertionSort(around: card, siblings: siblings, after: after, hasMore: hasMore)
  }

  private func move(_ id: String, parent: String?, sort: Double? = nil) {
    Task {
      if await model.moveCard(id, to: card.boardId, parentId: parent, sort: sort) {
        if parent == card.id { expanded = true }
        await moved()
      }
    }
  }

  @ViewBuilder private var orderActions: some View {
    if hasChildren && canAcceptChildren {
      Menu("子卡片状态") {
        ForEach(YishanKanbanWorkspaceModel.columnOptions, id: \.0) { option in
          Toggle(isOn: Binding(get: { childStatuses.contains(option.0) }, set: { enabled in
            guard enabled != childStatuses.contains(option.0) else { return }
            var values = childStatuses
            if values.contains(option.0) { values.removeAll { $0 == option.0 } }
            else { values.append(option.0) }
            model.setChildStatuses(values, for: card)
            childFilter = values
            expanded = true
            Task { await loadChildrenIfNeeded(force: true) }
          })) { Label(LocalizedStringKey(option.1), image: taskMenuIcon(option.0) ?? "Nav-Empty") }
        }
      }
      ControlGroup {
        ForEach(["parallel", "serial"], id: \.self) { mode in
          Toggle(isOn: Binding(get: { mode == card.childMode }, set: { enabled in
            guard enabled, mode != card.childMode else { return }
            Task { await model.setChildExecution(card, mode: mode); await changed() }
          })) {
            Label(mode == "parallel" ? "并行" : "顺序", image: mode == "parallel" ? "Nav-Parallel" : "Nav-Serial")
          }
        }
      } label: { Text("子卡片执行方式") }

    }
    if depth == 0 && IOSCardActionPolicy.canAssign(card) {
      Button(card.boardId == "__yishankanban_inbox__" ? "分配项目" : "分配看板",
        glyph: "Nav-AssignIcon") { assigning = true }
    }
    if IOSCardActionPolicy.movable(card) {
      if card.parentId != nil {
        Button("移到看板顶层", glyph: "Nav-ArrowUpOutlined") { move(card.id, parent: nil) }
      }
      if let i = siblings.firstIndex(where: { $0.id == card.id }) {
        if i > 0, let sort = IOSCardActionPolicy.insertionSort(around: siblings[i - 1],
            siblings: siblings, after: false, hasMore: hasMore) {
          Button("上移", glyph: "Nav-ArrowUpOutlined") { move(card.id, parent: card.parentId, sort: sort) }
        }
        if i + 1 < siblings.count, let sort = IOSCardActionPolicy.insertionSort(around: siblings[i + 1],
            siblings: siblings, after: true, hasMore: hasMore) {
          Button("下移", glyph: "Nav-ArrowDownOutlined") { move(card.id, parent: card.parentId, sort: sort) }
        }
      }
    }
  }

  @MainActor private func loadChildrenIfNeeded(force: Bool = false) async {
    guard canAcceptChildren, force || (!childrenLoaded && !childPages.loading) else { return }
    childrenLoaded = true
    await childPages.load(model, parent: card.id, statuses: childStatuses, restart: true)
  }
}

private struct ChildCardWindow<Row: View, Footer: View>: View {
  let rows: [BoardCard]
  @ViewBuilder let row: (BoardCard) -> Row
  @ViewBuilder let footer: () -> Footer
  @State private var heights: [String: CGFloat] = [:]

  var body: some View {
    if rows.count > 5 || !heights.isEmpty {
      // Keep one lazy list, keyed by card even when an item crosses the fifth position.
      ScrollView {
        content
      }
      .frame(height: ChildWindowMetrics.height(rows, measured: heights))
      .onChange(of: rows.prefix(5).map(\.id)) { ids in
        heights = heights.filter { ids.contains($0.key) }
      }
    } else {
      content
    }
  }

  private var content: some View {
    LazyVStack(spacing: 0) {
      ForEach(rows, id: \.id) { child in
        row(child)
          .overlay(alignment: .top) {
            if child.id != rows.first?.id {
              Divider().padding(.leading, 60).padding(.trailing, 12).allowsHitTesting(false)
            }
          }
          .onGeometryChange(for: CGFloat.self) { proxy in
            rows.prefix(5).contains(where: { $0.id == child.id }) ? ceil(proxy.size.height) : 0
          } action: { height in
            if height > 0 && (rows.count > 5 || !heights.isEmpty) { heights[child.id] = height }
          }
      }
      footer()
    }
  }
}

private struct ChildPageFooter: View {
  @ObservedObject var pages: ChildCardPages
  let next: () async -> Void
  var body: some View {
    if pages.failed {
      Button("重新加载子卡片") { Task { await next() } }
    } else if let cursor = pages.cursor {
      ProgressView().frame(maxWidth: .infinity)
        .accessibilityLabel("加载更多子卡片")
        .task(id: cursor.id) { await next() }
    }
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
        .navigationTitle(target.navigationTitle).detailTitleStyle()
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

private struct WorkingHours: View {
  @Environment(\.dismiss) var dismiss
  @State var start: Int
  @State var end: Int
  @State var monday: Bool
  @State var weekdays: Bool
  @State var shade: Bool
  let apply: (Int, Int, Bool, Bool, Bool) -> Void
  private func time(_ minutes: Binding<Int>) -> Binding<Date> {
    let calendar = Calendar.current
    return Binding(get: {
      calendar.date(from: DateComponents(year: 2024, month: 1, day: 15,
        hour: minutes.wrappedValue / 60, minute: minutes.wrappedValue % 60)) ?? Date()
    }, set: {
      minutes.wrappedValue = calendar.component(.hour, from: $0) * 60 + calendar.component(.minute, from: $0)
    })
  }
  var body: some View {
    NavigationStack {
      Form {
        AppSelect("每周开始于", selection: $monday,
          options: [(false, "周日"), (true, "周一")])
        Toggle("仅显示工作日", isOn: $weekdays)
        Toggle("弱化非工作时段", isOn: $shade)
        if shade {
          DatePicker("开始", selection: time($start), displayedComponents: .hourAndMinute)
          DatePicker("结束", selection: time($end), displayedComponents: .hourAndMinute)
          if start >= end { Text("结束时间须晚于开始时间").foregroundStyle(.red) }
        }
      }.navigationTitle("日历显示设置")
        .toolbar {
          Button("确定") { apply(start, end, monday, weekdays, shade); dismiss() }
            .disabled(shade && start >= end)
        }
    }
  }
}

private struct QuickSchedule: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let saved: () -> Void
  @State var date: Date
  @State private var allDay = false
  @State private var saving = false
  @State private var failed = false

  var body: some View {
    NavigationStack {
      Form {
        Text(verbatim: card.title)
        Toggle("全天", isOn: $allDay)
        DatePicker("开始", selection: $date, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
        if !allDay { Text("默认安排 30 分钟").font(.caption).foregroundStyle(.secondary) }
        if failed { Text("排期失败，请刷新后重试。").foregroundStyle(.red) }
      }.navigationTitle("安排时间")
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
          ToolbarItem(placement: .confirmationAction) {
            Button("确定") {
              saving = true
              Task {
                let time = Calendar.current.dateInterval(of: .minute, for: date)?.start ?? date
                if await model.reschedule(card, to: allDay ? .allDay(time) : .time(time)) {
                  saved()
                  dismiss()
                } else { failed = true }
                saving = false
              }
            }.disabled(saving)
          }
        }
    }.interactiveDismissDisabled(saving)
  }
}

private struct UnscheduledList: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let projects, statuses: [String]
  let flagged: Bool
  let choose: (BoardCard) -> Void
  @Environment(\.dismiss) var dismiss
  @State private var cards: [BoardCard] = []
  @State private var cursor: GlobalCardPageCursor?
  @State private var loading = false
  @State private var failed = false
  @State private var search = ""
  @State private var request = UUID()
  @State private var scheduling: BoardCard?
  @State private var needsRefresh = false
  var body: some View {
    NavigationStack {
      List {
        ForEach(cards, id: \.id) { card in
          HStack {
            Button(card.title.isEmpty ? "未命名" : card.title) { choose(card) }
            Spacer()
            if CalendarMove.eligible(card) {
              Button("安排时间") { scheduling = card }.fixedSize()
            }
          }.buttonStyle(.borderless)
        }
        if loading { ProgressView() }
        else if failed || cursor != nil { Button(failed ? "重试" : "加载更多") { Task { await load() } } }
        else if cards.isEmpty { Text("没有符合筛选条件的待排期任务") }
      }.navigationTitle("待排期")
        .toolbar { Button("关闭") { dismiss() } }
        .searchable(text: $search, prompt: "搜索标题或内容")
        .task(id: search) {
          request = UUID()
          cards = []
          cursor = nil
          failed = false
          loading = true
          if !search.isEmpty { try? await Task.sleep(nanoseconds: 220_000_000) }
          guard !Task.isCancelled else { return }
          loading = false
          await load()
        }
        .sheet(isPresented: Binding(get: { scheduling != nil }, set: { if !$0 { scheduling = nil } }),
          onDismiss: {
            if needsRefresh {
              needsRefresh = false
              cards = []
              cursor = nil
              Task { await load() }
            }
          }) {
            if let scheduling {
              QuickSchedule(model: model, card: scheduling, saved: { needsRefresh = true }, date: Date())
            }
          }
    }
  }
  private func load() async {
    guard !loading else { return }
    let token = UUID()
    request = token
    let term = search
    loading = true
    defer { if token == request { loading = false } }
    let page = await model.loadCalendarPage(from: Date(), to: Date().addingTimeInterval(86400),
      unscheduled: true, backlogSearch: term, projectIds: projects, statuses: statuses, flaggedOnly: flagged, cursor: cursor)
    guard token == request, term == search, !Task.isCancelled else { return }
    guard let page else { failed = true; return }
    failed = false
    cards += page.cards
    cursor = page.nextCursor
  }
}

private struct OverdueDates: View {
  @Environment(\.dismiss) private var dismiss
  @State var start: Date
  @State var end: Date
  let apply: (Date?, Date?) -> Void
  var body: some View {
    NavigationStack {
      Form {
        DatePicker("从", selection: $start, displayedComponents: .date)
        DatePicker("至", selection: $end, displayedComponents: .date)
        if start > end { Text("结束日期不能早于开始日期").foregroundStyle(.red) }
        Button("全部日期") { apply(nil, nil); dismiss() }
      }.navigationTitle("截止日期范围")
        .toolbar { Button("确定") { apply(start, end); dismiss() }.disabled(start > end) }
    }
  }
}

private struct RepeatCaption: View {
  let unit: RepeatUnit
  let interval: Int
  var body: some View {
    switch unit {
    case .day where interval == 1: Text("每天")
    case .week where interval == 1: Text("每周")
    case .month where interval == 1: Text("每月")
    default:
      Text(Self.summary(unit, interval))
    }
  }
  private static func summary(_ component: RepeatUnit, _ n: Int) -> LocalizedStringKey {
    switch component {
    case .minute: return "每 \(n) 分钟"
    case .hour: return "每 \(n) 小时"
    case .day: return "每 \(n) 天"
    case .week: return "每 \(n) 周"
    default: return "每 \(n) 个月"
    }
  }
}

private struct RepeatEntry: View {
  let enabled: Bool
  let interval: Int
  let unit: RepeatUnit
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      HStack {
        Label("重复", image: "Nav-RecurrenceRuleIcon").foregroundStyle(.primary)
        Spacer()
        if enabled { RepeatCaption(unit: unit, interval: interval).foregroundStyle(.tint) }
        else { Text("不重复").foregroundStyle(.secondary) }
        Image("Nav-RightOutlined").foregroundStyle(.secondary)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain)
  }
}

private struct RepeatChoices: View {
  @Binding var enabled: Bool
  @Binding var unit: RepeatUnit
  @Binding var interval: Int
  @Binding var start: Date
  @Binding var weekdays: Set<Int64>
  @Binding var monthDays: Set<Int64>
  let existing: Bool
  @State private var custom = false
  var body: some View {
    Section {
      if !existing { choice("不重复", selected: !enabled) { enabled = false; custom = false } }
      choice("每天", selected: preset(.day)) { choose(.day) }
      choice("每周", selected: preset(.week)) { choose(.week) }
      choice("每月", selected: preset(.month)) { choose(.month) }
      choice("自定义", selected: enabled && isCustom) { enabled = true; custom = true }
    }
    if enabled && isCustom {
      Section {
        Stepper("每 \(interval) 个周期", value: $interval, in: 1...999)
        AppSelect("周期", selection: $unit,
          options: [(RepeatUnit.minute, "分钟"), (.hour, "小时"), (.day, "天"), (.week, "周"), (.month, "月")])
      }
    }
  }
  private var isCustom: Bool { custom || interval != 1 || unit == .minute || unit == .hour }
  private func preset(_ value: RepeatUnit) -> Bool { enabled && !isCustom && unit == value }
  private func choose(_ value: RepeatUnit) {
    enabled = true; unit = value; interval = 1; custom = false
    if value == .week && weekdays.isEmpty { weekdays = [Int64(Calendar.current.component(.weekday, from: start)-1)] }
    if value == .month && monthDays.isEmpty { monthDays = [Int64(Calendar.current.component(.day, from: start))] }
  }
  private func choice(_ title: LocalizedStringKey, selected: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack { Text(title).foregroundStyle(.primary); Spacer()
        if selected { Image("Nav-CheckOutlined").foregroundStyle(.tint) }
      }.contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
  }
}

private struct TaskTimeFields: View {
  @Binding var allDay: Bool
  @Binding var hasStart: Bool
  @Binding var start: Date
  @Binding var hasDue: Bool
  @Binding var due: Date
  let valid: Bool

  var body: some View {
    Section("时间") {
      Toggle("全天", isOn: Binding(get: { allDay }, set: { enabled in
        if enabled {
          if !hasStart && hasDue { start = due }
          hasStart = true
          hasDue = true
        } else if allDay {
          start = Calendar.current.startOfDay(for: start)
          due = Calendar.current.date(bySettingHour: 23, minute: 59, second: 0, of: start) ?? start
        }
        allDay = enabled
      }))
      if allDay {
        DatePicker("选择日期", selection: $start, displayedComponents: .date)
      } else {
        Toggle("开始时间", isOn: $hasStart)
        if hasStart { DatePicker("开始", selection: $start) }
        Toggle("截止时间", isOn: $hasDue)
        if hasDue { DatePicker("截止", selection: $due) }
        if !valid { Text("截止时间必须晚于开始时间。").font(.footnote).foregroundStyle(.red) }
      }
    }
  }
}

// Reuse the same validated date form from the list, long press and task panel.
// Dates stay private to this sheet until confirmation, including all-day edits.
private struct TaskScheduleEditor: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let committed: (BoardCard) async -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var allDay: Bool
  @State private var hasStart: Bool
  @State private var start: Date
  @State private var hasDue: Bool
  @State private var due: Date
  @State private var saving = false
  @State private var failed = false
  @State private var generation: UInt64

  init(model: YishanKanbanWorkspaceModel, card: BoardCard, committed: @escaping (BoardCard) async -> Void) {
    self.model = model
    self.card = card
    self.committed = committed
    let first = card.availableAt.flatMap { WorkspaceTime.parse($0) }
    let last = card.dueAt.flatMap { WorkspaceTime.parse($0) }
    let now = Date()
    _generation = State(initialValue: model.workspaceCacheGeneration)
    _allDay = State(initialValue: PlanningTimeRange.isAllDay(start: card.availableAt, end: card.dueAt))
    _hasStart = State(initialValue: first != nil)
    _hasDue = State(initialValue: last != nil)
    _start = State(initialValue: first ?? min(now, last?.addingTimeInterval(-3600) ?? now))
    _due = State(initialValue: last ?? max(now, first ?? now).addingTimeInterval(3600))
  }

  private var valid: Bool { allDay || !hasStart || !hasDue || due > start }

  var body: some View {
    NavigationStack {
      Form {
        TaskTimeFields(allDay: $allDay, hasStart: $hasStart, start: $start,
          hasDue: $hasDue, due: $due, valid: valid)
      }.disabled(saving)
      .navigationTitle("设置时间").detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
          Button("完成") { save() }.disabled(!valid || saving)
        }
      }
      .overlay(alignment: .bottom) {
        if failed {
          Text("时间未保存，请重新打开卡片后重试。").font(.callout).padding()
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14)).padding()
            .allowsHitTesting(false)
        }
      }
    }.interactiveDismissDisabled(saving || !valid)
      .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
  }

  private func save() {
    guard !saving, valid else { return }
    saving = true
    Task { @MainActor in
      defer { saving = false }
      var saved: BoardCard?
      guard model.workspaceCacheGeneration == generation,
        await model.updateCard(card.id, title: card.title, content: card.content,
          status: card.status, flagged: card.flagged,
          availableAt: allDay ? PlanningTimeRange.fullDay(start).start :
            (hasStart ? WorkspaceTime.encode(start, original: card.availableAt) : nil),
          dueAt: allDay ? PlanningTimeRange.fullDay(start).end :
            (hasDue ? WorkspaceTime.encode(due, original: card.dueAt) : nil),
          updateSchedule: true, sourceCard: card, panelCommit: { saved = $0 }),
        model.workspaceCacheGeneration == generation, let saved else { failed = true; return }
      dismiss()
      await committed(saved)
    }
  }
}

private struct AgendaEndpoints: View {
  let card: BoardCard
  let overdue: Bool
  @Environment(\.locale) private var locale
  var body: some View {
    let range = PlanningTimeRange(start: card.planningStart, end: card.dueAt)
    VStack(alignment: .trailing, spacing: 3) {
      if range.allDay { Text("全天") }
      else {
        endpoint(range.start, dated: range.crossDay)
        endpoint(range.end, dated: range.crossDay)
      }
    }.font(.caption2.monospacedDigit())
      .foregroundStyle(overdue ? Color.red : .secondary)
      .frame(width: 64, alignment: .trailing)
      .padding(.top, 3)
  }
  @ViewBuilder private func endpoint(_ date: Date?, dated: Bool) -> some View {
    if let date {
      if dated {
        Text(date.formatted(.dateTime.year(.twoDigits).month(.twoDigits).day(.twoDigits).locale(locale)))
          .lineLimit(1).minimumScaleFactor(0.7)
      }
      Text(date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).locale(locale)))
    } else { Text("未设置").foregroundStyle(.secondary) }
  }
}

private struct CalendarDragSource: ViewModifier {
  let scope: String
  let card: BoardCard
  @ViewBuilder func body(content: Content) -> some View {
    if CalendarMove.eligible(card), let version = card.recordVersion {
      content.draggable(scope + ":move:" + String(version) + ":" + card.id)
    } else { content }
  }
}

private struct PlanningCardList: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  private static let hourHeight = CalendarPlanning.hourHeight
  @Environment(\.timeZone) private var deviceZone
  private static let timeAxisWidth: CGFloat = 52
  private static let minimumDayWidth: CGFloat = 142
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var mode: PlanningListMode
  @Environment(\.locale) private var locale
  @AppStorage("ios.calendar.monday") private var monday = false
  @AppStorage("ios.calendar.weekdays") private var weekdays = false
  @AppStorage("ios.calendar.shade") private var shade = true
  @AppStorage("ios.calendar.start") private var workStart = 540
  @AppStorage("ios.calendar.end") private var workEnd = 1080
  @State private var backlog = false
  @State private var workHours = false
  @State private var pendingSchedule: BoardCard?
  @State private var planningRequest = UUID()
  @State private var pages = PlanningPages()
  @State private var displayedScope = ""
  private var cards: [BoardCard] { pages.cards }
  @State private var selectedCard: BoardCard?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var calendarDays: [Date: [BoardCard]] = [:]
  @State private var previewRules: [String: BoardCard] = [:]
  @State private var limitedForecast = false
  @State private var calendarDayCounts: [String: Int] = [:]
  @State private var expandedMonthDay: Date?
  @State private var pendingDayView: Date?
  @State private var quickAddStart: Date?
  @State private var quickAllDay = false
  @State private var choosingProjectFor: Date?
  @State private var pendingSlot = UUID()
  @State private var quickAddKanbanId = "__yishankanban_inbox__"
  @Binding private var anchorDate: Date
  @State private var pageBoards: [String: KanbanShell] = [:]
  @AppStorage private var regularProjectIdsValue: String
  @AppStorage private var focusedProjectIdsValue: String
  @AppStorage private var statusesValue: String
  @AppStorage private var flaggedOnly: Bool
  @AppStorage private var hideRepeats: Bool
  @AppStorage private var dueRangeEnabled: Bool
  @AppStorage private var dueFrom: String
  @AppStorage private var dueThrough: String

  init(model: YishanKanbanWorkspaceModel, mode: Binding<PlanningListMode>, anchorDate: Binding<Date>) {
    self.model = model
    _mode = mode
    _anchorDate = anchorDate
    let key = model.planningKey(mode.wrappedValue)
    _regularProjectIdsValue = AppStorage(wrappedValue: "", key + ".projects")
    _focusedProjectIdsValue = AppStorage(wrappedValue: "", key + ".focused")
    _statusesValue = AppStorage(wrappedValue: mode.wrappedValue.statusIDs.joined(separator: ","), key + ".statuses")
    _flaggedOnly = AppStorage(wrappedValue: false, key + ".important")
    _hideRepeats = AppStorage(wrappedValue: false, key + ".repeats")
    _dueRangeEnabled = AppStorage(wrappedValue: false, key + ".due.enabled")
    _dueFrom = AppStorage(wrappedValue: "", key + ".due.from")
    _dueThrough = AppStorage(wrappedValue: "", key + ".due.through")
  }

  private var projectIdsValue: String {
    get { model.projectFocusIds.isEmpty ? regularProjectIdsValue : focusedProjectIdsValue }
    nonmutating set {
      if model.projectFocusIds.isEmpty { regularProjectIdsValue = newValue } else { focusedProjectIdsValue = newValue }
    }
  }
  private var dueStart: Date {
    WorkspaceTime.parse(dueFrom + "T00:00") ?? Calendar.current.date(byAdding: .day, value: -7, to: Date()) ?? Date()
  }
  private var dueEnd: Date { WorkspaceTime.parse(dueThrough + "T00:00") ?? Date() }
  @State private var showDueRange = false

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
    .rootPage(model) {
      VStack(spacing: 0) {
        HStack(spacing: 4) {
          planningTabs
          if mode.filterPage != "calendar", let total = pages.total {
            Text(total, format: .number.notation(.compactName)).font(.caption.monospacedDigit())
              .lineLimit(1).fixedSize().foregroundStyle(.secondary)
          }
          planningFilter.accessibilityLabel("筛选")
        }
        if pages.failed && !loading && !loadingMore {
          Button("重试") {
            Task { if pages.cursor == nil { await reload() } else { await loadMore() } }
          }.frame(minHeight: 44)
        }
        if limitedForecast {
          Text(LocalizedStringKey(mode == .today ? "重复任务较多，仅预览部分时段" : "仅预览部分时段，点日期按日查看"))
            .font(.caption).foregroundStyle(.secondary)
        }
        if mode == .overdue && dueRangeEnabled {
          HStack {
            Button { showDueRange = true } label: { Text(dueFrom + " – " + dueThrough) }
            Spacer()
            Button("全部日期") { dueRangeEnabled = false }
          }.frame(minHeight: 44)
        }
        if mode != .overdue {
          HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 1) {
              DatePicker("选择日期", selection: $anchorDate, displayedComponents: .date)
                .labelsHidden().fixedSize()
              if mode == .week || mode == .month {
                let days = visibleDays.filter { mode == .week || Calendar.current.isDate($0, equalTo: anchorDate, toGranularity: .month) }
                let months = LunarLabel.months(days, locale: locale, zone: deviceZone)
                if !months.isEmpty { Text(months).font(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7) }
              }
            }
            Spacer()
            Button { moveAnchor(-1) } label: { Image("Nav-Left").frame(width: 44, height: 44) }
              .accessibilityLabel("上一段")
            Button("今天") {
              anchorDate = Date()
              if mode != .schedule && weekdays && [1, 7].contains(Calendar.current.component(.weekday, from: anchorDate)) { mode = .today }
            }.frame(minWidth: 44, minHeight: 44)
            Button { moveAnchor(1) } label: { Image("Nav-RightOutlined").frame(width: 44, height: 44) }
              .accessibilityLabel("下一段")
          }
        }
      }
    }
    .overlay { if loading && cards.isEmpty { ProgressView() } }
    .task(id: filterScopeKey) {
      if displayedScope != displayScopeKey {
        displayedScope = displayScopeKey
        pages = PlanningPages()
        scheduleGroups = []
        pageBoards = [:]
        calendarDayCounts = [:]
        calendarDays = [:]
        timelineLayout = [:]
        layoutScope = ""
        previewRules = [:]
        limitedForecast = false
      }
      await reload()
    }
    .refreshable { await refreshFromCloud(); await reload() }
    .cardPresentation(selectedCard, isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: { Task { await model.showDetailFeedback(); await reload() } }) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
    .sheet(isPresented: $showDueRange) {
      OverdueDates(start: dueStart, end: dueEnd) { start, end in
        dueFrom = start.map(Self.dayKey) ?? ""
        dueThrough = end.map(Self.dayKey) ?? ""
        dueRangeEnabled = start != nil && end != nil
      }
    }
    .sheet(isPresented: $backlog, onDismiss: {
      if let pendingSchedule { selectedCard = pendingSchedule } else { Task { await reload() } }
      pendingSchedule = nil
    }) {
      UnscheduledList(model: model, projects: selectedProjectIds, statuses: selectedStatuses, flagged: flaggedOnly) {
        pendingSchedule = $0
        backlog = false
      }
    }
    .sheet(isPresented: $workHours) {
      WorkingHours(start: workStart, end: workEnd, monday: monday, weekdays: weekdays, shade: shade) {
        if $0 < $1 { workStart = $0; workEnd = $1 }
        monday = $2
        weekdays = $3
        shade = $4
      }
    }
    .confirmationDialog("选择任务所属项目",
      isPresented: Binding(get: { choosingProjectFor != nil }, set: { if !$0 { choosingProjectFor = nil } }),
      titleVisibility: .visible, presenting: choosingProjectFor) { date in
        ForEach(model.visibleProjects.filter { selectedProjectIds.contains($0.id) }, id: \.id) { project in
          Button(project.title) { prepareQuickAdd(date, selected: project.id, allDay: quickAllDay) }
        }
        Button("取消", role: .cancel) {}
      }
    .sheet(isPresented: Binding(get: { quickAddStart != nil }, set: { if !$0 { quickAddStart = nil } }),
      onDismiss: { Task { await reload() } }) {
      if let start = quickAddStart {
        NewTaskSheet(model: model, destinationKanbanId: quickAddKanbanId, initialStart: start, initialAllDay: quickAllDay,
          presented: Binding(get: { quickAddStart != nil }, set: { if !$0 { quickAddStart = nil } }))
      }
    }
    .sheet(isPresented: Binding(get: { expandedMonthDay != nil }, set: { if !$0 { expandedMonthDay = nil } }),
      onDismiss: {
        if let day = pendingDayView { pendingDayView = nil; showDay(day) }
        else { Task { await reload() } }
      }) {
      if let day = expandedMonthDay {
        CalendarDayCardList(model: model, day: day,
          previews: (calendarDays[day] ?? []).filter { previewRules[$0.id] != nil }, rules: previewRules,
          detailDay: mode == .month ? Self.dayKey(day) : nil, excludeRepeats: hideRepeats, projectIds: selectedProjectIds,
          statuses: selectedStatuses, flaggedOnly: flaggedOnly,
          showDay: mode == .today ? nil : { pendingDayView = day; expandedMonthDay = nil })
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
              AgendaEndpoints(card: card, overdue: mode == .overdue)
              Rectangle()
                .fill(kanbanColor(card).opacity(0.75))
                .frame(width: 3, height: 36)
                .clipShape(Capsule())
              YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
                Task {
                  await model.toggleVisibleCard(card, statuses: selectedStatuses)
                }
              }, changed: { await reload() })
            }.contentShape(Rectangle())
              .cardManagementMenu(model: model, card: card, edit: { selectedCard = card }, changed: { await reload() })
          }
        } header: { Text(Self.dayHeader(group.day)) }
      }
      loadMoreIndicator
    }
  }

  private static let timelineHeader: CGFloat = 94
  @Namespace private var timelineSpace

  private struct TimelineKey: Equatable {
    let scope: String
    let revision: UUID
    let width: CGFloat
    let days: [Date]
  }
  @State private var timelineLayout: [Date: [CalendarTimelineEvent]] = [:]
  @State private var layoutScope = ""

  private var timelineView: some View {
    GeometryReader { proxy in
      let days = visibleDays
      let available = max(Self.minimumDayWidth, proxy.size.width - Self.timeAxisWidth - 1)
      let dayWidth = mode == .today ? available
        : max(Self.minimumDayWidth, available / CGFloat(max(1, days.count)))
      ScrollViewReader { reader in
        ScrollView([.horizontal, .vertical]) {
          VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 0) {
              GeometryReader { axis in
                timelineTimeAxis(days: days)
                  .background(.background)
                  .offset(x: max(0, -axis.frame(in: .named(timelineSpace)).minX))
              }
              .frame(width: Self.timeAxisWidth, height: Self.timelineHeader + Self.hourHeight * 24)
              .zIndex(2)
              ForEach(days, id: \.self) { day in timelineDay(day, width: dayWidth) }
            }
            loadMoreIndicator
          }
        }
        .coordinateSpace(name: timelineSpace)
        .task(id: TimelineKey(scope: displayScopeKey, revision: pages.revision, width: dayWidth, days: days)) {
          await prepareTimeline(days, width: dayWidth)
        }
        .task(id: days + [anchorDate]) {
          guard let target = CalendarTimelinePosition.initial(days: days, now: Date()) else { return }
          await Task.yield()
          if !Task.isCancelled { reader.scrollTo(target, anchor: .top) }
        }
      }
    }
  }

  // Keep the date and all-day controls reachable while the same scroll view handles both axes.
  private func pinnedHeader<Content: View>(width: CGFloat, @ViewBuilder content: @escaping () -> Content) -> some View {
    GeometryReader { header in
      VStack(spacing: 0) { content() }
        .frame(width: width, height: Self.timelineHeader)
        .background(.background)
        .offset(y: max(0, -header.frame(in: .named(timelineSpace)).minY))
    }
    .frame(width: width, height: Self.timelineHeader)
    .zIndex(1)
  }

  private func timelineTimeAxis(days: [Date]) -> some View {
    VStack(spacing: 0) {
      pinnedHeader(width: Self.timeAxisWidth) {
        Color.clear.frame(width: Self.timeAxisWidth, height: 42)
        Text("全天").font(.caption).foregroundStyle(.secondary)
          .frame(width: Self.timeAxisWidth, height: 52)
      }
      VStack(spacing: 0) {
        ForEach(0..<48, id: \.self) { halfHour in
          let hour = halfHour / 2
          let minute = halfHour.isMultiple(of: 2) ? 0 : 30
          Group {
            if mode == .today, let day = days.first {
              Button {
                if let date = CalendarPlanning.slot(day: day, index: halfHour) { prepareQuickAdd(date) }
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
      .overlay(alignment: .top) {
        TimelineView(.periodic(from: Calendar.current.dateInterval(of: .minute, for: Date())?.start ?? Date(), by: 60)) { clock in
          if days.contains(where: { Calendar.current.isDate($0, inSameDayAs: clock.date) }) {
            let marker = CalendarTimelinePosition.marker(clock.date)
            Text(verbatim: marker.label).font(.caption2.monospacedDigit().bold())
              .foregroundStyle(.red).padding(.horizontal, 3).background(.background)
              .offset(y: max(0, marker.y - 7))
          }
        }.allowsHitTesting(false)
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

  @State private var movingEvent = false
  private func receive(_ tokens: [String], day: Date, y: CGFloat? = nil, allDay: Bool = false) -> Bool {
    guard !movingEvent, tokens.count == 1, let token = tokens.first else { return false }
    let fields = token.split(separator: ":", maxSplits: 3).map(String.init)
    guard fields.count == 4, fields[0] == model.dragScope,
          let card = cards.first(where: { $0.id == fields[3] }), let version = card.recordVersion,
          fields[2] == String(version), CalendarMove.eligible(card) else { return false }
    let resize = fields[1] == "resize"
    guard resize || fields[1] == "move" else { return false }
    let destination: CalendarMove.Destination
    if let y {
      guard let date = CalendarMove.target(day: day, y: y, resize: resize) else { return false }
      destination = resize ? .deadline(date) : .time(date)
    } else {
      guard !resize else { return false }
      destination = allDay ? .allDay(day) : .day(day)
    }
    movingEvent = true
    Task { @MainActor in
      defer { movingEvent = false }
      _ = await model.reschedule(card, to: destination)
      await reload()
    }
    return true
  }

  @ViewBuilder private func resizeHandle(_ event: CalendarTimelineEvent) -> some View {
    let card = event.card
    if CalendarMove.eligible(card), let version = card.recordVersion,
       let start = card.availableAt.flatMap(Self.parseDate), let end = card.dueAt.flatMap(Self.parseDate),
       Calendar.current.isDate(start, inSameDayAs: end), event.height >= 54 {
      Capsule().fill(Color.accentColor).frame(width: 26, height: 4)
        .frame(width: 44, height: 22).contentShape(Rectangle())
        .draggable(model.dragScope + ":resize:" + String(version) + ":" + card.id)
        .accessibilityLabel("调整截止时间")
    }
  }

  private func allDayRow(_ day: Date, width: CGFloat, cards: [BoardCard]) -> some View {
    let tasks = cards.filter { PlanningTimeRange.isAllDay(start: $0.planningStart, end: $0.dueAt) }
    return HStack(spacing: 2) {
      if let task = tasks.first {
        Button { selectedCard = task } label: {
          Text(verbatim: task.title).lineLimit(2).font(.caption)
            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
            .padding(.horizontal, 4).background(kanbanColor(task).opacity(0.14), in: RoundedRectangle(cornerRadius: 5))
        }
        .modifier(CalendarDragSource(scope: model.dragScope, card: task))
        if tasks.count > 1 {
          Button("+" + String(tasks.count - 1)) { expandedMonthDay = day }.font(.caption.bold())
            .accessibilityLabel("查看当天全部任务")
        }
      } else { Spacer(minLength: 0) }
      Button { prepareQuickAdd(day, allDay: true) } label: {
        Image("Nav-PlusOutlined").frame(width: 34, height: 44)
      }.accessibilityLabel("添加全天任务")
    }.buttonStyle(.plain).frame(width: width, height: 52).border(Color.secondary.opacity(0.12), width: 0.5)
    .dropDestination(for: String.self) { tokens, _ in receive(tokens, day: day, allDay: true) }
  }

  @MainActor private func prepareTimeline(_ days: [Date], width: CGFloat) async {
    let scope = displayScopeKey
    let revision = pages.revision
    let snapshot = calendarDays
    let job = Task.detached(priority: .userInitiated) {
      var result: [Date: [CalendarTimelineEvent]] = [:]
      for day in days {
        if Task.isCancelled { break }
        result[day] = CalendarPlanning.events(snapshot[day] ?? [], width: width)
      }
      return result
    }
    let result = await withTaskCancellationHandler { await job.value } onCancel: { job.cancel() }
    guard !Task.isCancelled, revision == pages.revision, scope == displayScopeKey else { return }
    timelineLayout = result
    layoutScope = scope
  }

  private func timelineDay(_ day: Date, width: CGFloat) -> some View {
    let dayCards = calendarDays[day] ?? []
    return VStack(spacing: 0) {
      pinnedHeader(width: width) {
        let lunar = mode == .today ? LunarLabel.accessible(day, locale: locale, zone: deviceZone)
          : LunarLabel.text(day, full: false, locale: locale, zone: deviceZone)
        let header = VStack(spacing: 1) {
          Text(Self.compactDayHeader(day)).font(.caption.weight(.semibold))
          if !lunar.isEmpty {
            Text(lunar).font(.caption2).foregroundStyle(.secondary)
              .accessibilityLabel(LunarLabel.accessible(day, locale: locale, zone: deviceZone))
          }
        }
          .foregroundStyle(Calendar.current.isDateInToday(day) ? Color.accentColor : Color.primary)
          .frame(width: width, height: 42)
        if mode == .week {
          Button { showDay(day) } label: { header.contentShape(Rectangle()) }
            .buttonStyle(.plain).accessibilityHint("按日查看")
        } else { header }
        allDayRow(day, width: width, cards: dayCards)
      }
      ZStack(alignment: .topLeading) {
        if shade {
          Color.secondary.opacity(0.09).frame(height: CGFloat(workStart) * Self.hourHeight / 60)
            .allowsHitTesting(false)
          Color.secondary.opacity(0.09).frame(height: CGFloat(1440 - workEnd) * Self.hourHeight / 60)
            .offset(y: CGFloat(workEnd) * Self.hourHeight / 60).allowsHitTesting(false)
        }
        VStack(spacing: 0) {
          ForEach(0..<24, id: \.self) { _ in
            Rectangle().fill(Color.secondary.opacity(0.14)).frame(height: 0.5)
            Color.clear.frame(height: Self.hourHeight - 0.5)
          }
        }
        ForEach(layoutScope == displayScopeKey ? (timelineLayout[day] ?? []) : [], id: \.card.id) { event in
          let laneWidth = (width - 8 - event.reservedWidth) / CGFloat(event.laneCount)
          Button { selectedCard = previewRules[event.card.id] ?? event.card } label: {
            CalendarEventSummary(card: event.card, preview: previewRules[event.card.id] != nil)
          }
          .buttonStyle(.plain)
          .frame(width: laneWidth - 2, height: event.height, alignment: .topLeading)
          .clipped()
          .modifier(CalendarDragSource(scope: model.dragScope, card: event.card))
          .overlay(alignment: .bottom) { resizeHandle(event) }
          .offset(x: CGFloat(event.lane) * laneWidth + 4, y: event.y)
          if event.overflow > 0 {
            Button { expandedMonthDay = day } label: {
              Text("+\(event.overflow)").font(.caption.bold()).minimumScaleFactor(0.65)
                .frame(width: 38, height: 40)
                .background(Color.accentColor.opacity(0.14), in: RoundedRectangle(cornerRadius: 7))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("查看当天全部任务")
            .offset(x: width - 42, y: event.y)
          }
        }
      }
      .frame(width: width, height: Self.hourHeight * 24)
      .overlay(alignment: .topLeading) {
        TimelineView(.periodic(from: Calendar.current.dateInterval(of: .minute, for: Date())?.start ?? Date(), by: 60)) { clock in
          if Calendar.current.isDate(day, inSameDayAs: clock.date) {
            Rectangle().fill(Color.red).frame(height: 1)
              .overlay(alignment: .leading) { Circle().fill(Color.red).frame(width: 6, height: 6) }
              .offset(y: CalendarTimelinePosition.marker(clock.date).y)
          }
        }.allowsHitTesting(false)
      }
      .contentShape(Rectangle())
      .dropDestination(for: String.self) { tokens, point in receive(tokens, day: day, y: point.y) }
      .border(Color.secondary.opacity(0.12), width: 0.5)
    }
    .background(alignment: .top) {
      VStack(spacing: 0) {
        ForEach(0..<24, id: \.self) { hour in
          Color.clear.frame(width: width, height: Self.hourHeight)
            .id(CalendarTimelinePosition(day: day, hour: hour))
        }
      }.allowsHitTesting(false)
    }
  }

  private var monthView: some View {
    ScrollView {
      VStack(spacing: 0) {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: weekdays ? 5 : 7), spacing: 0) {
          ForEach(visibleDays.prefix(weekdays ? 5 : 7), id: \.self) { day in
            Text(day.formatted(.dateTime.weekday(.abbreviated).locale(locale))).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
              .frame(maxWidth: .infinity, minHeight: 30)
          }
          ForEach(visibleDays, id: \.self) { day in
            VStack(alignment: .leading, spacing: 3) {
              Button { showDay(day) } label: {
                VStack(alignment: .leading, spacing: 0) {
                  Text("\(Calendar.current.component(.day, from: day))")
                    .font(.caption.weight(Calendar.current.isDateInToday(day) ? .bold : .regular))
                  let lunar = LunarLabel.text(day, full: false, locale: locale, zone: deviceZone)
                  if !lunar.isEmpty { Text(lunar).font(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7) }
                }
                  .foregroundStyle(Calendar.current.isDateInToday(day) ? Color.accentColor : .primary)
                  .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading).contentShape(Rectangle())
              }
              .buttonStyle(.plain).accessibilityLabel(Text(day, style: .date)).accessibilityValue(LunarLabel.accessible(day, locale: locale, zone: deviceZone)).accessibilityHint("按日查看")
              let previews = cardsForMonthDay(day).prefix(2)
              ForEach(previews, id: \.id) { card in
                Button { selectedCard = previewRules[card.id] ?? card } label: {
                  CalendarEventSummary(card: card, preview: previewRules[card.id] != nil)
                }.buttonStyle(.plain)
                  .modifier(CalendarDragSource(scope: model.dragScope, card: card))
              }
              let hiddenCount = max(0, calendarDayCount(day) - previews.count)
              if hiddenCount > 0 {
                Button("还有 \(hiddenCount) 张") { expandedMonthDay = day }
                  .font(.caption2.weight(.medium)).buttonStyle(.plain).foregroundStyle(.tint)
              }
              Spacer(minLength: 0)
            }
            .padding(5).frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
            .background {
              Button { addOnDay(day) } label: { Color.clear.contentShape(Rectangle()) }
                .buttonStyle(.plain).accessibilityLabel("添加卡片").accessibilityValue(Text(day, style: .date))
            }
            .background(Calendar.current.isDateInToday(day) ? Color.accentColor.opacity(0.06) : .clear)
            .border(Color.secondary.opacity(0.13), width: 0.5)
            .contentShape(Rectangle())
            .dropDestination(for: String.self) { tokens, _ in receive(tokens, day: day) }
          }
        }
        loadMoreIndicator
      }
    }
  }

  @ViewBuilder private var emptyState: some View {
    if cards.isEmpty && !loading && !pages.failed && pages.cursor == nil {
      Text(LocalizedStringKey(mode == .overdue ? "暂无过期卡片" : "暂无日程"))
        .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
    }
  }

  @ViewBuilder private var loadMoreIndicator: some View {
    if pages.cursor != nil && !loading && !pages.failed {
      ProgressView().frame(maxWidth: .infinity).padding(8)
        .task(id: pages.revision) { await loadMore() }
    }
  }

  private var visibleDays: [Date] {
    mode.displayDays(anchor: anchorDate, monday: monday, weekdays: weekdays)
  }

  private func cardsForMonthDay(_ day: Date) -> [BoardCard] {
    calendarDays[day] ?? []
  }

  private func calendarDayCount(_ day: Date) -> Int {
    let entries = calendarDays[day] ?? []
    let planned = entries.filter { previewRules[$0.id] != nil }.count
    return max(entries.count, (calendarDayCounts[Self.dayKey(day)] ?? 0) + planned)
  }

  private func loadForecast(_ page: GlobalCardPage?) async -> KernelClient.CalendarForecast? {
    guard let interval = mode.range(anchor: anchorDate, monday: monday), let page, !hideRepeats else { return nil }
    return await model.forecast(page.cards, interval: interval, mode: mode)
  }

  private func indexCalendarPage(_ page: GlobalCardPage?, forecast: KernelClient.CalendarForecast?, reset: Bool) {
    if reset { calendarDays = [:]; previewRules = [:]; limitedForecast = false }
    guard mode.filterPage == "calendar", let page else { return }
    let owners = Dictionary(page.cards.filter { $0.repeatEnabled }.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var days = calendarDays
    var rules = previewRules
    var known = Set(days.values.flatMap { $0.map(\.id) })
    var touched = Set<Date>()
    func append(_ card: BoardCard) {
      guard known.insert(card.id).inserted else { return }
      let day = Self.displayDay(card)
      days[day, default: []].append(card)
      touched.insert(day)
    }
    for card in page.cards where !card.repeatEnabled { append(card) }
    for event in forecast?.items ?? [] {
      guard let owner = event.generatedByRuleId, let rule = owners[owner] else { continue }
      rules[event.id] = rule
      append(event)
    }
    for day in touched {
      days[day]?.sort {
        if $0.flagged != $1.flagged { return $0.flagged }
        return ($0.planningStart ?? $0.dueAt ?? "") < ($1.planningStart ?? $1.dueAt ?? "")
      }
    }
    previewRules = rules
    calendarDays = days
    limitedForecast = limitedForecast || forecast?.limited == true
  }

  @State private var scheduleGroups: [PlanningDayGroup] = []

  // Compute once per accepted page, never during unrelated SwiftUI redraws.
  private func prepareGroups(_ rows: [BoardCard]) async -> [PlanningDayGroup] {
    guard mode.filterPage != "calendar" else { return [] }
    return await Task.detached(priority: .userInitiated) { [mode] in
      mode.orderedGroups(rows).map { PlanningDayGroup(day: $0.day, cards: $0.cards) }
    }.value
  }

  private func fetchPage(cursor: GlobalCardPageCursor?) async -> GlobalCardPage? {
    if let interval = mode.range(anchor: anchorDate, monday: monday) {
      return await model.loadCalendarPage(from: interval.start, to: interval.end, excludeRepeats: hideRepeats,
        monthPreview: mode == .month, projectIds: selectedProjectIds, statuses: selectedStatuses,
        flaggedOnly: flaggedOnly, cursor: cursor, limit: cursor != nil ? 240 : (mode == .month ? 120 : 60))
    }
    if mode == .schedule {
      return await model.loadSchedulePage(anchor: anchorDate, projectIds: selectedProjectIds, statuses: selectedStatuses,
        flaggedOnly: flaggedOnly, mergeRepeats: hideRepeats, cursor: cursor)
    }
    return await model.loadOverduePage(dueFrom: dueRangeEnabled ? dueStart : nil,
      dueThrough: dueRangeEnabled ? dueEnd : nil, projectIds: selectedProjectIds,
      statuses: selectedStatuses, flaggedOnly: flaggedOnly, mergeRepeats: hideRepeats, cursor: cursor)
  }

  @MainActor private func reload() async {
    let request = UUID()
    planningRequest = request
    let generation = model.workspaceCacheGeneration
    let key = filterScopeKey
    loading = true
    loadingMore = false
    defer { if planningRequest == request { loading = false } }
    let page = await fetchPage(cursor: nil)
    guard !Task.isCancelled, request == planningRequest, key == filterScopeKey, generation == model.workspaceCacheGeneration else { return }
    let forecast = await loadForecast(page)
    guard !Task.isCancelled, request == planningRequest, key == filterScopeKey,
          generation == model.workspaceCacheGeneration else { return }
    guard let page else { pages.fail(refresh: true); return }
    var pages = self.pages
    pages.receive(page.cards, total: page.total, next: page.nextCursor, refresh: true)
    let groups = await prepareGroups(pages.cards)
    guard !Task.isCancelled, request == planningRequest, key == filterScopeKey,
          generation == model.workspaceCacheGeneration else { return }
    scheduleGroups = groups
    self.pages = pages
    pageBoards = Dictionary(page.boards.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    calendarDayCounts = Self.decodeDayCounts(page.calendarSlotCounts ?? page.calendarDayCounts)
    indexCalendarPage(page, forecast: forecast, reset: true)
  }

  @MainActor private func loadMore() async {
    guard !loading && !loadingMore, let cursor = pages.cursor else { return }
    let request = planningRequest
    let generation = model.workspaceCacheGeneration
    let key = filterScopeKey
    loadingMore = true
    defer { if request == planningRequest { loadingMore = false } }
    let page = await fetchPage(cursor: cursor)
    guard !Task.isCancelled, request == planningRequest, key == filterScopeKey, generation == model.workspaceCacheGeneration else { return }
    let forecast = await loadForecast(page)
    guard !Task.isCancelled, request == planningRequest, key == filterScopeKey,
          generation == model.workspaceCacheGeneration else { return }
    guard let page else { pages.fail(refresh: false); return }
    var pages = self.pages
    pages.receive(page.cards, total: page.total, next: page.nextCursor, refresh: false)
    let groups = await prepareGroups(pages.cards)
    guard !Task.isCancelled, request == planningRequest, key == filterScopeKey,
          generation == model.workspaceCacheGeneration else { return }
    scheduleGroups = groups
    self.pages = pages
    for board in page.boards { pageBoards[board.id] = board }
    calendarDayCounts.merge(Self.decodeDayCounts(page.calendarSlotCounts ?? page.calendarDayCounts)) { _, latest in latest }
    indexCalendarPage(page, forecast: forecast, reset: false)
  }

  private static func dayKey(_ date: Date) -> String {
    WorkspaceTime.dayKey(date)
  }

  private static func decodeDayCounts(_ values: [String: JSONValue]?) -> [String: Int] {
    guard let values else { return [:] }
    return values.reduce(into: [:]) { result, entry in
      if case .number(let count) = entry.value { result[entry.key] = Int(count) }
    }
  }

  @ViewBuilder private var planningTabs: some View {
    if locale.language.languageCode?.identifier == "en" {
      // UISegmentedControl truncates Schedule and Overdue even on a 375pt iPhone.
      HStack(spacing: 0) {
        ForEach(PlanningListMode.allCases, id: \.self) { item in
          Button { mode = item } label: {
            Text(LocalizedStringKey(item.title)).font(.footnote.weight(item == mode ? .semibold : .regular))
              .lineLimit(1).minimumScaleFactor(0.75).allowsTightening(true)
              .frame(maxWidth: .infinity, minHeight: 30)
              .background(item == mode ? Color(uiColor: .systemBackground) : .clear,
                in: RoundedRectangle(cornerRadius: 7))
              .frame(minHeight: 44).contentShape(Rectangle())
          }
          .buttonStyle(.plain).accessibilityAddTraits(item == mode ? .isSelected : [])
        }
      }
      .padding(.horizontal, 2)
      .background { RoundedRectangle(cornerRadius: 9).fill(Color.secondary.opacity(0.12)).frame(height: 34) }
      .accessibilityElement(children: .contain).accessibilityLabel("日历")
    } else {
      Picker("日历", selection: $mode) {
        ForEach(PlanningListMode.allCases, id: \.self) { item in Text(LocalizedStringKey(item.title)).tag(item) }
      }.pickerStyle(.segmented)
    }
  }

  private var planningFilter: some View {
    AppMenu {
      if mode.filterPage == "calendar" {
        AppMenuAction("待排期") { backlog = true }
        AppMenuAction("日历显示设置") { workHours = true }
      }
      if mode == .overdue { AppMenuAction("截止日期范围") { showDueRange = true } }
      AppMenuGroup("项目") {
        AppMultiSelect(title: "全部项目", selected: selectedProjectIds.isEmpty, dot: .clear) { projectIdsValue = "" }
        ForEach(model.visibleProjects, id: \.id) { project in
          AppMultiSelect(title: project.title, selected: selectedProjectIds.contains(project.id), dot: Color.yishankanban(hex: project.color)) {
            toggleProject(project.id)
          }
        }
      }
      if model.canLoadMoreProjects {
        AppMenuAction("更多项目") { Task { try? await model.loadMoreProjects() } }
      }
      if mode != .overdue {
        AppMenuGroup("状态") {
          ForEach(Self.filterStatuses, id: \.id) { option in
            AppMultiSelect(title: option.title, selected: selectedStatuses.contains(option.id), glyph: taskMenuIcon(option.id)) {
              toggleStatus(option.id)
            }
          }
        }
      }
      Group {
        Toggle("仅重要", isOn: $flaggedOnly)
        if mode.filterPage == "calendar" { Toggle("隐藏重复", isOn: $hideRepeats) }
        else { Toggle("合并重复", isOn: $hideRepeats) }
      }
      if filtersActive {
        AppMenuAction("重置筛选") {
          projectIdsValue = ""
          statusesValue = mode.statusIDs.joined(separator: ",")
          flaggedOnly = false
          hideRepeats = false
          dueRangeEnabled = false
        }
      }
    } label: {
      Image(filtersActive ? "Nav-FilterActive"
        : "Nav-projectFocus").frame(width: 44, height: 44)
    }
  }

  private static let filterStatuses = [
    (id: "waiting", title: "等待中"), (id: "staged", title: "将来某时"),
    (id: "in_progress", title: "进行中"), (id: "done", title: "已完成"),
    (id: "abandoned", title: "已暂停")
  ]
  private var selectedProjectIds: [String] {
    let valid = Set(model.visibleProjects.map(\.id))
    return projectIdsValue.split(separator: ",").map(String.init).filter { valid.contains($0) }
  }
  private var selectedStatuses: [String] {
    mode.selectedStatusIDs(statusesValue)
  }
  private var filtersActive: Bool {
    !selectedProjectIds.isEmpty || flaggedOnly || hideRepeats || selectedStatuses != mode.statusIDs || (mode == .overdue && dueRangeEnabled)
  }
  private var filterScopeKey: String { "\(displayScopeKey)|\(model.cardListRevision)" }
  private var displayScopeKey: String {
    "\(deviceZone.identifier)|\(model.workspaceCacheGeneration)|\(dueRangeEnabled)|\(dueFrom)|\(dueThrough)|\(model.projectFocusIds.sorted())|\(selectedProjectIds)|\(monday)|\(mode.title)|\(anchorDate.timeIntervalSince1970)|\(projectIdsValue)|\(statusesValue)|\(flaggedOnly)|\(hideRepeats)"
  }
  private func toggleProject(_ id: String) {
    var values = Set(projectIdsValue.split(separator: ",").map(String.init))
    if values.contains(id) { values.remove(id) } else { values.insert(id) }
    projectIdsValue = values.sorted().joined(separator: ",")
  }
  private func toggleStatus(_ id: String) {
    var values = Set(statusesValue.split(separator: ",").map(String.init))
    if values.contains(id) {
      values.remove(id)
    } else { values.insert(id) }
    statusesValue = Self.filterStatuses.map { $0.id }.filter { values.contains($0) }.joined(separator: ",")
  }
  private func showDay(_ day: Date) {
    anchorDate = day
    mode = .today
  }

  private func moveAnchor(_ direction: Int) {
    let component: Calendar.Component = mode == .month ? .month : mode == .week ? .weekOfYear : .day
    anchorDate = Calendar.current.date(byAdding: component, value: direction, to: anchorDate) ?? anchorDate
  }
  private func addOnDay(_ day: Date) {
    let parts = model.cardDefaults.defaultStartTime.split(separator: ":").compactMap { Int($0) }
    if let date = Calendar.current.date(bySettingHour: parts.first ?? 8,
      minute: parts.count > 1 ? parts[1] : 0, second: 0, of: day) {
      prepareQuickAdd(date)
    }
  }

  private func prepareQuickAdd(_ date: Date, selected: String? = nil, allDay: Bool = false) {
    quickAllDay = allDay
    let scope = selectedProjectIds
    if scope.count > 1 && selected == nil {
      choosingProjectFor = date
      return
    }
    let generation = model.workspaceCacheGeneration
    let token = UUID()
    pendingSlot = token
    Task {
      guard let destination = await model.calendarCreationKanban(projectIds: scope, selected: selected),
            generation == model.workspaceCacheGeneration, pendingSlot == token, selectedProjectIds == scope else { return }
      quickAddKanbanId = destination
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
    guard let value = pageBoards[card.boardId]?.color ?? model.kanbans.first(where: { $0.id == card.boardId })?.color else {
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

  nonisolated private static func scheduleDate(_ card: BoardCard) -> Date {
    card.planningStart.flatMap(parseDate) ?? card.dueAt.flatMap(parseDate) ?? .distantFuture
  }

  private static func dayHeader(_ date: Date) -> String {
    guard date != .distantFuture else { return String(localized: "未设置日期") }
    if Calendar.current.isDateInToday(date) { return String(localized: "今天") }
    if Calendar.current.isDateInTomorrow(date) { return String(localized: "明天") }
    return date.formatted(.dateTime.month().day().weekday(.wide))
  }

  private static func compactDayHeader(_ date: Date) -> String {
    if Calendar.current.isDateInToday(date) { return String(localized: "今天") }
    return date.formatted(.dateTime.month(.defaultDigits).day().weekday(.abbreviated))
  }

  private static func displayDay(_ card: BoardCard) -> Date {
    Calendar.current.startOfDay(for: CalendarPlanning.displayDate(card) ?? .distantFuture)
  }
}

private struct CalendarEventSummary: View {
  let card: BoardCard
  var preview = false

  var body: some View {
    let range = PlanningTimeRange(start: card.planningStart, end: card.dueAt)
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 3) {
        if preview { Text("预览").font(.caption2).foregroundStyle(.secondary) }
        Text(card.title).font(.caption.weight(.medium)).lineLimit(1)
        Spacer(minLength: 2)
      }
      if range.allDay {
        Text("全天").font(.caption2).foregroundStyle(.secondary)
      } else {
        HStack(spacing: 1) {
          Text(verbatim: time(range.calendarStart)).frame(maxWidth: .infinity, alignment: .trailing)
          if range.calendarStart == nil { Text("截止") }
          else if range.end == nil { Text("开始") }
          else { Text("–").foregroundStyle(.tertiary) }
          Text(verbatim: time(range.end)).frame(maxWidth: .infinity, alignment: .leading)
        }.font(.caption2.monospacedDigit()).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.6)
      }
    }
    .padding(.horizontal, 5).padding(.vertical, 4)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
    .overlay(alignment: .leading) {
      RoundedRectangle(cornerRadius: 2).fill(Color.accentColor).frame(width: 3)
    }
  }

  private func time(_ date: Date?) -> String {
    guard let date else { return "" }
    let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
  }
}

private struct CalendarDayCardList: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let day: Date
  let previews: [BoardCard]
  let rules: [String: BoardCard]
  let detailDay: String?
  let excludeRepeats: Bool
  let projectIds: [String]
  let statuses: [String]
  let flaggedOnly: Bool
  let showDay: (() -> Void)?
  @Environment(\.dismiss) private var dismiss
  @State private var pages = PlanningPages()
  @State private var request = UUID()
  @State private var loading = false
  @State private var loadingMore = false
  @State private var selectedCard: BoardCard?

  var body: some View {
    NavigationStack {
      List {
        ForEach(pages.cards.filter { !$0.repeatEnabled } + previews, id: \.id) { card in
          Button { selectedCard = rules[card.id] ?? card } label: {
            CalendarEventSummary(card: card, preview: rules[card.id] != nil)
              .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
          }.buttonStyle(.plain)
        }
        if pages.failed && !loading && !loadingMore {
          Button("重试") { Task { await load(refresh: pages.cursor == nil) } }
        } else if pages.cursor != nil && !loading {
          ProgressView().frame(maxWidth: .infinity).task(id: pages.revision) { await load(refresh: false) }
        }
      }
      .navigationTitle(day.formatted(.dateTime.month().day().weekday(.wide)))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
        if let showDay {
          ToolbarItem(placement: .primaryAction) { Button("按日查看", action: showDay) }
        }
      }
      .overlay { if loading { ProgressView() } }
      .task(id: model.cardListRevision) { await load(refresh: true) }
      .cardPresentation(selectedCard, isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
        onDismiss: { Task { await load(refresh: true) } }) {
        if let card = selectedCard {
          CardDetailSheet(model: model, card: card, kanbans: model.kanbans,
            presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
        }
      }
    }
  }

  @MainActor private func load(refresh: Bool) async {
    guard refresh || (!loading && !loadingMore && pages.cursor != nil),
          let interval = Calendar.current.dateInterval(of: .day, for: day) else { return }
    let token = UUID()
    request = token
    let generation = model.workspaceCacheGeneration
    let change = model.cardListRevision
    loading = refresh
    loadingMore = !refresh
    defer { if token == request { loading = false; loadingMore = false } }
    let page = await model.loadCalendarPage(from: interval.start,
      to: interval.end, excludeRepeats: excludeRepeats, detailDay: detailDay, projectIds: projectIds,
      statuses: statuses, flaggedOnly: flaggedOnly, cursor: refresh ? nil : pages.cursor)
    guard !Task.isCancelled, token == request, generation == model.workspaceCacheGeneration,
          change == model.cardListRevision else { return }
    guard let page else { pages.fail(refresh: refresh); return }
    pages.receive(page.cards, total: page.total, next: page.nextCursor, refresh: refresh)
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
  private struct Draft: Identifiable {
    let id = UUID()
    let view: IOSProjectTagView?
  }
  @State private var draft: Draft?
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
        Section {
          Button {
            draft = Draft(view: nil)
          } label: {
            Label("新建标签视图", image: "Nav-PlusOutlined")
          }
        } footer: {
          if views.isEmpty {
            Text("使用具有子标签的标签作为分类，生成标签组合视图。")
          }
        }
        ForEach(views) { view in
          Button {
            draft = Draft(view: view)
          } label: {
            HStack {
              Image("Nav-TagOutlined")
              VStack(alignment: .leading, spacing: 3) {
                Text(view.title).foregroundStyle(.primary)
                Text("\(view.categoryTagIds.count) 个标签分类")
                  .font(.caption).foregroundStyle(.secondary)
              }
              Spacer()
              Image("Nav-RightOutlined").font(.caption).foregroundStyle(.tertiary)
            }
          }
          .swipeActions {
            Button(role: .destructive) { pendingDelete = view } label: {
              Label("删除", image: "Nav-Delete")
            }
          }
        }
        .onMove(perform: moveViews)
      }
      .navigationTitle("视图管理").detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("关闭") { presented = false } }
        ToolbarItem(placement: .secondaryAction) { EditButton() }
      }
      .sheet(item: $draft) { editor in
        ProjectTagViewEditor(model: model, value: editor.view) { value in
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
    let status = settings?.statusViewPinned ?? false
    let notes = settings?.notesViewPinned ?? false
    let current = settings?[keyPath: keyPath] ?? (keyPath == \.taskViewPinned)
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
  @ObservedObject var model: YishanKanbanWorkspaceModel
  private var tags: [Tag] { model.tagTree.rows }
  let value: IOSProjectTagView?
  let save: (IOSProjectTagView) async -> Bool
  @State private var title: String
  @State private var categoryIds: [String]
  @State private var statuses: Set<String>
  @State private var statusMappings: [String: String]
  @State private var pinned: Bool
  @State private var saving = false

  init(model: YishanKanbanWorkspaceModel, value: IOSProjectTagView?,
       save: @escaping (IOSProjectTagView) async -> Bool) {
    self.model = model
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

  }

  private let statusOptions: [(String, String)] = [
    ("waiting", "等待中"), ("staged", "将来某时"), ("in_progress", "进行中"),
    ("done", "已完成"), ("abandoned", "已暂停")
  ]

  private struct MappingCombination: Identifiable {
    let id: String
    let title: String
  }

  private var missingCategories: Bool {
    let valid = Set(categories.map(\.id))
    return categoryIds.contains { !valid.contains($0) }
  }

  @ViewBuilder private var mappingRows: some View {
    let byId = Dictionary(uniqueKeysWithValues: tags.map { ($0.id, $0) })
    let choices = categoryIds.map { id in
      [nil] + tags.filter { $0.parentId == id }.map(Optional.some)
    }
    let product = IOSTagProduct(choices)
    ForEach(0..<product.count, id: \.self) { index in
      let row = product[index]
      let combination = MappingCombination(
        id: row.map { $0?.id ?? "unassigned" }.joined(separator: "|"),
        title: row.enumerated().map { i, tag in
          tag?.title ?? "无\(byId[categoryIds[i]]?.title ?? "")标签"
        }.joined(separator: " · "))
      AppSelect(combination.title, selection: Binding(
        get: { statusMappings[combination.id] ?? "" },
        set: { value in
          if value.isEmpty { statusMappings.removeValue(forKey: combination.id) }
          else { statusMappings[combination.id] = value }
        }
      ), options: [("", "不联动"), ("staged", "将来某时"), ("in_progress", "进行中"), ("done", "已完成"), ("abandoned", "已暂停")], icon: { taskMenuIcon($0) ?? "Nav-Empty" })
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("视图名称") { TextField("视图名称", text: $title) }
        Section { Toggle("置顶视图", isOn: $pinned) }
        Section {
          if categories.isEmpty { Text("暂无包含子标签的标签分类").foregroundStyle(.secondary) }
          let paths = model.tagTree.paths
          ForEach(categories, id: \.id) { category in
            Toggle(isOn: Binding(
              get: { categoryIds.contains(category.id) },
              set: { enabled in
                if enabled, !categoryIds.contains(category.id) { categoryIds.append(category.id) }
                else if !enabled { categoryIds.removeAll { $0 == category.id } }
              }
            )) {
              HStack {
                Text(paths[category.id] ?? category.title)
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
        if missingCategories {
          Section {
            Text("部分分类已失效，请恢复标签或手动移除失效分类。").foregroundStyle(.secondary)
            Button("移除失效分类") {
              let valid = Set(categories.map(\.id))
              categoryIds.removeAll { !valid.contains($0) }
            }
          }
        } else if !categoryIds.isEmpty {
          Section {
            mappingRows
          } header: { Text("标签变化 · 自动设置状态") }
            footer: { Text("只在此视图中主动移动卡片并改变标签组合时生效。") }
        }
      }
      .navigationTitle(value == nil ? "新建标签视图" : "编辑自定义视图")
      .task { if tags.isEmpty { await model.refreshCardTagTitles() } }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("保存") { Task { await persist() } }
            .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              || categoryIds.isEmpty || missingCategories || statuses.isEmpty)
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
    guard !missingCategories else { return }
    let updated = IOSProjectTagView(id: value?.id ?? UUID().uuidString.lowercased(),
      title: title.trimmingCharacters(in: .whitespacesAndNewlines), titleAutoGenerated: false,
      pinned: pinned, categoryTagIds: categoryIds, statuses: statusValues,
      mergeRepeats: false, statusMappings: statusMappings,
      boardHeights: value?.categoryTagIds == categoryIds ? value?.boardHeights : [:],
      boardOrder: value?.categoryTagIds == categoryIds ? value?.boardOrder : [])
    if await save(updated) { dismiss() }
  }
}

private struct ProjectPageHeader<Action: View>: ViewModifier {
  let switcher: AnyView?
  let title: LocalizedStringKey
  var noteQuery: Binding<String>? = nil
  var showsCompactAction = false
  @ViewBuilder let action: () -> Action

  @ViewBuilder func body(content: Content) -> some View {
    if let switcher {
      VStack(spacing: 0) {
        HStack(spacing: 0) {
          switcher
          if showsCompactAction { action().frame(width: 44, height: 44) }
        }
        .background(.bar)
        Divider()
        content
      }
    } else {
      standalone(content)
        .navigationTitle(title).detailTitleStyle()
        .toolbar { ToolbarItem(placement: .primaryAction) { action() } }
    }
  }

  @ViewBuilder private func standalone(_ content: Content) -> some View {
    if let noteQuery { content.searchable(text: noteQuery, prompt: "查找笔记") }
    else { content }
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
  var projectHeader: AnyView? = nil
  var swipePosition = 0
  var contentSlide: PageSlide? = nil
  @State private var previousPosition = 0
  @State private var tags: [Tag] = []
  @State private var selectedCombinationId = ""
  @StateObject private var list = GlobalCardListLoader()
  private var loading: Bool { list.refreshing }
  private var cards: [BoardCard] { list.page?.cards ?? [] }
  private var cursor: GlobalCardPageCursor? { list.page?.nextCursor }
  @State private var selectedCard: BoardCard?
  @State private var movingCard: BoardCard?
  @State private var showingAddCard = false

  private struct Columns: RandomAccessCollection {
    let dimensions: [Dimension]
    let product: IOSTagProduct
    var startIndex: Int { 0 }
    var endIndex: Int { product.count }
    subscript(position: Int) -> Combination {
      Combination(values: product[position], dimensions: dimensions)
    }
  }

  private var combinations: Columns {
    let dimensions = tagDimensions
    guard dimensions.count == config.categoryTagIds.count,
          dimensions.allSatisfy({ $0.values.count > 1 }) else {
      return Columns(dimensions: [], product: IOSTagProduct([]))
    }
    let prefix = "__tag_view__:\(projectId):" + (dimensions.count == 1 ? "" : "combo:")
    let order = (config.boardOrder ?? []).compactMap { id -> String? in
      guard id.hasPrefix(prefix) else { return nil }
      let key = String(id.dropFirst(prefix.count))
      return dimensions.count == 1 ? key : key.removingPercentEncoding
    }
    return Columns(dimensions: dimensions, product: IOSTagProduct(dimensions.map(\.values), order: order))
  }

  private var tagDimensions: [Dimension] {
    config.categoryTagIds.compactMap { categoryId in
      guard let category = tags.first(where: { $0.id == categoryId }) else { return nil }
      let values = tags.filter { $0.parentId == categoryId }
        .sorted { ($0.sort, $0.id) < ($1.sort, $1.id) }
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
    let options = combinations
    return options.product.index(of: selectedCombinationId).map { options[$0] } ?? options.first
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
            Task { await model.toggleCardCompletion(card.id, sourceCard: card) }
          }, changed: { await reload() })
          .contentShape(Rectangle())
          .modifier(CardManagementMenu(model: model, card: card, edit: { selectedCard = card },
            changed: { await reload() }, childrenChanged: { await reload() }, additional: {
              Button { movingCard = card } label: { Label("移动组合", image: "Nav-TagOutlined") }
            }))
        }
        if !loading, let cursor {
          ListContinuation(position: .init(cursor)) { await loadMore() }
        }
      }
      .safeAreaInset(edge: .bottom) {
        if projectHeader != nil, selectedCombination != nil {
          Button("添加卡片") { showingAddCard = true }
            .frame(maxWidth: .infinity, minHeight: 44).background(.bar)
        }
      }
      .refreshable { await refreshFromCloud(); await reload() }
      .overlay {
        if loading { ProgressView() }
        else if list.failed { Button("重试") { Task { await reload() } } }
      }
      .preference(key: SwipePageReady.self, value: !loading && (list.page != nil || list.failed)
        ? "tag:\(projectId):\(selectedCombinationId)" : nil)
      .slidingContent(contentSlide, edges: .at(combinations.product.index(of: selectedCombinationId),
        count: combinations.count))
    }
    .onAppear { previousPosition = swipePosition }
    .onChange(of: swipePosition) { value in
      let step = value - previousPosition
      previousPosition = value
      let options = combinations
      guard let index = options.product.index(of: selectedCombinationId),
            options.indices.contains(index + step) else { contentSlide?.rebound(); return }
      contentSlide?.capture(step)
      list.clear()
      selectedCombinationId = options[index + step].id
    }
    .modifier(ProjectPageHeader(switcher: projectHeader, title: "标签视图") {
        Button { showingAddCard = true } label: { Image("Nav-PlusOutlined") }
          .disabled(selectedCombination == nil)
    })
    .task(id: "\(model.cardListRevision)|\(model.tagCatalogRevision)|\(config.categoryTagIds)|\(statuses)") { await loadConfiguration() }
    .onChange(of: selectedCombinationId) { value in
      UserDefaults.standard.set(value, forKey: combinationPreferenceKey)
      Task { await reload() }
    }
    .cardPresentation(selectedCard, isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } })) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
    .sheet(isPresented: Binding(get: { movingCard != nil }, set: { if !$0 { movingCard = nil } })) {
      NavigationStack {
        let options = combinations
        List {
          Section {
            ForEach(0..<options.count, id: \.self) { index in
              let combination = options[index]
              Button(combination.title) {
                guard let card = movingCard else { return }
                movingCard = nil
                Task { await move(card: card, to: combination) }
              }
            }
          } footer: { Text("只在这次移动确实改变标签组合时应用该组合的状态映射。") }
        }
        .navigationTitle("移动到标签组合").detailTitleStyle()
        .toolbar { Button("取消") { movingCard = nil } }
      }
    }
    .sheet(isPresented: $showingAddCard) {
      if let combination = selectedCombination {
        CardEntrySheet(isChild: false, contextTitle: combination.title) { title, content in
          let saved = await model.addTaskInTagCombination(title: title, content: content,
            projectId: projectId, tagIds: combination.values.compactMap { $0?.id }, status: .inProgress)
          if saved { await reload() }
          return saved
        }
      }
    }
  }

  private var combinationSwitcher: some View {
    let options = combinations
    let selected = options.product.index(of: selectedCombinationId) ?? 0
    return ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        LazyHStack(spacing: 8) {
          ForEach(0..<options.count, id: \.self) { index in
            let combination = options[index]
            Button {
              guard selectedCombinationId != combination.id else { return }
              list.clear()
              selectedCombinationId = combination.id
            } label: {
              Text(combination.title).lineLimit(1).font(.subheadline)
                .foregroundStyle(index == selected ? Color.primary : Color.secondary)
                .padding(.horizontal, 11).frame(height: 34)
                .background(index == selected ? Color.accentColor.opacity(0.13) : .clear, in: Capsule())
                .overlay { Capsule().stroke(index == selected ? Color.accentColor.opacity(0.45) : Color.secondary.opacity(0.18)) }
            }.buttonStyle(.plain).id(index)
          }
        }.padding(.horizontal, 12).padding(.vertical, 9)
      }.frame(height: 52).background(.bar)
        .onAppear { proxy.scrollTo(selected, anchor: .center) }
        .onChange(of: selected) { proxy.scrollTo($0, anchor: .center) }
    }
  }

  @MainActor private func loadConfiguration() async {
    let generation = model.workspaceCacheGeneration
    let values = await model.loadTags()
    guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
    tags = values
    let preferred = selectedCombinationId.isEmpty
      ? (UserDefaults.standard.string(forKey: combinationPreferenceKey) ?? "")
      : selectedCombinationId
    let options = combinations
    let resolved = options.product.index(of: preferred) != nil ? preferred : (options.first?.id ?? "")
    if resolved != selectedCombinationId {
      // The selection observer saves the preference and loads the new page.
      selectedCombinationId = resolved
      return
    }
    // A revision can change the cards without changing the selection.
    await reload()
  }

  private var combinationPreferenceKey: String {
    "yishankanban.ios.tag-view-combination.\(projectId).\(config.id)"
  }

  @MainActor private func reload() async { await readCards(refresh: true) }
  @MainActor private func loadMore() async { await readCards(refresh: false) }

  @MainActor private func readCards(refresh: Bool) async {
    guard let combination = selectedCombination else { list.clear(); return }
    await list.read(model: model, refresh: refresh,
      scope: .combination(projectId, config.id, combination.tagGroups, combination.excludedTagGroups, statuses)) { cursor in
      await model.loadTagCombinationCards(tagGroups: combination.tagGroups,
        excludedTagGroups: combination.excludedTagGroups, projectId: projectId, statuses: statuses, cursor: cursor)
    }
  }

  @MainActor private func move(card: BoardCard, to combination: Combination) async {
    let saved = await model.moveInTagView(card, config: config,
      targets: combination.values.map { $0?.id })
    if saved { await reload() }
  }
}

private struct CardEntrySheet: View {
  @FocusState private var focusedField: CardTextField?
  @Environment(\.dismiss) private var dismiss
  let isChild: Bool
  let contextTitle: String
  var editing: BoardCard? = nil
  let save: (String, String) async -> Bool
  @State private var title = ""
  @State private var content = ""
  @State private var saving = false
  @State private var failed = false

  var body: some View {
    NavigationStack {
      Form {
        if editing == nil {
          Section(isChild ? "父卡片" : "标签组合") { Text(contextTitle).foregroundStyle(.secondary) }
        }
        Section("标题") {
          TextField("卡片标题", text: $title)
            .focused($focusedField, equals: .title)
            .submitLabel(.next)
            .onSubmit { focusedField = .content }
        }
        Section("内容") {
          TextEditor(text: $content).focused($focusedField, equals: .content).frame(minHeight: 120)
        }
      }
      .disabled(saving)
      .onAppear {
        if let editing {
          title = editing.title
          content = editing.content
          focusedField = .content
        } else { focusedField = .title }
      }
      .navigationTitle(editing != nil ? "编辑内容" : (isChild ? "添加子卡片" : "添加卡片"))
      .detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
          Button(editing == nil ? "添加" : "保存") { Task { await persist() } }
            .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
      .overlay { if saving { ProgressView() } }
      .alert(editing == nil ? "未能添加卡片，请检查后重试。" : "保存失败", isPresented: $failed) { Button("好") {} }
    }.interactiveDismissDisabled(saving)
  }

  @MainActor private func persist() async {
    guard !saving else { return }
    saving = true
    defer { saving = false }
    if await save(title, content) { dismiss() } else { failed = true }
  }
}

#if YISHAN_PERF
@MainActor func statusTimingView(_ model: YishanKanbanWorkspaceModel, project: String, probe: StatusFrameProbe) -> some View {
  ProjectStatusView(model: model, projectId: project, timingProbe: probe)
}
#endif

private struct ProjectStatusView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let projectId: String
  #if YISHAN_PERF
  var timingProbe: StatusFrameProbe? = nil
  #endif
  var projectHeader: AnyView? = nil
  @StateObject private var list = GlobalCardListLoader()
  private var loading: Bool { list.refreshing }
  private var page: GlobalCardPage? { list.page }
  @State private var selectedCard: BoardCard?
  @State private var statusesValue = "waiting,staged,in_progress,done,abandoned"
  @State private var mergeRepeats = true

  var swipePosition = 0
  var contentSlide: PageSlide? = nil
  @State private var previousPosition = 0
  @State private var selection = "in_progress"
  @State private var counts: StatusCounts?
  @State private var restoredStatusProject: String?
  private var activeStatus: String {
    selectedStatuses.contains(selection) ? selection : selectedStatuses.first ?? "in_progress"
  }

  var body: some View {
    VStack(spacing: 0) {
      statusSwitcher
      Divider()
      statusList.id(activeStatus).background(Color.secondary.opacity(0.035))
      .overlay {
        if loading { ProgressView() }
        else if list.failed { Button("重试") { Task { await reload() } } }
      }
      .preference(key: SwipePageReady.self, value: !loading && (list.page != nil || list.failed)
        ? "status:\(projectId):\(activeStatus)" : nil)
      .slidingContent(contentSlide, edges: .at(selectedStatuses.firstIndex(of: activeStatus),
        count: selectedStatuses.count))
    }
    .modifier(ProjectPageHeader(switcher: projectHeader, title: "状态视图", showsCompactAction: true) {
        AppMenu {
          ForEach(statusFilterOptions, id: \.id) { option in
            AppMultiSelect(title: option.title, selected: selectedStatuses.contains(option.id), glyph: taskMenuIcon(option.id)) {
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
          .tint(Color.accentColor)
        } label: {
          let filtered = selectedStatuses.count != statusFilterOptions.count || mergeRepeats
          Image(filtered ? "Nav-FilterActive" : "Nav-projectFocus")
            .renderingMode(.template)
            .foregroundStyle(Color.accentColor.opacity(filtered ? 0.55 : 0.42))
            .frame(width: 32, height: 32)
            .background(Color.accentColor.opacity(filtered ? 0.08 : 0), in: RoundedRectangle(cornerRadius: 9))
            .frame(width: 44, height: 44)
            .accessibilityLabel("筛选")
        }
    })
    .onAppear { previousPosition = swipePosition }
    .onChange(of: swipePosition) { value in
      let step = value - previousPosition
      previousPosition = value
      guard let index = selectedStatuses.firstIndex(of: activeStatus),
            selectedStatuses.indices.contains(index + step) else { contentSlide?.rebound(); return }
      contentSlide?.capture(step)
      list.clear()
      selection = selectedStatuses[index + step]
    }
    .task(id: projectId) {
      selection = UserDefaults.standard.string(forKey: statusPreferenceKey + ".selection") ?? "in_progress"

      statusesValue = UserDefaults.standard.string(forKey: statusPreferenceKey)
        ?? "waiting,staged,in_progress,done,abandoned"
      mergeRepeats = model.projectTagViewSettings[projectId]?.statusViewWaitingMergeRepeats != false
      restoredStatusProject = projectId
    }
    .onChange(of: activeStatus) { value in
      UserDefaults.standard.set(value, forKey: statusPreferenceKey + ".selection")
    }
    .task(id: "\(restoredStatusProject ?? "")|\(projectId)|\(activeStatus)|\(mergeRepeats)|\(model.cardListRevision)") {
      guard restoredStatusProject == projectId else { return }
      await reload()
    }
    .onChange(of: configuredMergeRepeats) { mergeRepeats = $0 }
    .cardPresentation(selectedCard, isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: { Task { await model.showDetailFeedback(); await reload() } }) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: page?.boards ?? model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
  }

  private var statusSwitcher: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(statusFilterOptions.filter { selectedStatuses.contains($0.id) }, id: \.id) { option in
            Button { selection = option.id } label: {
              HStack(spacing: 6) {
                Circle().fill(Color.yishankanban(hex: option.color)).frame(width: 7, height: 7)
                Text(LocalizedStringKey(option.title)).lineLimit(1)
                if let count = statusCount(option.id) {
                  Text("\(count)").font(.caption2).foregroundStyle(.secondary)
                }
              }
              .font(.subheadline.weight(option.id == activeStatus ? .semibold : .regular))
              .foregroundStyle(option.id == activeStatus ? Color.accentColor : Color.secondary)
              .padding(.horizontal, 11).frame(height: 34)
              .background(option.id == activeStatus
                ? Color.accentColor.opacity(0.08) : Color.clear, in: Capsule())
              .overlay {
                Capsule().stroke(option.id == activeStatus
                  ? Color.accentColor.opacity(0.22) : Color.secondary.opacity(0.15), lineWidth: 1)
              }
            }
            .buttonStyle(.plain)
            .id(option.id)
            .accessibilityAddTraits(option.id == activeStatus ? .isSelected : [])
          }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
      }
      .onAppear { proxy.scrollTo(activeStatus, anchor: .center) }
      .onChange(of: activeStatus) { id in
        withAnimation(.easeInOut(duration: 0.22)) { proxy.scrollTo(id, anchor: .center) }
      }
    }
    .background(.bar)
  }

  private var statusList: some View {
    List {
      if page?.cards.isEmpty == true && !loading {
        Text("此看板没有符合条件的卡片").foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
      }
      ForEach(page?.cards ?? [], id: \.id) { card in
              YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
                Task {
                  await model.toggleVisibleCard(card, statuses: [activeStatus])
                }
              }, changed: { await reload() })
              #if YISHAN_PERF
              .background { if let timingProbe { StatusRowMarker(probe: timingProbe, card: card) } }
              #endif
              .contentShape(Rectangle())
              .cardManagementMenu(model: model, card: card, edit: { selectedCard = card }, changed: { await reload() })
      }
      if !loading, let cursor = page?.nextCursor {
        ListContinuation(position: .init(cursor)) { await loadMore() }
      }
    }
    .refreshable { await refreshFromCloud(); await reload() }
  }

  @State private var statusRequest = UUID()
  @MainActor private func reload() async {
    let ticket = UUID()
    statusRequest = ticket
    let generation = model.workspaceCacheGeneration
    await readCards(refresh: true)
    // Fetch all-column counts only after the visible rows, once per refresh.
    guard !Task.isCancelled, ticket == statusRequest, generation == model.workspaceCacheGeneration,
          !list.failed else { return }
    let summary = await model.loadProjectStatusCards(projectId: projectId,
      statuses: statusFilterOptions.map(\.id), mergeWaitingRepeats: mergeRepeats, limit: 1)
    guard !Task.isCancelled, ticket == statusRequest, generation == model.workspaceCacheGeneration else { return }
    counts = summary?.statusCounts
  }
  @MainActor private func loadMore() async { await readCards(refresh: false) }

  @MainActor private func readCards(refresh: Bool) async {
    await list.read(model: model, refresh: refresh,
      scope: .status(projectId, activeStatus, mergeRepeats)) { cursor in
      await model.loadProjectStatusCards(projectId: projectId,
        statuses: [activeStatus], mergeWaitingRepeats: mergeRepeats, cursor: cursor)
    }
  }

  private func statusCount(_ id: String) -> Int64? {
    guard let counts else { return nil }
    switch id {
    case "staged": return counts.staged
    case "in_progress": return counts.in_progress
    case "done": return counts.done
    case "abandoned": return counts.abandoned
    default: return counts.waiting
    }
  }

  private var statusFilterOptions: [(id: String, title: String, color: String)] {
    [("staged", "将来某时", "8b82b8"), ("in_progress", "进行中", "25ae9f"),
     ("done", "已完成", "69a779"), ("abandoned", "已暂停", "8a8f8c"),
     ("waiting", "等待中", "d6a348")]
  }
  private var selectedStatuses: [String] {
    let values = Set(statusesValue.split(separator: ",").map(String.init))
    let ids = statusFilterOptions.map { $0.id }.filter { values.contains($0) }
    return ids.isEmpty ? statusFilterOptions.map(\.id) : ids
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

private struct TagDisclosure: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tag: Tag
  let tree: IOSTagTree
  let query: String

  @ViewBuilder var body: some View {
    if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      let offset = CGFloat(tree.depths[tag.id] ?? 0) * 16
      if tree.branches.contains(tag.id) {
        let folded = model.collapsedTags.contains(tag.id)
        Button { model.toggleTagBranch(tag.id) } label: {
          Image(folded ? "Nav-RightOutlined" : "Nav-DownOutlined")
            .resizable().scaledToFit().frame(width: 13, height: 13)
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(folded ? Text("展开子标签") : Text("折叠子标签"))
        .accessibilityHint(Text(verbatim: tag.title))
        .padding(.leading, offset)
      } else if !tree.branches.isEmpty {
        Color.clear.frame(width: 44 + offset, height: 1).allowsHitTesting(false)
      }
    }
  }
}

private struct TagCounts: ViewModifier {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tree: IOSTagTree
  @Binding var counts: [String:[Int64]]
  @Binding var failed: Bool
  let retry: Int
  @AppStorage("yishankanban.ios.tag.project-id") private var regular = ""
  @AppStorage("yishankanban.ios.tag.project-id.focused") private var focused = ""
  @AppStorage("yishankanban.ios.tag.statuses") private var statuses = "waiting,staged,in_progress,done,abandoned"
  private var projects: [String] {
    Set((model.projectFocusIds.isEmpty ? regular : focused).split(separator: ",").map(String.init))
      .intersection(model.visibleProjects.map(\.id)).sorted()
  }

  func body(content: Content) -> some View {
    content
    .task(id: "\(model.workspaceCacheGeneration)|\(model.cardListRevision)|\(model.tagCatalogRevision)|\(tree.rows.map(\.id))|\(projects)|\(model.projectFocusIds.sorted())|\(statuses)|\(retry)") {
      counts = [:]; failed = false
      guard !tree.rows.isEmpty else { return }
      do {
        let result = try await model.tagUsage(tree: tree, projects: projects, statuses: statuses.split(separator: ",").map(String.init))
        try Task.checkCancellation()
        counts = result
      } catch { if !Task.isCancelled { failed = true } }
    }
  }
}

private struct TagRowFrames: PreferenceKey {
  static let defaultValue: [String:CGRect] = [:]
  static func reduce(value: inout [String:CGRect], nextValue: () -> [String:CGRect]) {
    value.merge(nextValue()) { _, new in new }
  }
}

private struct TagDropHint: Equatable {
  var marker: String? = nil
  let id: String
  let placement: String
}

private struct TagListView: View {
  @State private var counts: [String:[Int64]] = [:]
  @State private var failed = false
  @State private var retry = 0
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var tree = IOSTagTree([])
  private var tags: [Tag] { tree.rows }
  @State private var pendingParent: String?
  @State private var impact: DeletionImpact?
  @State private var verification = ""
  @State private var query = ""
  @State private var loading = false
  @State private var showingEditor = false
  @State private var cardListTag: Tag?
  @State private var expandedRow: String?
  @State private var renamingRow: String?
  @State private var draft = ""
  @State private var savingName = false
  @FocusState private var nameFocused: Bool

  private func saveName(_ tag: Tag, row: String) {
    let title = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, !savingName else { return }
    savingName = true
    Task {
      defer { savingName = false }
      let saved = title == tag.title ? true : await model.renameTag(tag, title: title)
      if saved {
        if renamingRow == row { renamingRow = nil }
      }
    }
  }

  @ViewBuilder private func tagRow(_ tag: Tag, pinned: Bool) -> some View {
    let row = (pinned ? "pin:" : "tree:") + tag.id
    let expanded = expandedRow == row
    HStack(spacing: 4) {
      if !pinned && query.isEmpty {
        Color.clear.frame(width: CGFloat(tree.depths[tag.id] ?? 0) * 16, height: 1).allowsHitTesting(false)
      }
      if renamingRow == row {
        TextField("标签名称", text: $draft)
          .focused($nameFocused).submitLabel(.done)
          .onSubmit { saveName(tag, row: row) }
          .onAppear { nameFocused = true }
        Button("取消") { renamingRow = nil }.disabled(savingName)
        Button("完成") { saveName(tag, row: row) }
          .disabled(savingName || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      } else {
        Button {
          guard movingID == nil else { return }
          withAnimation(.easeInOut(duration: 0.16)) {
            renamingRow = nil
            expandedRow = expanded ? nil : row
          }
        } label: {
          HStack(spacing: 8) {
            Image("Nav-TagOutlined").foregroundStyle(Color.yishankanban(hex: model.tagColor(tag.id)))
            Text(verbatim: pinned || !query.isEmpty ? (tree.paths[tag.id] ?? tag.title) : tag.title)
            if tree.conflicts.contains(tag.id) { Text("重名").font(.caption2).foregroundStyle(.orange) }
            Spacer(minLength: 0)
          }.frame(minHeight: 44).contentShape(Rectangle())
        }
        .dropDestination(for: String.self) { tokens, _ in acceptTagDrop(tokens, tag) }
        .accessibilityHint(Text(verbatim: tree.paths[tag.id] ?? tag.title))
        .simultaneousGesture(tagGesture(tag), including: pinned ? .subviews : .all)
        if let total = counts[tag.id]?.last {
          Button {
            guard movingID == nil else { return }
            cardListTag = tag
          } label: {
            Text(String(total))
              .font(.subheadline.monospacedDigit())
              .frame(minWidth: 44, minHeight: 44)
              .contentShape(Rectangle())
          }
          .accessibilityLabel(Text(verbatim: "\(tree.paths[tag.id] ?? tag.title)，\(total) 张卡片"))
          .accessibilityHint("打开卡片列表")
        }
      }
    }
    .buttonStyle(.borderless)
    .frame(minHeight: 44)
    .background(GeometryReader { geo in
      if !pinned { Color.clear.preference(key: TagRowFrames.self, value: [tag.id: geo.frame(in: .global)]) }
    })
    .opacity(!pinned && movingID == tag.id ? 0.18 : 1)
    .overlay {
      if !pinned, movingID != nil, let hint, (hint.marker ?? hint.id) == tag.id {
        if hint.placement == "inside" {
          RoundedRectangle(cornerRadius: 8).fill(Color.green.opacity(0.16)).allowsHitTesting(false)
        } else {
          Color.green.frame(height: 2).frame(maxHeight: .infinity, alignment: hint.placement == "before" ? .top : .bottom)
            .allowsHitTesting(false)
        }
      }
    }
    if expanded && renamingRow == nil {
      TagInlineActions(model: model, tag: tag, tree: tree, rename: {
        draft = tag.title; renamingRow = row
      }, add: {
        pendingParent = tag.id; showingEditor = true
      }, merge: { merging = tag }, remove: { Task { await confirmDeletion(tag) } })
    }
  }
  @State private var deletingTag: Tag?

  @State private var frames: [String:CGRect] = [:]
  @GestureState private var movingID: String?
  @GestureState private var tagTouch: DragGesture.Value?
  @State private var liftedFrame: CGRect?

  @ViewBuilder private func liftedTag(origin: CGPoint) -> some View {
    if let id = movingID, let frame = liftedFrame ?? frames[id],
       let item = tags.first(where: { $0.id == id }) {
      let center = TagDragGeometry.center(frame: frame, start: tagTouch?.startLocation ?? .zero,
        finger: tagTouch?.location ?? .zero, origin: origin)
      HStack(spacing: 8) {
        Image("Nav-TagOutlined").foregroundStyle(Color.yishankanban(hex: model.tagColor(id)))
        Text(query.isEmpty ? item.title : (tree.paths[id] ?? item.title)).lineLimit(1)
        Spacer(minLength: 0)
        if let count = counts[id]?.last {
          Text(String(count)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
        }
      }
      .padding(.horizontal, 14)
      .frame(width: frame.width, height: frame.height)
      .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
      .shadow(color: .black.opacity(0.18), radius: 8, y: 4)
      .position(center)
      .transaction { $0.animation = nil }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }
  @State private var hint: TagDropHint?

  private func destination(_ source: Tag, _ drag: DragGesture.Value) -> TagDropHint? {
    if drag.translation.width < -42, abs(drag.translation.height) < 32,
       frames[source.id].map({ drag.location.y >= $0.minY && drag.location.y <= $0.maxY }) == true,
       let parent = source.parentId, tree.paths[parent] != nil {
      return TagDropHint(marker: source.id, id: parent, placement: "after")
    }
    guard let target = TagDragGeometry.hit(drag.location, in: frames),
          target != source.id, let frame = frames[target] else { return nil }
    let fraction = (drag.location.y - frame.minY) / max(frame.height, 1)
    let place = fraction < 0.28 ? "before" : (fraction > 0.72 ? "after" : "inside")
    let branch = YishanKanbanWorkspaceModel.tagBranch(source.id, tags: tags)
    guard !branch.contains(target) else { return nil }
    let height = (branch.compactMap { tree.depths[$0] }.max() ?? 0) - (tree.depths[source.id] ?? 0)
    guard (tree.depths[target] ?? 0) + (place == "inside" ? 1 : 0) + height < 3 else { return nil }
    return TagDropHint(id: target, placement: place)
  }

  private func tagGesture(_ source: Tag) -> some Gesture {
    LongPressGesture(minimumDuration: 0.36, maximumDistance: 12)
      .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .global))
      .updating($movingID) { value, current, _ in
        if case .second(true, _) = value { current = source.id }
      }
      .updating($tagTouch) { value, touch, transaction in
        transaction.animation = nil
        if case .second(true, let drag?) = value { touch = drag }
      }
      .onChanged { value in
        if case .second(true, let drag?) = value {
          if liftedFrame == nil { liftedFrame = frames[source.id] }
          let next = destination(source, drag)
          if next != hint { hint = next }
        }
      }
      .onEnded { value in
        defer { hint = nil }
        guard case .second(true, let drag?) = value, let drop = destination(source, drag),
          let target = tags.first(where: { $0.id == drop.id }) else { return }
        move(source, target, drop.placement)
      }
  }

  private var filteredTags: [Tag] { tree.matching(query, collapsed: model.collapsedTags) }
  @State private var merging: Tag?
  private func acceptTagDrop(_ tokens: [String], _ tag: Tag) -> Bool {
    let prefix = model.dragScope + ":card:"
    guard tokens.count == 1, let token = tokens.first, token.hasPrefix(prefix) else { return false }
    Task {
      if let row = await model.loadAuthoritativeCard(String(token.dropFirst(prefix.count))),
         await model.addDroppedTag(tag.id, to: row) { await reload() }
    }
    return true
  }

  private func confirmDeletion(_ tag: Tag) async {
    let generation = model.workspaceCacheGeneration
    guard let result = await model.loadDeletionImpact(type: "tag", id: tag.id),
          generation == model.workspaceCacheGeneration else { return }
    impact = result
    verification = ""
    deletingTag = tag
  }

  private func relatedViews(_ tag: Tag) -> Int {
    let byId = Dictionary(uniqueKeysWithValues: tags.map { ($0.id, $0) })
    var ids = Set<String>()
    var current: Tag? = tag
    while let item = current, ids.insert(item.id).inserted { current = item.parentId.flatMap { byId[$0] } }
    return model.projectTagViewSettings.values.flatMap(\.views).filter { !ids.isDisjoint(with: $0.categoryTagIds) }.count
  }

  var body: some View {
    NavigationStack {
      List {
        if query.isEmpty && tags.contains(where: { model.pinnedTags.contains($0.id) }) {
          Section("置顶") {
            ForEach(tags.filter { model.pinnedTags.contains($0.id) }, id: \.id) { item in
              tagRow(item, pinned: true)
            }
          }
        }
        if failed { Button("重试加载数量") { retry += 1 } }
        if filteredTags.isEmpty && !loading {
          Text(query.isEmpty ? "暂无 Tag" : "没有匹配的 Tag")
            .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
        }
        ForEach(filteredTags, id: \.id) { tag in
          tagRow(tag, pinned: false)
        }
      }
      .modifier(TagCounts(model: model, tree: tree, counts: $counts, failed: $failed, retry: retry))
      .overlay {
        GeometryReader { geo in
          liftedTag(origin: geo.frame(in: .global).origin)
        }.allowsHitTesting(false)
      }
      .onPreferenceChange(TagRowFrames.self) { frames = $0 }
      .scrollDisabled(movingID != nil)
      .navigationDestination(isPresented: Binding(get: { cardListTag != nil }, set: { if !$0 { cardListTag = nil } })) {
        if let item = cardListTag { TagCardListView(model: model, tag: item) }
      }
      .onChange(of: query) { _ in expandedRow = nil; renamingRow = nil }
      .onChange(of: movingID) { value in if value == nil { hint = nil; liftedFrame = nil } }
      .task(id: hint) {
        guard let hint, hint.placement == "inside", model.collapsedTags.contains(hint.id) else { return }
        try? await Task.sleep(nanoseconds: 550_000_000)
        if !Task.isCancelled, movingID != nil, model.collapsedTags.contains(hint.id) { model.toggleTagBranch(hint.id) }
      }
      .rootPage(model) {
        PageSearchField(prompt: "搜索 Tag", query: $query)
        Button { pendingParent = nil; showingEditor = true } label: {
          Image("Nav-PlusOutlined").frame(width: 44, height: 44)
        }.accessibilityLabel("新增 Tag")
      }
      .overlay { if loading { ProgressView() } }
      .task(id: "\(model.cardListRevision)|\(model.tagCatalogRevision)") { await reload() }
      .refreshable { await refreshFromCloud(); await reload() }
      .sheet(isPresented: $showingEditor, onDismiss: { Task { await reload() } }) {
        TagEditorSheet(model: model, tags: tags, initialParent: pendingParent, presented: $showingEditor)
      }
      .sheet(isPresented: Binding(get: { merging != nil }, set: { if !$0 { merging = nil } })) {
        if let source = merging { TagMergeSheet(model: model, tree: tree, source: source) }
      }
      .alert("确认删除标签", isPresented: Binding(
        get: { deletingTag != nil }, set: { if !$0 { deletingTag = nil } }), presenting: deletingTag) { tag in
        if (impact?.totalCardCount ?? 0) > 10 { TextField("输入标签名称确认", text: $verification) }
        if tree.branches.contains(tag.id) {
          Button("连同子标签删除", role: .destructive) {
            let ids = YishanKanbanWorkspaceModel.tagBranch(tag.id, tags: tags).subtracting([tag.id])
            Task { if await model.changeTag(tag, destination: nil, descendants: Array(ids)) { await reload() } }
          }.disabled((impact?.totalCardCount ?? 0) > 10 && verification != tag.title)
        }
        Button("仅删除此标签", role: .destructive) {
          Task { if await model.deleteTag(tag) { await reload() } }
        }.disabled((impact?.totalCardCount ?? 0) > 10 && verification != tag.title)
        Button("取消", role: .cancel) {}
      } message: { tag in
        let children = tags.filter { $0.parentId == tag.id }.count
        Text("“\(tag.title)”关联 \(impact?.totalCardCount ?? 0) 张卡片、\(children) 个直属子标签、\(relatedViews(tag)) 个相关视图。卡片关联保留。仅删除此标签时，子标签暂时显示在顶层。连同子标签删除时，所有下级标签也会移到已删除。")
      }
    }
  }

  @MainActor private func reload() async {
    loading = true
    defer { loading = false }
    let values = await model.loadTags()
    if !Task.isCancelled { tree = IOSTagTree(values) }
  }

  private func move(_ tag: Tag, _ target: Tag, _ placement: String) {
    Task { if await model.moveTag(tag, beside: target, placement: placement) { await reload() } }
  }
}

private struct TagInlineActions: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tag: Tag
  let tree: IOSTagTree
  let rename: () -> Void
  let add: () -> Void
  let merge: () -> Void
  let remove: () -> Void
  @State private var settings = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 86))], alignment: .leading, spacing: 2) {
        Button("重命名", action: rename)
        if tree.branches.contains(tag.id) {
          Button(model.collapsedTags.contains(tag.id) ? "展开子标签" : "折叠子标签") { model.toggleTagBranch(tag.id) }
        }
        Button(model.pinnedTags.contains(tag.id) ? "取消置顶" : "置顶") { model.pinTag(tag.id) }
        if tree.eligibleParents.contains(tag.id) { Button("新增子标签", action: add) }
        Button("标签设置") { settings.toggle() }
        if tree.rows.count > 1 { Button("合并标签", action: merge) }
        Button("删除", role: .destructive, action: remove)
      }
      .font(.subheadline).buttonStyle(.borderless)
      if settings {
        let single = model.tagPreferences[tag.id]?.hasSuffix("|1") == true
        HStack {
          ForEach(["#168578","#396EC4","#9257BA","#B24668","#AF651D","#657283"], id: \.self) { hex in
            Button {
              Task { _ = await model.setTagPreference(tag.id, value: hex + (single ? "|1" : "|0")) }
            } label: {
              Circle().fill(Color.yishankanban(hex: hex)).frame(width: 26,height: 26)
                .overlay { if model.tagColor(tag.id) == hex { Image("Nav-CheckOutlined").foregroundStyle(.white) } }
            }
          }
        }.buttonStyle(.plain)
        if tag.parentId == nil {
          Toggle("分类单选", isOn: Binding(get: { single }, set: { enabled in
            Task { _ = await model.setTagPreference(tag.id, value: model.tagColor(tag.id) + (enabled ? "|1" : "|0")) }
          }))
        } else {
          Button("继承分类颜色") { Task { _ = await model.setTagPreference(tag.id, value: "|0") } }
        }
      }
    }
    .buttonStyle(.borderless).padding(.leading, 12).padding(.vertical, 6)
  }
}

private struct TagMergeSheet: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tree: IOSTagTree
  let source: Tag
  @State private var query = ""
  @State private var target: Tag?
  @State private var impact: DeletionImpact?
  @State private var failed = false
  @State private var saving = false
  var body: some View {
    NavigationStack {
      List(tree.matching(query).filter { $0.id != source.id }, id: \.id) { tag in
        Button {
          saving = true
          let scope = model.workspaceCacheGeneration
          Task {
            defer { saving = false }
            do {
              let preview = try await model.tagMergeImpact(source, into: tag)
              guard scope == model.workspaceCacheGeneration else { dismiss(); return }
              impact = preview
              target = tag
            } catch { failed = true }
          }
        } label: { Text(verbatim: tree.paths[tag.id] ?? tag.title) }
      }.disabled(saving).searchable(text: $query)
      .navigationTitle("合并到").detailTitleStyle()
      .toolbar { Button("取消") { dismiss() } }
      .alert("标签已变化或读取失败，请重新选择。", isPresented: $failed) { Button("好") {} }
      .alert("确认合并标签", isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }), presenting: target) { tag in
        Button((impact?.mergeConflictCount ?? 0) > 0 ? "替换并合并" : "合并", role: .destructive) {
          saving = true
          Task {
            if await model.changeTag(source, destination: tag, descendants: [], approval: impact?.mergeApproval) { dismiss() } else { failed = true }
            saving = false
          }
        }
        Button("取消", role: .cancel) {}
      } message: { tag in
        if let count = impact?.mergeConflictCount, count > 0 {
          Text("\(count) 张卡片已有同一分类的其他标签。继续将替换为“\(tree.paths[tag.id] ?? tag.title)”。其他分类保持不变。原标签移到已删除，子标签保留。恢复原标签不会撤回合并。")
        } else {
        Text("将“\(source.title)”直接关联的全部卡片转到“\(tree.paths[tag.id] ?? tag.title)”。原标签移到已删除，子标签保留。恢复原标签不会撤回合并。")
        }
      }
    }
  }
}

private struct TagEditorSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tags: [Tag]
  @Binding var presented: Bool
  @State private var title = ""
  @State private var parentId: String
  @State private var saving = false

  init(model: YishanKanbanWorkspaceModel, tags: [Tag], initialParent: String?, presented: Binding<Bool>) {
    self.model = model
    self.tags = tags
    _presented = presented
    _parentId = State(initialValue: initialParent ?? "")
  }

  var body: some View {
    NavigationStack {
      Form {
        TextField("Tag 名称", text: $title)
        let tree = IOSTagTree(tags)
        AppSelect("上级 Tag", selection: $parentId,
          options: [("", "无")] + tags.filter { tree.eligibleParents.contains($0.id) }.map { ($0.id, tree.paths[$0.id] ?? $0.title) })
      }
      .navigationTitle("新增 Tag").detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false } }
        ToolbarItem(placement: .confirmationAction) {
          Button("保存") {
            saving = true
            Task {
              if await model.createTag(title: title, parentId: parentId.isEmpty ? nil : parentId, sort: 0) { presented = false }
              saving = false
            }
          }.disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
    }
  }
}

private struct TagSelectionSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var tags: [Tag]
  @State private var parent = ""
  @State private var creating = false
  @State private var selection: Set<String>
  private let initial: Set<String>
  let complete: (Set<String>) -> Void
  @State private var query = ""

  init(model: YishanKanbanWorkspaceModel, tags: Binding<[Tag]>, selection: Set<String>,
       complete: @escaping (Set<String>) -> Void) {
    self.model = model
    _tags = tags
    initial = selection
    _selection = State(initialValue: selection)
    self.complete = complete
  }

  private func choice(_ id: String, title: String, selected: Bool, tree: IOSTagTree) -> some View {
    Button {
      selection = tree.toggling(id, in: selection, preferences: model.tagPreferences)
    } label: {
      HStack(spacing: 10) {
        RoundedRectangle(cornerRadius: 4)
          .fill(selected ? Color.accentColor : Color.clear)
          .overlay { RoundedRectangle(cornerRadius: 4).strokeBorder(selected ? Color.accentColor : .secondary) }
          .overlay {
            if selected {
              Image("Nav-CheckOutlined").resizable().scaledToFit().frame(width: 16, height: 16)
                .foregroundStyle(.white)
            }
          }
          .frame(width: 21, height: 21)
        Text(verbatim: title)
        Spacer(minLength: 0)
      }
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  var body: some View {
    let checked = selection
    let tree = IOSTagTree(tags)
    let filtered = tree.matching(query, collapsed: model.collapsedTags)
    NavigationStack {
      List {
        let title = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let shortcuts = model.pinnedTags.sorted() + model.recentTags.filter { !model.pinnedTags.contains($0) }
        if title.isEmpty && shortcuts.contains(where: { tree.paths[$0] != nil }) {
          Section("置顶与最近使用") {
            ForEach(shortcuts, id: \.self) { id in
              if let path = tree.paths[id] {
                choice(id, title: path, selected: checked.contains(id), tree: tree)
                  .id("recent:" + id)
              }
            }
          }
        }
        if !title.isEmpty {
          AppSelect("上级 Tag", selection: $parent, options: [("", "无")] + tags.filter { tree.eligibleParents.contains($0.id) }.map { ($0.id, tree.paths[$0.id] ?? $0.title) })
          Button("新建并选中") {
            creating = true
            let id = UUID().uuidString.lowercased()
            Task {
              defer { creating = false }
              if await model.createTag(title: title, parentId: parent.isEmpty ? nil : parent, sort: (tags.map(\.sort).max() ?? 0)+1, id: id) {
                tags = await model.loadTags()
                selection = IOSTagTree(tags).adding(id, to: selection, preferences: model.tagPreferences)
                query = ""
              }
            }
          }.disabled(creating || tags.contains { ($0.parentId ?? "") == parent && $0.title.trimmingCharacters(in: .whitespacesAndNewlines).caseInsensitiveCompare(title) == .orderedSame })
        }
        ForEach(filtered, id: \.id) { tag in
          HStack(spacing: 4) {
            TagDisclosure(model: model, tag: tag, tree: tree, query: query)
            choice(tag.id, title: tree.paths[tag.id] ?? tag.title, selected: checked.contains(tag.id), tree: tree)
          }
          .accessibilityElement(children: .contain)
          .id("tree:" + tag.id)
        }
      }
      .searchable(text: $query, prompt: "搜索 Tag")
      .overlay { if query.isEmpty && filtered.isEmpty { Text("没有匹配的标签").foregroundStyle(.secondary) } }
      .navigationTitle("选择标签").detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("完成") {
            for id in selection.subtracting(initial).sorted() { model.usedTag(id) }
            complete(selection)
          }.disabled(creating)
        }
      }
    }
  }
}

private struct NoteSiblingSorter: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let entry: BoardCard
  @Environment(\.dismiss) private var dismiss
  @State private var rows: [BoardCard] = []
  @State private var cursor: CardPageCursor?
  @State private var loading = false
  @State private var saving = false
  @State private var issue: String?

  var body: some View {
    NavigationStack {
      List {
        Section {
          ForEach(rows, id: \.id) { row in
            Label(row.title.isEmpty ? "未命名" : row.title,
              image: row.cardType == .directory ? "Nav-FolderOutlined" : "Nav-FileTextOutlined")
              .lineLimit(2)
              .foregroundStyle(row.id == entry.id ? Color.accentColor : Color.primary)
          }
          .onMove(perform: move)
          if cursor != nil {
            Button("加载更多") { Task { await load(reset: false) } }
          }
        } footer: {
          if let issue { Text(issue).foregroundStyle(.red) }
          else if rows.count < 2 && !loading { Text("当前层级没有其他笔记或目录。") }
          else { Text("拖动右侧手柄排序，子项会一起移动。") }
        }
      }
      #if os(iOS)
      .environment(\.editMode, .constant(.active))
      #endif
      .disabled(loading || saving)
      .overlay { if loading || saving { ProgressView() } }
      .navigationTitle("调整同级顺序").detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("完成") { dismiss() }.disabled(saving)
        }
      }
      .task(id: model.cardListRevision) { await load(reset: true) }
    }
    .interactiveDismissDisabled(saving)
  }

  private func load(reset: Bool) async {
    let generation = model.workspaceCacheGeneration
    loading = true
    defer { loading = false }
    do {
      let page = try await model.noteSiblingPage(of: entry, cursor: reset ? nil : cursor)
      guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
      var known = reset ? Set<String>() : Set(rows.map(\.id))
      let siblings = page.cards.filter {
        $0.boardId == entry.boardId && $0.parentId == entry.parentId &&
          ($0.cardType == .note || $0.cardType == .directory) && known.insert($0.id).inserted
      }
      rows = (reset ? [] : rows) + siblings
      cursor = page.nextCursor
      issue = nil
    } catch {
      issue = "读取顺序失败，请重新打开排序。"
    }
  }

  private func move(_ indices: IndexSet, _ gap: Int) {
    guard !saving, !loading, indices.count == 1, let index = indices.first,
          rows.indices.contains(index), gap != index, gap != index + 1 else { return }
    if gap == rows.count && cursor != nil {
      issue = "请先加载更多，再拖到列表末尾。"
      return
    }
    guard let sort = NoteSiblingOrder.rank(rows.map(\.sort), moving: index, to: gap) else {
      issue = "此处没有可用的排序间隔，请选择其他位置。"
      return
    }
    let source = rows[index]
    let generation = model.workspaceCacheGeneration
    saving = true
    rows.move(fromOffsets: indices, toOffset: gap)
    Task {
      defer { saving = false }
      guard generation == model.workspaceCacheGeneration else { return }
      let success = await model.moveCard(source.id, to: source.boardId,
        parentId: source.parentId, sort: sort, sourceCard: source, requireSameParent: true)
      guard generation == model.workspaceCacheGeneration else { return }
      if success, let updated = await model.loadAuthoritativeCard(source.id),
         let position = rows.firstIndex(where: { $0.id == source.id }) {
        rows[position] = updated
        issue = nil
      } else {
        await load(reset: true)
        issue = "未能确认顺序，请刷新后重试。"
      }
    }
  }
}

#if os(iOS)
// Observe touches on the list, not on an overlay over the buttons. Taps and
// quick vertical swipes on row titles continue to use the system gestures.
@MainActor private final class OutlinePan: NSObject, ObservableObject, UIGestureRecognizerDelegate {
  final class Anchor: UIView {
    weak var owner: OutlinePan?
    var item: OutlineHandle?
    override func didMoveToWindow() {
      super.didMoveToWindow()
      if window != nil { owner?.register(self) }
    }
    var list: UIScrollView? {
      var node = superview
      while let view = node {
        if let scroll = view as? UIScrollView { return scroll }
        node = view.superview
      }
      return nil
    }
    func row(in list: UIScrollView) -> CGRect {
      let rect = convert(bounds, to: list)
      return CGRect(x: list.bounds.minX, y: rect.minY, width: list.bounds.width, height: rect.height)
    }
  }
  private let anchors = NSHashTable<Anchor>.weakObjects()
  private weak var list: UIScrollView?
  private var source: OutlineHandle?
  private var startTime: TimeInterval = 0
  private var startsOnIcon = false
  private var lastCandidate: (token: String, zone: NoteDropZone, allowed: Bool)?
  private let feedback = UISelectionFeedbackGenerator()
  private let chip = UILabel()
  private let hint = UIView()
  private var link: CADisplayLink?
  private var lastPoint = CGPoint.zero
  private lazy var pan: UIPanGestureRecognizer = {
    let p = UIPanGestureRecognizer(target: self, action: #selector(track))
    p.maximumNumberOfTouches = 1
    p.delegate = self
    return p
  }()

  func register(_ anchor: Anchor) {
    anchors.add(anchor)
    guard let scroll = anchor.list, scroll !== list else { return }
    cancel()
    list?.removeGestureRecognizer(pan)
    list = scroll
    scroll.addGestureRecognizer(pan)
    scroll.panGestureRecognizer.require(toFail: pan)
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let list, link == nil else { return false }
    source = nil
    for anchor in anchors.allObjects where anchor.window != nil && anchor.list === list {
      let point = touch.location(in: anchor)
      guard anchor.bounds.contains(point), let item = anchor.item, !item.fixed else { continue }
      startsOnIcon = point.x < 24
      startTime = touch.timestamp
      source = item
      return true
    }
    return false
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    let speed = pan.velocity(in: list)
    return source != nil && NoteDropZone.shouldLift(onIcon: startsOnIcon,
      elapsed: ProcessInfo.processInfo.systemUptime - startTime, velocity: speed)
  }

  @objc private func track() {
    guard let list, let window = list.window, let source else { cancel(); return }
    lastPoint = pan.location(in: window)
    switch pan.state {
    case .began:
      feedback.prepare()
      chip.text = "   " + source.title + "   "
      chip.font = .preferredFont(forTextStyle: .subheadline)
      chip.textColor = .label
      chip.backgroundColor = .secondarySystemBackground
      chip.layer.cornerRadius = 9
      chip.clipsToBounds = true
      chip.bounds.size = CGSize(width: min(window.bounds.width - 24, max(88, chip.intrinsicContentSize.width)), height: 36)
      chip.isUserInteractionEnabled = false
      hint.isUserInteractionEnabled = false
      list.addSubview(hint)
      window.addSubview(chip)
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
      link = CADisplayLink(target: self, selector: #selector(tick))
      link?.add(to: .main, forMode: .common)
      tick()
    case .changed:
      positionPreview(in: window)
    case .ended:
      let drop = destination(list)
      cancel()
      if let (target, zone) = drop, target.accept([source.token], zone) {
        UISelectionFeedbackGenerator().selectionChanged()
      }
    default: cancel()
    }
  }

  private func positionPreview(in window: UIWindow) {
    chip.center = CGPoint(x: min(window.bounds.width - chip.bounds.midX - 8, max(chip.bounds.midX + 8, lastPoint.x)),
                          y: max(window.safeAreaInsets.top + 18, lastPoint.y - 46))
  }

  @objc private func tick() {
    guard let list, let window = list.window, let link else { cancel(); return }
    positionPreview(in: window)
    let point = list.convert(lastPoint, from: window)
    let inset = list.adjustedContentInset
    let y = point.y - list.bounds.minY
    let minY = -inset.top
    let maxY = max(minY, list.contentSize.height - list.bounds.height + inset.bottom)
    let speed = NoteDropZone.edgeSpeed(y: y, top: inset.top, bottom: list.bounds.height - inset.bottom)
    if speed != 0 && list.bounds.contains(point) {
      let delta = speed * CGFloat(link.targetTimestamp - link.timestamp)
      list.contentOffset.y = min(maxY, max(minY, list.contentOffset.y + delta))
    }
    _ = destination(list)
  }

  private func destination(_ list: UIScrollView) -> (OutlineHandle, NoteDropZone)? {
    hint.isHidden = true
    guard let source, let window = list.window else { return nil }
    let point = list.convert(lastPoint, from: window)
    guard list.bounds.contains(point) else { return nil }
    for anchor in anchors.allObjects where anchor.window === window && anchor.list === list {
      guard let target = anchor.item, source.token != target.token else { continue }
      let row = anchor.row(in: list)
      guard row.contains(point) else { continue }
      let zone: NoteDropZone
      if source.board {
        guard target.board, !target.fixed else { continue }
        zone = point.y < row.midY ? .before : .after
      } else {
        zone = target.board ? .inside : NoteDropZone(y: point.y - row.minY, height: row.height)
        if zone == .inside && source.folder && !target.folder && !target.board { return nil }
      }
      if lastCandidate?.token != target.token || lastCandidate?.zone != zone {
        let allowed = target.canDrop(source.token, zone)
        lastCandidate = (target.token, zone, allowed)
        if allowed { feedback.selectionChanged(); feedback.prepare() }
      }
      guard lastCandidate?.allowed == true else { return nil }
      let x = max(6, anchor.convert(anchor.bounds, to: list).minX - 5)
      hint.frame = CGRect(x: x, y: zone == .after ? row.maxY - 2 : row.minY,
                          width: max(0, row.maxX - x - 8), height: zone == .inside ? row.height : 2)
      hint.backgroundColor = list.tintColor.withAlphaComponent(zone == .inside ? 0.16 : 1)
      hint.layer.cornerRadius = zone == .inside ? 7 : 1
      hint.isHidden = false
      list.bringSubviewToFront(hint)
      return (target, zone)
    }
    return nil
  }

  func cancel() {
    link?.invalidate()
    link = nil
    source = nil
    lastCandidate = nil
    chip.removeFromSuperview()
    hint.removeFromSuperview()
  }
}

private struct OutlineHandle: UIViewRepresentable {
  weak var owner: OutlinePan?
  let token: String
  let title: String
  let board: Bool
  let folder: Bool
  let fixed: Bool
  let canDrop: @MainActor (String, NoteDropZone) -> Bool
  let accept: @MainActor ([String], NoteDropZone) -> Bool

  func makeUIView(context: Context) -> OutlinePan.Anchor {
    let view = OutlinePan.Anchor()
    view.isUserInteractionEnabled = false
    view.owner = owner
    return view
  }
  func updateUIView(_ view: OutlinePan.Anchor, context: Context) {
    view.item = self
    view.owner = owner
    if view.window != nil { owner?.register(view) }
  }
  static func dismantleUIView(_ view: OutlinePan.Anchor, coordinator: ()) { view.item = nil }
}
#else
private final class OutlinePan: ObservableObject { func cancel() {} }
#endif

private struct OutlineDropDelegate: DropDelegate {
  let height: CGFloat
  @Binding var hint: NoteDropZone?
  let accept: @MainActor ([String], NoteDropZone) -> Bool

  func dropUpdated(info: DropInfo) -> DropProposal? {
    let next = NoteDropZone(y: info.location.y, height: height)
    if hint != next { hint = next }
    return DropProposal(operation: .move)
  }

  func dropExited(info: DropInfo) { hint = nil }

  func performDrop(info: DropInfo) -> Bool {
    hint = nil
    let providers = info.itemProviders(for: ["public.text"])
    guard providers.count == 1, let provider = providers.first else { return false }
    let zone = NoteDropZone(y: info.location.y, height: height)
    let submit = accept
    provider.loadObject(ofClass: NSString.self) { value, _ in
      guard let token = value as? String else { return }
      Task { @MainActor in _ = submit([token], zone) }
    }
    return true
  }
}

private struct OutlineDrop: ViewModifier {
  let accept: @MainActor ([String], NoteDropZone) -> Bool
  @State private var hint: NoteDropZone?
  @State private var height: CGFloat = 44

  func body(content: Content) -> some View {
    content.frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
      .background(GeometryReader { proxy in
        Color.clear.onAppear { height = proxy.size.height }
          .onChange(of: proxy.size.height) { height = $0 }
      })
      .background(Color.accentColor.opacity(hint == .inside ? 0.15 : 0), in: RoundedRectangle(cornerRadius: 8))
      .overlay(alignment: hint == .before ? .top : .bottom) {
        if hint == .before || hint == .after {
          Capsule().fill(Color.accentColor).frame(height: 2).allowsHitTesting(false)
        }
      }
      .onDrop(of: ["public.text"], delegate: OutlineDropDelegate(height: height, hint: $hint, accept: accept))
  }
}

private struct TodoMenuTarget: Identifiable {
  let id: String
  let revision: Int64
  let taskId: String?
  let task: BoardCard?
}

private enum TodoAction { case open, move, detach, create, link(String) }

private struct TodoMenu: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let target: TodoMenuTarget
  let perform: (TodoAction) async -> Bool
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""
  @State private var matches: [SearchResult] = []
  @State private var busy = false
  @State private var failed = false
  @State private var confirm = false
  @State private var searching = false
  @State private var cursor: SearchPageCursor?
  @State private var pages = 0
  @State private var previousQuery = ""

  private func loadCandidates() async {
    let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !term.isEmpty else { searching = false; return }
    searching = true
    do {
      let page = try await model.todoCandidates(term, cursor: cursor)
      guard !Task.isCancelled else { return }
      let existing = Set(matches.map(\.id))
      matches.append(contentsOf: page.results.filter { !existing.contains($0.id) })
      cursor = page.nextCursor
    } catch {
      if Task.isCancelled { return }
      failed = true
    }
    searching = false
  }

  private func run(_ action: TodoAction) {
    guard !busy else { return }
    busy = true
    Task {
      if await perform(action) { dismiss() }
      else { failed = true }
      busy = false
    }
  }

  var body: some View {
    NavigationStack {
      List {
        if target.taskId != nil {
          if let task = target.task {
            Text(verbatim: task.title).font(.headline)
            Button("打开任务") { run(.open) }
            if !task.repeatInstance && task.generatedByRuleId == nil {
              Button("移回待办所在位置") { run(.move) }
            }
          } else { Text("绑定的任务暂时无法打开，请刷新笔记后重试。") }
          Button("解除绑定", role: .destructive) { confirm = true }
        } else {
          Button("从待办新建任务") { run(.create) }
          Section("绑定已有任务") {
            TextField("搜索任务", text: $query)
            if searching { ProgressView() }
            else if !query.isEmpty && matches.isEmpty && cursor == nil { Text("没有匹配的任务") }
            ForEach(matches, id: \.id) { item in
              Button { run(.link(item.id)) } label: {
                VStack(alignment: .leading) {
                  Text(verbatim: item.title)
                  if !item.content.isEmpty { Text(verbatim: item.content).font(.caption).lineLimit(2) }
                }
              }
            }
            if cursor != nil && !searching {
              Button("加载更多") { pages += 1 }
            }
          }
        }
        if busy { ProgressView() }
      }
      .navigationTitle("待办菜单")
      .toolbar { Button("取消") { dismiss() } }
      .disabled(busy)
      .interactiveDismissDisabled(busy)
      .alert("无法更新待办，请检查任务和笔记后重试。", isPresented: $failed) { Button("关闭") {} }
      .confirmationDialog("解除绑定后保留任务和待办。", isPresented: $confirm, titleVisibility: .visible) {
        Button("解除绑定", role: .destructive) { run(.detach) }
      }
      .task(id: "\(pages):\(query)") {
        let newQuery = query != previousQuery
        if newQuery {
          previousQuery = query
          matches = []
          cursor = nil
          searching = !query.isEmpty
          try? await Task.sleep(nanoseconds: 250_000_000)
        }
        if !Task.isCancelled { await loadCandidates() }
      }
    }
  }
}

private struct ProjectNoteLibrary: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let project: String
  let open: (BoardCard) -> Void
  @State private var notes: [String: BoardCard] = [:]
  @State private var query = ""
  @State private var loading = true
  @State private var failed = false
  @State private var retry = 0
  @State private var confirming = false

  private func matching(_ ids: [String]) -> [BoardCard] {
    ids.compactMap { notes[$0] }.filter {
      query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) || $0.content.localizedCaseInsensitiveContains(query)
    }
  }

  private func row(_ note: BoardCard) -> some View {
    Button { open(note) } label: {
      VStack(alignment: .leading, spacing: 4) {
        if note.id.hasPrefix("ys-home-v1:") {
          Text(LocalizedStringKey(note.parentId == nil ? "看板首页" : "目录首页")).font(.caption).foregroundStyle(.secondary)
        }
        Text(note.title.isEmpty ? String(localized: "未命名") : note.title)
        if !note.content.isEmpty { Text(verbatim: note.content).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
      }
    }.swipeActions {
      Button(LocalizedStringKey(model.favoriteIDs(project).contains(note.id) ? "取消收藏" : "添加到收藏")) {
        model.toggleFavorite(note.id, project: project)
      }.tint(.accentColor)
    }
  }

  var body: some View {
    let favorites = matching(model.favoriteIDs(project))
    let recent = matching(model.recentNoteIDs(project))
    NavigationStack {
      List {
        if failed { Button("重试") { retry += 1 } }
        else if loading { ProgressView() }
        else if !query.isEmpty && favorites.isEmpty && recent.isEmpty { Text("没有匹配的笔记") }
        else {
          Section("收藏笔记") {
            if favorites.isEmpty && query.isEmpty { Text("暂无收藏笔记").foregroundStyle(.secondary) }
            ForEach(favorites, id: \.id) { row($0) }
              .onMove { offsets, destination in
                var ids = favorites.map(\.id)
                ids.move(fromOffsets: offsets, toOffset: destination)
                model.reorderFavorites(ids, project: project)
              }
          }
          Section("最近访问") {
            ForEach(recent, id: \.id) { row($0) }
            if recent.isEmpty && query.isEmpty { Text("暂无最近访问").foregroundStyle(.secondary) }
            if !recent.isEmpty && query.isEmpty { Button("清空最近访问") { confirming = true } }
          }
        }
      }
      .navigationTitle("收藏与最近访问").detailTitleStyle()
      .searchable(text: $query, prompt: "搜索标题或正文")
      .toolbar {
#if os(iOS)
        if favorites.count > 1 { EditButton() }
#endif
        Button("关闭") { dismiss() }
      }
      .confirmationDialog("清空最近访问", isPresented: $confirming) {
        Button("清空最近访问", role: .destructive) { model.clearRecentNotes(project) }
      }
      .task(id: "\(project):\(model.cardListRevision):\(retry)") {
        loading = true
        failed = false
        do {
          let list = try await model.libraryNotes(project)
          try Task.checkCancellation()
          notes = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        } catch { if !Task.isCancelled { failed = true } }
        if !Task.isCancelled { loading = false }
      }
    }
  }
}

private struct NoteVersionComparison: View {
  let before: String
  let after: String
  @State private var diff: NoteTextDiff?
  @State private var selected = 0

  private func highlighted(_ row: NoteTextDiff.Row, color: Color) -> AttributedString {
    var result = AttributedString(row.text)
    for range in row.highlights {
      guard let lower = AttributedString.Index(range.lowerBound, within: result),
            let upper = AttributedString.Index(range.upperBound, within: result) else { continue }
      result[lower..<upper].backgroundColor = color.opacity(0.32)
      if row.new == nil { result[lower..<upper].strikethroughStyle = .single }
      else { result[lower..<upper].underlineStyle = .single }
    }
    return result
  }

  private func line(_ row: NoteTextDiff.Row) -> some View {
    let color: Color = row.old == nil ? .green : row.new == nil ? .red : .clear
    return HStack(alignment: .top, spacing: 6) {
      Text(verbatim: row.old.map(String.init) ?? "").frame(width: 38, alignment: .trailing)
      Text(verbatim: row.new.map(String.init) ?? "").frame(width: 38, alignment: .trailing)
      Text(verbatim: row.old == nil ? "+" : row.new == nil ? "−" : " ")
      Text(highlighted(row, color: color)).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }.font(.system(.callout, design: .monospaced)).padding(.vertical, 3).background(color.opacity(0.15))
      .overlay(alignment: .leading) {
        if row.group == selected { Rectangle().fill(Color.accentColor).frame(width: 3) }
      }
  }

  var body: some View {
    VStack {
      if let diff {
        if diff.changes.isEmpty { Text("两个版本的文字相同") }
        else {
          ScrollViewReader { proxy in
            HStack {
              Button("上一处") { selected = (selected + diff.changes.count - 1) % diff.changes.count
                proxy.scrollTo(diff.changes[selected], anchor: .top) }
              Spacer()
              Text(verbatim: "\(selected + 1) / \(diff.changes.count)")
              Spacer()
              Button("下一处") { selected = (selected + 1) % diff.changes.count
                proxy.scrollTo(diff.changes[selected], anchor: .top) }
            }.padding(.horizontal)
            Text("− 历史版本   + 当前版本").font(.caption).foregroundStyle(.secondary)
            ScrollView {
              LazyVStack(spacing: 0) {
                ForEach(diff.rows.indices, id: \.self) { i in line(diff.rows[i]).id(i) }
              }
            }.onAppear { proxy.scrollTo(diff.changes[selected], anchor: .top) }
          }
        }
      } else { ProgressView() }
    }.navigationTitle("与当前版本对比").detailTitleStyle()
      .task {
        let result = await Task.detached(priority: .userInitiated) { [before, after] in
          NoteTextDiff(before: before, after: after)
        }.value
        if !Task.isCancelled { diff = result }
      }
  }
}


@MainActor final class NoteTransferWeb: NSObject, WKNavigationDelegate {
  private let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 794, height: 1123))
  private var navigation: CheckedContinuation<Void, Error>?
  private var ready = false

  private func load(_ html: String) async throws {
    view.navigationDelegate = self
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      navigation = continuation
      view.loadHTMLString(html, baseURL: URL(string: "https://local.invalid/"))
    }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    self.navigation?.resume(); self.navigation = nil
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    self.navigation?.resume(throwing: error); self.navigation = nil
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    self.navigation?.resume(throwing: error); self.navigation = nil
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    navigation?.resume(throwing: URLError(.networkConnectionLost)); navigation = nil
  }

  func run(_ code: String, _ args: [String: Any]) async throws -> String {
    if !ready {
      guard let script = Bundle.main.url(forResource: "NoteEditor", withExtension: "js") else { throw URLError(.fileDoesNotExist) }
      try await load("<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\"><body></body>")
      _ = try await view.evaluateJavaScript(try String(contentsOf: script, encoding: .utf8) + "\n;void 0;")
      ready = true
    }
    guard let value = try await view.callAsyncJavaScript(code, arguments: args, in: nil, contentWorld: .page) as? String else {
      throw URLError(.cannotParseResponse)
    }
    return value
  }

  func pdf(_ html: String) async throws -> Data {
    try await load(html)
    return try await view.pdf()
  }
}

@MainActor enum NoteTransfer {
  static func importFiles(_ urls: [URL], model: YishanKanbanWorkspaceModel, board: String, parent: String?) async throws -> Int {
    let generation = model.workspaceCacheGeneration
    guard let workspace = model.editorWorkspace else { throw CancellationError() }
    let files = try await Task.detached { try NoteImportFiles.read(urls) }.value
    let parser = NoteTransferWeb()
    let command = newKernelCommandID()
    var docs: [String: [String: JSONValue]] = [:]
    let mapping = files.images.mapValues(\.uri)
    for (index, file) in files.notes.enumerated() {
      guard generation == model.workspaceCacheGeneration else { throw CancellationError() }
      try Task.checkCancellation()
      let id = command + "-" + String(index)
      let raw = try await parser.run("return YishanEditor.parseTransfer(id, text, path, images, loose)",
        ["id": id, "text": file.text, "path": file.path, "images": mapping, "loose": files.loose])
      docs[id] = try JSONDecoder().decode([String: JSONValue].self, from: Data(raw.utf8))
    }
    let used = try NoteSyncImages.names(Array(docs.values))
    let assets = Dictionary(files.images.values.map { ($0.name, $0) }, uniquingKeysWith: { x, _ in x })
    for name in used {
      guard let asset = assets[name], generation == model.workspaceCacheGeneration else { throw URLError(.fileDoesNotExist) }
      try await model.validateImportedImage(asset.data, name: name)
      guard generation == model.workspaceCacheGeneration else { throw CancellationError() }
      _ = try await Task.detached { try NoteSyncImages.storeVerified(asset.data, extension: asset.ext, workspace: workspace, repair: true) }.value
    }
    try Task.checkCancellation()
    guard generation == model.workspaceCacheGeneration else { throw CancellationError() }
    let count = await model.addNotes(files.notes.map { ($0.title, "") }, kanbanId: board, parentId: parent,
      commandId: command, documents: docs)
    guard count == files.notes.count else { throw URLError(.cannotWriteToFile) }
    return count
  }

  static func export(_ notes: [BoardCard], format: String, model: YishanKanbanWorkspaceModel) async throws -> Data {
    let generation = model.workspaceCacheGeneration
    guard let workspace = model.editorWorkspace, !notes.isEmpty else { throw URLError(.zeroByteResource) }
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    let images = root.appendingPathComponent("images", isDirectory: true)
    try fm.createDirectory(at: images, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    let renderer = NoteTransferWeb()
    for (index, note) in notes.enumerated() {
      try Task.checkCancellation()
      guard generation == model.workspaceCacheGeneration, let doc = await model.loadNoteDocument(noteId: note.id),
            generation == model.workspaceCacheGeneration, doc.format == "blocks_v1" else { throw URLError(.cannotOpenFile) }
      var markdown = doc.markdownProjection
      var embedded: [String: String] = [:]
      for name in try NoteSyncImages.names([doc.document]) {
        let uri = "yishankanban-attachment://image/" + name
        guard let url = URL(string: uri) else { throw URLError(.badURL) }
        let (bytes, mime) = try await Task.detached { try NoteSyncImages.readLocal(url, workspace: workspace) }.value
        let target = images.appendingPathComponent(name)
        if !fm.fileExists(atPath: target.path) { try bytes.write(to: target, options: .withoutOverwriting) }
        let path = "images/" + name
        markdown = markdown.replacingOccurrences(of: uri, with: path)
        if format == "pdf" { embedded[path] = "data:" + mime + ";base64," + bytes.base64EncodedString() }
      }
      let title = note.title.components(separatedBy: CharacterSet(charactersIn: "/:\\").union(.controlCharacters)).joined(separator: "-")
      let output = root.appendingPathComponent("\(index + 1)-\(title.prefix(50)).\(format)")
      if format == "md" {
        try markdown.write(to: output, atomically: true, encoding: .utf8)
      } else {
        var body = try await renderer.run("return YishanEditor.renderTransfer(markdown)", ["markdown": markdown])
        for (file, uri) in embedded {
          body = body.replacingOccurrences(of: "src=\"\(file)\"", with: "src=\"\(uri)\"")
        }
        let escaped = title.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        let policy = format == "pdf" ? "data:" : "'self'"
        let html = """
        <!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src \(policy)">
        <title>\(escaped)</title><style>body{font:16px/1.7 system-ui;max-width:780px;margin:2em auto;overflow-wrap:anywhere}img{max-width:100%}pre{white-space:pre-wrap}td,th{border:1px solid #aaa;padding:5px}</style><h1>\(escaped)</h1>\(body)
        """
        if format == "html" { try html.write(to: output, atomically: true, encoding: .utf8) }
        else {
          let bytes = try await NoteTransferWeb().pdf(html)
          try bytes.write(to: output)
        }
      }
    }
    let zip = try await Task.detached {
      var failure: NSError?
      var data: Result<Data, Error>?
      NSFileCoordinator().coordinate(readingItemAt: root, options: .forUploading, error: &failure) { url in
        data = Result { try Data(contentsOf: url) }
      }
      if let failure { throw failure }
      guard let data else { throw URLError(.cannotCreateFile) }
      return try data.get()
    }.value
    guard generation == model.workspaceCacheGeneration else { throw CancellationError() }
    return zip
  }
}

private struct NoteZipFile: FileDocument {
  static var readableContentTypes: [UTType] { [.zip] }
  let data: Data
  init(data: Data) { self.data = data }
  init(configuration: ReadConfiguration) throws {
    guard let bytes = configuration.file.regularFileContents else { throw URLError(.cannotOpenFile) }
    data = bytes
  }
  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

private struct NoteTransferSheet: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let project: String
  let board: KanbanShell
  let parent: BoardCard?
  let imported: () async -> Void
  @State private var folder = false
  @State private var choosing = false
  @State private var exporting = false
  @State private var archive: NoteZipFile?
  @State private var busy = false
  @State private var notice = ""
  @State private var scope = ""
  @State private var format = "md"
  @State private var generation: UInt64?
  private var current: Bool { generation == model.workspaceCacheGeneration }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Button("选择 Markdown 和图片") { folder = false; choosing = true }
          Button("选择文件夹") { folder = true; choosing = true }
        } header: { Text("导入到 \(parent?.title ?? board.displayTitle)") }
        footer: { Text("一次最多 500 篇 UTF-8 笔记。每个文件不超过 20 MB，合计不超过 100 MB。子文件夹中的笔记导入同一位置。包含图片时请一并选择。") }
        Section("导出并附带图片") {
          AppSelect("范围", selection: $scope,
            options: (parent?.cardType == .note ? [("one", "当前笔记")] : []) + (parent != nil ? [("tree", "当前位置及下级")] : []) + [("board", "当前看板"), ("project", "整个项目")])
          Picker("格式", selection: $format) {
            Text("Markdown").tag("md"); Text("HTML").tag("html"); Text("PDF").tag("pdf")
          }.pickerStyle(.segmented)
          Button("导出 ZIP 文件") { busy = true; notice = ""; Task { await exportSelection() } }
        }
        if busy { ProgressView() }
        if !notice.isEmpty { Text(notice).foregroundStyle(.red) }
      }
      .disabled(busy || !current)
      .navigationTitle("笔记导入与导出")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("关闭") { dismiss() }.disabled(busy) }
    }
    .interactiveDismissDisabled(busy)
    .onAppear {
      if generation == nil {
        generation = model.workspaceCacheGeneration
        scope = parent == nil ? "board" : parent?.cardType == .note ? "one" : "tree"
      }
    }
    .onChange(of: model.workspaceCacheGeneration) { _ in archive = nil; dismiss() }
    .fileImporter(isPresented: $choosing, allowedContentTypes: folder ? [.folder] : [.data], allowsMultipleSelection: !folder) { result in
      guard current, !busy else { return }
      guard case .success(let urls) = result else { notice = String(localized: "无法打开所选文件，请重新选择。"); return }
      busy = true; notice = ""
      Task {
        defer { busy = false }
        do {
          _ = try await NoteTransfer.importFiles(urls, model: model, board: board.id, parent: parent?.id)
          guard current else { return }
          await imported()
          dismiss()
        } catch { notice = String(localized: "导入未完成，请核对文件大小、编码和相对图片路径后重试。") }
      }
    }
    .fileExporter(isPresented: $exporting, document: archive, contentType: .zip, defaultFilename: "Notes") { result in
      archive = nil
      if case .failure = result { notice = String(localized: "无法保存，请检查目标位置和剩余空间。") }
    }
  }

  private func exportSelection() async {
    defer { busy = false }
    do {
      var notes: [BoardCard] = []
      if scope == "one", let parent { notes = [parent] }
      else {
        var cursor: GlobalCardPageCursor?
        var seen = Set<String>(), ids = Set<String>()
        repeat {
          guard current, let page = await model.loadProjectNotes(projectId: project, cursor: cursor), current else {
            throw CancellationError()
          }
          notes.append(contentsOf: page.cards.filter { ids.insert($0.id).inserted })
          cursor = page.nextCursor
          if let next = cursor, !seen.insert(next.time + "|" + next.id).inserted { throw URLError(.cannotParseResponse) }
        } while cursor != nil
        notes = NoteImportFiles.scopedNotes(notes, board: scope == "project" ? nil : board.id, parent: scope == "tree" ? parent?.id : nil)
      }
      guard current else { return }
      if notes.isEmpty { notice = String(localized: "所选范围内没有可导出的笔记。"); return }
      let data = try await NoteTransfer.export(notes, format: format, model: model)
      guard current else { return }
      archive = NoteZipFile(data: data); exporting = true
    } catch { notice = String(localized: "导出未完成，请确认笔记和图片已同步到本机，并检查剩余空间。") }
  }
}

private func searchHighlight(_ text: String, _ matches: SearchMatches) -> AttributedString {
  var result = AttributedString(text)
  for hit in matches.ranges(text) {
    guard let start = AttributedString.Index(hit.lowerBound, within: result),
          let end = AttributedString.Index(hit.upperBound, within: result) else { continue }
    result[start..<end].backgroundColor = Color(red: 1, green: 0.90, blue: 0.49)
    result[start..<end].foregroundColor = Color.black
  }
  return result
}

private struct ProjectNoteMatches: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let project: String
  let query: String
  let open: (BoardCard, String?) -> Void
  @State private var results: [SearchResult] = []
  @State private var cursor: SearchPageCursor?
  @State private var loading = true
  @State private var failed = false
  @State private var retry = 0
  @State private var requested = 0
  @State private var ticket = UUID()

  var body: some View {
    let matches = SearchMatches(query)
    List {
      ForEach(results, id: \.id) { result in
        Button {
          let generation = model.workspaceCacheGeneration
          let token = ticket
          Task {
            guard let note = await model.loadCardEntity(result.id), note.cardType == .note,
                  note.lifecycleStatus == .normal, note.boardId == result.boardId,
                  generation == model.workspaceCacheGeneration, ticket == token else { return }
            open(note, result.blockIds?.first)
          }
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            Text(searchHighlight(result.displayTitle, matches)).font(.subheadline.weight(.medium))
            if let path = result.locationPath {
              Text(SearchDisplay.path(path)).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
            let preview = matches.preview(result.content, blocks: result.blockExcerpts ?? [])
            if !preview.isEmpty {
              Text(searchHighlight(preview, matches)).font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
          }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(!result.navigable)
      }
      if failed { Button("重试") { retry += 1 } }
      else if loading { ProgressView() }
      else if cursor != nil { Button("加载更多") { requested += 1 } }
      else if results.isEmpty { Text("没有匹配的笔记").foregroundStyle(.secondary) }
    }
    .listStyle(.plain)
    .task(id: "\(requested)|\(retry)|\(model.cardListRevision)") {
      let token = UUID()
      ticket = token
      let generation = model.workspaceCacheGeneration
      let next = requested == 0 ? nil : cursor
      loading = true
      failed = false
      if next == nil {
        do { try await Task.sleep(nanoseconds: 220_000_000) } catch { return }
      }
      let filters = SearchFilters(cardScope: "note", sortBy: nil, dateField: nil, dateFrom: nil, dateUntil: nil,
        tagIds: nil, kanbanId: nil, folderId: nil, noteTag: nil, projectIds: [project], resultTypes: ["card"],
        lifecycles: ["active"], cardStatuses: [], flaggedOnly: false, mergeRepeats: false, projectId: nil)
      let page = await model.searchPage(query, cursor: next, filters: filters)
      guard !Task.isCancelled, ticket == token, generation == model.workspaceCacheGeneration else { return }
      loading = false
      guard let page else { failed = true; return }
      if next == nil { results = [] }
      var seen = Set(results.map(\.id))
      results += page.results.filter { seen.insert($0.id).inserted }
      cursor = page.nextCursor
    }
    .onDisappear { ticket = UUID() }
  }
}

private struct QuickProjectNote: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let board: String
  let parent: String?
  let boards: [KanbanShell]
  @Binding var presented: Bool
  @FocusState private var focused: Bool
  @State private var title = ""
  @State private var saving = false
  @State private var created: BoardCard?
  @State private var failed = false

  private func create() {
    guard !saving, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    saving = true
    let generation = model.workspaceCacheGeneration
    Task {
      defer { saving = false }
      let note = await model.addNote(title: title, kanbanId: board, parentId: parent)
      guard model.workspaceCacheGeneration == generation else { presented = false; return }
      created = note
      failed = note == nil
    }
  }

  var body: some View {
    if let created {
      CardDetailSheet(model: model, card: created, kanbans: boards, presented: $presented, focusBody: true)
    } else {
      NavigationStack {
        VStack(alignment: .leading, spacing: 0) {
          TextField("笔记标题", text: $title)
            .font(.title2.bold()).padding(.horizontal, 18).padding(.vertical, 10)
            .focused($focused).submitLabel(.next).onSubmit { create() }
          Divider()
          Color.clear.contentShape(Rectangle()).onTapGesture {
            if title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { focused = true }
            else { create() }
          }
        }
        .disabled(saving)
        .navigationTitle(boards.first { $0.id == board }?.displayTitle ?? "").detailTitleStyle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false }.disabled(saving) }
          ToolbarItem(placement: .confirmationAction) {
            Button("创建") { create() }.disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          }
        }
        .task { focused = true }
        .overlay(alignment: .bottom) {
          if failed { Button("重试") { create() }.buttonStyle(.bordered).padding() }
        }
      }.interactiveDismissDisabled(saving || !title.isEmpty)
    }
  }
}

private struct NoteOutlineIcon: View {
  enum Kind: String {
    case kanban = "Nav-KanbanIcon"
    case folder = "Nav-FolderOutlined"
    case note = "Nav-FileTextOutlined"
  }
  let kind: Kind

  var body: some View {
    Image(kind.rawValue).renderingMode(.template).resizable().scaledToFit()
      .frame(width: 16, height: 16)
      .foregroundStyle(kind == .folder ? Color.accentColor : Color.secondary.opacity(0.72))
      .accessibilityHidden(true)
  }
}

private struct NoteOutlineGuides: ViewModifier {
  @Environment(\.displayScale) private var scale
  let depth: Int

  func body(content: Content) -> some View {
    let pixel = 1 / scale
    let indent = CGFloat(depth) * 11
    content
      .padding(.leading, indent)
      .overlay(alignment: .leading) {
        // Keep the first line outside the disclosure target. Each nested
        // guide sits under its parent's disclosure chevron.
        ZStack(alignment: .leading) {
          ForEach(0...depth, id: \.self) { level in
            Rectangle().fill(Color.primary.opacity(0.075))
              .frame(width: pixel)
              .padding(.leading, 2 + CGFloat(level) * 11)
          }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
      }
      .overlay(alignment: .bottom) {
        Rectangle().fill(Color.primary.opacity(0.055))
          .frame(height: pixel)
          .padding(.leading, indent + 32)
          .allowsHitTesting(false).accessibilityHidden(true)
      }
  }
}

private struct ProjectNotesView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let projectId: String
  var projectHeader: AnyView? = nil
  var swipePosition = 0
  var contentSlide: PageSlide? = nil
  @State private var previousPosition = 0
  @State private var initialRevealConsumed = false
  var initialNoteId: String? = nil
  var initialBlockId: String? = nil
  @State private var page: GlobalCardPage?
  @State private var showFavorites = false
  @State private var pendingFavorite: BoardCard?
  @State private var selectedNote: BoardCard?
  @State private var loading = false
  @State private var loadingMore = false
  @State private var query = ""
  @State private var showingNewNote = false
  private struct NoteTransferTarget: Identifiable {
    let id = newKernelCommandID()
    let board: KanbanShell
    let parent: BoardCard?
  }
  @State private var transferTarget: NoteTransferTarget?
  @State private var missingNoteDestination = false
  @State private var searchBlock: String?
  @State private var quickBoard: String?
  @State private var quickFolder: String?
  @State private var lastNoteID: String?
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
  @State private var kanbanIdsBeforeEditor: Set<String>?
  @State private var sortingEntry: BoardCard?
  @State private var homeOwners = Set<String>()
  @State private var openedInitialNote: String?
  @State private var outlineRequest = UUID()
  @StateObject private var directPan = OutlinePan()
  @State private var movingOutlineItem = false
  @State private var folds = NoteOutlineFolds()
  @State private var loadedFoldKey = ""
  private var foldKey: String { model.outlineFoldsKey(projectId) }
  private var searching: Bool { !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  private func updateFolds(_ edit: (inout NoteOutlineFolds) -> Void) {
    guard loadedFoldKey == foldKey else { return }
    var next = folds
    edit(&next)
    guard next != folds, let data = try? JSONEncoder().encode(next) else { return }
    folds = next
    UserDefaults.standard.set(data, forKey: foldKey)
  }

  private func reveal(_ board: String, parent: String?) {
    updateFolds { $0.reveal(board: board, parent: parent, cards: page?.cards ?? []) }
  }

  private func toggleEntry(_ id: String) {
    updateFolds { $0.entries.formSymmetricDifference([id]) }
  }

  private func disclosure(collapsed: Bool, name: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(collapsed ? "Nav-RightOutlined" : "Nav-DownOutlined")
        .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        .frame(width: 32, height: 32).contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityLabel((collapsed ? "展开" : "折叠") + name)
  }

  @ViewBuilder private func handle(_ board: String, title: String, entry: BoardCard? = nil) -> some View {
    #if os(iOS)
    OutlineHandle(owner: directPan,
      token: model.dragScope + (entry.map { ":outline:" + $0.id } ?? ":outline-board:" + board),
      title: title, board: entry == nil, folder: entry?.cardType == .directory || entry?.isDirectory == true,
      fixed: movingOutlineItem || loading || (entry == nil && board.hasPrefix("__yishankanban_project_inbox__:")),
      canDrop: { token, zone in
        processDrop(token, board: board, parent: entry, zone: zone, preview: true)
      }, accept: outlineDrop(board, parent: entry).accept)
    #else
    EmptyView()
    #endif
  }

  private func noteRow(_ entry: BoardCard, depth: Int, favorite: Bool, hasChildren: Bool) -> some View {
    HStack(spacing: 0) {
      if hasChildren {
        disclosure(collapsed: folds.entries.contains(entry.id), name: "子笔记") { toggleEntry(entry.id) }
      }
      Button { quickBoard = entry.boardId; quickFolder = entry.parentId; selectedNote = entry } label: {
        HStack(spacing: 6) {
          NoteOutlineIcon(kind: .note)
          VStack(alignment: .leading, spacing: 2) {
            Text(entry.title)
              .font(.subheadline.weight(hasChildren ? .semibold : .regular))
              .foregroundStyle(.primary)

          }
          if favorite { Image("Nav-PushpinFilled").renderingMode(.template).foregroundStyle(.orange).accessibilityLabel("已收藏") }
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(handle(entry.boardId, title: entry.title, entry: entry))
        .padding(.leading, hasChildren ? 0 : 32)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
    .modifier(NoteOutlineGuides(depth: depth))
    .background(Color.accentColor.opacity(lastNoteID == entry.id ? 0.09 : 0), in: RoundedRectangle(cornerRadius: 8))
  }

  private var filteredEntries: [BoardCard] {
    let entries = page?.cards ?? []
    var visibleIds = Set(entries.map(\.id))
    if hideEmptyContainers {
      let noteIds = Set(entries.filter { visibleIds.contains($0.id) && $0.cardType == .note }.map(\.id))
      var noteTreeIds = noteIds.union(homeOwners.intersection(visibleIds))
      includeAncestors(of: noteTreeIds, entries: entries, in: &noteTreeIds)
      noteTreeIds.formUnion(temporarilyVisibleContainerIds)
      includeAncestors(of: temporarilyVisibleContainerIds, entries: entries, in: &noteTreeIds)
      visibleIds.formIntersection(noteTreeIds)
    }
    return entries.filter { visibleIds.contains($0.id) }
  }

  private var groupedNotes: [(KanbanShell, [BoardCard])] {
    let byKanban = Dictionary(grouping: filteredEntries, by: \.boardId)
    return (page?.boards ?? model.kanbans)
      .map { kanban in (kanban, byKanban[kanban.id] ?? []) }
      .filter { !hideEmptyContainers || !$0.1.isEmpty || (homeOwners.contains($0.0.id) || page?.nextCursor != nil) || temporarilyVisibleContainerIds.contains($0.0.id) }
  }

  private var hideEmptyContainers: Bool {
    model.projectTagViewSettings[projectId]?.notesHideEmptyContainers == true
  }

  var body: some View {
    ScrollViewReader { proxy in
      outlineList
        .onAppear { previousPosition = swipePosition }
        .onChange(of: swipePosition) { value in
          let step = value - previousPosition
          previousPosition = value
          contentSlide?.rebound()
          let ids = groupedNotes.map { $0.0.id }
          let index = ids.firstIndex(of: model.selectedKanbanId ?? "") ?? 0
          guard ids.indices.contains(index + step) else { return }
          let id = ids[index + step]
          withAnimation { proxy.scrollTo("outline-" + id, anchor: .top) }
          Task { await model.selectKanban(id) }
        }
    }
  }

  @State private var showNoteSearch = false

  private var noteActions: some View {
    AppMenu {
      if projectHeader != nil {
        AppMenuAction("查找笔记", glyph: "Nav-SearchIcon") { showNoteSearch = true }
      }
      AppMenuAction("收藏与最近访问", glyph: "Nav-visitHistory") { showFavorites = true }
      AppMenuAction("添加笔记", glyph: "Nav-FileTextOutlined") {
        prepareNewNote(kanbanId: preferredNoteKanbanId)
      }
      AppMenuAction("添加看板", glyph: "Nav-AddKanbanIcon") {
        kanbanIdsBeforeEditor = Set((page?.boards ?? model.kanbans).map(\.id))
        workspaceEditor = .createKanban
      }
      AppMenuAction("添加目录", glyph: "Nav-FolderOutlined") {
        prepareNewDirectory(kanbanId: preferredNoteKanbanId)
      }
      Divider()
      AppMenuAction("隐藏空看板", glyph: "Nav-CardTextIcon", selected: hideEmptyContainers) {
        Task {
          _ = await model.saveProjectNotesHideEmptyContainers(
            projectId: projectId, hidden: !hideEmptyContainers)
        }
      }
    } label: { Image("Nav-MoreIcon").frame(width: 36, height: 44).accessibilityLabel("更多") }
  }

  private var outlineList: some View {
    let favorites = Set(model.favoriteIDs(projectId))
    let groups = groupedNotes
    return List {
      if projectHeader != nil && showNoteSearch {
        HStack {
          PageSearchField(prompt: "查找笔记", query: $query, autofocus: true)
          Button("取消") { query = ""; showNoteSearch = false }
        }.buttonStyle(.borderless)
      }
      if groups.isEmpty && !loading && homeOwners.isEmpty && page?.nextCursor == nil {
        Text(query.isEmpty ? "项目中没有活动笔记" : "没有匹配的笔记")
          .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
      }
      ForEach(groups, id: \.0.id) { kanban, notes in
        let folded = folds.boards.contains(kanban.id)
        let index = Dictionary(uniqueKeysWithValues: notes.map { ($0.id, $0) })
        let parents = Set(notes.compactMap(\.parentId))
        Section {
          ForEach(folded ? [] : orderedOutline(notes), id: \.id) { entry in
            if entry.cardType == .directory || entry.isDirectory {
              HStack(spacing: 0) {
                if parents.contains(entry.id) {
                  disclosure(collapsed: folds.entries.contains(entry.id), name: "目录") { toggleEntry(entry.id) }
                }
                Button { openHome(kanban, directory: entry) } label: {
                  HStack(spacing: 6) {
                    NoteOutlineIcon(kind: .folder)
                    Text(entry.title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                    Spacer(minLength: 0)
                    if favorites.contains(YishanKanbanWorkspaceModel.homeId(boardId: kanban.id, directoryId: entry.id)) {
                      Image("Nav-PushpinFilled").renderingMode(.template).foregroundStyle(.orange).accessibilityLabel("已收藏")
                    }
                  }
                  .frame(minHeight: 44)
                  .background(handle(entry.boardId, title: entry.title, entry: entry))
                  .padding(.leading, parents.contains(entry.id) ? 0 : 32).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityHint("打开目录首页")
              }
              .modifier(NoteOutlineGuides(depth: noteDepth(entry, among: index)))
              .draggable(model.dragScope + ":outline:" + entry.id)
              .modifier(outlineDrop(kanban.id, parent: entry))
              .contextMenu {
                homeFavoriteButton(kanban, directory: entry)
                Button("笔记导入与导出", glyph: "Nav-Storage") { transferTarget = NoteTransferTarget(board: kanban, parent: entry) }
                Button("添加子笔记", glyph: "Nav-FileTextOutlined") {
                  prepareNewNote(kanbanId: entry.boardId, parentId: entry.id)
                }
                Button("添加子目录", glyph: "Nav-FolderOutlined") {
                  prepareNewDirectory(kanbanId: entry.boardId, parentId: entry.id)
                }
                Button("移动目录", glyph: "Nav-FolderOutlined") { movingEntry = entry }
                Menu {
                  Button("调整同级顺序", glyph: "Nav-Sort") { sortingEntry = entry }
                  Button("上移", glyph: "Nav-ArrowUpOutlined") { moveEntry(entry, offset: -1) }
                  .disabled(!canMoveEntry(entry, offset: -1))
                  Button("下移", glyph: "Nav-ArrowDownOutlined") { moveEntry(entry, offset: 1) }
                  .disabled(!canMoveEntry(entry, offset: 1))
                } label: { Label("排序", image: "Nav-Sort") }
                Button("重命名目录", glyph: "Nav-FormOutlined") {
                  renameEntryTitle = entry.title
                  renamingEntry = entry
                }
                Divider()
                Button("删除目录", glyph: "Nav-Delete", role: .destructive) {
                  deletingEntry = entry
                }
              }
            } else {
              noteRow(entry, depth: noteDepth(entry, among: index), favorite: favorites.contains(entry.id),
                hasChildren: parents.contains(entry.id))
              .draggable(model.dragScope + ":outline:" + entry.id)
              .modifier(outlineDrop(kanban.id, parent: entry))
              .contextMenu {
                Button(model.favoriteIDs(projectId).contains(entry.id) ? "取消收藏" : "添加到收藏", glyph: "Nav-PushpinOutlined") {
                  model.toggleFavorite(entry.id, project: projectId)
                }
                Button("笔记导入与导出", glyph: "Nav-Storage") { transferTarget = NoteTransferTarget(board: kanban, parent: entry) }
                Button("添加子笔记", glyph: "Nav-FileTextOutlined") {
                  prepareNewNote(kanbanId: entry.boardId, parentId: entry.id)
                }
                Button("移动笔记", glyph: "Nav-FolderOutlined") { movingEntry = entry }
                Menu {
                  Button("调整同级顺序", glyph: "Nav-Sort") { sortingEntry = entry }
                  Button("上移", glyph: "Nav-ArrowUpOutlined") { moveEntry(entry, offset: -1) }
                  .disabled(!canMoveEntry(entry, offset: -1))
                  Button("下移", glyph: "Nav-ArrowDownOutlined") { moveEntry(entry, offset: 1) }
                  .disabled(!canMoveEntry(entry, offset: 1))
                } label: { Label("排序", image: "Nav-Sort") }
                Button("重命名笔记", glyph: "Nav-FormOutlined") {
                  renameEntryTitle = entry.title
                  renamingEntry = entry
                }
                Divider()
                Button("删除笔记", glyph: "Nav-Delete", role: .destructive) {
                  deletingEntry = entry
                }
              }
            }
          }
          .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 16))
          .listRowSeparator(.hidden)
        } header: {
          HStack(spacing: 0) {
            if !notes.isEmpty {
              disclosure(collapsed: folded, name: "看板") {
                updateFolds { $0.boards.formSymmetricDifference([kanban.id]) }
              }
            }
            Button { openHome(kanban) } label: {
              HStack(spacing: 6) {
                NoteOutlineIcon(kind: .kanban)
                Text(kanban.displayTitle).font(.subheadline.weight(.semibold)).foregroundStyle(.primary).textCase(nil)
              }
              .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
              .background(handle(kanban.id, title: kanban.displayTitle))
              .padding(.leading, notes.isEmpty ? 32 : 0)
              .contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityHint("打开看板首页")
            .modifier(WorkspaceDrag(payload: kanban.id.hasPrefix("__yishankanban_project_inbox__:") ? nil
              : model.dragScope + ":outline-board:" + kanban.id))
            .modifier(outlineDrop(kanban.id))
            .contextMenu { homeFavoriteButton(kanban) }
            AppMenu {
              AppMenuAction("添加笔记", glyph: "Nav-FileTextOutlined") { prepareNewNote(kanbanId: kanban.id) }
              AppMenuAction("添加目录", glyph: "Nav-FolderOutlined") { prepareNewDirectory(kanbanId: kanban.id) }
              AppMenuAction("笔记导入与导出", glyph: "Nav-Storage") { transferTarget = NoteTransferTarget(board: kanban, parent: nil) }
            } label: {
              Label("笔记操作", image: "Nav-PlusOutlined").labelStyle(.iconOnly).frame(width: 36, height: 36).contentShape(Rectangle())
            }.buttonStyle(.borderless)
            if !kanban.id.hasPrefix("__yishankanban_project_inbox__:") {
              AppMenu {
                orderActions(kanban.id)
                AppMenuAction("重命名看板", glyph: "Nav-FormOutlined") {
                  temporarilyVisibleContainerIds.insert(kanban.id)
                  workspaceEditor = .renameKanban(kanban)
                }
                AppMenuAction("归档看板", glyph: "Nav-Archive") {
                  Task { if await model.setKanbanLifecycle(kanban, deleted: false) { await reload() } }
                }
                AppMenuAction("删除看板", glyph: "Nav-Delete", role: .destructive) { deletingKanban = kanban }
              } label: { Image("Nav-MoreIcon").frame(width: 32, height: 36) }
            }
          }
          .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 12))
        }.id("outline-" + kanban.id)
      }
      Color.clear.frame(height: 56).listRowSeparator(.hidden).accessibilityHidden(true)
      if !loading, let cursor = page?.nextCursor {
        ListContinuation(position: .init(cursor)) { await loadMore() }
      }
    }
    .listStyle(.plain)
    .environment(\.defaultMinListHeaderHeight, 36)
    .compactNoteSections()
    .onDisappear { directPan.cancel() }
    .preference(key: SwipePageReady.self, value: page != nil && !loading ? "notes:\(projectId)" : nil)
    .slidingContent(contentSlide, edges: .at(groups.firstIndex { $0.0.id == model.selectedKanbanId } ?? 0,
      count: groups.count))
    .onChange(of: model.selectedKanbanId) { id in quickBoard = id; quickFolder = nil }
    .task(id: model.outlineFoldsKey(projectId)) {
      let key = model.outlineFoldsKey(projectId)
      folds = UserDefaults.standard.data(forKey: key).flatMap {
        try? JSONDecoder().decode(NoteOutlineFolds.self, from: $0)
      } ?? NoteOutlineFolds()
      loadedFoldKey = key
    }
    .overlay(alignment: .bottomTrailing) {
      if searching {
        ProjectNoteMatches(model: model, project: projectId, query: query) { note, block in
          searchBlock = block
          selectedNote = note
        }.id(query + "|" + String(describing: model.cardListRevision))
      } else if preferredNoteKanbanId != nil {
        Button {
          let board = groups.first { $0.0.id == (quickBoard ?? model.selectedKanbanId) }?.0.id
          let folder = page?.cards.first { $0.id == quickFolder && $0.boardId == board && $0.cardType == .directory }
          prepareNewNote(kanbanId: board ?? preferredNoteKanbanId, parentId: folder?.id)
        } label: {
          Image("Nav-PlusOutlined").renderingMode(.template).foregroundStyle(.white)
            .frame(width: 46, height: 46).background(Color.accentColor, in: Circle())
            .shadow(color: .black.opacity(0.12), radius: 5, y: 2)
        }.accessibilityLabel("添加笔记").padding(16)
      }
    }
    .modifier(ProjectPageHeader(switcher: projectHeader, title: "笔记视图", noteQuery: $query, showsCompactAction: true) {
      noteActions
    })
    .overlay { if loading { ProgressView() } }
    .task(id: "\(projectId)|\(model.cardListRevision)") { await reload() }
    .refreshable { await refreshFromCloud(); await reload() }
    .sheet(item: $transferTarget) { target in
      NoteTransferSheet(model: model, project: projectId, board: target.board, parent: target.parent) {
        reveal(target.board.id, parent: target.parent?.id)
        await reload()
      }
    }
    .sheet(isPresented: Binding(get: { sortingEntry != nil }, set: { if !$0 { sortingEntry = nil } }),
      onDismiss: { Task { await reload() } }) {
      if let entry = sortingEntry { NoteSiblingSorter(model: model, entry: entry) }
    }
    .sheet(isPresented: $showFavorites, onDismiss: {
      if let pendingFavorite { selectedNote = pendingFavorite }
      pendingFavorite = nil
    }) {
      ProjectNoteLibrary(model: model, project: projectId) { note in
        pendingFavorite = note
        showFavorites = false
      }
    }
    .cardPresentation(selectedNote, isPresented: Binding(get: { selectedNote != nil }, set: { if !$0 { selectedNote = nil } }),
      onDismiss: { initialRevealConsumed = true; searchBlock = nil; Task { await model.showDetailFeedback(); await reload() } }) {
      if let note = selectedNote {
        CardDetailSheet(model: model, card: note, kanbans: page?.boards ?? model.kanbans,
          presented: Binding(get: { selectedNote != nil }, set: { if !$0 { selectedNote = nil } }),
          initialBlockId: searchBlock ?? (!initialRevealConsumed && note.id == initialNoteId ? initialBlockId : nil))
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
    .alert("没有可用看板", isPresented: $missingNoteDestination) {
      Button("取消", role: .cancel) {}
      Button("添加看板") { workspaceEditor = .createKanban }
    } message: { Text("请先在当前项目添加看板，再创建笔记或目录。") }
    .cardPresentation(nil, isPresented: $showingNewNote, onDismiss: { Task { await reload() } }) {
      if let board = newNoteKanbanId {
        QuickProjectNote(model: model, board: board, parent: newNoteParentId,
          boards: page?.boards ?? model.kanbans, presented: $showingNewNote)
      }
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
    loadingMore = false
    let token = UUID()
    outlineRequest = token
    let generation = model.workspaceCacheGeneration
    defer { if outlineRequest == token { loading = false } }
    let count = page?.cards.count ?? 0
    var next: GlobalCardPage?
    var seen = Set<String>()
    repeat {
      guard let chunk = await model.loadProjectNotes(projectId: projectId, cursor: next?.nextCursor,
        limit: Int64(min(250, max(60, count)))), !Task.isCancelled,
        generation == model.workspaceCacheGeneration, outlineRequest == token else { return }
      next = mergeGlobalCardPages(next, chunk)
      guard let cursor = chunk.nextCursor, seen.insert(cursor.id).inserted else { break }
    } while (next?.cards.count ?? 0) < count
    guard !Task.isCancelled, generation == model.workspaceCacheGeneration, outlineRequest == token else { return }
    let owners = await model.homeOwners(homeIDs(next))
    guard !Task.isCancelled, generation == model.workspaceCacheGeneration, outlineRequest == token else { return }
    page = next
    lastNoteID = model.recentNoteIDs(projectId).first
    homeOwners = owners
    if selectedNote == nil, let initialNoteId, openedInitialNote != initialNoteId {
      openedInitialNote = initialNoteId
      if let resident = page?.cards.first(where: { $0.id == initialNoteId }) { selectedNote = resident }
      else { selectedNote = await model.loadCardEntity(initialNoteId) }
    }
  }

  private func homeIDs(_ page: GlobalCardPage?) -> [String] {
    guard let page else { return [] }
    return page.boards.map { YishanKanbanWorkspaceModel.homeId(boardId: $0.id, directoryId: nil) }
      + page.cards.filter { $0.cardType == .directory }.map {
        YishanKanbanWorkspaceModel.homeId(boardId: $0.boardId, directoryId: $0.id)
      }
  }

  private func homeFavoriteButton(_ board: KanbanShell, directory: BoardCard? = nil) -> some View {
    let id = YishanKanbanWorkspaceModel.homeId(boardId: board.id, directoryId: directory?.id)
    return Button(model.favoriteIDs(projectId).contains(id) ? "取消收藏首页" : "收藏首页", glyph: "Nav-PushpinOutlined") {
      model.toggleFavorite(id, project: projectId)
    }
  }

  private func openHome(_ board: KanbanShell, directory: BoardCard? = nil) {
    quickBoard = board.id
    quickFolder = directory?.id
    Task {
      selectedNote = await model.openNoteHome(boardId: board.id, directoryId: directory?.id,
        title: directory?.title ?? board.displayTitle)
    }
  }

  @MainActor private func loadMore() async {
    guard !loading, !loadingMore, let cursor = page?.nextCursor else { return }
    let token = outlineRequest
    let generation = model.workspaceCacheGeneration
    loadingMore = true
    defer { if token == outlineRequest { loadingMore = false } }
    guard let next = await model.loadProjectNotes(projectId: projectId, cursor: cursor),
          !Task.isCancelled, token == outlineRequest, generation == model.workspaceCacheGeneration else { return }
    let owners = await model.homeOwners(homeIDs(next))
    guard !Task.isCancelled, token == outlineRequest, generation == model.workspaceCacheGeneration else { return }
    homeOwners.formUnion(owners)
    page = mergeGlobalCardPages(page, next)
  }

  @MainActor private func finishWorkspaceEditor() async {
    await reload()
    guard let previous = kanbanIdsBeforeEditor else { return }
    let currentIds = Set((page?.boards ?? model.kanbans).map(\.id))
    temporarilyVisibleContainerIds.formUnion(currentIds.subtracting(previous))
    kanbanIdsBeforeEditor = nil
  }

  private var preferredNoteKanbanId: String? {
    model.noteDestination(projectId: projectId, page: page)
  }

  private var renamingEntryIsDirectory: Bool {
    renamingEntry.map { $0.cardType == .directory || $0.isDirectory } == true
  }

  private var deletingEntryIsDirectory: Bool {
    deletingEntry.map { $0.cardType == .directory || $0.isDirectory } == true
  }

  private func prepareNewNote(kanbanId: String?, parentId: String? = nil) {
    guard let kanbanId else { missingNoteDestination = true; return }
    reveal(kanbanId, parent: parentId)
    newNoteKanbanId = kanbanId
    newNoteParentId = parentId
    showingNewNote = true
  }

  private func prepareNewDirectory(kanbanId: String?, parentId: String? = nil) {
    guard let kanbanId else { missingNoteDestination = true; return }
    reveal(kanbanId, parent: parentId)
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
    folds.ordered(entries, searching: false)
  }

  private func noteDepth(_ note: BoardCard, among byId: [String: BoardCard]) -> Int {
    var parentId = note.parentId
    var visited = Set([note.id])
    var depth = 0
    while let id = parentId, let parent = byId[id], visited.insert(id).inserted {
      depth += 1
      parentId = parent.parentId
    }
    return min(depth, 8)
  }

  private var movableBoardIDs: [String] {
    groupedNotes.map { $0.0.id }.filter { !$0.hasPrefix("__yishankanban_project_inbox__:") }
  }

  private func reorderOutline(_ source: String, target: String, after: Bool, preview: Bool = false) -> Bool {
    let ids = movableBoardIDs
    guard !movingOutlineItem, !loading, model.selectedProjectId == projectId,
          let from = ids.firstIndex(of: source), let to = ids.firstIndex(of: target),
          from != to, from + 1 != to + (after ? 1 : 0), from != to + (after ? 1 : 0) else { return false }
    if preview { return true }
    movingOutlineItem = true
    let generation = model.workspaceCacheGeneration
    Task { @MainActor in
      defer { movingOutlineItem = false }
      guard generation == model.workspaceCacheGeneration, model.selectedProjectId == projectId,
            await model.moveKanban(source, before: target, after: after),
            generation == model.workspaceCacheGeneration, model.selectedProjectId == projectId else { return }
      await reload()
    }
    return true
  }

  @ViewBuilder private func orderActions(_ id: String) -> some View {
    let ids = movableBoardIDs
    if let index = ids.firstIndex(of: id) {
      if index > 0 {
        AppMenuAction("上移看板", glyph: "Nav-ArrowUpOutlined") { _ = reorderOutline(id, target: ids[index - 1], after: false) }
      }
      if index + 1 < ids.count {
        AppMenuAction("下移看板", glyph: "Nav-ArrowDownOutlined") { _ = reorderOutline(id, target: ids[index + 1], after: true) }
      }
    }
  }

  private func outlineDrop(_ board: String, parent: BoardCard? = nil) -> OutlineDrop {
    OutlineDrop { values, zone in
      guard values.count == 1, let value = values.first else { return false }
      return processDrop(value, board: board, parent: parent, zone: zone, preview: false)
    }
  }

  private func processDrop(_ value: String, board: String, parent: BoardCard?,
                           zone: NoteDropZone, preview: Bool) -> Bool {
    guard !movingOutlineItem, !loading, let entries = page?.cards else { return false }
    let generation = model.workspaceCacheGeneration
    let boardPrefix = model.dragScope + ":outline-board:"
    if parent == nil, value.hasPrefix(boardPrefix) {
      let source = String(value.dropFirst(boardPrefix.count))
      let ids = movableBoardIDs
      guard let from = ids.firstIndex(of: source), let to = ids.firstIndex(of: board) else { return false }
      return reorderOutline(source, target: board, after: zone == .inside ? from < to : zone == .after, preview: preview)
    }
    let prefix = model.dragScope + ":outline:"
    guard value.hasPrefix(prefix),
          let source = entries.first(where: { $0.id == String(value.dropFirst(prefix.count)) }),
          let destination = NoteOutlineMove.destination(source, board: board, target: parent, zone: zone, entries: entries) else { return false }
    if preview { return true }
    movingOutlineItem = true
    Task { @MainActor in
      defer { movingOutlineItem = false }
      guard generation == model.workspaceCacheGeneration,
            model.selectedProjectId == projectId,
            await model.moveCard(source.id, to: board, parentId: destination.parentId, sort: destination.sort,
              sourceCard: source, requireSameParent: destination.sameParent),
            generation == model.workspaceCacheGeneration else { return }
      reveal(board, parent: destination.parentId)
      await reload()
    }
    return true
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
    guard let newSort = NoteSiblingOrder.rank(values.map(\.sort), moving: index,
      to: index + (offset < 0 ? -1 : 2)) else { return }
    Task {
      if await model.moveCard(entry.id, to: entry.boardId, parentId: entry.parentId,
        sort: newSort, sourceCard: entry, requireSameParent: true) { await reload() }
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
        AppSelect("看板", selection: $kanbanId,
          options: kanbans.map { ($0.id, $0.displayTitle) })
        AppSelect(isDirectory ? "上级目录" : "上级笔记或目录", selection: $parentId,
          options: [("", "无（看板根层级）")] + availableParents.map { ($0.id, $0.title) })
      }
      .navigationTitle(isDirectory ? "移动目录" : "移动笔记").detailTitleStyle()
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
  @State private var dropHover = false
  @State private var dropCard: BoardCard?
  private func receiveTagCard(_ tokens: [String]) -> Bool {
    guard tokens.count == 1, let token = tokens.first,
      let row = page?.cards.first(where: { model.dragScope + ":card:" + $0.id == token }) else { return false }
    dropCard = row
    return true
  }
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let tag: Tag
  @StateObject private var list = GlobalCardListLoader()
  private var loading: Bool { list.refreshing }
  private var resultTitle: String {
    guard let page else { return tag.title }
    let count = page.nextCursor == nil ? String(page.cards.count)
      : (page.total > page.cards.count ? String(page.total) : "\(page.cards.count)+")
    return "\(tag.title) · \(count)"
  }
  private var page: GlobalCardPage? { list.page }
  @State private var selectedCard: BoardCard?
  @AppStorage("yishankanban.ios.tag.project-id") private var regularSelectedProjectId = ""
  @AppStorage("yishankanban.ios.tag.project-id.focused") private var focusedSelectedProjectId = ""
  private var selectedProjectId: String {
    get { model.projectFocusIds.isEmpty ? regularSelectedProjectId : focusedSelectedProjectId }
    nonmutating set {
      if model.projectFocusIds.isEmpty { regularSelectedProjectId = newValue } else { focusedSelectedProjectId = newValue }
    }
  }
  private var projectSelection: Set<String> {
    Set(selectedProjectId.split(separator: ",").map(String.init)).intersection(model.visibleProjects.map(\.id))
  }
  @AppStorage("yishankanban.ios.tag.statuses") private var statusesValue = "waiting,staged,in_progress,done,abandoned"

  @Environment(\.dismiss) private var dismiss
  private var invalid: Bool { model.tagTree.roots[tag.id] == nil }
  private var summary: String {
    let projects = model.visibleProjects.filter { projectSelection.contains($0.id) }.map(\.title)
    let scope = projects.isEmpty ? (model.projectFocusIds.isEmpty ? "全部项目" : "聚焦项目") : projects.joined(separator: "、")
    let states = selectedStatuses.count == statusOptions.count ? "全部状态" : statusOptions.filter { selectedStatuses.contains($0.id) }.map(\.title).joined(separator: "、")
    return [scope, states, "含子标签"].joined(separator: " · ")
  }
  var body: some View {
    List {
      HStack {
        Text(invalid ? "标签已失效，请重新选择。" : summary).font(.caption).foregroundStyle(.secondary)
        Spacer()
        Button(invalid ? "重新选择" : "重置") {
          if invalid { dismiss(); return }
          selectedProjectId = ""; statusesValue = statusOptions.map(\.id).joined(separator: ",")
        }.fixedSize()
      }
      .contentShape(Rectangle())
      .dropDestination(for: String.self) { tokens, _ in receiveTagCard(tokens) } isTargeted: { hovering in
        dropHover = hovering
      }
      .overlay { if dropHover { Text("松开以添加标签").padding(6).background(.regularMaterial).allowsHitTesting(false) } }
      .sheet(isPresented: Binding(get: { dropCard != nil }, set: { if !$0 { dropCard = nil } })) {
        if let row = dropCard {
          NavigationStack {
            List(model.tagTree.rows, id: \.id) { item in
              Button(model.tagTree.paths[item.id] ?? item.title) {
                Task {
                  if await model.addDroppedTag(item.id, to: row) {
                    dropCard = nil; await reload()
                  }
                }
              }
            }.navigationTitle("添加标签").detailTitleStyle()
          }
        }
      }
      if !invalid {
      if page?.cards.isEmpty == true && !loading {
        Text("当前项目和状态筛选下没有匹配卡片").foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
      }
      ForEach(page?.cards ?? [], id: \.id) { card in
        YishanKanbanTaskRow(model: model, card: card, toggleCompletion: {
          Task {
            await model.toggleVisibleCard(card, statuses: selectedStatuses)
          }
        }, changed: { await reload() })
        .contentShape(Rectangle())
        .draggable(model.dragScope + ":card:" + card.id)
        .cardManagementMenu(model: model, card: card, edit: { selectedCard = card }, changed: { await reload() })
      }
      if !loading, let cursor = page?.nextCursor {
        ListContinuation(position: .init(cursor)) { await loadMore() }
      }
      }
    }
    .navigationTitle(resultTitle).detailTitleStyle()
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        AppMenu {
          AppMenuGroup("项目") {
            AppMultiSelect(title: "全部项目", selected: projectSelection.isEmpty, dot: .clear) { selectedProjectId = "" }
            ForEach(model.visibleProjects, id: \.id) { project in
              AppMultiSelect(title: project.title, selected: projectSelection.contains(project.id), dot: Color.yishankanban(hex: project.color)) {
                var ids = projectSelection
                if !ids.insert(project.id).inserted { ids.remove(project.id) }
                selectedProjectId = ids.sorted().joined(separator: ",")
              }
            }
          }
          AppMenuGroup("状态") {
            ForEach(statusOptions, id: \.id) { option in
              AppMultiSelect(title: option.title, selected: selectedStatuses.contains(option.id), glyph: taskMenuIcon(option.id)) {
                toggleStatus(option.id)
              }
            }
          }
        } label: {
          Image(projectSelection.isEmpty && selectedStatuses.count == statusOptions.count
            ? "Nav-projectFocus" : "Nav-FilterActive")
        }
      }
    }
    .overlay {
      if loading { ProgressView() }
      else if !invalid && list.failed { Button("重试") { Task { await reload() } } }
    }
    .task(id: "\(model.tagCatalogRevision)|\(invalid)|\(tag.id)|\(projectSelection.sorted())|\(model.projectFocusIds.sorted())|\(statusesValue)|\(model.cardListRevision)") { await reload() }
    .refreshable { await refreshFromCloud(); await reload() }
    .cardPresentation(selectedCard, isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
      onDismiss: { Task { await model.showDetailFeedback(); await reload() } }) {
      if let card = selectedCard {
        CardDetailSheet(model: model, card: card, kanbans: page?.boards ?? model.kanbans,
          presented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }))
      }
    }
  }

  @MainActor private func reload() async { await readCards(refresh: true) }
  @MainActor private func loadMore() async { await readCards(refresh: false) }

  @MainActor private func readCards(refresh: Bool) async {
    guard !invalid else { list.clear(); return }
    await list.read(model: model, refresh: refresh,
      scope: .tag(tag.id, projectSelection.sorted(), model.projectFocusIds.sorted(), selectedStatuses, model.tagCatalogRevision)) { cursor in
      await model.loadTagCards(tagId: tag.id, projectIds: projectSelection.sorted(),
        statuses: selectedStatuses, cursor: cursor)
    }
  }

  private var statusOptions: [(id: String, title: String)] {
    [("waiting", "等待中"), ("staged", "将来某时"), ("in_progress", "进行中"),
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

private struct HabitHistoryActions: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let habitId: String

  var body: some View {
    if let date = model.checkinHistoryDate(for: habitId, redo: false) {
      AppMenuAction(String(localized: "撤销打卡修改") + " · " + date, glyph: "Nav-UndoOutlined") { Task { await model.undo() } }
    }
    if let date = model.checkinHistoryDate(for: habitId, redo: true) {
      AppMenuAction(String(localized: "重做打卡修改") + " · " + date, glyph: "Nav-RedoOutlined") { Task { await model.redo() } }
    }
  }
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
  @State private var historyHabit: HabitWithStats?
  @State private var today = HabitDay(Date())
  @State private var futureNotice: UUID?
  private var allowFuture: Bool { model.allowFutureHabitCheckins }
  @AppStorage("ios.calendar.monday") private var monday = false
  @State private var picked: HabitDay?
  @State private var choosingDate = false
  @State private var loadedPeriod = ""
  private var periodKey: String { "\(monthly)|\(periodDays.first?.id ?? "")" }
  #if os(iOS)
  @StateObject private var navigationArea = StatisticsCalendarArea()
  @StateObject private var habitSlide = PageSlide()
  #endif
  @State private var checkingDay: HabitDay?
  @State private var numberDraft: HabitNumberDraft?
  private var editingEntry: Bool { checkingHabit != nil || numberDraft != nil }
  @State private var numericSelection: HabitNumberSelection?
  @State private var editMode = EditMode.inactive
  @State private var entries: [String: [String: HabitCheckin]] = [:]
  private var periodDays: [HabitDay] { HabitDay.period(day.date, monthly: monthly, monday: monday) }
  private var monthly: Bool { preferences.mode == .month }
  private var weekly: Bool { preferences.mode == .week }
  private var daily: Bool { preferences.mode == .today }
  private var day: HabitDay { picked ?? today }
  @State private var pending = Set<String>()
  @AppStorage("ios.habits.statisticsRange") private var statisticsRangeValue = IOSHabitStatisticsRange.all.rawValue

  let key: String
  @State private var preferences: HabitDisplayPreferences
  @State private var request = UUID()

  init(model: YishanKanbanWorkspaceModel, key: String) {
    self.model = model
    self.key = key
    let saved = UserDefaults.standard.data(forKey: key)
    _preferences = State(initialValue: saved.flatMap {
      try? JSONDecoder().decode(HabitDisplayPreferences.self, from: $0)
    } ?? HabitDisplayPreferences())
  }

  private var candidates: [Project] {
    let locked = Set(model.lockedFocusProjects)
    return model.visibleProjects.filter { !locked.contains($0.id) }
  }

  private var selected: Set<String> { preferences.selected(focus: model.projectFocusIds) }
  private var allSelected: Bool {
    !model.canLoadMoreProjects && !selected.isEmpty && selected == Set(candidates.map(\.id))
  }

  private func select(_ ids: Set<String>) {
    if model.projectFocusIds.isEmpty { preferences.projects = ids }
    else { preferences.focusedProjects = ids }
  }

  private var filters: some View {
    AppMenu {
      AppMenuAction("允许未来打卡", selected: allowFuture) {
        Task { await model.setFutureHabitCheckins(!allowFuture) }
      }
      AppSelect("习惯状态", selection: $preferences.status,
        options: [(HabitDisplayPreferences.Status.open, "未结束"), (HabitDisplayPreferences.Status.active, "进行中"), (HabitDisplayPreferences.Status.upcoming, "尚未开始"), (HabitDisplayPreferences.Status.ended, "已结束"), (HabitDisplayPreferences.Status.all, "全部")])
      AppMenuGroup("项目") {
        AppMultiSelect(title: "清除筛选", selected: selected.isEmpty, dot: .clear) { select([]) }
        ForEach(candidates, id: \.id) { project in
          AppMultiSelect(title: project.title, selected: selected.contains(project.id),
            dot: Color.yishankanban(hex: project.color)) {
            select(selected.contains(project.id) ? selected.subtracting([project.id]) : selected.union([project.id]))
          }
        }
        if model.canLoadMoreProjects { AppMenuAction("更多项目") { Task { try? await model.loadMoreProjects() } } }
      }
    } label: {
      HStack(spacing: 3) {
        switch preferences.status {
        case .open: Text("未结束")
        case .active: Text("进行中")
        case .upcoming: Text("尚未开始")
        case .ended: Text("已结束")
        case .all: Text("全部")
        }
        if !selected.isEmpty { Text("· \(selected.count)") }
      }.lineLimit(1)
    }
  }

  var body: some View {
    let all = page?.habits ?? []
    let rows = preferences.visible(all, today: today.id, focus: model.projectFocusIds,
      locked: Set(model.lockedFocusProjects), allSelected: allSelected)
    let planned = rows.filter { day.scheduled($0) }
    let displayed = !daily || editMode.isEditing ? rows : planned
    NavigationStack {
      VStack(spacing: 0) {
        if !editMode.isEditing {
          modeTabs.disabled(editingEntry)
        }
        ScrollViewReader { reader in
          List {
            if rows.isEmpty && !loading {
              if page == nil { Button("重试") { Task { await reload() } } }
              else if !all.isEmpty && (preferences.status != .all || !selected.isEmpty) {
                Text("没有符合筛选条件的习惯").foregroundStyle(.secondary)
                Button("显示全部习惯") { preferences.status = .all; select([]) }
              } else { Text("暂无习惯").foregroundStyle(.secondary) }
            }
            Section {
              ForEach(displayed, id: \.id) { habit in
                habitRow(habit).id(habit.id)
              }
              .onMove { source, destination in
                var ids = displayed.map(\.id)
                ids.move(fromOffsets: source, toOffset: destination)
                preferences.reorder(ids, among: all.map(\.id))
              }
              if daily && !editMode.isEditing && rows.count > planned.count {
                DisclosureGroup {
                  ForEach(rows.filter { !day.scheduled($0) }, id: \.id) { habit in habitRow(habit) }
                } label: {
                  if day.id == today.id { Text("今日无需打卡 · \(rows.count - planned.count)") }
                  else { Text("当日无需打卡 · \(rows.count - planned.count)") }
                }
              }
            } header: {
              if !rows.isEmpty && !editMode.isEditing {
                overview(planned)
                  .disabled(editingEntry)
                  .textCase(nil).font(.body).foregroundStyle(.primary)
                  .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
              }
            }
          }
          .listStyle(.plain)
          .onChange(of: checkingHabit?.id) { id in
            if let id { withAnimation { reader.scrollTo(id, anchor: .center) } }
          }
        }
        #if os(iOS)
        .preference(key: SwipePageReady.self, value: loadedPeriod == periodKey && !loading
          ? "habits:\(preferences.mode.rawValue):\(periodKey)" : nil)
        .slidingContent(habitSlide, edges: .at(preferences.mode.rawValue, count: HabitListMode.allCases.count))
        .onChange(of: model.workspaceCacheGeneration) { _ in habitSlide.reset() }
        .onChange(of: model.lockedFocusProjects) { _ in habitSlide.reset() }
        .onChange(of: editingEntry || editMode.isEditing) { active in
          if active { habitSlide.reset() }
        }
        .background {
          if !editMode.isEditing && !editingEntry {
            HorizontalPagePan(area: navigationArea, cancelTaps: true) { pan in
              guard habitSlide.direction == 0 else { return }
              if pan.tracking { habitSlide.track(pan.dx); return }
              guard let step = HabitDay.weekStep(release: pan.release),
                    let next = preferences.mode.adjacent(step) else {
                habitSlide.rebound()
                return
              }
              habitSlide.capture(step)
              selectMode(next)
            }
          }
        }
        .environmentObject(navigationArea)
        #endif
      }
      .onChange(of: allowFuture) { allowed in
        futureNotice = nil
        if !allowed {
          if daily && day.id > today.id { picked = nil }
          if let selected = numericSelection, selected.day.id > today.id { numericSelection = nil; numberDraft = nil }
          if let date = checkingDay, date.id > today.id { checkingDay = nil; checkingHabit = nil }
        }
      }
      .onChange(of: periodKey) { _ in numericSelection = nil }
      .onChange(of: day.id) { _ in numericSelection = nil }
      .onChange(of: editMode) { _ in numericSelection = nil }
      .onChange(of: preferences.mode) { _ in numericSelection = nil }
      .onChange(of: monday) { _ in numberDraft = nil; picked = nil }
      .onChange(of: displayed.map(\.id)) { ids in
        if let selection = numericSelection, !ids.contains(selection.habitId) { numericSelection = nil }
        if let draft = numberDraft, !ids.contains(draft.habit.id) { numberDraft = nil }
        if let active = checkingHabit, !ids.contains(active.id) { checkingHabit = nil }
      }
      .onChange(of: preferences) { value in
        if let data = try? JSONEncoder().encode(value) { UserDefaults.standard.set(data, forKey: key) }
      }
      .rootPage(model) {
          AppMenu {
            ForEach(IOSHabitStatisticsRange.allCases) { range in
              AppMenuAction(range.title, selected: range.rawValue == statisticsRangeValue) {
                statisticsRangeValue = range.rawValue
              }
            }
          } label: {
            Label(LocalizedStringKey(statisticsRange.title), image: "Nav-ClockIcon")
          }
          filters.disabled(editingEntry)
          Spacer()
          if rows.count > 1 { EditButton().disabled(editingEntry) }
          Button { editingHabit = nil; showingEditor = true } label: {
            Image("Nav-PlusOutlined").frame(width: 44, height: 44)
          }.accessibilityLabel("添加习惯").disabled(editingEntry)
      }
      .environment(\.editMode, $editMode)
      .modifier(HabitFutureNotice(token: $futureNotice))
      .overlay { if loading && page == nil { ProgressView() } }
      .task(id: "\(model.habitListRevision)|\(statisticsRangeValue)|\(periodKey)") { await reload() }
      .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
        numberDraft = nil
        picked = nil
        today = HabitDay(Date())
        Task { await reload() }
      }
      .onChange(of: model.lockedFocusProjects) { _ in
        historyHabit = nil; checkingHabit = nil; numberDraft = nil; numericSelection = nil; showingEditor = false
      }
      .sheet(isPresented: Binding(get: { historyHabit != nil }, set: { if !$0 { historyHabit = nil } }),
        onDismiss: { Task { await reload() } }) {
        if let habit = historyHabit { HabitHistoryView(model: model, habit: habit, range: statisticsRange) }
      }
      .refreshable { await refreshFromCloud(); await reload() }
      .sheet(isPresented: $showingEditor, onDismiss: { Task { await reload() } }) {
        HabitEditorSheet(model: model, habit: editingHabit,
          projects: editingHabit == nil ? candidates : model.projects.filter { !model.lockedFocusProjects.contains($0.id) },
          defaultProject: allSelected && model.projectFocusIds.isEmpty ? nil : candidates.map(\.id).filter { selected.contains($0) }.sorted().first,
          presented: $showingEditor)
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
    let token = UUID()
    request = token
    loading = true
    let period = periodKey
    let result = await model.loadHabits(statisticsRange: statisticsRange, checkinAnchor: day.date, monthly: monthly, monday: monday)
    guard token == request, key == model.habitDisplayKey, period == periodKey else { return }
    loadedPeriod = period
    entries = Dictionary(grouping: result?.checkins ?? [], by: \.habitId).mapValues {
      Dictionary(uniqueKeysWithValues: $0.map { ($0.date, $0) })
    }
    page = result
    loading = false
  }

  private var statisticsRange: IOSHabitStatisticsRange {
    IOSHabitStatisticsRange(rawValue: statisticsRangeValue) ?? .all
  }

  private var modeTabs: some View {
    Picker("习惯", selection: Binding(get: { preferences.mode }, set: selectMode)) {
      Text("今日").tag(HabitListMode.today)
      Text("本周").tag(HabitListMode.week)
      Text("本月").tag(HabitListMode.month)
    }.pickerStyle(.segmented)
      .padding(.horizontal, 16).padding(.vertical, 8)
      .background(.background)
  }

  private func overview(_ planned: [HabitWithStats]) -> some View {
    let done = planned.filter { entries[$0.id]?[day.id]?.completed == true }.count
    return VStack(spacing: 4) {
      Group {
        if monthly { monthNavigation }
        else if weekly { weekNavigation }
        else { dailyNavigation }
      }
      #if os(iOS)
      .background(StatisticsCalendarMarker())
      .background {
        if !editingEntry && !editMode.isEditing {
          HorizontalPagePan(cancelTaps: true) { pan in
            guard let step = HabitDay.weekStep(release: pan.release) else { return }
            if monthly { moveMonth(step) }
            else if weekly { moveWeek(step) }
            else { moveDay(step) }
          }
        }
      }
      #endif
      if weekly {
        HStack(spacing: 0) {
          ForEach(periodDays) { date in
            Button {
              guard allowFuture || date.id <= today.id else { futureNotice = UUID(); return }
              picked = date
              preferences.mode = .today
            } label: {
              VStack(spacing: 4) {
                Text(date.date, format: .dateTime.weekday(.narrow)).font(.caption)
                Text(String(date.monthDay)).font(.headline)
              }.frame(maxWidth: .infinity, minHeight: 50)
                .foregroundStyle(date.id == today.id ? Color.accentColor : .primary)
            }.buttonStyle(.plain).opacity(!allowFuture && date.id > today.id ? 0.45 : 1)
          }
        }
      } else if daily {
        VStack(spacing: 7) {
          HStack {
            if day.id == today.id { Text("今日完成") } else { Text("当日完成") }
            Spacer()
            Text("\(done) / \(planned.count)").monospacedDigit()
          }.font(.subheadline)
          ProgressView(value: Double(done), total: Double(max(1, planned.count)))
        }.opacity(loadedPeriod == periodKey ? 1 : 0)
      }
    }.padding(.vertical, 5).background(.background)
  }

  private func selectMode(_ mode: HabitListMode) {
    guard preferences.mode != mode else { return }
    picked = nil
    numericSelection = nil
    preferences.mode = mode
  }

  private func moveMonth(_ step: Int) {
    picked = day.movingMonth(step)
  }

  private var monthNavigation: some View {
    HStack {
      Button { moveMonth(-1) } label: { Image("Nav-Left").frame(width: 44, height: 44) }
        .accessibilityLabel("上个月")
      Spacer()
      Text(day.date, format: .dateTime.year().month(.wide)).font(.headline)
      if !periodDays.contains(today) {
        Button("回到本月") { picked = nil }.font(.caption)
      }
      Spacer()
      Button { moveMonth(1) } label: { Image("Nav-RightOutlined").frame(width: 44, height: 44) }
        .accessibilityLabel("下个月")
    }.buttonStyle(.borderless)
  }

  private func moveWeek(_ step: Int) {
    picked = day.movingWeek(step)
  }

  @ViewBuilder private var weekNavigation: some View {
    if let first = periodDays.first, let last = periodDays.last {
      HStack {
        Button { moveWeek(-1) } label: { Image("Nav-Left").frame(width: 44, height: 44) }
          .accessibilityLabel("上一周")
        Spacer()
        Text((first.date..<last.date).formatted(.interval.year().month(.abbreviated).day()))
          .font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.75)
        if today.id < first.id || today.id > last.id {
          Button("回到本周") { picked = nil }.font(.caption).fixedSize()
        }
        Spacer()
        Button { moveWeek(1) } label: { Image("Nav-RightOutlined").frame(width: 44, height: 44) }
          .accessibilityLabel("下一周")
      }.buttonStyle(.borderless)
    }
  }

  private func moveDay(_ offset: Int) {
    guard let next = Calendar.current.date(byAdding: .day, value: offset, to: day.date),
          allowFuture || next <= today.date else { return }
    picked = HabitDay(next)
  }

  private var dailyNavigation: some View {
    HStack {
      Button { moveDay(-1) } label: { Image("Nav-Left").frame(width: 44, height: 44) }
        .accessibilityLabel("前一天")
      Spacer()
      Button { choosingDate = true } label: {
        Text(day.date, format: .dateTime.month().day().weekday())
          .font(.headline).frame(minHeight: 44)
      }
      Spacer()
      Button { moveDay(1) } label: { Image("Nav-RightOutlined").frame(width: 44, height: 44) }
        .accessibilityLabel("后一天").disabled(!allowFuture && day.id >= today.id)
    }.buttonStyle(.borderless)
      .sheet(isPresented: $choosingDate) {
        VStack {
          DatePicker("日期", selection: Binding(get: { day.date }, set: { date in
            picked = HabitDay(date)
            choosingDate = false
          }), in: ...(allowFuture ? Date.distantFuture : today.date), displayedComponents: .date)
            .datePickerStyle(.graphical)
          Button("今日") { picked = nil; choosingDate = false }
        }.padding().presentationDetents([.height(460), .large])
      }
  }

  private func habitRow(_ habit: HabitWithStats) -> some View {
    let rate = habit.statisticsCompletionRate
    let numericDay = habit.kind != "boolean" ? numericDate(habit) : nil
    return VStack(spacing: 4) {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 5) {
          Text(habit.title).font(.headline)
          if daily && !day.scheduled(habit) {
            if habit.startDate > day.id { Text("尚未开始").font(.caption.bold()).foregroundStyle(.secondary) }
            else if let end = habit.endDate, end < day.id { Text("已结束").font(.caption.bold()).foregroundStyle(.secondary) }
            else { (day.id == today.id ? Text("今日无需打卡") : Text("当日无需打卡")).font(.caption.bold()).foregroundStyle(.secondary) }
          } else {
            HStack {
              ProgressView(value: rate).frame(maxWidth: 78)
              Text(rate, format: .percent.precision(.fractionLength(0))).font(.caption).foregroundStyle(.secondary)
            }
          }
        }
        .frame(minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture {
          #if os(iOS)
          guard !habitSlide.isMoving else { return }
          #endif
          guard !editingEntry && !editMode.isEditing else { return }
          historyHabit = habit
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .frame(maxWidth: .infinity, alignment: .leading)
        if let numericDay {
          numberControl(habit, numericDay)
        } else if daily && day.scheduled(habit) {
          action(habit, day)
        }
        if daily && numericDay != nil && numberDraft == nil && checkingHabit == nil {
          Button { numericSelection = nil } label: {
            Image("Nav-Close").frame(width: 30, height: 44).contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityLabel("取消")
        } else {
          AppMenu {
            AppMenuAction("打卡记录", glyph: "Nav-VersionHistoryIcon") { historyHabit = habit }
            HabitHistoryActions(model: model, habitId: habit.id)
            AppMenuAction("编辑习惯", glyph: "Nav-FormOutlined") { editingHabit = habit; showingEditor = true }
            AppMenuAction("归档习惯", glyph: "Nav-Archive") {
              Task { if await model.setHabitLifecycle(habit, archived: true) { await reload() } }
            }
            AppMenuAction("删除习惯", glyph: "Nav-Delete", role: .destructive) { deletingHabit = habit }
          } label: {
            Image("Nav-MoreIcon").frame(width: 30, height: 30)
          }.disabled(numberDraft != nil)
        }
      }.disabled(checkingHabit != nil || (numberDraft != nil && numberDraft?.habit.id != habit.id))
      if monthly {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 3), count: 8), spacing: 3) {
          ForEach(periodDays) { date in
            action(habit, date)
          }
        }.opacity(loadedPeriod == periodKey ? 1 : 0).disabled(editingEntry)
      } else if weekly {
        HStack(spacing: 0) {
          ForEach(periodDays) { date in
            action(habit, date)
              .overlay {
                if date.id == numericDay?.id {
                  RoundedRectangle(cornerRadius: 10).stroke(Color.accentColor, lineWidth: 1.5)
                    .padding(.horizontal, 1).padding(.vertical, 4).allowsHitTesting(false)
                }
              }
          }
        }.opacity(loadedPeriod == periodKey ? 1 : 0).disabled(editingEntry)
      }
      if let active = checkingHabit, active.id == habit.id, let date = checkingDay {
        HabitInlineEditor(model: model, habit: active, day: date, checkin: entries[active.id]?[date.id]) {
          checkingHabit = nil
          numericSelection = nil
          checkingDay = nil
          Task { await reload() }
        }
      }
    }
  }

  private func numericDate(_ habit: HabitWithStats) -> HabitDay? {
    guard let selected = numericSelection, selected.habitId == habit.id,
          (allowFuture || selected.day.id <= today.id), selected.day.scheduled(habit),
          (!daily ? periodDays.contains(selected.day) : selected.day.id == day.id) else { return nil }
    return selected.day
  }

  @ViewBuilder private func numberControl(_ habit: HabitWithStats, _ date: HabitDay) -> some View {
    let record = entries[habit.id]?[date.id]
    let value = record?.value ?? 0
    let target = record?.targetAtCheckin ?? habit.targetValue
    let unit = habit.kind == "count" && habit.unit.isEmpty ? "次" : habit.unit
    Group {
      if let draft = numberDraft, draft.habit.id == habit.id {
        HabitNumberField(draft: draft, cancel: { numberDraft = nil; numericSelection = nil }) { next in
          numberDraft = nil
          numericSelection = nil
          adjust(draft.habit, draft.date, draft.record, next)
        }
      } else {
        HabitCountButtons(value: value) { next in
          adjust(habit, date, record, next)
        } content: {
          Button {
            numberDraft = HabitNumberDraft(habit: habit, date: date, record: record)
          } label: {
            Text("\(value, specifier: "%g")/\(target, specifier: "%g") \(unit)")
              .font(.subheadline.weight(.medium)).monospacedDigit().lineLimit(1)
              .minimumScaleFactor(0.7).frame(width: 88, height: 36)
              .background(Color.accentColor.opacity(record?.completed == true ? 0.18 : 0.055),
                          in: RoundedRectangle(cornerRadius: 10))
              .frame(height: 44).contentShape(Rectangle())
          }.accessibilityHint(Text(date.date, format: .dateTime.month().day().weekday()))
            .contextMenu {
              Button("填入目标值") { adjust(habit, date, record, target) }
              Button("编辑打卡") { checkingDay = date; checkingHabit = habit }
            }
        }
      }
    }.buttonStyle(.borderless)
      .disabled(loading || loadedPeriod != periodKey || pending.contains(habit.id) || editMode.isEditing)
  }

  private func adjust(_ habit: HabitWithStats, _ date: HabitDay, _ record: HabitCheckin?, _ value: Double) {
    guard pending.insert(habit.id).inserted else { return }
    Task {
      defer { pending.remove(habit.id) }
      if await model.setHabitCheckin(habit, day: date, value: value,
        note: record?.note ?? "", previous: record) { await reload() }
    }
  }

  private func monthSquare(_ date: HabitDay, available: Bool, planned: Bool,
                           done: Bool, partial: Bool, selected: Bool) -> some View {
    let accent = Color.accentColor
    let fill = done ? accent : partial ? accent.opacity(0.26)
      : Color.secondary.opacity(available ? 0.12 : planned ? 0.055 : 0)
    return Text(String(date.monthDay))
      .font(.caption.monospacedDigit().weight(date.id == today.id ? .bold : .medium))
      .foregroundStyle(done ? Color.white : available ? Color.primary : Color.secondary.opacity(0.55))
      .frame(maxWidth: .infinity, minHeight: 32)
      .background(fill, in: RoundedRectangle(cornerRadius: 6))
      .overlay(RoundedRectangle(cornerRadius: 6)
        .strokeBorder(selected ? Color.primary : date.id == today.id ? accent : .clear,
                      lineWidth: selected ? 2 : 1))
      .contentShape(Rectangle())
  }

  private func action(_ habit: HabitWithStats, _ date: HabitDay) -> some View {
    let record = entries[habit.id]?[date.id]
    let done = record?.completed == true
    let available = date.scheduled(habit) && (allowFuture || date.id <= today.id)
    let target = record?.targetAtCheckin ?? habit.targetValue
    let value = record?.value ?? 0
    return Button {
      guard allowFuture || date.id <= today.id else { futureNotice = UUID(); return }
      guard available else { return }
      if habit.kind == "boolean" { numericSelection = nil; adjust(habit, date, record, done ? 0 : target) }
      else { numericSelection = HabitNumberSelection.toggle(numericSelection, habitId: habit.id, day: date) }
    } label: {
      if monthly {
        monthSquare(date, available: available, planned: date.scheduled(habit),
                    done: done, partial: value > 0, selected: numericSelection?.habitId == habit.id && numericSelection?.day == date)
      } else {
        Group {
          if !available { Text("–") }
          else if habit.kind == "boolean" { Image(done ? "Nav-Done" : "Nav-Empty") }
          else if weekly { Text(value, format: .number).minimumScaleFactor(0.6) }
          else {
            let unit = habit.kind == "count" && habit.unit.isEmpty ? "次" : habit.unit
            Text("\(value, specifier: "%g")/\(target, specifier: "%g") \(unit)")
              .monospacedDigit().minimumScaleFactor(0.7).frame(width: 88)
          }
        }.font(.subheadline.weight(.medium)).lineLimit(1)
          .frame(minWidth: 34, maxWidth: weekly ? .infinity : nil, minHeight: 36)
          .foregroundStyle(available ? Color.accentColor : .secondary)
          .background(Color.accentColor.opacity(done ? 0.18 : available ? 0.055 : 0), in: RoundedRectangle(cornerRadius: 10))
          .padding(.horizontal, 1).frame(minHeight: 44).contentShape(Rectangle())
      }
    }.buttonStyle(.plain)
      .accessibilityLabel(Text(date.date, format: .dateTime.month().day().weekday()) + Text(" \(habit.title)"))
      .accessibilityValue(habit.kind == "boolean" ? (done ? Text("已完成") : Text("未完成")) : Text("\(value, specifier: "%g") \(habit.unit)"))
      .contextMenu {
        if available && loadedPeriod == periodKey {
          if habit.kind != "boolean" {
            Button("填入目标值") { adjust(habit, date, record, target) }
          }
          if habit.kind != "boolean" && value > 0 {
            Button("减一") { adjust(habit, date, record, HabitEntryInput.decrement(value)) }
          }
          Button("编辑打卡") {
            numericSelection = !daily ? HabitNumberSelection(habitId: habit.id, day: date) : nil
            checkingDay = date
            checkingHabit = habit
          }
        }
      }
      .disabled((!available && (allowFuture || date.id <= today.id)) || loading || loadedPeriod != periodKey || pending.contains(habit.id) || editMode.isEditing)
  }
}


private struct HabitFutureNotice: ViewModifier {
  @Binding var token: UUID?

  func body(content: Content) -> some View {
    content.overlay(alignment: .bottom) {
      if let current = token {
        Text("还没到这一天，暂时不能打卡")
          .font(.subheadline.weight(.medium)).foregroundStyle(.white)
          .padding(.horizontal, 16).padding(.vertical, 12)
          .background(Color.yishankanban(hex: "363b3a").opacity(0.94), in: Capsule())
          .padding(.bottom, 12)
          .allowsHitTesting(false)
          .task(id: current) {
            try? await Task.sleep(nanoseconds: 2_300_000_000)
            if !Task.isCancelled && token == current { token = nil }
          }
      }
    }
  }
}

private struct HabitNumberDraft {
  let habit: HabitWithStats
  let date: HabitDay
  let record: HabitCheckin?
}

private struct HabitNumberField: View {
  let draft: HabitNumberDraft
  let cancel: () -> Void
  let save: (Double) -> Void
  @State private var input: String
  @FocusState private var focused: Bool

  init(draft: HabitNumberDraft, cancel: @escaping () -> Void, save: @escaping (Double) -> Void) {
    self.draft = draft
    self.cancel = cancel
    self.save = save
    _input = State(initialValue: draft.record.map { HabitEntryInput.text($0.value) } ?? "")
  }

  var body: some View {
    let value = HabitEntryInput.parse(input)
    return HStack(spacing: 0) {
      Button(action: cancel) {
        Image("Nav-Close").frame(width: 44, height: 44).contentShape(Rectangle())
      }.accessibilityLabel("取消")
      TextField("完成值", text: $input)
        .keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
        .multilineTextAlignment(.center).focused($focused).frame(width: 88, height: 44)
        .onSubmit { if let value { save(value) } }
        .onAppear { focused = true }
      Button { if let value { save(value) } } label: {
        Image("Nav-CheckOutlined").frame(width: 44, height: 44).contentShape(Rectangle())
      }.accessibilityLabel("保存").disabled(value == nil)
    }
  }
}

private struct HabitCountButtons<Content: View>: View {
  let value: Double
  let change: (Double) -> Void
  @ViewBuilder let content: () -> Content

  var body: some View {
    HStack(spacing: 0) {
      Button { change(HabitEntryInput.decrement(value)) } label: {
        Text("−").font(.title2.weight(.medium)).frame(width: 44, height: 44).contentShape(Rectangle())
      }.disabled(value <= 0).accessibilityLabel("减一")
      content()
      Button { change(value + 1) } label: {
        Image("Nav-PlusOutlined").frame(width: 44, height: 44).contentShape(Rectangle())
      }.accessibilityLabel("加一")
    }.buttonStyle(.borderless)
  }
}

private struct HabitHistoryView: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let habit: HabitWithStats
  let range: IOSHabitStatisticsRange
  @Environment(\.dismiss) private var dismiss
  @AppStorage("ios.calendar.monday") private var monday = false
  @AppStorage("ios.habits.monthly") private var monthly = false
  @State private var anchor = Date()
  @State private var today = HabitDay(Date())
  @State private var futureNotice: UUID?
  private var allowFuture: Bool { model.allowFutureHabitCheckins }
  private struct Selection {
    let day: HabitDay
    let habit: HabitWithStats
    let checkin: HabitCheckin?
  }
  @State private var selected: Selection?
  @State private var page: HabitPage?
  @State private var loaded = ""
  @State private var retry = 0
  @State private var filter = 0

  @State private var overviewPage: HabitPage?
  private var recent: [HabitDay] {
    (-6...0).compactMap { offset in
      Calendar.current.date(byAdding: .day, value: offset, to: today.date).map { HabitDay($0) }
    }
  }
  private var days: [HabitDay] { HabitDay.period(anchor, monthly: monthly, monday: monday) }
  private var key: String {
    "\(days.first?.id ?? "")|\(monthly)|\(model.habitListRevision)|\(model.lockedFocusProjects)|\(retry)"
  }

  var body: some View {
    NavigationStack {
      List {
        if let summary = overviewPage?.habits.first {
          HStack(spacing: 16) {
            ZStack {
              Circle().stroke(.secondary.opacity(0.12), lineWidth: 7)
              Circle().trim(from: 0, to: summary.statisticsCompletionRate)
                .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 7, lineCap: .round))
                .rotationEffect(.degrees(-90))
              Text(summary.statisticsCompletionRate, format: .percent.precision(.fractionLength(0))).font(.headline)
            }.frame(width: 74, height: 74)
            VStack(alignment: .leading, spacing: 6) {
              Text(LocalizedStringKey(range.title)).font(.headline)
              Text(range.summary(for: summary)).font(.caption).foregroundStyle(.secondary)
              Text("连续 \(summary.currentStreak) 天 · 最长 \(summary.longestStreak) 天").font(.subheadline)
            }
          }.padding(.vertical, 6)
          HStack {
            Text("近7天").font(.caption).foregroundStyle(.secondary)
            ForEach(recent) { date in
              let done = overviewPage?.checkins.contains { $0.date == date.id && $0.completed } == true
              Button {
                selected = Selection(day: date, habit: summary, checkin: overviewPage?.checkins.first { $0.date == date.id })
              } label: {
                Text(String(date.monthDay)).font(.caption.bold()).frame(maxWidth: .infinity, minHeight: 36)
                  .background(Color.accentColor.opacity(done ? 0.22 : 0), in: Circle())
              }.buttonStyle(.borderless).disabled(!date.scheduled(summary) || loaded != key)
            }
          }
        }
        Picker("打卡记录", selection: $monthly) {
          Text("周").tag(false)
          Text("月").tag(true)
        }.pickerStyle(.segmented)
        HStack {
          Button("上一期") { move(-1) }
          Spacer()
          DatePicker("日期", selection: $anchor, in: ...(allowFuture ? Date.distantFuture : Date()), displayedComponents: .date).labelsHidden()
          Spacer()
          Button("下一期") { move(1) }.disabled(!allowFuture && (days.last?.id ?? "") >= today.id)
        }.buttonStyle(.borderless)
        Picker("状态", selection: $filter) {
          Text("全部").tag(0)
          Text("已完成").tag(1)
          Text("未完成").tag(2)
        }.pickerStyle(.segmented)
        if loaded != key { ProgressView() }
        else if let page, let current = page.habits.first(where: { $0.id == habit.id }) {
          records(current, page)
        } else { Button("重试") { retry += 1 } }
      }
      .navigationTitle(habit.title).detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if model.checkinHistoryDate(for: habit.id, redo: false) != nil ||
              model.checkinHistoryDate(for: habit.id, redo: true) != nil {
            AppMenu { HabitHistoryActions(model: model, habitId: habit.id) } label: {
              Image("Nav-MoreIcon")
            }.accessibilityLabel("打卡记录")
          }
        }
        ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
      }
      .onChange(of: allowFuture) { allowed in
        futureNotice = nil
        if !allowed {
          if anchor > Date() { anchor = Date() }
          if let entry = selected, entry.day.id > today.id { selected = nil }
        }
      }
      .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in today = HabitDay(Date()); retry += 1 }
      .task(id: "\(today.id)|\(model.habitListRevision)|\(retry)") {
        let result = try? await model.habitHistory(habit, days: recent, range: range)
        if !Task.isCancelled { overviewPage = result }
      }
      .task(id: key) {
        let token = key
        let result = try? await model.habitHistory(habit, days: days)
        guard !Task.isCancelled, token == key else { return }
        page = result
        loaded = token
      }
      .modifier(HabitFutureNotice(token: $futureNotice))
      .disabled(selected != nil)
      .interactiveDismissDisabled(selected != nil)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if let entry = selected {
          HabitInlineEditor(model: model, habit: entry.habit, day: entry.day, checkin: entry.checkin) {
            selected = nil
            retry += 1
          }.padding(.horizontal).background(.regularMaterial)
        }
      }
    }
  }

  private func move(_ offset: Int) {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .current
    if let date = cal.date(byAdding: monthly ? .month : .weekOfYear, value: offset, to: anchor) {
      anchor = allowFuture ? date : min(date, Date())
    }
  }

  private func selectRecord(_ day: HabitDay, _ current: HabitWithStats, _ checkin: HabitCheckin?) {
    guard allowFuture || day.id <= today.id else { futureNotice = UUID(); return }
    guard day.scheduled(current) else { return }
    selected = Selection(day: day, habit: current, checkin: checkin)
  }

  @ViewBuilder private func records(_ current: HabitWithStats, _ page: HabitPage) -> some View {
    let byDate = Dictionary(uniqueKeysWithValues: page.checkins.filter { $0.habitId == current.id }.map { ($0.date, $0) })
    let visible = days.filter { day in
      let entry = byDate[day.id]
      let planned = day.scheduled(current)
      if filter == 1 { return entry?.completed == true }
      if filter == 2 { return planned && day.id <= today.id && entry?.completed != true }
      return planned || (entry?.value ?? 0) > 0 || !(entry?.note ?? "").isEmpty
    }
    if monthly {
      let offset = (Int(days.first?.weekday ?? 0) + (monday ? 6 : 0)) % 7
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 7), spacing: 3) {
        ForEach(HabitDay.period(anchor, monthly: false, monday: monday)) { date in
          Text(date.date, format: .dateTime.weekday(.narrow)).font(.caption).foregroundStyle(.secondary)
        }
        ForEach(0..<offset, id: \.self) { _ in Color.clear.frame(height: 1) }
        ForEach(days) { day in
          let done = byDate[day.id]?.completed == true
          Button { selectRecord(day, current, byDate[day.id]) } label: {
            Text(String(day.monthDay)).font(.subheadline).frame(maxWidth: .infinity, minHeight: 38)
              .background(Color.accentColor.opacity(done ? 0.22 : 0), in: Circle())
              .overlay(Circle().stroke(day.id == today.id ? Color.accentColor : .clear))
          }.buttonStyle(.borderless).disabled((allowFuture || day.id <= today.id) && !day.scheduled(current)).opacity(!allowFuture && day.id > today.id ? 0.45 : 1)
            .opacity(filter == 0 || visible.contains(day) ? 1 : 0.3)
        }
      }
    }
    if visible.isEmpty { Text("暂无记录").foregroundStyle(.secondary) }
    ForEach(visible) { day in
      let record = byDate[day.id]
      Button { selectRecord(day, current, byDate[day.id]) } label: {
        VStack(alignment: .leading, spacing: 4) {
          HStack {
            Image(record?.completed == true ? "Nav-Done" : "Nav-Empty")
            Text(day.date, format: .dateTime.month().day().weekday())
            Spacer()
            if current.kind != "boolean" {
              Text("\(String(format: "%g", record?.value ?? 0)) / \(String(format: "%g", record?.targetAtCheckin ?? current.targetValue)) \(current.unit)")
            }
          }
          if let note = record?.note, !note.isEmpty { Text(note).font(.caption).foregroundStyle(.secondary) }
        }
      }.disabled((allowFuture || day.id <= today.id) && !day.scheduled(current)).opacity(!allowFuture && day.id > today.id ? 0.45 : 1)
    }
  }
}

private struct HabitInlineEditor: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  // Freeze the displayed record and target until save, even during a sync refresh.
  @State private var habit: HabitWithStats
  @State private var day: HabitDay
  @State private var checkin: HabitCheckin?
  @State private var input: String
  @State private var note: String
  @State private var saving = false
  @State private var failed = false
  @State private var confirming = false
  @FocusState private var focused: Bool
  let close: () -> Void

  init(model: YishanKanbanWorkspaceModel, habit: HabitWithStats, day: HabitDay,
       checkin: HabitCheckin?, close: @escaping () -> Void) {
    self.model = model
    _habit = State(initialValue: habit)
    _day = State(initialValue: day)
    _checkin = State(initialValue: checkin)
    _input = State(initialValue: checkin.map { HabitEntryInput.text($0.value) } ?? (habit.kind == "boolean" ? "0" : ""))
    _note = State(initialValue: checkin?.note ?? "")
    self.close = close
  }

  private var target: Double { checkin?.targetAtCheckin ?? habit.targetValue }
  private var value: Double? { HabitEntryInput.parse(input) }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Divider()
      HStack {
        Spacer()
        if habit.kind == "boolean" {
          Toggle("已完成", isOn: Binding(get: { (value ?? 0) > 0 },
            set: { input = HabitEntryInput.text($0 ? target : 0) })).fixedSize()
        } else {
          HabitCountButtons(value: value ?? 0) { next in
            input = HabitEntryInput.text(next)
          } content: {
            valueField.frame(maxWidth: 72)
          }
          Button { input = HabitEntryInput.text(target) } label: {
            Text("/ \(target, specifier: "%g") \(habit.unit)").font(.subheadline)
          }.accessibilityLabel("填入目标值")
        }
      }
      TextField("备注（可选）", text: $note, axis: .vertical)
        .lineLimit(1...3).textFieldStyle(.roundedBorder)
      HStack(spacing: 16) {
        if let checkin, checkin.value > 0 || !checkin.note.isEmpty {
          Button("清除记录", role: .destructive) { confirming = true }
            .confirmationDialog(day.id, isPresented: $confirming, titleVisibility: .visible) {
              Button("清除记录", role: .destructive) { save(value: 0, note: "") }
            }
        }
        Spacer()
        Button("取消") { close() }
        Button("保存") { if let value { save(value: value, note: note) } }
          .buttonStyle(.borderedProminent).disabled(value == nil)
      }.font(.subheadline).frame(minHeight: 44)
    }.buttonStyle(.borderless).disabled(saving)
      .overlay(alignment: .bottom) {
        if failed {
          Text("打卡未保存，请刷新后重试").font(.caption.bold())
            .padding(10).background(.regularMaterial, in: Capsule())
            .allowsHitTesting(false)
            .task {
              try? await Task.sleep(nanoseconds: 2_500_000_000)
              if !Task.isCancelled { failed = false }
            }
        }
      }
      .onAppear { focused = habit.kind != "boolean" }
  }

  private var valueField: some View {
    TextField("完成值", text: $input)
      .keyboardType(.decimalPad).focused($focused).multilineTextAlignment(.center)
      .textFieldStyle(.roundedBorder)
  }

  private func save(value: Double, note: String) {
    guard !saving else { return }
    saving = true
    Task {
      if await model.setHabitCheckin(habit, day: day, value: value,
        note: note.trimmingCharacters(in: .whitespacesAndNewlines), previous: checkin) { close() } else { failed = true }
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

  init(model: YishanKanbanWorkspaceModel, habit: HabitWithStats?, projects: [Project], defaultProject: String?,
       presented: Binding<Bool>) {
    self.model = model
    self.habit = habit
    self.projects = projects
    _presented = presented
    _title = State(initialValue: habit?.title ?? "")
    _kind = State(initialValue: habit?.kind ?? "boolean")
    _targetValue = State(initialValue: habit?.targetValue ?? 1)
    _unit = State(initialValue: habit?.unit ?? "")
    _projectId = State(initialValue: habit?.projectId ?? defaultProject ?? "")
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
          AppSelect("执行方式", selection: $kind,
            options: [("boolean", "每日一次"), ("count", "每日计数"), ("duration", "每日计量")])
          if kind != "boolean" {
            TextField("目标值", value: $targetValue, format: .number)
            if kind == "duration" {
              TextField("计量单位", text: $unit)
            }
          }
          AppSelect("所属项目", selection: $projectId,
            options: [("", "不关联项目")] + projects.map { ($0.id, $0.title) }, dot: { id in projects.first { $0.id == id }.map { Color.yishankanban(hex: $0.color) } ?? .clear })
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
      .navigationTitle(habit == nil ? "添加习惯" : "编辑习惯").detailTitleStyle()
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

private struct FocusDrilldown: Identifiable {
  let id = UUID()
  let projects: [String]
  let unassigned: Bool
  let start, last: Date
  let title: String
  var sessionsOnly = false
}

private struct ReportCalendar: View {
  struct Day: Identifiable {
    let id: Date
    let value: Double
    let description: String
  }
  let daily: [Day]
  let monday: Bool
  let open: (Date) -> Void
  @Environment(\.locale) private var locale

  private var weekdays: [String] {
    var calendar = Calendar(identifier: .gregorian)
    calendar.locale = locale
    let names = calendar.veryShortStandaloneWeekdaySymbols
    return (0..<7).map { names[($0 + (monday ? 1 : 0)) % 7] }
  }

  private func cell(_ day: Day, peak: Double) -> some View {
    let level = FocusReport.intensity(day.value, peak: peak)
    let color = level == 0 ? Color.secondary.opacity(0.08) : Color.accentColor.opacity(Double(level) * 0.23)
    return Button { open(day.id) } label: {
      Text(day.id, format: .dateTime.day()).font(.caption.monospacedDigit())
        .frame(maxWidth: .infinity, minHeight: 34)
        .background(color, in: RoundedRectangle(cornerRadius: 6))
    }.buttonStyle(.plain).disabled(level == 0)
      .accessibilityLabel(Text(day.id, format: .dateTime.year().month().day()))
      .accessibilityValue(Text(verbatim: day.description))
  }

  private func month(_ days: [Day], peak: Double) -> some View {
    let first = days.first?.id ?? Date()
    let offset = (Calendar.current.component(.weekday, from: first) + (monday ? 5 : 6)) % 7
    return VStack(alignment: .leading) {
      Text(first, format: .dateTime.year().month()).font(.subheadline.bold())
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 7), spacing: 4) {
        ForEach(0..<7, id: \.self) { index in
          Text(verbatim: weekdays[index]).font(.caption).foregroundStyle(.secondary)
        }
        ForEach(0..<offset, id: \.self) { _ in Color.clear.frame(height: 34) }
        ForEach(days) { day in cell(day, peak: peak) }
      }
    }
  }

  var body: some View {
    let peak = daily.map(\.value).max() ?? 0
    let calendar = Calendar(identifier: .gregorian)
    let months = Dictionary(grouping: daily) { calendar.dateInterval(of: .month, for: $0.id)?.start ?? $0.id }
    ScrollView(.horizontal, showsIndicators: true) {
      HStack(alignment: .top, spacing: 18) {
        ForEach(months.keys.sorted(), id: \.self) { key in
          month(months[key] ?? [], peak: peak).frame(width: 264)
        }
      }.padding(.bottom, 8)
    }
    #if os(iOS)
    .background(StatisticsCalendarMarker())
    #endif
  }
}

#if os(iOS)
// Measure the live calendar row in window coordinates, including when List scrolls.
@MainActor private final class StatisticsCalendarArea: ObservableObject {
  weak var marker: UIView?
}

private struct StatisticsCalendarMarker: UIViewRepresentable {
  @EnvironmentObject private var area: StatisticsCalendarArea
  func makeUIView(context: Context) -> UIView {
    let view = UIView()
    view.isUserInteractionEnabled = false
    return view
  }
  func updateUIView(_ view: UIView, context: Context) { area.marker = view }
}

// Observe horizontal pans without putting a SwiftUI drag gesture on List's controls.
// The nearest scroll view owns the gesture when scrolling a calendar horizontally.
private struct PagePan {
  let startY: CGFloat
  let height: CGFloat
  let dx: CGFloat
  let dy: CGFloat
  let velocity: CGFloat
  let state: UIGestureRecognizer.State

  var tracking: Bool { state == .began || state == .changed }
  var release: CGFloat {
    state == .ended ? PagePanMotion.release(dx: dx, dy: dy, velocity: velocity) : 0
  }
}

private struct SettingsEdgePaging: ViewModifier {
  let advance: (Int) -> Void
  @State private var probe = Probe()
  @State private var gesture = SettingsEdgeGesture()
  @State private var start: CGPoint?
  @State private var direction = 0

  // Resolve the native list under the finger without replacing its scroll delegate.
  private struct Marker: UIViewRepresentable {
    let probe: Probe
    func makeUIView(context: Context) -> Probe {
      probe.isUserInteractionEnabled = false
      return probe
    }
    func updateUIView(_ uiView: Probe, context: Context) {}
  }

  private final class Probe: UIView {
    weak var list: UIScrollView?

    func locate(_ point: CGPoint) {
      list = nil
      guard let window else { return }
      var node = window.hitTest(convert(point, to: window), with: nil)
      while let view = node {
        if view is UISegmentedControl || view is UISlider || view is UITextField { return }
        if let scroll = view as? UIScrollView {
          if !scroll.alwaysBounceHorizontal && scroll.contentSize.width <= scroll.bounds.width + 1 {
            list = scroll
          }
          return
        }
        node = view.superview
      }
    }

    func atEdge(_ direction: Int) -> Bool {
      guard let list, list.window != nil else { return false }
      if direction < 0 { return list.contentOffset.y <= -list.adjustedContentInset.top + 2 }
      return list.contentOffset.y + list.bounds.height >= list.contentSize.height + list.adjustedContentInset.bottom - 2
    }
  }

  func body(content: Content) -> some View {
    content.background(Marker(probe: probe))
      .simultaneousGesture(DragGesture(minimumDistance: 10)
        .onChanged { value in
          let delta = value.translation
          let time = value.time.timeIntervalSinceReferenceDate
          if start != value.startLocation {
            start = value.startLocation
            probe.locate(value.startLocation)
            direction = delta.height < 0 ? 1 : -1
            gesture = SettingsEdgeGesture()
          }
          let point = CGPoint(x: delta.width, y: delta.height)
          if gesture.move(point, direction: direction, atEdge: probe.atEdge(direction), time: time) {
            advance(direction)
            // A further pause must be measured against the newly displayed list.
            start = nil
          }
        }
        .onEnded { _ in reset() })
      .onDisappear { reset() }
  }

  private func reset() {
    start = nil
    gesture = SettingsEdgeGesture()
  }
}

private struct HorizontalPagePan: UIViewRepresentable {
  var area: StatisticsCalendarArea? = nil
  var cancelTaps = false
  let move: (PagePan) -> Void

  final class Observer: UIView, UIGestureRecognizerDelegate {
    weak var area: StatisticsCalendarArea?
    var move: ((PagePan) -> Void)?
    private var startY: CGFloat = 0
    fileprivate lazy var pan: UIPanGestureRecognizer = {
      let recognizer = UIPanGestureRecognizer(target: self, action: #selector(didPan))
      recognizer.cancelsTouchesInView = false
      recognizer.delaysTouchesEnded = false
      recognizer.maximumNumberOfTouches = 1
      recognizer.delegate = self
      return recognizer
    }()

    override func didMoveToWindow() {
      super.didMoveToWindow()
      pan.view?.removeGestureRecognizer(pan)
      window?.addGestureRecognizer(pan)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
      guard bounds.contains(touch.location(in: self)), window?.rootViewController?.presentedViewController == nil else { return false }
      startY = touch.location(in: self).y
      if let calendar = area?.marker, calendar.window === window,
         calendar.bounds.insetBy(dx: -48, dy: -6).contains(touch.location(in: calendar)) { return false }
      var node = touch.view
      while let view = node {
        if view is UISegmentedControl || view is UITextField || view is UISlider { return false }
        if let scroll = view as? UIScrollView {
          return !scroll.alwaysBounceHorizontal && scroll.contentSize.width <= scroll.bounds.width + 1
        }
        node = view.superview
      }
      return area == nil
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      let velocity = pan.velocity(in: self)
      return abs(velocity.x) > abs(velocity.y) * 1.6
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    @objc private func didPan() {
      let delta = pan.translation(in: self)
      move?(PagePan(startY: startY, height: bounds.height, dx: delta.x, dy: delta.y,
                    velocity: pan.velocity(in: self).x, state: pan.state))
    }
  }

  func makeUIView(context: Context) -> Observer {
    let observer = Observer()
    observer.isUserInteractionEnabled = false
    return observer
  }
  func updateUIView(_ view: Observer, context: Context) {
    view.area = area
    view.pan.cancelsTouchesInView = cancelTaps
    view.move = move
  }
  static func dismantleUIView(_ view: Observer, coordinator: ()) { view.move = nil }
}
#endif

private extension View {
  @ViewBuilder func compactNoteSections() -> some View {
    #if os(iOS)
    if #available(iOS 17, *) { self.listSectionSpacing(0) }
    else { self }
    #else
    self
    #endif
  }

  @ViewBuilder func statisticsListLayout() -> some View {
    #if os(iOS)
    if #available(iOS 17, *) {
      self.listSectionSpacing(10)
        .contentMargins(.top, 10, for: .scrollContent)
        .contentMargins(.horizontal, 16, for: .scrollContent)
        .contentMargins(.bottom, 96, for: .scrollContent)
    } else {
      self.safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: 96).allowsHitTesting(false) }
    }
    #else
    self
    #endif
  }
}

private struct StatisticsSegments<Value: Hashable>: View {
  let label: LocalizedStringKey
  @Binding var selection: Value
  let options: [(Value, LocalizedStringKey)]

  var body: some View {
    HStack(spacing: 2) {
      ForEach(options.indices, id: \.self) { index in
        let option = options[index]
        let selected = selection == option.0
        Button { selection = option.0 } label: {
          Text(option.1).font(.subheadline.weight(selected ? .semibold : .regular))
            .foregroundStyle(selected ? Color.accentColor : Color.primary)
            .frame(maxWidth: .infinity, minHeight: 32)
            .background(selected ? Color.accentColor.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 7))
            .padding(.vertical, 6).contentShape(Rectangle())
        }.buttonStyle(.borderless).accessibilityAddTraits(selected ? .isSelected : [])
      }
    }.accessibilityElement(children: .contain).accessibilityLabel(label)
      .listRowInsets(EdgeInsets(top: 0, leading: 12, bottom: 0, trailing: 12))
  }
}

private struct StatisticsDisclosure: DisclosureGroupStyle {
  func makeBody(configuration: Configuration) -> some View {
    Button { configuration.isExpanded.toggle() } label: {
      HStack {
        configuration.label.foregroundStyle(.primary)
        Spacer()
        Image(configuration.isExpanded ? "Nav-DownOutlined" : "Nav-RightOutlined")
      }.frame(minHeight: 34).contentShape(Rectangle())
    }.buttonStyle(.borderless)
    if configuration.isExpanded { configuration.content }
  }
}

private struct TaskHeatmap: View {
  let query: TaskReportQuery
  let days: [IOSTaskReport.Day]
  let monday: Bool
  let open: (Bool, Int) -> Void
  @State private var completed = true
  @State private var expanded = false

  var body: some View {
    DisclosureGroup("任务热力图", isExpanded: $expanded) {
      if expanded {
        StatisticsSegments(label: "统计指标", selection: $completed, options: [(false, "新增"), (true, "完成")])
        let daily = query.buckets(days, unit: 0, monday: monday).map { item in
          let count = completed ? item.completed : item.created
          let label = completed ? String(localized: "完成") : String(localized: "新增")
          return ReportCalendar.Day(id: query.boundaries[item.id], value: Double(count), description: label + " " + String(count))
        }
        ReportCalendar(daily: daily, monday: monday) { date in
          if let index = daily.firstIndex(where: { $0.id == date }) { open(completed, index) }
        }
        Text("颜色越深，数量越多。点按日期查看任务。").font(.caption).foregroundStyle(.secondary)
      }
    }
  }
}

private struct FocusHeatmap: View {
  let daily: [FocusReport.Bucket]
  let sessions: Bool
  let monday: Bool
  let open: (Date) -> Void
  private func value(_ day: FocusReport.Bucket) -> Double {
    sessions ? Double(day.sessions) : day.minutes
  }

  var body: some View {
    let values = daily.map(value)
    let peak = values.max() ?? 0
    VStack(alignment: .leading, spacing: 10) {
      LabeledContent("活跃天数", value: "\(values.filter { $0 > 0 }.count)/\(daily.count)")
      LabeledContent("单日最高", value: peak.formatted(.number.precision(.fractionLength(0...1))) +
        (sessions ? " " + String(localized: "次") : " min"))
      DisclosureGroup("推进热力图") {
        ReportCalendar(daily: daily.map { day in
          ReportCalendar.Day(id: day.id, value: value(day),
            description: day.minutes.formatted() + " min · " + String(day.sessions) + " " + String(localized: "次"))
        }, monday: monday, open: open)
        Text("颜色越深，数值越高。点按日期查看推进明细。").font(.caption).foregroundStyle(.secondary)
      }
    }
  }
}

private struct StatisticsProjectPicker: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var projects: [String]
  var compact = false
  @State private var draft = Set<String>()
  @State private var editing = false
  private var candidates: [Project] {
    model.visibleProjects.filter { !model.lockedFocusProjects.contains($0.id) }
  }

  var body: some View {
    Button {
      draft = Set(projects)
      editing = true
    } label: {
      if compact {
        Label(projects.isEmpty ? String(localized: "项目") : String(localized: "项目") + " (\(projects.count))",
              image: "Nav-FilterActive").lineLimit(1)
      } else {
        LabeledContent("项目", value: projects.isEmpty ? String(localized: "全部") :
        candidates.filter { projects.contains($0.id) }.map(\.title).joined(separator: "、"))
        .lineLimit(2)
      }
    }
    .sheet(isPresented: $editing) {
      NavigationStack {
        List {
          Button { draft.removeAll() } label: {
            AppMenuRow(title: "全部", dot: .clear, selected: draft.isEmpty)
          }
          ForEach(candidates, id: \.id) { item in
            Button {
              if !draft.insert(item.id).inserted { draft.remove(item.id) }
            } label: {
              AppMenuRow(title: item.title, dot: Color.yishankanban(hex: item.color),
                selected: draft.contains(item.id), literal: true)
            }.accessibilityAddTraits(draft.contains(item.id) ? .isSelected : [])
          }
          if model.canLoadMoreProjects { Button("更多项目") { Task { try? await model.loadMoreProjects() } } }
        }.navigationTitle("项目").detailTitleStyle()
          .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("取消") { editing = false } }
            ToolbarItem(placement: .confirmationAction) {
              Button("完成") {
                projects = draft.intersection(candidates.map(\.id)).sorted()
                editing = false
              }
            }
          }
      }
    }
    .onChange(of: candidates.map(\.id)) { ids in
      let valid = projects.filter(Set(ids).contains)
      if valid != projects { projects = valid }
    }
  }
}

private struct ReportFilters: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var projects: [String]
  @Binding var days: Int
  @Binding var from: Date
  @Binding var through: Date
  let today: Date
  var showPeriod = true

  var scope: Binding<String>?
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Section {
      let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 8))
      layout {
        if showPeriod {
          AppSelect("统计时间范围", selection: $days,
            options: [(1, "今天"), (NaturalReportPeriod.thisWeek.rawValue, "本周"), (NaturalReportPeriod.lastWeek.rawValue, "上周"), (NaturalReportPeriod.thisMonth.rawValue, "本月"), (NaturalReportPeriod.lastMonth.rawValue, "上月"), (7, "近7天"), (30, "近30天"), (365, "近365天"), (0, "自定义")], compact: true)
        }
        if let scope {
          AppSelect("任务类型", selection: scope,
            options: [("", "全部任务"), ("ordinary", "普通任务"), ("recurring", "重复任务")], compact: true)
        }
        if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
        StatisticsProjectPicker(model: model, projects: $projects, compact: true)
      }.labelsHidden().buttonStyle(.borderless).font(.subheadline)
        .lineLimit(1).minimumScaleFactor(0.75)
      if showPeriod {
        if days == 0 {
          let earliest = Calendar.current.civilBoundary(adding: -364, to: today) ?? today
          DatePicker("从", selection: $from, in: earliest...max(earliest, through), displayedComponents: .date)
          DatePicker("至", selection: $through, in: min(today, Calendar.current.startOfDay(for: from))...today, displayedComponents: .date)
        }
      }
    }
  }
}

private struct TaskReportSelection: Identifiable {
  let id = UUID()
  let title, metric: String
  let bounds: [String]
  let bucket, group, dimension: String
}

// Only navigation metadata survives the trip. Re-read rows using current access.
private struct StatisticsReturn {
  let generation: UInt64
  let focused: Set<String>
  let locked: [String]
  let days: Int
  let from, through: Date
  let projects: [String]
  let mode, scope, search, metric: String
  let descending: Bool
  let unit: Int
  let selection: TaskReportSelection
  let cardID: String
  let depth: Int
  let bounds: [String]

  @MainActor func valid(_ model: YishanKanbanWorkspaceModel) -> Bool {
    generation == model.workspaceCacheGeneration && focused == model.projectFocusIds &&
      locked == model.lockedFocusProjects && Set(projects).isSubset(of: model.visibleProjects.map(\.id))
  }
}

@MainActor private final class StatisticsNavigation: ObservableObject {
  var pending: StatisticsReturn?
  var away: StatisticsReturn?
  var restore: StatisticsReturn?
}

private struct TaskReportDetails: View {
  let anchor: StatisticsReturn?
  let locate: (String, Int) -> Void
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let query: TaskReportQuery
  let selection: TaskReportSelection
  @Environment(\.dismiss) private var dismiss
  @State private var rows: [IOSTaskReport.Row] = []
  @State private var cursor: IOSTaskReport.Cursor?
  @State private var loading = false
  @State private var failed = false
  @State private var selected: BoardCard?
  @State private var unavailable = false
  @State private var page = 0
  @State private var seen = Set<String>()
  @State private var loadedPage = -1
  @State private var restored = false

  var body: some View {
    NavigationStack {
      ScrollViewReader { proxy in
        List {
          ForEach(rows) { row in
            Button {
              Task {
                let generation = model.workspaceCacheGeneration
                guard let card = await model.resolveReferenceCard(targetType: "card", targetId: row.id),
                      card.id == row.id, card.cardType == .task, generation == model.workspaceCacheGeneration else {
                  unavailable = true
                  return
                }
                selected = card
              }
            } label: {
              VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: row.title.isEmpty ? String(localized: "未命名") : row.title).foregroundStyle(.primary)
                Text(verbatim: [row.project, statisticsBoardTitle(row.board)].filter { !$0.isEmpty }.joined(separator: " / "))
                HStack {
                  if row.generated { Text("自动生成") }
                  if let date = WorkspaceTime.parse(row.at) { Text(date.formatted(date: .abbreviated, time: .shortened)) }
                }
                if selection.metric == "review" {
                  if let raw = row.createdAt, let created = WorkspaceTime.parse(raw) {
                    LabeledContent("创建时间", value: created.formatted(date: .abbreviated, time: .shortened))
                  }
                  if let raw = row.dueAt, let due = WorkspaceTime.parse(raw) {
                    LabeledContent("截止时间", value: due.formatted(date: .abbreviated, time: .shortened))
                  }
                }
              }.font(.subheadline).foregroundStyle(.secondary)
            }
            .id(row.id)
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
              if row.board != "__YISHANKANBAN_INBOX__" && !row.project.isEmpty {
                Button("在项目中定位") { locate(row.id, rows.count) }.tint(.accentColor)
              }
            }
            .contextMenu {
              if row.board != "__YISHANKANBAN_INBOX__" && !row.project.isEmpty {
                Button("在项目中定位") { locate(row.id, rows.count) }
              }
            }
          }
          if loading { ProgressView() }
          else if failed { Button("重试") { page += 1 } }
          else if cursor != nil { Button("加载更多") { page += 1 } }
          else if rows.isEmpty { Text("暂无记录") }
        }
        .navigationTitle(selection.title)
        .toolbar { Button("关闭") { dismiss() } }
        .alert("卡片暂时无法打开，请刷新后重试。", isPresented: $unavailable) { Button("关闭") {} }
        .cardPresentation(selected, isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }),
          onDismiss: { rows = []; seen = []; cursor = nil; page += 1 }) {
            if let selected {
              CardDetailSheet(model: model, card: selected, kanbans: model.kanbans,
                presented: Binding(get: { self.selected != nil }, set: { if !$0 { self.selected = nil } }))
            }
          }
        .task(id: page) {
          guard loadedPage != page else { return }
          loading = true
          defer { if !Task.isCancelled { loading = false } }
          do {
            repeat {
              let result = try await model.taskReport(query, metric: selection.metric, bounds: selection.bounds,
                bucket: selection.bucket, group: selection.group, dimension: selection.dimension, before: cursor)
              try Task.checkCancellation()
              let fresh = (result.trend.items ?? []).filter { seen.insert($0.id).inserted }
              rows.append(contentsOf: fresh)
              cursor = result.trend.next
              guard let anchor, !restored, !fresh.isEmpty, cursor != nil, !seen.contains(anchor.cardID),
                    rows.count < anchor.depth + 50 else { break }
            } while true
            loadedPage = page
            if let anchor, !restored {
              restored = true
              await Task.yield()
              if seen.contains(anchor.cardID) { proxy.scrollTo(anchor.cardID, anchor: .center) }
            }
            failed = false
          } catch { if !Task.isCancelled { failed = true } }
        }
      }
    }
  }
}

private struct PeriodReportSection: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let query: TaskReportQuery
  let tasks: IOSTaskReport
  let focus: IOSPeriodFocus
  let habits: KernelClient.PeriodHabits
  let title, previousSpan: String
  let includesToday: Bool
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var expanded = false
  @State private var document: PeriodReportDocument?
  @State private var failed = false
  @State private var retry = 0

  var body: some View {
    Section {
      DisclosureGroup(isExpanded: $expanded) {
        if let document {
          Text(document.scope).font(.caption).foregroundStyle(.secondary)
          ForEach(document.lines.indices, id: \.self) { index in
            VStack(alignment: .leading, spacing: 4) {
              Text(document.lines[index].0).font(.caption).foregroundStyle(.secondary)
              Text(document.lines[index].1)
            }
          }
#if os(iOS)
          Button("复制 Markdown") { UIPasteboard.general.string = document.markdown }
#endif
          ShareLink(item: document.markdown) { Text("分享报告") }
        } else if failed {
          Button("重试") { failed = false; retry += 1 }
        } else {
          ProgressView()
        }
      } label: {
        Text(verbatim: title)
          .font(.subheadline)
          .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
          .minimumScaleFactor(0.75)
          .multilineTextAlignment(.leading)
      }
    }
    .task(id: expanded ? retry : -1) {
      guard expanded, document == nil else { return }
      let range = DateInterval(start: query.comparisons[1], end: query.comparisons[0])
      do {
        let review = try await model.taskReport(query, metric: "review", bounds: [query.windows[1], query.windows[0]])
        let groups = try await model.taskReport(query, dimension: "project")
        let breakdown = try await model.focusBreakdown(projects: query.projects, interval: range)
        try Task.checkCancellation()
        guard let quality = review.trend.review else { failed = true; return }
        let ids = model.scopedProjectIds(query.projects)
        let names = model.visibleProjects.filter { ids.contains($0.id) }.map(\.title)
        let projects = ids.isEmpty ? String(localized: "全部可见项目") :
          names.count == ids.count ? names.joined(separator: " / ") : String(localized: "所选范围")
        document = PeriodReportDocument.make(title: title, projects: projects, previousSpan: previousSpan,
          includesToday: includesToday, query: query, tasks: tasks, review: quality,
          groups: groups.trend.groups ?? [], focus: focus, breakdown: breakdown, habits: habits)
        failed = document == nil
      } catch {
        if !Task.isCancelled { failed = true }
      }
    }
  }
}

private struct TaskReportView<Overview: View>: View {
  let locateFromReport: () -> Void
  @ViewBuilder var overview: () -> Overview
  @EnvironmentObject private var navigation: StatisticsNavigation
  @State private var anchor: StatisticsReturn?
  @State private var initialized = false
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @AppStorage("ios.calendar.monday") private var monday = false
  @Binding var days: Int
  @Binding var from: Date
  @Binding var through: Date
  @State private var today = Calendar.current.startOfDay(for: Date())
  @Binding var projects: [String]
  @Binding var scope: String
  @State private var unit = 0
  @Binding var mode: String
  private var backlog: Bool { mode == "backlog" }
  private var dimension: String { mode == "project" || mode == "board" || mode == "tag" ? mode : "" }
  @State private var selection: TaskReportSelection?
  @State private var periodHabits: KernelClient.PeriodHabits?
  @State private var periodFocus: IOSPeriodFocus?
  @State private var query: TaskReportQuery?
  @State private var data: IOSTaskReport?
  @State private var credits: [IOSFocusBreakdown.Project] = []
  @State private var focusDetail: FocusDrilldown?
  @State private var search = ""
  @State private var metric = "completed"
  @State private var descending = true
  @State private var loaded = ""
  @State private var retry = 0
  private var interval: DateInterval? {
    FocusReport.range(days: days, from: from, through: through, now: today, monday: monday)
  }
  private var key: String {
    "\(projects):\(scope):\(mode):\(model.projectFocusIds.sorted()):\(model.lockedFocusProjects):\(days):\(interval?.description ?? ""):\(model.cardListRevision):\(model.habitListRevision):\(retry)"
  }

  private func counted(_ label: String, _ count: Int, _ metric: String, bounds: [String] = [],
                       bucket: String = "", group: String = "", peak: Int? = nil) -> some View {
    Button {
      selection = TaskReportSelection(title: label, metric: metric, bounds: bounds, bucket: bucket, group: group, dimension: dimension)
    } label: {
      HStack {
        Text(verbatim: label).foregroundStyle(.primary)
        Spacer()
        if let peak { ProgressView(value: Double(count), total: Double(max(1, peak))).frame(maxWidth: 120) }
        Text(verbatim: String(count)).monospacedDigit()
      }
      .contentShape(Rectangle())
    }.buttonStyle(.borderless).disabled(count == 0)
  }

  private func span(_ first: Date, _ last: Date) -> String {
    if first == last { return first.formatted(date: .abbreviated, time: .omitted) }
    return (first..<last).formatted(.interval.year().month(.abbreviated).day())
  }

  @ViewBuilder private func summary(_ report: IOSTaskReport, _ q: TaskReportQuery) -> some View {
    if mode == "overview" {
      if let periodFocus, let periodHabits {
        let unit = NaturalReportPeriod(rawValue: days)?.unit
        let name = unit == .weekOfYear ? String(localized: "周报") : unit == .month ? String(localized: "月报") : String(localized: "复盘报告")
        let last = q.calendar.date(byAdding: .day, value: -1, to: q.comparisons[0]) ?? q.comparisons[0]
        let prior = q.calendar.date(byAdding: .day, value: -1, to: q.comparisons[1]) ?? q.comparisons[1]
        PeriodReportSection(model: model, query: q, tasks: report, focus: periodFocus, habits: periodHabits,
          title: name + " · " + span(q.comparisons[1], last), previousSpan: span(q.comparisons[2], prior),
          includesToday: q.calendar.isDate(last, inSameDayAs: today)).id(key)
      }
      Section("当前任务") {
        counted(String(localized: "进行中"), report.started, "started")
        counted(String(localized: "重要卡片数"), report.important, "important")
        counted(String(localized: "过期卡片数"), report.overdue, "overdue")
        counted(String(localized: "重要过期卡片数"), report.importantOverdue, "importantOverdue")
        counted(String(localized: "累计完成"), report.totalCompletedCards, "totalCompletedCards")
      }
      let totals = [report.todayCompletedCards, report.weekCompletedCards, report.monthCompletedCards, report.yearCompletedCards]
      Section("同期完成对比") {
        ForEach(0..<3, id: \.self) { i in
          let last = q.calendar.date(byAdding: .day, value: -1, to: q.comparisons[i]) ?? q.comparisons[i]
          counted(span(q.comparisons[i+1], last), totals[i+1] - totals[i], "completed",
            bounds: [q.windows[i+1], q.windows[i]])
          if let value = periodFocus?.period(i) {
            Button {
              focusDetail = FocusDrilldown(projects: projects, unassigned: false, start: q.comparisons[i+1],
                last: last, title: span(q.comparisons[i+1], last))
            } label: {
              LabeledContent("推进") {
                Text("\(value.sessions) 次 · \(value.minutes.formatted(.number.precision(.fractionLength(0...1)))) 分钟")
              }
            }
          }
        }
        if periodFocus == nil || periodHabits == nil {
          Button("重新加载周期统计") { retry += 1 }
        } else if !scope.isEmpty {
          Text("任务类型筛选仅影响任务数量。").font(.caption).foregroundStyle(.secondary)
        }
      }
      if let habits = periodHabits, habits.habitCount > 0 {
        Section("本期习惯") {
          LabeledContent("完成率", value: TaskReportQuery.rate(Int(habits.completed), other: Int(habits.planned - habits.completed)))
          LabeledContent("完成 / 计划", value: String(habits.completed) + " / " + String(habits.planned))
        }
      }
      overview()
    } else { trendSection(report, q) }
  }

  @ViewBuilder private func trendSection(_ report: IOSTaskReport, _ q: TaskReportQuery) -> some View {
    let buckets = q.buckets(report.trend.days ?? [], unit: unit, monday: monday)
    let peak = buckets.map { max($0.created, $0.completed) }.max() ?? 1
    Section("任务趋势") {
      StatisticsSegments(label: "统计粒度", selection: $unit, options: [(0, "日"), (1, "周"), (2, "月")])
      counted(String(localized: "新增"), buckets.reduce(0) { $0 + $1.created }, "created", bounds: [q.windows[1], q.windows[0]])
      counted(String(localized: "完成"), buckets.reduce(0) { $0 + $1.completed }, "completed", bounds: [q.windows[1], q.windows[0]])
      LabeledContent("自动生成", value: String(buckets.reduce(0) { $0 + $1.generated }))
      let net = buckets.reduce(0) { $0 + $1.created - $1.completed }
      LabeledContent("净增", value: net.formatted(.number.sign(strategy: .always(includingZero: false))))
      TaskHeatmap(query: q, days: report.trend.days ?? [], monday: monday) { completed, index in
        let label = completed ? String(localized: "完成") : String(localized: "新增")
        selection = TaskReportSelection(title: label + " · " + q.boundaries[index].formatted(date: .abbreviated, time: .omitted),
          metric: completed ? "completed" : "created", bounds: [q.bounds[index], q.bounds[index + 1]],
          bucket: "", group: "", dimension: dimension)
      }
      ForEach(buckets) { item in
        let range = [q.bounds[item.id], q.bounds[item.end]]
        VStack(alignment: .leading, spacing: 10) {
          Text(verbatim: span(q.boundaries[item.id], q.boundaries[item.end-1])).font(.subheadline.bold())
          counted(String(localized: "新增"), item.created, "created", bounds: range, peak: peak)
          counted(String(localized: "完成"), item.completed, "completed", bounds: range, peak: peak)
          LabeledContent("净增", value: (item.created - item.completed).formatted(.number.sign(strategy: .always(includingZero: false)))).font(.caption)
          if item.generated > 0 { LabeledContent("自动生成", value: String(item.generated)).font(.caption) }
        }.buttonStyle(.borderless)
      }
    }
  }

  private func elapsed(_ minutes: Double) -> String {
    let formatter = DateComponentsFormatter()
    formatter.allowedUnits = [.day, .hour, .minute, .second]
    formatter.maximumUnitCount = 2
    formatter.unitsStyle = .abbreviated
    return formatter.string(from: minutes * 60) ?? "—"
  }

  @ViewBuilder private func reviewSections(_ report: IOSTaskReport.Review, _ query: TaskReportQuery) -> some View {
    let range = [query.windows[1], query.windows[0]]
    let counts = report.counts
    Section("完成及时性") {
      let onTime = counts["onTime"] ?? 0
      let late = counts["late"] ?? 0
      LabeledContent("按时完成率", value: TaskReportQuery.rate(onTime, other: late))
      Text("无有效截止时间的任务不计入按时完成率。").font(.caption).foregroundStyle(.secondary)
      counted(String(localized: "按时完成"), onTime, "review", bounds: range, bucket: "onTime")
      counted(String(localized: "逾期完成"), late, "review", bounds: range, bucket: "late")
      counted(String(localized: "无截止时间"), counts["noDue"] ?? 0, "review", bounds: range, bucket: "noDue")
    }
    Section("从创建到完成") {
      if (counts["duration"] ?? 0) > 0 {
        LabeledContent("平均用时", value: elapsed(report.meanMinutes))
        LabeledContent("用时中位数", value: elapsed(report.medianMinutes))
      }
      Text("用时从创建算到最近一次完成，包含等待时间。").font(.caption).foregroundStyle(.secondary)
      counted(String(localized: "有效样本"), counts["duration"] ?? 0, "review", bounds: range, bucket: "duration")
      counted(String(localized: "不足 1 天"), counts["underDay"] ?? 0, "review", bounds: range, bucket: "underDay")
      counted(String(localized: "1 天至不足 7 天"), counts["underWeek"] ?? 0, "review", bounds: range, bucket: "underWeek")
      counted(String(localized: "7 天及以上"), counts["overWeek"] ?? 0, "review", bounds: range, bucket: "overWeek")
      if let invalid = counts["invalidDuration"], invalid > 0 {
        counted(String(localized: "用时异常"), invalid, "review", bounds: range, bucket: "invalidDuration")
      }
    }
    if query.scope != "ordinary" {
      Section("所选时段触发的重复任务") {
        LabeledContent("重复任务完成率", value: TaskReportQuery.rate(counts["instanceDone"] ?? 0, other: counts["instanceOpen"] ?? 0))
        Text("按当前状态统计，包含已暂停和跨期完成的实例。").font(.caption).foregroundStyle(.secondary)
        counted(String(localized: "已完成"), counts["instanceDone"] ?? 0, "review", bounds: range, bucket: "instanceDone")
        counted(String(localized: "未完成"), counts["instanceOpen"] ?? 0, "review", bounds: range, bucket: "instanceOpen")
      }
    }
  }

  @ViewBuilder private func comparisons(_ groups: [IOSTaskReport.Comparison], _ query: TaskReportQuery) -> some View {
    let bounds = [query.windows[1], query.windows[0]]
    Section(LocalizedStringKey(dimension == "board" ? "看板对比" : dimension == "tag" ? "标签对比" : "项目对比")) {
      Text("新增和完成按所选时段统计，进行中、重要和过期显示当前数量。").font(.caption).foregroundStyle(.secondary)
      if dimension == "tag" {
        Text("多标签任务会分别计入每个标签。").font(.caption).foregroundStyle(.secondary)
      }
      TextField("筛选名称", text: $search)
      AppSelect("排序依据", selection: $metric,
        options: [("created", "新增"), ("completed", "完成"), ("started", "进行中"), ("important", "重要"), ("overdue", "过期")] + (dimension == "project" ? [("minutes", "推进时长")] : []))
      StatisticsSegments(label: "排序方向", selection: $descending, options: [(true, "降序"), (false, "升序")])
      let rows = TaskComparisonRow.rows(groups, focus: credits, tags: dimension == "tag", boards: dimension == "board",
        search: search, metric: metric, descending: descending)
      if rows.isEmpty { Text("暂无记录") }
      ForEach(rows) { row in
        comparisonRow(row, query, bounds)
      }
    }
  }

  private func comparisonRow(_ row: TaskComparisonRow, _ query: TaskReportQuery, _ bounds: [String]) -> some View {
    let item = row.counts
    return DisclosureGroup {
      counted(String(localized: "新增"), item?.created ?? 0, "created", bounds: bounds, group: row.id)
      counted(String(localized: "完成"), item?.completed ?? 0, "completed", bounds: bounds, group: row.id)
      counted(String(localized: "进行中"), item?.started ?? 0, "started", group: row.id)
      counted(String(localized: "重要"), item?.important ?? 0, "important", group: row.id)
      counted(String(localized: "过期"), item?.overdue ?? 0, "overdue", group: row.id)
      if dimension == "project" {
        Button {
          let last = query.boundaries[query.boundaries.count - 2]
          focusDetail = FocusDrilldown(projects: row.id.isEmpty ? [] : [row.id], unassigned: row.id.isEmpty,
            start: query.boundaries[0], last: last, title: row.title)
        } label: {
          LabeledContent("推进时长", value: row.minutes.formatted(.number.precision(.fractionLength(0...1))) + " min")
        }.disabled(row.minutes <= 0)
      }
    } label: {
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: row.title)
        Text(verbatim: String(localized: "新增") + " \(item?.created ?? 0) · " + String(localized: "完成") + " \(item?.completed ?? 0)")
          .font(.caption).foregroundStyle(.secondary)
      }
    }
  }

  @ViewBuilder private func backlogSections(_ report: IOSTaskReport.Backlog) -> some View {
    let ages = ["today", "d1", "d4", "d8", "d16", "d31"]
    let ageTitles = [String(localized: "今天过期"), String(localized: "1–3 天"), String(localized: "4–7 天"),
      String(localized: "8–15 天"), String(localized: "16–30 天"), String(localized: "超过 30 天")]
    Section("过期时长") {
      ForEach(ages.indices, id: \.self) { i in
        counted(ageTitles[i], report.counts[ages[i]] ?? 0, "backlog", bucket: ages[i])
      }
    }
    let reasons = ["waiting", "future", "parent", "serial", "dependency"]
    let names = [String(localized: "全部等待任务"), String(localized: "未到开始时间"),
      String(localized: "上级暂停或暂存"), String(localized: "等待顺序执行"), String(localized: "前置任务未完成")]
    Section("等待原因（可重叠）") {
      ForEach(reasons.indices, id: \.self) { i in
        counted(names[i], report.counts[reasons[i]] ?? 0, "backlog", bucket: reasons[i])
      }
    }
    Section("当前积压") {
      counted(String(localized: "创建满 30 天仍未完成"), report.counts["old"] ?? 0, "backlog", bucket: "old")
      counted(String(localized: "创建满 7 天且近 7 天无直接推进的重要任务"), report.counts["stale"] ?? 0, "backlog", bucket: "stale")
      Text("停滞任务（含等待，天数累计）").font(.caption).foregroundStyle(.secondary)
      counted(String(localized: "创建满 7 天且近 7 天无直接推进"), report.counts["idle7"] ?? 0, "backlog", bucket: "idle7")
      counted(String(localized: "创建满 14 天且近 14 天无直接推进"), report.counts["idle14"] ?? 0, "backlog", bucket: "idle14")
      counted(String(localized: "创建满 30 天且近 30 天无直接推进"), report.counts["idle30"] ?? 0, "backlog", bucket: "idle30")
    }
    ForEach(["project", "board", "rule"], id: \.self) { kind in
      let groups = report.groups.filter { $0.kind == kind }
      if !groups.isEmpty {
        Section(LocalizedStringKey(kind == "project" ? "过期最多的项目" : kind == "board" ? "过期最多的看板" : "重复任务积压")) {
          ForEach(groups, id: \.id) { group in
            let name = kind == "project" && group.id.isEmpty ? String(localized: "未分配") :
              (group.title.isEmpty ? String(localized: "未命名") : (kind == "board" ? statisticsBoardTitle(group.title) : group.title))
            counted(group.project.isEmpty ? name : group.project + " / " + name, group.count, "backlog",
              bucket: kind, group: group.id)
          }
        }
      }
    }
  }

  var body: some View {
    Group {
      List {
        if mode == "trend" || backlog {
          StatisticsSegments(label: "任务统计", selection: $mode, options: [("trend", "趋势"), ("backlog", "积压")])
        } else if mode == "project" || mode == "board" {
          StatisticsSegments(label: "对比", selection: $mode, options: [("project", "项目"), ("board", "看板")])
        }
        ReportFilters(model: model, projects: $projects, days: $days, from: $from, through: $through, today: today, showPeriod: !backlog, scope: $scope)
        if !backlog && interval == nil { Text("请选择最近365天内的有效日期") }
        else if loaded != key { ProgressView() }
        else if let data, let query {
          if let info = data.trend.backlog { backlogSections(info) }
          else if let review = data.trend.review { reviewSections(review, query) }
          else if !dimension.isEmpty { comparisons(data.trend.groups ?? [], query) }
          else { summary(data, query) }
        } else { Button("重试") { retry += 1 } }
      }
      .statisticsListLayout()
      .disclosureGroupStyle(StatisticsDisclosure())
      .preference(key: SwipePageReady.self, value: loaded == key || (!backlog && interval == nil) ? mode : nil)
      .id(mode)
      .sheet(item: $selection, onDismiss: {
        anchor = nil
        if navigation.pending != nil { locateFromReport() } else { retry += 1 }
      }) { detail in
        if let query {
          TaskReportDetails(anchor: anchor, locate: { id, depth in
            navigation.pending = StatisticsReturn(generation: model.workspaceCacheGeneration,
              focused: model.projectFocusIds, locked: model.lockedFocusProjects, days: days, from: from, through: through,
              projects: projects, mode: mode, scope: scope, search: search, metric: metric, descending: descending,
              unit: unit, selection: detail, cardID: id, depth: depth, bounds: query.bounds)
            selection = nil
          }, model: model, query: query, selection: detail)
        }
      }
      .sheet(item: $focusDetail) { FocusRecordList(model: model, scope: $0) }
      .onChange(of: mode) { _ in if anchor == nil { search = ""; metric = "completed"; descending = true } }
      .onChange(of: model.lockedFocusProjects) { _ in selection = nil; focusDetail = nil }
      .onChange(of: model.projectFocusIds) { _ in selection = nil; focusDetail = nil }
      .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
        today = Calendar.current.startOfDay(for: Date())
      }
      .task(id: key) {
        if !initialized {
          initialized = true
          if let previous = navigation.restore, previous.valid(model) {
            navigation.restore = nil
            anchor = previous
            days = previous.days
            from = previous.from
            through = previous.through
            projects = previous.projects
            scope = previous.scope
            mode = previous.mode
            unit = previous.unit
            search = previous.search
            metric = previous.metric
            descending = previous.descending
            retry += 1
            return
          }
          navigation.restore = nil
        }
        if !Set(projects).isSubset(of: model.visibleProjects.map(\.id)) { projects = projects.filter(Set(model.visibleProjects.map(\.id)).contains); return }
        let token = key
        let range = backlog ? Calendar.current.dateInterval(of: .day, for: today) : interval
        guard let range, let request = TaskReportQuery(interval: range, projects: projects, scope: scope, period: backlog ? nil : NaturalReportPeriod(rawValue: days)) else { return }
        if anchor == nil && query?.bounds != request.bounds {
          unit = request.bounds.count <= 32 ? 0 : request.bounds.count <= 121 ? 1 : 2
        }
        do {
          let result = try await model.taskReport(request, metric: backlog ? "backlog" : mode == "review" ? "review" : "",
            bounds: mode == "review" ? [request.windows[1], request.windows[0]] : [], dimension: dimension)
          let metrics = mode == "overview" ? try await model.periodMetrics(request) : (nil, nil)
          var times: [IOSFocusBreakdown.Project] = []
          if dimension == "project" {
            times = try await model.focusBreakdown(projects: projects, interval: range).projectTotals ?? []
          }
          guard !Task.isCancelled, key == token else { return }
          (periodFocus, periodHabits) = metrics
          credits = times
          query = request
          data = result
          if let previous = anchor, selection == nil {
            if previous.valid(model), previous.bounds == request.bounds, previous.projects == projects,
               previous.mode == mode, previous.scope == scope {
              selection = previous.selection
            } else { anchor = nil }
          }
        } catch {
          guard !Task.isCancelled, key == token else { return }
          data = nil
        }
        loaded = token
      }
    }
  }
}

private struct FocusReportView: View {
  @State private var recordsPresented = false
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @AppStorage("ios.calendar.monday") private var monday = false
  @Binding var days: Int
  @Binding var from: Date
  @Binding var through: Date
  @State private var today = Calendar.current.startOfDay(for: Date())
  @State private var series: FocusReport.Series?
  @Binding var projects: [String]
  @State private var unit = 0
  @State private var sessions = false
  @State private var report: FocusReport?
  @State private var requestKey = ""
  @State private var failed = false
  @State private var retry = 0
  @State private var detail: FocusDrilldown?
  private var interval: DateInterval? {
    FocusReport.range(days: days, from: from, through: through, now: today, monday: monday)
  }
  private var key: String {
    "\(monday):\(projects):\(model.projectFocusIds.sorted()):\(model.lockedFocusProjects):\(days):\(interval?.description ?? ""):\(model.cardListRevision):\(model.habitListRevision):\(retry)"
  }

  private func values(_ minutes: Double, _ count: Int) -> String {
    let time = minutes.formatted(.number.precision(.fractionLength(0...1)))
    return time + " min · " + String(count) + " " + String(localized: "次")
  }

  private func label(_ start: Date, _ last: Date) -> String {
    let first = start.formatted(date: .abbreviated, time: .omitted)
    return start == last ? first : first + " – " + last.formatted(date: .abbreviated, time: .omitted)
  }

  private func projectRow(_ row: FocusReport.Project, total: Double, period: DateInterval) -> some View {
    let name = row.projectId.isEmpty ? String(localized: "未分配") :
      (row.title.isEmpty ? String(localized: "未命名") : row.title)
    let fraction = total > 0 ? row.minutes / total : 0
    return Button {
      let last = Calendar.current.date(byAdding: .day, value: -1, to: period.end) ?? period.start
      detail = FocusDrilldown(projects: row.projectId.isEmpty ? [] : [row.projectId], unassigned: row.projectId.isEmpty,
        start: period.start, last: last, title: name)
    } label: {
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Text(verbatim: name).foregroundStyle(.primary)
          Spacer()
          Text(verbatim: fraction > 0 && fraction < 0.001 ? "<0.1%" :
            fraction.formatted(.percent.precision(.fractionLength(0...1))))
        }
        ProgressView(value: min(1, max(0, fraction)))
        Text(verbatim: values(row.minutes, row.sessions)).font(.caption).foregroundStyle(.secondary)
      }
    }
  }

  @ViewBuilder private func distribution(_ data: FocusReport, _ period: DateInterval) -> some View {
    Section("项目推进时间分布") {
      Text(verbatim: values(data.minutes, data.sessions)).font(.headline)
      if data.minutes <= 0 { Text("所选时段内暂无推进时长").foregroundStyle(.secondary) }
      else {
        ForEach(data.projects.prefix(5), id: \.projectId) { projectRow($0, total: data.minutes, period: period) }
        let rest = data.projects.dropFirst(5)
        if !rest.isEmpty {
          DisclosureGroup {
            ForEach(rest, id: \.projectId) { projectRow($0, total: data.minutes, period: period) }
          } label: {
            VStack(alignment: .leading) {
              Text("其他项目")
              Text(verbatim: values(rest.reduce(0) { $0 + $1.minutes }, rest.reduce(0) { $0 + $1.sessions }))
                .font(.caption).foregroundStyle(.secondary)
            }
          }
        }
        if let other = data.unassigned { projectRow(other, total: data.minutes, period: period) }
      }
    }
  }

  @ViewBuilder private func trend(_ series: FocusReport.Series) -> some View {
    let buckets = series.values(unit: unit)
    let peak = buckets.map { sessions ? Double($0.sessions) : $0.minutes }.max() ?? 0
    Section("推进趋势") {
      StatisticsSegments(label: "统计粒度", selection: $unit, options: [(0, "日"), (1, "周"), (2, "月")])
      StatisticsSegments(label: "统计指标", selection: $sessions, options: [(false, "推进时长"), (true, "推进次数")])
      FocusHeatmap(daily: series.daily,
        sessions: sessions, monday: monday) { day in
        detail = FocusDrilldown(projects: projects, unassigned: false, start: day, last: day, title: label(day, day), sessionsOnly: sessions)
      }
      ForEach(buckets) { bucket in
        let value = sessions ? Double(bucket.sessions) : bucket.minutes
        let title = label(bucket.id, bucket.last)
        Button {
          detail = FocusDrilldown(projects: projects, unassigned: false, start: bucket.id, last: bucket.last, title: title, sessionsOnly: sessions)
        } label: {
          VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: title).foregroundStyle(.primary)
            ProgressView(value: max(0, value), total: max(peak, 1))
            Text(verbatim: values(bucket.minutes, bucket.sessions)).font(.caption).foregroundStyle(.secondary)
          }
        }.disabled(value <= 0)
      }
    }
  }

  var body: some View {
    Group {
      List {
        ReportFilters(model: model, projects: $projects, days: $days, from: $from, through: $through, today: today)
        Button("推进明细") { recordsPresented = true }
        if let interval {
          if requestKey != key { ProgressView() }
          else if failed { Button("重试") { retry += 1 } }
          else if let report {
            distribution(report, interval)
            if let series { trend(series) }
          }
        } else { Text("请选择最近365天内的有效日期") }
      }
      .statisticsListLayout()
      .disclosureGroupStyle(StatisticsDisclosure())
      .preference(key: SwipePageReady.self, value: requestKey == key || interval == nil ? "focus" : nil)
      .sheet(isPresented: $recordsPresented) { FocusRecordList(model: model) }
      .sheet(item: $detail) { FocusRecordList(model: model, scope: $0) }
      .onChange(of: model.lockedFocusProjects) { _ in detail = nil }
      .onChange(of: model.projectFocusIds) { _ in detail = nil }
      .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
        today = Calendar.current.startOfDay(for: Date())
      }
      .task(id: key) {
        guard let interval else { return }
        if !Set(projects).isSubset(of: model.visibleProjects.map(\.id)) { projects = projects.filter(Set(model.visibleProjects.map(\.id)).contains); return }
        let token = key
        let length = Calendar.current.dateComponents([.day], from: interval.start, to: interval.end).day ?? 1
        unit = length <= 31 ? 0 : length <= 120 ? 1 : 2
        do {
          let response = try await model.focusBreakdown(projects: projects, interval: interval)
          guard !Task.isCancelled, token == key else { return }
          let loaded = FocusReport(response)
          series = loaded.series(interval: interval, monday: monday)
          report = loaded
          failed = false
        } catch {
          guard !Task.isCancelled, token == key else { return }
          report = nil
          failed = true
        }
        requestKey = token
      }
    }
  }
}

private struct FocusRecordList: View {
  @Environment(\.dismiss) var dismiss
  @ObservedObject var model: YishanKanbanWorkspaceModel
  var scope: FocusDrilldown? = nil
  var cardId: String? = nil
  @State private var days = 0
  @State private var projects: [String] = []
  @State private var board = ""
  @State private var kind = ""
  @State private var ranged = false
  @State private var start = Date()
  @State private var end = Date()
  @State private var boards: [KanbanShell] = []
  @State private var records: [KernelClient.FocusEntry] = []
  @State private var more = false
  @State private var failed = false
  @State private var loading = false
  @State private var request = UUID()
  private var filter: [String] { [String(model.workspaceCacheGeneration), projects.description, board, kind, String(days), String(ranged), start.description, end.description, model.lockedFocusProjects.description, model.projectFocusIds.sorted().description] }
  var body: some View {
    NavigationStack {
      List {
        if let scope {
          Text(verbatim: scope.title).font(.headline)
        } else {
        if cardId == nil {
        Section {
          StatisticsProjectPicker(model: model, projects: Binding(get: { projects }, set: { board = ""; projects = $0 }))
          if projects.count == 1 {
            AppSelect("看板", selection: $board,
              options: [("", "全部")] + boards.map { ($0.id, $0.displayTitle) })
          }
          AppSelect("类型", selection: $kind,
            options: [("", "全部"), ("card", "卡片"), ("board", "看板"), ("project", "项目"), ("global", "全局")])
        }
        }
        Section {
          if !ranged {
            AppSelect("时间范围", selection: $days,
              options: [(0, "全部时间"), (1, "今天"), (7, "近 7 天"), (30, "近 30 天")])
          }
          Toggle("指定日期", isOn: $ranged)
          if ranged {
            DatePicker("从", selection: $start, in: ...end, displayedComponents: .date)
            DatePicker("至", selection: $end, in: start..., displayedComponents: .date)
          }
        }
        }
        if let totals = records.first?.summary {
          Section {
            LabeledContent("总时长", value: Self.minutes(totals.minutes))
            LabeledContent("推进次数", value: String(totals.sessions))
            LabeledContent("推进天数", value: String(totals.activeDays))
            LabeledContent("单次平均", value: Self.minutes(totals.average))
            if totals.legacyMinutes > 0 {
              LabeledContent("历史汇总仅计入总时长", value: Self.minutes(totals.legacyMinutes))
            }
          }
        }
        Section {
          ForEach(records) { row in
            VStack(alignment: .leading) {
              Text(row.title.isEmpty ? (row.targetType == "global" ? "快速推进" : "未命名") : (row.targetType == "board" ? statisticsBoardTitle(row.title) : row.title)).bold()
              if row.legacy == true { Text("历史汇总").font(.caption) }
              if !row.journal.isEmpty { Text(row.journal) }
              HStack {
                Text(WorkspaceTime.parse(row.completedAt)?.formatted() ?? row.completedAt)
                Spacer()
                if row.minutes == 0 && row.legacy != true { Text("不计时") }
                else { Text(Self.minutes(row.minutes)) }
              }.font(.caption).foregroundStyle(.secondary)
            }
          }
          if loading { ProgressView() }
          else if failed || more { Button(failed ? "重试" : "加载更多") { Task { await load() } } }
          else if records.isEmpty { Text("暂无记录") }
        }
      }.navigationTitle(cardId == nil ? "推进明细" : "推进记录").detailTitleStyle().toolbar { Button("关闭") { dismiss() } }
        .task(id: projects) {
          boards = []
          if projects.count == 1, let values = try? await model.historyBoards(projects[0]), !Task.isCancelled { boards = values }
        }
        .task(id: filter) { records = []; failed = false; more = false; await load() }
    }
  }
  private static func minutes(_ value: Double) -> String {
    value.formatted(.number.precision(.fractionLength(0...2))) + " min"
  }
  private func load() async {
    let token = UUID()
    request = token
    loading = true
    defer { if token == request { loading = false } }
    let calendar = Calendar.current
    do {
      let page = try await model.focusRecords(projects: scope?.projects ?? projects, board: board, kind: kind,
        start: scope?.start ?? (ranged ? calendar.startOfDay(for: start)
          : days == 0 ? nil : calendar.date(byAdding: .day, value: 1 - days, to: calendar.startOfDay(for: Date()))),
        end: ranged || scope != nil ? calendar.civilBoundary(adding: 1, to: scope?.last ?? end) : nil,
        after: records.last, unassignedOnly: scope?.unassigned ?? false, cardId: cardId, includeLegacy: scope?.sessionsOnly != true)
      guard token == request, !Task.isCancelled else { return }
      failed = false
      records += page.prefix(60)
      more = page.count > 60
    } catch { if token == request { failed = true } }
  }
}

private struct WorkspaceStatisticsView: View {
  @EnvironmentObject private var navigation: StatisticsNavigation
  let locate: @MainActor (String) async -> Bool
  private func locateFromReport() {
    guard let next = navigation.pending else { return }
    navigation.pending = nil
    guard next.valid(model) else { return }
    navigation.away = next
    Task {
      guard !(await locate(next.cardID)) else { return }
      navigation.away = nil
      if next.valid(model) {
        navigation.restore = next
        reportIdentity = UUID()
      }
    }
  }

  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var summary: WorkspaceSummary?
  @State private var projectStatistics: IOSProjectStatistics?
  @State private var focusAssignment: KernelClient.UnassignedFocus?
  @AppStorage("yishankanban.ios.statistics.project-id") private var regularProjectId = ""
  @AppStorage("yishankanban.ios.statistics.project-id.focused") private var focusedProjectId = ""
  private var projectId: String {
    get {
      let saved = model.projectFocusIds.isEmpty ? regularProjectId : focusedProjectId
      let visible = model.visibleProjects
      if visible.contains(where: { $0.id == saved }) { return saved }
      if let selected = model.selectedProjectId, visible.contains(where: { $0.id == selected }) { return selected }
      return visible.first?.id ?? ""
    }
    nonmutating set {
      if model.projectFocusIds.isEmpty { regularProjectId = newValue } else { focusedProjectId = newValue }
    }
  }
  @State private var loading = false
  @State private var projectRequest = UUID()
  @State private var summaryRequest = UUID()
  @State private var displayedProject = ""

  @State private var mode = "overview"
  @State private var days = 7
  @State private var from = Calendar.current.date(byAdding: .day, value: -6, to: Date()) ?? Date()
  @State private var through = Date()
  @State private var projects: [String] = []
  @State private var scope = ""
  @State private var reportIdentity = UUID()
  #if os(iOS)
  @StateObject private var calendarArea = StatisticsCalendarArea()
  @StateObject private var reportSlide = PageSlide()
  #endif
  @State private var expanded = false
  private var tab: StatisticsTab { .tab(for: mode) }

  private func select(_ next: StatisticsTab) {
    guard next != tab else { return }
    switch next {
    case .overview: mode = "overview"
    case .tasks: mode = "trend"
    case .focus: mode = "focus"
    case .projects: mode = "project"
    case .tags: mode = "tag"
    case .review: mode = "review"
    }
  }

  private func tabButton(_ item: StatisticsTab, _ title: LocalizedStringKey) -> some View {
    Button { select(item) } label: {
      Text(title).lineLimit(1).minimumScaleFactor(0.75)
        .fontWeight(tab == item ? .bold : .regular)
        .foregroundStyle(tab == item ? Color.accentColor : Color.secondary)
        .frame(maxWidth: .infinity, minHeight: 44)
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) {
          if tab == item { Capsule().fill(Color.accentColor).frame(height: 3) }
        }
    }.buttonStyle(.plain).accessibilityAddTraits(tab == item ? .isSelected : [])
  }

  var body: some View {
    NavigationStack {
      SwipeViewport(slide: reportSlide, edges: .at(tab.rawValue, count: StatisticsTab.allCases.count)) {
        Group {
          if tab == .focus {
            FocusReportView(model: model, days: $days, from: $from, through: $through, projects: $projects)
          } else {
            TaskReportView(locateFromReport: locateFromReport, overview: { workspaceMetrics },
              model: model, days: $days, from: $from, through: $through, projects: $projects,
              scope: $scope, mode: $mode)
          }
        }
        .id(reportIdentity)
      }
      .onChange(of: model.workspaceCacheGeneration) { _ in reportSlide.reset() }
      .onChange(of: model.lockedFocusProjects) { _ in reportSlide.reset() }
      #if os(iOS)
      .environmentObject(calendarArea)
      .background(HorizontalPagePan(area: calendarArea) { pan in
        guard reportSlide.direction == 0 else { return }
        if pan.tracking { reportSlide.track(pan.dx); return }
        guard let next = tab.adjacent(dx: pan.release, dy: pan.dy) else { reportSlide.rebound(); return }
        reportSlide.capture(next.rawValue - tab.rawValue)
        select(next)
      })
      #endif
      .rootPage(model) {
        HStack(spacing: 0) {
          tabButton(.overview, "总览")
          tabButton(.tasks, "任务")
          tabButton(.focus, "推进")
          tabButton(.projects, "项目")
          tabButton(.tags, "标签")
          tabButton(.review, "复盘")
        }
      }
      #if YISHAN_LIVE_TIMING
      .task {
        guard model.liveTiming else { return }
        for (index, page) in [StatisticsTab.tasks, .focus, .projects, .tags, .review].enumerated() {
          do {
            try await Task.sleep(for: .milliseconds(650))
            LiveTiming.shared.log("page report-\(index)")
            select(page)
            try await Task.sleep(for: .milliseconds(650))
            select(.overview)
          } catch { return }
        }
      }
      #endif
      .refreshable {
        await refreshFromCloud()
        reportIdentity = UUID()
      }
    }
  }

  private var workspaceMetrics: some View {
    Section {
      DisclosureGroup("工作区统计", isExpanded: $expanded) {
        if expanded {
          VStack(spacing: 12) {
            AppSelect("项目", selection: Binding(get: { projectId }, set: { projectId = $0 }),
              options: model.visibleProjects.map { ($0.id, $0.title) }, compact: true, dot: { id in model.visibleProjects.first { $0.id == id }.map { Color.yishankanban(hex: $0.color) } ?? .clear })
              LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 14) {
                metric(title: "项目", value: summary?.projectCount, symbol: "Nav-FolderOutlined")
                metric(title: "看板", value: summary?.boardCount, symbol: "Nav-boards")
                metric(title: "卡片", value: summary?.cardCount, symbol: "Nav-CardTextIcon")
                metric(title: "等待", value: projectStatistics?.statusCounts.waiting, symbol: "Nav-HourglassOutlined")
                metric(title: "将来某时", value: projectStatistics?.statusCounts.staged, symbol: "Nav-Empty")
                metric(title: "进行中", value: projectStatistics?.statusCounts.in_progress, symbol: "Nav-PlayCircleOutlined")
                metric(title: "已完成", value: projectStatistics?.statusCounts.done, symbol: "Nav-Done")
                metric(title: "已暂停", value: projectStatistics?.statusCounts.abandoned, symbol: "Nav-Pause")
              }
              if let statistics = projectStatistics {
                HStack {
                  metric(title: "逾期", value: statistics.tasks.overdue, symbol: "Nav-ClockIcon")
                  metric(title: "今日完成", value: statistics.tasks.todayCompletedCards, symbol: "Nav-Done")
                }
                Text("今日习惯打卡 \(statistics.habits.today.completed) / \(statistics.habits.today.planned)")
                if let last = statistics.unassigned {
                  Button("分配最近一次快速推进") { focusAssignment = last }
                    .alert("计入当前项目？", isPresented: Binding(get: { focusAssignment != nil },
                      set: { if !$0 { focusAssignment = nil } }), presenting: focusAssignment) { item in
                      Button("取消", role: .cancel) {}
                      Button("分配") {
                        let target = projectId
                        Task { await model.assignFocus(recordId: item.id, projectId: target); await reloadProject() }
                      }
                    } message: { item in
                      Text("\(item.completedAt) · \(item.minutes, specifier: "%.1f") 分钟")
                    }
                }
                DisclosureGroup("看板统计") {
                  ForEach(statistics.boards.indices, id: \.self) { index in
                    let row = statistics.boards[index]
                    LabeledContent(row.title, value: "卡片 \(row.totals.cardCount) · 笔记 \(row.totals.noteCardCount)")
                  }
                }
                HStack(spacing: 14) {
                  focusMetric(title: "推进次数", value: "\(statistics.sessions) 次")
                  focusMetric(title: "推进时长", value: "\(Int(statistics.focusMinutes.rounded())) 分钟")
                }
              }
          }
          .overlay { if loading && summary == nil { ProgressView() } }
          .task(id: "\(model.cardListRevision)|\(model.habitListRevision)") { await reload() }
          .task(id: "\(model.cardListRevision)|\(model.habitListRevision)|\(projectId)") { await reloadProject() }
        }
      }
    }
  }

  private func focusMetric(title: String, value: String) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Image("FocusTomato").foregroundStyle(.tint)
      Text(value).font(.headline)
      Text(title).font(.caption).foregroundStyle(.secondary)
    }.frame(maxWidth: .infinity, minHeight: 100, alignment: .leading)
      .padding(14).background(Color.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
  }


  private func metric(title: String, value: Int64?, symbol: String) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      Image(symbol).foregroundStyle(.tint)
      Text(value.map(String.init) ?? "—").font(.system(size: 30, weight: .semibold, design: .rounded))
      Text(title).font(.subheadline).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, minHeight: 120, alignment: .leading)
    .padding(16).background(Color.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
  }

  @MainActor private func reload() async {
    let request = UUID()
    summaryRequest = request
    let generation = model.workspaceCacheGeneration
    loading = true
    defer { if request == summaryRequest { loading = false } }
    guard let result = await model.loadWorkspaceSummary(), !Task.isCancelled,
          request == summaryRequest, generation == model.workspaceCacheGeneration else { return }
    summary = result
  }

  @MainActor private func reloadProject() async {
    let requested = projectId
    let generation = model.workspaceCacheGeneration
    let request = UUID()
    projectRequest = request
    if displayedProject != requested { projectStatistics = nil; displayedProject = requested }
    guard !requested.isEmpty, let result = await model.loadProjectStatistics(projectId: requested),
          !Task.isCancelled, request == projectRequest, generation == model.workspaceCacheGeneration,
          requested == projectId else { return }
    projectStatistics = result
  }
}

private struct SyncConflictListView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var page: IOSSyncConflictPage?
  @State private var resolvingId: String?
  @State private var loading = false
  @State private var pendingConflict: IOSSyncConflictItem?
  @State private var conflictRead = UUID()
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
            Label(error, image: "Nav-Warning")
              .font(.footnote).foregroundStyle(.orange)
          }
        }
      }
      if page?.items.isEmpty == true {
        VStack(spacing: 8) {
          Image("Nav-Done").font(.title).foregroundStyle(.secondary)
          Text("没有同步冲突").font(.headline)
          Text("Mac 与 iPhone 的数据修改没有需要人工选择的冲突。")
            .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }.frame(maxWidth: .infinity).padding(.vertical, 28)
      }
      ForEach(page?.items ?? [], id: \.id) { conflict in
        VStack(alignment: .leading, spacing: 9) {
          HStack {
            Text(conflict.entityType == "app_state" ? (conflict.entityId == "page_filter_settings" ? "页面与今天设置" : "工作空间设置") :
              (conflict.entityTitle.isEmpty || conflict.entityTitle == conflict.entityId ? entityName(conflict.entityType) : conflict.entityTitle)).font(.headline)
            Spacer()
            Text(entityName(conflict.entityType)).font(.caption).foregroundStyle(.secondary)
          }
          if !conflict.conflictingFields.isEmpty {
            Text("冲突字段：\(Array(Set(conflict.conflictingFields.map(fieldName))).sorted().joined(separator: "、"))")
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
    .navigationTitle(Text(verbatim: "同步冲突")).detailTitleStyle()
    .environment(\.locale, Locale(identifier: "zh-Hans"))
    .overlay { if loading && page == nil { ProgressView() } }
    .task(id: model.syncCompletionVersion) { await reload() }
    .refreshable {
      let version = model.syncCompletionVersion
      await refreshFromCloud()
      if version == model.syncCompletionVersion { await reload() }
    }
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
        Button(role: .cancel) { pendingConflict = nil } label: { Text(verbatim: "取消") }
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
    let request = UUID()
    conflictRead = request
    let generation = model.workspaceCacheGeneration
    loading = true
    defer { if conflictRead == request { loading = false } }
    async let statusResult = model.loadSyncStatus()
    async let pageResult = model.loadSyncConflicts()
    let (newStatus, newPage) = await (statusResult, pageResult)
    guard !Task.isCancelled, request == conflictRead, generation == model.workspaceCacheGeneration else { return }
    status = newStatus
    page = newPage
    if let pending = pendingConflict, newPage?.items.contains(where: { $0.id == pending.id }) != true {
      pendingConflict = nil
    }
  }

  @MainActor private func resolve(_ id: String, useRemote: Bool) async {
    resolvingId = id
    if await model.resolveSyncConflict(id: id, useRemote: useRemote) { await reload() }
    resolvingId = nil
  }

  private func fieldName(_ key: String) -> String {
    ["executionMode": "看板执行顺序", "childMode": "子任务执行顺序", "noteId": "所属笔记", "statusChangedAt": "状态变更时间",
     "patch.nowTodayCardIds": "今天任务", "patch.nowTodayDate": "今天日期", "patch.nowPrimaryCardId": "首要任务", "block": "笔记内容", "parentBlockId": "层级位置", "sort": "排列顺序", "blockType": "块类型",
     "__delete__": "删除", "deletedAt": "删除状态", "title": "标题", "content": "正文",
     "status": "状态", "executionStatus": "执行状态", "availableAt": "开始时间", "dueAt": "截止时间",
     "flagged": "重要标记", "tagIds": "标签", "name": "名称"][key] ?? "其他属性"
  }

  private func entityName(_ type: String) -> String {
    switch type {
    case "project": return "项目"
    case "board": return "看板"
    case "card": return "卡片"
    case "reminder_settings": return "提醒设置"
    case "note_document", "note_block": return "笔记"
    case "tag": return "标签"
    case "habit", "habit_checkin": return String(localized: "习惯")
    default: return "数据"
    }
  }
}

private struct DataManagementView: View {
  @Environment(\.yishankanbanRefreshFromCloud) private var refreshFromCloud
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let embedded: Bool
  let locateType: String
  let locateId: String
  @State private var lifecycle: String
  @State private var page: DataManagementPage?
  @State private var loading = false
  @State private var managementRequest = UUID()
  @State private var loadingMore = false
  @State private var failed = false
  @State private var exhausted = false
  @State private var permanentlyDeleting: DataManagementRecord?

  init(model: YishanKanbanWorkspaceModel, initialLifecycle: String = "archived",
       locateType: String = "", locateId: String = "", embedded: Bool = false) {
    self.embedded = embedded
    self.model = model
    self.locateType = locateType
    self.locateId = locateId
    _lifecycle = State(initialValue: initialLifecycle)
  }

  @ViewBuilder var body: some View {
    if embedded { managementList }
    else { managementList.navigationTitle("数据管理").detailTitleStyle() }
  }

  private var managementList: some View {
    List {
      Section {
        Picker("类型", selection: $lifecycle) {
          Text("已归档").tag("archived")
          Text("已删除").tag("deleted")
        }.pickerStyle(.segmented)
      }
      let locked = Set(model.lockedFocusProjects)
      let visible = (page?.records ?? []).filter { $0.visible(excluding: locked) }
      if failed {
        Button("重试") { Task { await reload() } }
      } else if visible.isEmpty && !loading && exhausted {
        Text(lifecycle == "archived" ? "没有已归档数据" : "没有已删除数据")
          .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .center)
      }
      if let located = page?.located, located.visible(excluding: locked),
         !(page?.records.contains(where: { $0.type == located.type && $0.id == located.id }) ?? false) {
        Section("定位结果") { managementRow(located) }
      }
      ForEach(visible, id: \.managementIdentity) { record in
        managementRow(record)
      }
      if !loading && !exhausted && page?.records.last != nil {
        ListContinuation(position: .count(page?.records.count ?? 0)) { await loadMore() }
      }
    }
    .overlay { if loading { ProgressView() } }
    .task(id: "\(lifecycle)|\(model.cardListRevision)|\(model.habitListRevision)|\(model.privacyRevision)") { await reload() }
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
              AppMenu {
                AppMenuAction("恢复", glyph: "Nav-UndoOutlined") { Task {
                  if await model.restoreManagementRecord(record) { await reload() }
                } }
                if supportsPermanentDeletion(record) {
                  AppMenuAction("永久删除", glyph: "Nav-Delete", role: .destructive) { permanentlyDeleting = record }
                }
              } label: { Image("Nav-MoreIcon").frame(width: 30, height: 30) }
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
    let request = UUID()
    managementRequest = request
    let generation = model.workspaceCacheGeneration
    let tab = lifecycle
    failed = false
    loadingMore = false
    exhausted = false
    loading = true
    if page?.records.first?.lifecycle != tab { page = nil }
    defer { if managementRequest == request { loading = false } }
    let next = await model.loadDataManagement(lifecycle: tab, locateType: locateType, locateId: locateId)
    guard !Task.isCancelled, request == managementRequest, tab == lifecycle,
          generation == model.workspaceCacheGeneration else { return }
    page = next
    failed = next == nil
    if let next { exhausted = next.records.isEmpty || Int64(next.records.count) >= next.total }
  }

  @MainActor private func loadMore() async {
    guard !loading, !loadingMore, !exhausted, let prior = page, let last = prior.records.last else { return }
    let request = managementRequest
    let generation = model.workspaceCacheGeneration
    let tab = lifecycle
    loadingMore = true
    defer { if managementRequest == request { loadingMore = false } }
    guard let next = await model.loadDataManagement(lifecycle: tab, after: last),
          !Task.isCancelled, request == managementRequest, tab == lifecycle,
          generation == model.workspaceCacheGeneration else { return }
    let merged = prior.appending(next)
    exhausted = merged.records.count == prior.records.count || Int64(merged.records.count) >= next.total
    page = merged
  }

  private func typeName(_ type: String) -> String {
    switch type {
    case "project": return "项目"
    case "board": return "看板"
    case "tag": return "Tag"
    case "habit": return String(localized: "习惯")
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

private struct LinkedNoteView: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let target: NoteHistoryTarget
  @Binding var selection: NoteHistoryTarget?
  @State private var note: BoardCard?
  @State private var boards: [KanbanShell] = []
  @State private var unavailable = false

  var body: some View {
    if let note {
      CardDetailSheet(model: model, card: note, kanbans: boards,
        presented: Binding(get: { selection != nil }, set: { if !$0 { selection = nil } }),
        initialBlockId: target.blockId)
    } else {
      VStack(spacing: 16) {
        if unavailable { Text("笔记暂时无法打开，请返回后重试。") } else { ProgressView() }
        Button("返回") { selection = nil }
      }.task(id: target.id) {
        let generation = model.workspaceCacheGeneration
        guard let card = await model.loadCardEntity(target.noteId), card.cardType == .note,
              let page = await model.loadProjectNotes(projectId: target.projectId),
              generation == model.workspaceCacheGeneration, !Task.isCancelled,
              page.boards.contains(where: { $0.id == card.boardId }) else {
          unavailable = true
          return
        }
        boards = page.boards
        note = card
      }
    }
  }
}

private struct WaitingBlockerList: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let blockers: [IOSWaitingBlocker]
  @Environment(\.locale) private var locale
  @State private var opening: String?
  @State private var target: BoardCard?
  @State private var unavailable = false

  private var chinese: Bool { locale.language.languageCode?.identifier == "zh" }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      ForEach(blockers, id: \.self) { blocker in
        if let id = blocker.targetId {
          Button {
            guard opening == nil else { return }
            opening = id
            unavailable = false
            Task {
              let generation = model.workspaceCacheGeneration
              let result = await model.loadCardEntity(id)
              guard opening == id else { return }
              opening = nil
              guard generation == model.workspaceCacheGeneration, let result, result.id == id, result.status != .deleted,
                    (result.lifecycleStatus ?? .normal) == .normal else {
                unavailable = true
                return
              }
              target = result
            }
          } label: {
            HStack {
              Text(blocker.message).multilineTextAlignment(.leading)
              Spacer(minLength: 4)
              if opening == id { ProgressView() }
              else { Image("Nav-RightOutlined").font(.caption) }
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.borderless)
          .disabled(opening != nil)
          .accessibilityHint(chinese ? "打开阻塞卡片" : "Open blocking card")
        } else {
          Text(blocker.message).foregroundStyle(.secondary)
        }
      }
      if unavailable {
        Text(chinese ? "这张卡片暂时无法打开，请刷新后重试。" : "This card is unavailable. Refresh and try again.")
          .foregroundStyle(.secondary).font(.caption)
      }
    }
    .onDisappear { opening = nil }
    .cardPresentation(target, isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } })) {
      if let target {
        CardDetailSheet(model: model, card: target, kanbans: model.kanbans,
          presented: Binding(get: { self.target != nil }, set: { if !$0 { self.target = nil } }))
      }
    }
  }
}

private struct TaskStateMark: View {
  let status: CardStatus
  let waiting: Bool

  private var appearance: (asset: String, tint: Color, name: LocalizedStringKey) {
    switch status {
    case .inProgress where waiting: return ("Nav-TaskWaiting", .orange, "等待中")
    case .inProgress: return ("Nav-TaskActive", .accentColor, "进行中")
    case .staged: return ("Nav-TaskSomeday", .secondary, "将来某时")
    case .abandoned: return ("Nav-TaskPaused", .secondary, "已暂停")
    case .done: return ("Nav-TaskDone", .accentColor, "已完成")
    case .deleted: return ("Nav-TaskDeleted", .secondary, "已删除")
    }
  }

  var body: some View {
    let mark = appearance
    Image(mark.asset).foregroundStyle(mark.tint)
      .frame(width: 22, height: 22).contentShape(Rectangle())
      .accessibilityLabel(Text(mark.name))
  }
}

private struct CardTagLabels: View {
  let card: BoardCard
  private var ids: [String] { card.tagIds }
  let titles: [String: String]
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @State private var selected: String?
  @State private var showAll = false

  var body: some View {
    let visible = ids.filter { titles[$0] != nil }
    if !visible.isEmpty {
      VStack(alignment: .leading, spacing: 3) {
        chips(Array(visible.prefix(2)), count: visible.count-2)
        if showAll {
          ForEach(Array(visible.dropFirst(2)), id: \.self) { id in chips([id], count: 0) }
        }
        if let id = selected, visible.contains(id), let item = model.tagTree.rows.first(where: { $0.id == id }) {
          NavigationLink { TagCardListView(model: model, tag: item) } label: {
            Text(verbatim: model.tagTree.paths[id] ?? item.title).font(.subheadline)
          }.buttonStyle(.borderless)
          ScrollView(.horizontal, showsIndicators: false) {
            HStack {
              ForEach(model.tagTree.rows.filter { $0.parentId == item.parentId && $0.id != id }, id: \.id) { peer in
                Button(peer.title) { Task { if await model.switchTag(card, from: id, to: peer.id) { selected = nil } } }
                  .buttonStyle(.bordered).controlSize(.small)
              }
            }
          }
        }
      }
    }
  }

  private func chips(_ visible: [String], count: Int) -> some View {
    HStack(spacing: 4) {
      ForEach(visible, id: \.self) { id in
        let color = Color.yishankanban(hex: model.tagColor(id))
        Text(verbatim: titles[id] ?? "").font(.caption2.weight(.semibold)).lineLimit(1)
          .foregroundStyle(color).padding(.horizontal, 5).padding(.vertical, 2)
          .background(color.opacity(0.08), in: RoundedRectangle(cornerRadius: 4))
          .overlay { RoundedRectangle(cornerRadius: 4).strokeBorder(color.opacity(0.32)) }
          .accessibilityLabel(Text(verbatim: model.tagTree.paths[id] ?? ""))
          .accessibilityAddTraits(.isButton)
          .highPriorityGesture(TapGesture().onEnded { selected = selected == id ? nil : id })
      }
      if count > 0 {
        Button(showAll ? "−" : "+\(count)") { showAll.toggle(); selected = nil }.buttonStyle(.borderless)
      }
    }
  }
}

private struct YishanKanbanTaskRow: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let toggleCompletion: () -> Void
  let changed: () async -> Void
  var hierarchyDepth: Int? = nil
  var showsChildDisclosure = false
  @State private var editingTime = false
  @State private var editingRule = false
  @State private var sourceNote: NoteHistoryTarget?
  @State private var sourceUnavailable = false
  @State private var showingRecurrence = false
  @AppStorage("yishankanban.ios.display.compact-cards") private var compactCards = false
  @State private var resumePrompt: FocusSwitchPrompt?
  private var session: IOSFocusState? {
    model.focusState?.sessions.first { $0.targetType == "card" && $0.cardId == card.id }
  }
  var body: some View {
    HStack(alignment: .top, spacing: hierarchyDepth == nil ? 12 : 3) {
      if let item = session, !item.running && !item.isUntimed {
        Button {
          FocusSwitchPrompt.ask(model, key: item.targetKey, title: card.title, prompt: $resumePrompt) {
            await model.startFocus(targetId: card.id, targetType: "card")
          }
        } label: { ResumeFocusIcon() }.buttonStyle(.plain)
          .disabled(isWaiting)
          .accessibilityHint(Text(waitingReasons.joined(separator: "，")))
      }
      let status = model.statusFeedback[card.id] ?? card.status
      if card.cardType == .directory || card.cardType == .note {
        Image(card.cardType == .note ? "Nav-FileTextOutlined" : "Nav-FolderOutlined")
          .foregroundStyle(.tint).frame(width: hierarchyDepth == nil ? 28 : 44, height: hierarchyDepth == nil ? 28 : 44)
      } else if card.repeatEnabled || card.cardType == .recurrenceRule {
        Button { presentCardWithoutVerticalAnimation { editingRule = true } } label: {
          Image("Nav-RecurrenceRuleIcon").frame(width: hierarchyDepth == nil ? 30 : 44, height: hierarchyDepth == nil ? 30 : 44).contentShape(Rectangle())
        }.buttonStyle(.plain).foregroundStyle(.tint).accessibilityLabel("重复规则")
      } else {
        Button(action: toggleCompletion) {
          TaskStateMark(status: status, waiting: isWaiting)
            .frame(width: hierarchyDepth == nil ? 32 : 44, height: hierarchyDepth == nil ? 32 : 44).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(model.statusFeedback[card.id] != nil)
          .accessibilityHint(status == .done ? Text("重新打开") : Text("标记为完成"))
      }
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          if model.statusFeedback[card.id] != nil,
             let label = YishanKanbanWorkspaceModel.columnOptions.first(where: { $0.0 == status.rawValue })?.1 {
            Text(label).font(.caption).foregroundStyle(.secondary).fixedSize()
          }
          Text(card.title).font(hierarchyDepth == nil ? .body.weight(.medium) :
            (hierarchyDepth == 0 ? .body.weight(.semibold) : .subheadline))
            .foregroundStyle(status == .done || status == .abandoned ? Color.secondary : Color.primary)
            .strikethrough(status == .done)
          if let block = card.sourceNoteBlockId {
            Button {
              Task {
                guard card.sourceNoteMissing != true, let expected = card.sourceNoteId,
                      let location = await model.referenceLocation("note_block", block),
                      let target = NoteHistoryTarget.resolve(location, expectedNote: expected)
                else { sourceUnavailable = true; return }
                sourceNote = target
              }
            } label: {
              Image(card.sourceNoteMissing == true ? "Nav-BrokenLink" : "Nav-FileTextOutlined")
                .font(.caption).foregroundStyle(card.sourceNoteMissing == true ? Color.secondary : Color.accentColor)
            }.buttonStyle(.plain)
              .accessibilityLabel("定位来源笔记")
          }
        }
        if !compactCards && !card.content.isEmpty {
          Text(card.content).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
        }
        if (!showsChildDisclosure && (card.directChildCount ?? 0) > 0) || !card.tagIds.isEmpty || card.repeatEnabled || card.repeatInstance ||
           card.generatedByRuleId != nil || card.dueAt != nil || card.availableAt != nil {
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { metadata }.fixedSize(horizontal: true, vertical: false)
            VStack(alignment: .leading, spacing: 5) { metadata }
          }.font(.caption).foregroundStyle(.secondary)
        }
      }
      .padding(.top, hierarchyDepth == nil ? 0 : 11)
      Spacer(minLength: 4)
      if card.flagged && IOSCardActionPolicy.canToggleImportance(card) {
        Button {
          Task { if await model.toggleCardFlagged(card.id, sourceCard: card) { await changed() } }
        } label: {
          Image("Nav-FlagFilled")
            .font(.body)
            .foregroundStyle(.orange)
            .frame(width: 30, height: 30)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("取消重要")
      }
    }
    .padding(.vertical, compactCards || hierarchyDepth != nil ? 0 : 4)
    .background {
      if let item = session, item.running || item.isUntimed {
        ActiveFocusSweep().background(FocusBannerPalette.warning.opacity(0.09)).clipShape(RoundedRectangle(cornerRadius: 9))
      }
    }
    .confirmFocusSwitch(model, $resumePrompt)
    .linkedNotePresentation($sourceNote) { target in
      LinkedNoteView(model: model, target: target, selection: $sourceNote)
    }
    .alert("来源笔记或段落已不可用", isPresented: $sourceUnavailable) {
      Button("知道了", role: .cancel) {}
    }
    .popover(isPresented: $showingRecurrence) {
      OccurrenceInfo(model: model, card: card, changed: changed)
    }
    .sheet(isPresented: $editingTime) {
      TaskScheduleEditor(model: model, card: card) { _ in await changed() }
    }
    .fullScreenCover(isPresented: $editingRule, onDismiss: { Task { await changed() } }) {
      CardDetailSheet(model: model, card: card, kanbans: model.kanbans, presented: $editingRule)
    }
    .task(id: "\(card.id)|\(card.recordVersion ?? 0)|\(model.remoteChangeVersion)|\(model.executionRevision)") {
      model.enqueueWaitingReasonLoad(for: card)
    }
  }

  @ViewBuilder private var metadata: some View {
    CardTagLabels(card: card, titles: model.cardTagTitles, model: model)
    if card.repeatEnabled {
      Button { presentCardWithoutVerticalAnimation { editingRule = true } } label: {
        HStack(spacing: 4) {
          RepeatCaption(unit: card.repeatUnit, interval: Int(card.repeatInterval))
          if let first = card.repeatStart.flatMap(Self.parseDate), card.repeatUnit != .minute && card.repeatUnit != .hour {
            Text(first, format: .dateTime.hour().minute())
          }
        }.foregroundStyle(.tint)
      }.buttonStyle(.plain)
    } else if card.repeatInstance || card.generatedByRuleId != nil {
      Button { showingRecurrence = true } label: {
        HStack(spacing: 3) {
          Image("Nav-SyncOutlined")
          if let date = card.triggerAt.flatMap(Self.parseDate) {
            if card.repeatCycleUnit == .hour || card.repeatCycleUnit == .minute {
              Text(date, format: .dateTime.hour().minute())
            } else {
              Text(date, format: .dateTime.month(.defaultDigits).day())
            }
          }
        }.foregroundStyle(.tint)
      }.buttonStyle(.plain).accessibilityLabel("查看重复实例信息")
    }
    if !showsChildDisclosure, let count = card.directChildCount, count > 0 {
      Label {
        Text(count.formatted())
      } icon: { Image("Nav-UnorderedListOutlined") }
        .accessibilityLabel("子卡片").accessibilityValue(Text(count.formatted()))
    }
    if IOSCardActionPolicy.usesTaskPanel(card), let date = (card.dueAt ?? card.availableAt).flatMap(Self.parseDate) {
      Button { editingTime = true } label: {
        HStack(spacing: 3) {
          Image("Nav-ClockIcon")
          if card.dueAt == nil { Text("开始") }
          if PlanningTimeRange.isAllDay(start: card.availableAt, end: card.dueAt) {
            Text(card.availableAt.flatMap(Self.parseDate) ?? date, format: .dateTime.month(.defaultDigits).day())
          } else {
            Text(date, format: .dateTime.month(.defaultDigits).day().hour().minute())
          }
        }.foregroundStyle(card.dueAt != nil && date < Date() && card.status == .inProgress ? Color.red : Color.secondary)
      }.buttonStyle(.plain)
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
}

private struct OccurrenceInfo: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let changed: () async -> Void
  @State private var rule: BoardCard?
  @State private var loading = false
  @State private var failed = false
  private var showingRule: Binding<Bool> {
    Binding(get: { rule != nil }, set: { if !$0 { rule = nil } })
  }

  var body: some View {
      VStack(alignment: .leading, spacing: 8) {
        Label("重复任务实例", image: "Nav-SyncOutlined").font(.headline)
        Text("这张卡片由重复规则自动生成，不能脱离所属规则单独移动。")
          .font(.subheadline)
        if let details = model.recurrenceDetailsByCardId[card.id] {
          VStack(alignment: .leading, spacing: 3) {
            Text("对应重复规则卡片").font(.caption).foregroundStyle(.secondary)
            Text(details.rulePath).font(.subheadline.weight(.semibold))
            Text("触发实例").font(.caption).foregroundStyle(.secondary).padding(.top, 3)
            Text(details.triggerAt.flatMap({ WorkspaceTime.parse($0) }).map(Self.display) ?? "未知")
              .font(.subheadline.weight(.semibold))
          }
        } else {
          Text("正在加载重复规则信息…").font(.caption).foregroundStyle(.secondary)
        }
        if let id = IOSCardActionPolicy.ruleID(card) {
          Button("打开所属重复规则") {
            let generation = model.workspaceCacheGeneration
            loading = true
            Task {
              defer { loading = false }
              guard let target = await model.loadCardEntity(id), target.cardType == .recurrenceRule,
                    generation == model.workspaceCacheGeneration else { failed = true; return }
              presentCardWithoutVerticalAnimation { rule = target }
            }
          }.buttonStyle(.bordered).disabled(loading)
        }
      }.padding().frame(maxWidth: 340, alignment: .leading)
        .presentationDetents([.medium, .large])
        .fullScreenCover(isPresented: showingRule, onDismiss: { Task { await changed() } }) {
          if let rule {
            CardDetailSheet(model: model, card: rule, kanbans: model.kanbans, presented: showingRule)
          }
        }
        .alert("无法打开重复规则，请刷新后重试。", isPresented: $failed) { Button("知道了") {} }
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
  @Published var ready = false
  @Published var canFind = false
  @Published var pickingPhoto = false
  @Published var pickingReference = false
  @Published var activeHeading: String?

  weak var webView: WKWebView?

  func reveal(_ blockId: String) async -> Bool {
    guard let webView else { return false }
    let value = try? await webView.callAsyncJavaScript("window.noteReading?.beforeReveal(); return revealBlock(blockId)",
      arguments: ["blockId": blockId], in: nil, contentWorld: .page)
    return value as? Bool == true
  }

  func snapshot() async -> [String: JSONValue]? {
    guard let webView else { return nil }
    do {
      let result = try await webView.evaluateJavaScript("window.noteReading?.flush(); composing ? null : JSON.stringify(doc)")
      guard let raw = result as? String, let data = raw.data(using: .utf8) else { return nil }
      return try JSONDecoder().decode([String: JSONValue].self, from: data)
    } catch {
      return nil
    }
  }
}

@MainActor private final class NoteImageHandler: NSObject, WKURLSchemeHandler {
  private let workspace: URL?
  private var pending: [ObjectIdentifier: Task<Void, Never>] = [:]
  init(workspace: URL?) { self.workspace = workspace }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let workspace, let url = task.request.url else {
      task.didFailWithError(URLError(.badURL))
      return
    }
    let id = ObjectIdentifier(task)
    pending[id] = Task { [weak self] in
      defer { self?.pending[id] = nil }
      do {
        let (bytes, mime) = try await Task.detached(priority: .utility) {
          try NoteSyncImages.readLocal(url, workspace: workspace)
        }.value
        guard !Task.isCancelled, self != nil else { return }
        task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: bytes.count,
          textEncodingName: nil))
        task.didReceive(bytes)
        task.didFinish()
      } catch {
        if !Task.isCancelled, self != nil { task.didFailWithError(URLError(.resourceUnavailable)) }
      }
    }
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    pending.removeValue(forKey: ObjectIdentifier(task))?.cancel()
  }
}

private struct NoteHeadingList: View {
  let close: () -> Void
  @ObservedObject var bridge: IOSBlockNoteEditorBridge
  let blocks: JSONValue?
  @State private var unavailable = false

  @MainActor private func jump(_ id: String) async {
    unavailable = !(await bridge.reveal(id))
    if !unavailable { bridge.activeHeading = id; close() }
  }

  var body: some View {
    let entries = NoteDocumentHeading.collect(blocks)
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 2) {
          if entries.isEmpty {
            Text("添加标题后会在这里生成大纲").foregroundStyle(.secondary).padding()
          }
          if unavailable { Text("标题已变更，请重新选择").foregroundStyle(.secondary).padding(8) }
          ForEach(entries) { entry in
            let active = entry.id == bridge.activeHeading
            Button { Task { await jump(entry.id) } } label: {
              Text(entry.title).lineLimit(2)
                .fontWeight(entry.level == 1 ? .semibold : .regular)
                .foregroundStyle(active ? Color.accentColor : Color.primary)
                .padding(.leading, 10 + CGFloat(entry.level - 1) * 13).padding(.trailing, 8)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                .background(active ? Color.accentColor.opacity(0.13) : Color.clear,
                            in: RoundedRectangle(cornerRadius: 8))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).id(entry.id)
            .accessibilityLabel("\(entry.level) 级标题，\(entry.title)")
            .accessibilityAddTraits(active ? .isSelected : [])
          }
        }.padding(.horizontal, 6)
      }
      .onAppear {
        bridge.webView?.evaluateJavaScript("window.watchNoteHeadings?.(true)")
        if let id = bridge.activeHeading { proxy.scrollTo(id, anchor: .center) }
      }
      .onChange(of: bridge.activeHeading) { id in
        if let id { proxy.scrollTo(id, anchor: .center) }
      }
      .onDisappear { bridge.webView?.evaluateJavaScript("window.watchNoteHeadings?.(false)") }
#if YISHAN_SMOKE && targetEnvironment(simulator)
      .task {
        if ProcessInfo.processInfo.arguments.contains("-TestDocumentOutline"),
           let entry = entries.first, entry.level == 2, entry.title.contains("项目进展") {
          await jump(entry.id)
          if !unavailable {
            try? Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("heading-ok"))
          }
        }
      }
#endif
    }.font(.subheadline)
  }
}

private struct NoteDrawer: View {
  let bridge: IOSBlockNoteEditorBridge
  let blocks: JSONValue?
  private enum Tab { case outline, headings, recent }
  @State private var tab = Tab.outline
  @State private var recent: [BoardCard] = []
  @State private var recentFailed = false
  @State private var recentRetry = 0
  @State private var search = ""
  @EnvironmentObject private var trail: NoteTrail
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let current: BoardCard
  let currentTitle: String
  let boards: [KanbanShell]
  @Binding var expanded: Bool
  @Binding var folds: NoteOutlineFolds
  let select: (BoardCard, [KanbanShell], String?) async -> Void
  let navigate: (BoardCard, Int) async -> Void
  @AppStorage("yishankanban.ios.quick-sidebar-lift") private var lift = 0.0
  @GestureState private var translation: CGFloat = 0
  @State private var page: GlobalCardPage?
  @State private var loading = false
  @State private var failed = false
  @State private var projectId = ""

  @State private var homes = Set<String>()

  private var activeId: String {
    current.id.hasPrefix("ys-home-v1:") ? current.parentId ?? current.boardId : current.id
  }

  @MainActor private func openHome(_ board: String, directory: String? = nil) async {
    guard let page, activeId != (directory ?? board),
          let home = await model.openNoteHome(boardId: board, directoryId: directory, title: page.boards.first { $0.id == board }?.displayTitle ?? "") else { return }
    await select(home, page.boards, nil)
  }

  private func toggleBoard(_ id: String) {
    folds.boards.formSymmetricDifference([id])
  }

  var body: some View {
    GeometryReader { geometry in
      let height = geometry.size.height
      let actions = max(2, min(7, Int(height * 0.35 / 42)))
      let placement = { (dy: CGFloat) in
        SidebarPlacement(height: height, saved: lift, translation: dy, expanded: expanded, actions: actions)
      }
      let position = placement(translation)
      VStack(alignment: .trailing, spacing: 6) {
        if expanded {
          VStack(spacing: 4) {
            Picker("目录类型", selection: $tab) {
              Text("笔记目录").tag(Tab.outline)
              Text("文档大纲").tag(Tab.headings)
              Text("最近访问").tag(Tab.recent)
            }.pickerStyle(.segmented).padding(.horizontal, 7).padding(.top, 7)
            if tab == .headings {
              NoteHeadingList(close: { expanded = false }, bridge: bridge, blocks: blocks)
            } else if tab == .recent {
              recentList
            } else {
              PageSearchField(prompt: "查找笔记", query: $search).padding(.horizontal, 8)
              if search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                outline
              } else if !projectId.isEmpty {
                ProjectNoteMatches(model: model, project: projectId, query: search) { note, block in
                  if note.id == current.id {
                    expanded = false
                    if let block { Task { _ = await bridge.reveal(block) } }
                  } else { Task { await select(note, page?.boards ?? boards, block) } }
                }.id(search + "|" + String(describing: model.cardListRevision))
              }
            }
            if !trail.back.isEmpty || !trail.forward.isEmpty {
              HStack {
                Button { if let note = trail.back.last { Task { await navigate(note, -1) } } } label: {
                  Image("Nav-Left").frame(width: 44, height: 44)
                }.disabled(trail.back.isEmpty).accessibilityLabel("后退")
                Spacer()
                Button { if let note = trail.forward.last { Task { await navigate(note, 1) } } } label: {
                  Image("Nav-RightOutlined").frame(width: 44, height: 44)
                }.disabled(trail.forward.isEmpty).accessibilityLabel("前进")
              }.padding(.horizontal, 8)
            }
          }
            .task(id: model.remoteChangeVersion) { await load() }
            .frame(width: min(310, geometry.size.width * 0.72), height: position.panelHeight)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 15))
            .clipShape(RoundedRectangle(cornerRadius: 15))
            .shadow(color: .black.opacity(0.14), radius: 10, y: 3)
        }
        SidebarHandle(expanded: $expanded, translation: $translation, placement: placement,
          label: expanded ? "收起笔记目录" : "展开笔记目录")
          .frame(width: 48)
      }
      .padding(.trailing, 3).padding(.bottom, 64 + position.lift)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
    }
    .animation(.easeOut(duration: 0.18), value: expanded)
#if YISHAN_SMOKE && targetEnvironment(simulator)
    .onAppear { if ProcessInfo.processInfo.arguments.contains("-TestDocumentOutline") { tab = .headings } }
#endif
  }

  private var recentList: some View {
    ScrollView {
      LazyVStack(alignment: .leading) {
        if recentFailed { Button("重试") { recentRetry += 1 } }
        else if recent.isEmpty { Text("暂无最近访问").foregroundStyle(.secondary).padding() }
        ForEach(recent, id: \.id) { note in
          Button {
            if note.id == current.id { expanded = false }
            else { Task { await select(note, page?.boards ?? boards, nil) } }
          } label: {
            HStack {
              NoteOutlineIcon(kind: .note)
              Text(note.title).lineLimit(2)
              Spacer()
            }.padding(.horizontal, 12).frame(minHeight: 44).contentShape(Rectangle())
          }.foregroundStyle(note.id == current.id ? Color.accentColor : Color.primary)
        }
      }.font(.subheadline).buttonStyle(.plain)
    }
    .task(id: "\(projectId)|\(recentRetry)") {
      guard !projectId.isEmpty else { return }
      recentFailed = false
      do {
        let cards = try await model.libraryNotes(projectId)
        try Task.checkCancellation()
        let byId = Dictionary(cards.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        recent = model.recentNoteIDs(projectId).compactMap { byId[$0] }
      } catch { if !Task.isCancelled { recentFailed = true } }
    }
  }

  @ViewBuilder private var outline: some View {
    if let page {
      let groups = Dictionary(grouping: page.cards, by: \.boardId)
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 1) {
            ForEach(page.boards, id: \.id) { board in
              let entries = groups[board.id] ?? []
              if homes.contains(board.id) || !entries.isEmpty || board.id == current.boardId {
                HStack(spacing: 0) {
                  if !entries.isEmpty {
                    Button { toggleBoard(board.id) } label: {
                      Image(folds.boards.contains(board.id) ? "Nav-RightOutlined" : "Nav-DownOutlined")
                        .frame(width: 32, height: 40).contentShape(Rectangle())
                    }.accessibilityLabel(folds.boards.contains(board.id) ? "展开看板" : "收起看板")
                  }
                  Button {
                    if activeId == board.id { expanded = false }
                    else { Task { await openHome(board.id) } }
                  } label: {
                    HStack(spacing: 6) {
                      NoteOutlineIcon(kind: .kanban)
                      Text(board.displayTitle).fontWeight(.semibold).lineLimit(1)
                    }
                    .padding(.leading, entries.isEmpty ? 32 : 0)
                    .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading).contentShape(Rectangle())
                  }.accessibilityHint("打开看板首页")
                }
                .foregroundStyle(activeId == board.id ? Color.accentColor : Color.primary)
                .background(activeId == board.id ? Color.accentColor.opacity(0.13) : Color.clear,
                  in: RoundedRectangle(cornerRadius: 8))
                .padding(.horizontal, 5).id(board.id)
                if !folds.boards.contains(board.id) {
                  branch(entries)
                }
              }
            }
            if failed { Button("重试") { Task { await load() } } }
            else if loading { ProgressView() }
            else if page.nextCursor != nil {
              Button("加载更多") { Task { await load(more: true) } }.frame(minHeight: 40)
            }
          }.padding(.vertical, 6)
        }
        .onAppear { proxy.scrollTo(activeId, anchor: .center) }
        .onChange(of: loading) { active in
          if !active && (activeId == current.boardId || page.cards.contains(where: { $0.id == activeId })) {
            proxy.scrollTo(activeId, anchor: .center)
          }
        }
      }.font(.subheadline).buttonStyle(.plain)
    } else if failed {
      Button("目录加载失败，点按重试") { Task { await load() } }
    } else {
      ProgressView()
    }
  }

  @ViewBuilder private func branch(_ entries: [BoardCard]) -> some View {
    let parents = Set(entries.compactMap(\.parentId))
    let index = Dictionary(uniqueKeysWithValues: entries.map { ($0.id, $0) })
    ForEach(folds.ordered(entries, searching: false), id: \.id) { entry in
      let folder = entry.cardType == .directory
      let active = entry.id == activeId
      HStack(spacing: 4) {
        if parents.contains(entry.id) {
          Button {
            if !folds.entries.insert(entry.id).inserted { folds.entries.remove(entry.id) }
          } label: {
            Image(folds.entries.contains(entry.id) ? "Nav-RightOutlined" : "Nav-DownOutlined")
              .frame(width: 28, height: 38)
          }.accessibilityLabel(folds.entries.contains(entry.id) ? "展开" : "收起")
        }
        Button {
          if active { expanded = false }
          else if let page {
            Task { await select(entry, page.boards, nil) }
          }
        } label: {
          HStack(spacing: 6) {
            NoteOutlineIcon(kind: folder ? .folder : .note)
            Text(active && !folder ? currentTitle : entry.title).lineLimit(2)
            Spacer(minLength: 0)
          }
          .padding(.leading, parents.contains(entry.id) ? 0 : 32)
          .frame(minHeight: 38).contentShape(Rectangle())
        }
      }
      .padding(.leading, 12 + depth(entry, index) * 12).padding(.trailing, 8)
      .foregroundStyle(active ? Color.accentColor : Color.primary)
      .background(active ? Color.accentColor.opacity(0.13) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
      .padding(.horizontal, 5).id(entry.id)
    }
  }

  private func depth(_ entry: BoardCard, _ index: [String: BoardCard]) -> CGFloat {
    var seen = Set<String>()
    var parent = entry.parentId
    while let id = parent, seen.count < 6, seen.insert(id).inserted { parent = index[id]?.parentId }
    return CGFloat(seen.count)
  }

  @MainActor private func load(more: Bool = false) async {
    let generation = model.workspaceCacheGeneration
    loading = true
    failed = false
    defer { if !Task.isCancelled { loading = false } }
    if let board = boards.first(where: { $0.id == current.boardId }) {
      projectId = board.projectId
    } else {
      projectId = await model.referenceLocation("note", current.id)?.projectId ?? ""
    }
    guard !projectId.isEmpty else { failed = true; return }
    var result = more ? page : nil
    var owners = more ? homes : Set<String>()
    var cursors = Set<String>()
    repeat {
      guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
      guard let next = await model.loadProjectNotes(projectId: projectId, cursor: result?.nextCursor) else {
        failed = true
        return
      }
      guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
      var ids = next.cards.filter { $0.cardType == .directory }.map {
        YishanKanbanWorkspaceModel.homeId(boardId: $0.boardId, directoryId: $0.id)
      }
      if result == nil {
        ids += next.boards.map { YishanKanbanWorkspaceModel.homeId(boardId: $0.id, directoryId: nil) }
      }
      if !ids.isEmpty { owners.formUnion(await model.homeOwners(ids)) }
      guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
      result = mergeGlobalCardPages(result, next)
      if more || activeId == current.boardId || next.cards.contains(where: { $0.id == activeId }) { break }
      guard let cursor = next.nextCursor, cursors.insert(cursor.id).inserted else { break }
    } while true
    if let result, !more {
      folds.reveal(board: current.boardId, parent: current.parentId, cards: result.cards)
    }
    homes = owners
    page = result
#if YISHAN_SMOKE && targetEnvironment(simulator)
    if ProcessInfo.processInfo.arguments.contains("-TestNoteDrawer"),
       let result, let child = result.cards.first(where: { $0.parentId == current.id && $0.title == "复盘一" }) {
      await select(child, result.boards, nil)
    } else if ProcessInfo.processInfo.arguments.contains("-TestDrawerHome"),
              current.title == "复盘一", owners.contains(current.boardId) {
      await openHome(current.boardId)
    }
#endif
  }
}

private struct IOSBlockNoteEditor: UIViewRepresentable {
  @Binding var document: [String: JSONValue]
  let bridge: IOSBlockNoteEditorBridge
  let workspace: URL?

  let initialBlockId: String?
  let readingKey: String
  let foldedIds: [String]
  let saveFolds: ([String]) -> Void
  let convertSelection: (String) -> Void
  let resolve: (String, String) async -> ReferenceLocation?
  let follow: (String, String) -> Void
  let unavailable: () -> Void

  func makeCoordinator() -> Coordinator { Coordinator(editor: self) }

  func makeUIView(context: Context) -> WKWebView {
    let controller = WKUserContentController()
    if let url = Bundle.main.url(forResource: "NoteEditor", withExtension: "js"),
       let script = try? String(contentsOf: url, encoding: .utf8) {
      controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart,
                                            forMainFrameOnly: true))
    }
    controller.add(context.coordinator, name: "yishankanbanDocument")
    controller.add(context.coordinator, name: "yishankanbanFolds")
    controller.add(context.coordinator, name: "yishankanbanHeading")
    controller.add(context.coordinator, name: "yishankanbanReading")
    controller.add(context.coordinator, name: "yishankanbanConvert")
    controller.add(context.coordinator, name: "yishankanbanCopyReference")
    controller.add(context.coordinator, name: "yishankanbanReference")
    controller.add(context.coordinator, name: "yishankanbanCopyBlocks")
    controller.add(context.coordinator, name: "yishankanbanPicker")
    controller.add(context.coordinator, name: "yishankanbanOpenLink")
    controller.add(context.coordinator, name: "yishankanbanEmbed")
    let configuration = WKWebViewConfiguration()
    configuration.userContentController = controller
    configuration.setURLSchemeHandler(NoteImageHandler(workspace: workspace), forURLScheme: "yishankanban-attachment")
    let view = WKWebView(frame: .zero, configuration: configuration)
    view.isOpaque = false
    view.backgroundColor = .clear
    view.scrollView.backgroundColor = .clear
    bridge.webView = view
    view.navigationDelegate = context.coordinator
    view.uiDelegate = context.coordinator
    context.coordinator.load(document, in: view)
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {
    context.coordinator.editor = self
    context.coordinator.loadIfNeeded(document, in: view)
  }

  static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanDocument")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanFolds")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanHeading")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanReading")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanConvert")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanCopyReference")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanReference")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanCopyBlocks")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanPicker")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanOpenLink")
    view.configuration.userContentController.removeScriptMessageHandler(forName: "yishankanbanEmbed")
    view.navigationDelegate = nil
  }

  @MainActor final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
      guard frame.isMainFrame, var presenter = webView.window?.rootViewController else {
        completionHandler(false)
        return
      }
      while let next = presenter.presentedViewController { presenter = next }
      let alert = UIAlertController(title: "删除待办？", message: "自动生成的关联任务也会移入回收站。手动关联的任务会保留。", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
      alert.addAction(UIAlertAction(title: "删除", style: .destructive) { _ in completionHandler(true) })
      presenter.present(alert, animated: true)
    }

    var editor: IOSBlockNoteEditor
    private var loadedDigest = ""
    private var revealed = false
    #if YISHAN_SMOKE && targetEnvironment(simulator)
    private var restoringReadingTest = false
    #endif

    init(editor: IOSBlockNoteEditor) { self.editor = editor }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      guard webView === editor.bridge.webView else { return }
      editor.bridge.ready = true
      webView.evaluateJavaScript("typeof window.toggleNoteFind === 'function'") { [weak self, weak webView] value, _ in
        guard let self, let webView, webView === self.editor.bridge.webView else { return }
        self.editor.bridge.canFind = (value as? Bool) == true
      }
      #if YISHAN_SMOKE && targetEnvironment(simulator)
      if ProcessInfo.processInfo.arguments.contains("-TestNotes") {
        Task {
          if restoringReadingTest {
            let restored = try? await webView.callAsyncJavaScript("""
              document.querySelector('.ProseMirror').style.paddingBottom = '180vh'
              await new Promise(resolve => setTimeout(resolve, 400))
              return Math.abs(document.querySelector('.note-writing-area').scrollTop - 120) < 2
                && !document.querySelector('#toolbar').offsetHeight
              """, arguments: [:], in: nil, contentWorld: .page)
            if restored as? Bool == true {
              try? Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("rich-editor-ok"))
            }
            return
          }
          let ready = try? await webView.evaluateJavaScript(
            "!!document.querySelector('.ProseMirror li[data-type=taskItem]') && !!document.querySelector('.ProseMirror img') && mounted")
          if ready as? Bool == true && ProcessInfo.processInfo.arguments.contains("-TestBlockReference") {
            _ = try? await webView.evaluateJavaScript("""
              (() => {
                const h = document.querySelector('.ProseMirror h2')
                h.closest('.ProseMirror').focus()
                getSelection().collapse(h.firstChild, 0)
              })()
              """)
            try? await Task.sleep(nanoseconds: 200_000_000)
            _ = try? await webView.evaluateJavaScript("""
              document.querySelector('#toolbar [aria-label="复制块引用"]').click()
              document.querySelector('.ProseMirror').blur()
              """)
          }
          let collapsed = try? await webView.evaluateJavaScript(
            "document.querySelector('.fold-toggle')?.click(); !!document.querySelector('.fold-hidden')")
          try? await Task.sleep(nanoseconds: 500_000_000)
          let heights = try? await webView.callAsyncJavaScript("""
            const root = document.querySelector('.ProseMirror')
            const bar = document.querySelector('#toolbar')
            const settle = () => new Promise(resolve => setTimeout(resolve, 120))
            const initial = bar.offsetHeight
            root.focus()
            await settle()
            const active = bar.offsetHeight
            root.blur()
            await settle()
            return [initial, active, bar.offsetHeight]
            """, arguments: [:], in: nil, contentWorld: .page) as? [Int]
          let values = heights ?? []
          try? Data(String(describing: values).utf8).write(to:
            FileManager.default.temporaryDirectory.appendingPathComponent("toolbar-heights"))
          if ready as? Bool == true && collapsed as? Bool == true &&
             values.count == 3 && values[0] == 0 && values[1] > 0 && values[2] == 0 {
            if ProcessInfo.processInfo.arguments.contains("-TestBlockFocus") {
              let ok = try? await webView.callAsyncJavaScript("""
                const root = document.querySelector('.ProseMirror')
                const before = JSON.stringify(doc)
                const h = root.querySelector('h2')
                const img = root.querySelector('img')
                root.focus()
                getSelection().collapse(h.firstChild, 0)
                await new Promise(resolve => setTimeout(resolve, 200))
                document.querySelector('#toolbar [aria-label="聚焦此块"]').click()
                const path = document.querySelector('#block-path')
                if (path.hidden || !h.offsetHeight || img.getClientRects().length ||
                    !path.querySelector('[aria-current]').textContent.includes('项目进展')) return false
                path.querySelector('button').click()
                root.blur()
                return path.hidden && !!img.getClientRects().length && JSON.stringify(doc) === before
                """, arguments: [:], in: nil, contentWorld: .page)
              guard ok as? Bool == true else { return }
              try? Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("block-focus-ok"))
            }
            if ProcessInfo.processInfo.arguments.contains("-TestNoteFind") {
              let ok = try? await webView.callAsyncJavaScript("""
                const snapshot = () => JSON.stringify(doc, (_, value) =>
                  value && typeof value === 'object' && !Array.isArray(value)
                    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
                const before = snapshot()
                window.toggleNoteFind()
                const panel = document.querySelector('#note-find')
                const [query, replacement] = panel.querySelectorAll('input')
                const [prev, next, replace, all, close] = panel.querySelectorAll('button')
                const search = text => { query.value = text; query.dispatchEvent(new Event('input')) }
                const count = () => panel.querySelector('output').textContent
                search('会议')
                if (count() !== '1/2') return false
                next.click()
                if (count() !== '2/2' || !document.querySelector('.fold-hidden .find-current')?.getClientRects().length) return false
                prev.click()
                replacement.value = '例会'
                replace.click()
                if (count() !== '1/1' || !JSON.stringify(doc).includes('例会纪要')) return false
                search('例会')
                replacement.value = '会议'
                replace.click()
                search('会议')
                replacement.value = '讨论'
                all.click()
                if (snapshot() !== before) return false
                all.click()
                search('讨论')
                if (count() !== '1/2') return false
                replacement.value = '会议'
                all.click(); all.click()
                close.click()
                return panel.hidden && snapshot() === before && !document.querySelector('.find-hit')
                """, arguments: [:], in: nil, contentWorld: .page)
              guard ok as? Bool == true else { return }
              try? Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("note-find-ok"))
            }
            if ProcessInfo.processInfo.arguments.contains("-TestBlockProperties") {
              let ok = try? await webView.callAsyncJavaScript("""
                const root = document.querySelector('.ProseMirror')
                root.focus()
                getSelection().collapse(root.querySelector('h2').firstChild, 0)
                await new Promise(resolve => setTimeout(resolve, 220))
                const open = () => document.querySelector('#toolbar [aria-label="块属性"]').click()
                open()
                const dialog = document.querySelector('#block-properties')
                const [title, aliases] = dialog.querySelectorAll('input')
                title.value = ' 项目进度 '
                aliases.value = '周报，进展, 周报'
                dialog.querySelector('textarea').value = '手机备注'
                dialog.querySelector('[type=submit]').click()
                await new Promise(resolve => setTimeout(resolve, 300))
                root.blur()
                return doc.blocks[0].metadata?.name === '项目进度'
                """, arguments: [:], in: nil, contentWorld: .page)
              guard ok as? Bool == true else { return }
            }
            if ProcessInfo.processInfo.arguments.contains("-TestNoteTable") {
              let ok = try? await webView.callAsyncJavaScript("""
                const root = document.querySelector('.ProseMirror')
                const wait = () => new Promise(resolve => setTimeout(resolve, 240))
                const paragraph = Array.from(root.querySelectorAll('p')).find(p => p.dataset.id === doc.blocks[3].id)
                root.focus()
                getSelection().collapse(paragraph, paragraph.childNodes.length)
                await wait()
                const press = label => Array.from(document.querySelectorAll('button')).find(el => el.textContent === label).click()
                press('表格')
                await wait()
                if (root.querySelectorAll('th').length !== 3 || root.querySelectorAll('td').length !== 6) return false
                press('下方加行')
                press('右侧加列')
                await wait()
                const cells = () => root.querySelectorAll('td,th')
                if (cells().length !== 16) return false
                const original = cells()[4].dataset.id
                getSelection().collapse(cells()[4].querySelector('p'), 0)
                await wait()
                press('选范围')
                cells()[5].click()
                await wait()
                press('合并单元格')
                await wait()
                if (cells().length !== 15) return false
                press('拆分单元格')
                await wait()
                const valid = root.querySelectorAll('tr').length === 4 && cells().length === 16 &&
                  !!original && cells()[4].dataset.id === original && cells()[5].dataset.id !== original
                root.blur()
                return valid && !document.querySelector('#table-options').offsetHeight ? cells()[5].dataset.id : null
                """, arguments: [:], in: nil, contentWorld: .page)
              guard let splitID = ok as? String, !splitID.isEmpty else { return }
              try? Data(splitID.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("split-cell-id"))
            }
            if ProcessInfo.processInfo.arguments.contains("-TestReading") {
              _ = try? await webView.callAsyncJavaScript("""
                document.querySelector('.ProseMirror').style.paddingBottom = '180vh'
                const pane = document.querySelector('.note-writing-area')
                pane.dispatchEvent(new Event('touchstart', { bubbles: true }))
                pane.scrollTop = 120
                await new Promise(resolve => setTimeout(resolve, 400))
                window.noteReading.flush()
                """, arguments: [:], in: nil, contentWorld: .page)
              guard UserDefaults.standard.data(forKey: editor.readingKey) != nil else { return }
              restoringReadingTest = true
              load(editor.document, in: webView)
              return
            }
            try? Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("rich-editor-ok"))
            if ProcessInfo.processInfo.arguments.contains("-TestConvert") {
              try? await Task.sleep(nanoseconds: 1_000_000_000)
              _ = try? await webView.evaluateJavaScript("""
                (() => {
                  const root = document.querySelector('.ProseMirror')
                  root.focus()
                  getSelection().setBaseAndExtent(root.querySelector('h2').firstChild, 2,
                    root.querySelector('p').firstChild, 3)
                  setTimeout(() => Array.from(document.querySelectorAll('#toolbar button'))
                    .find(button => button.textContent === '转为任务卡片')?.click(), 200)
                })()
                """)
            }
          }
        }
      }
      #endif
      guard !revealed, let target = editor.initialBlockId else { return }
      revealed = true
      Task {
        if !(await editor.bridge.reveal(target)) { editor.unavailable() }
      }
    }

    func loadIfNeeded(_ value: [String: JSONValue], in view: WKWebView) {
      guard let digest = IOSNoteEncoding.payload(value), digest != loadedDigest else { return }
      load(value, in: view)
    }

    func load(_ value: [String: JSONValue], in view: WKWebView) {
      guard let encoded = IOSNoteEncoding.payload(value) else { return }
      loadedDigest = encoded
      let folds = (try? JSONEncoder().encode(editor.foldedIds)) ?? Data("[]".utf8)
      let position = editor.initialBlockId == nil || revealed
        ? UserDefaults.standard.data(forKey: editor.readingKey) : nil
      view.loadHTMLString(Self.html(payload: encoded, folds: folds.base64EncodedString(),
        reading: (position ?? Data("null".utf8)).base64EncodedString()), baseURL: nil)
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
      guard message.frameInfo.isMainFrame, message.webView === editor.bridge.webView else { return }
      if message.name == "yishankanbanCopyBlocks" {
        guard let markdown = message.body as? String, !markdown.isEmpty else { return }
        UIPasteboard.general.string = markdown
        return
      }
      if message.name == "yishankanbanCopyReference" {
        guard let item = message.body as? [String: String],
              let id = item["id"], !id.isEmpty, id.utf8.count <= 512,
              let encoded = id.addingPercentEncoding(withAllowedCharacters:
                CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")),
              let label = item["label"], !label.isEmpty, label.count <= 80,
              !label.contains("]"), !label.contains("\n") else { return }
        let reference = "[\(label)](yishankanban-ref://note_block/\(encoded))"
#if YISHAN_SMOKE && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-TestBlockReference") {
          try? Data(reference.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("copied-reference"))
          return
        }
#endif
        UIPasteboard.general.string = reference
        return
      }
      if message.name == "yishankanbanHeading" {
        guard let id = message.body as? String else { return }
        editor.bridge.activeHeading = id.isEmpty ? nil : id
        return
      }
      if message.name == "yishankanbanReading" {
        guard let item = message.body as? [String: Any],
              let id = item["blockId"] as? String, id.utf8.count <= 512,
              let top = item["top"] as? Double, top.isFinite, top >= 0,
              let offset = item["offset"] as? Double, offset.isFinite else { return }
        if top == 0 {
          UserDefaults.standard.removeObject(forKey: editor.readingKey)
        } else if let data = try? JSONSerialization.data(withJSONObject: [
          "blockId": id, "offset": offset, "top": top
        ]) {
          UserDefaults.standard.set(data, forKey: editor.readingKey)
        }
        return
      }
      if message.name == "yishankanbanConvert" {
        guard let text = message.body as? String, !text.isEmpty else { return }
        editor.convertSelection(text)
        return
      }
      if message.name == "yishankanbanFolds" {
        guard let ids = message.body as? [String], ids.count <= 500 else { return }
        editor.saveFolds(ids)
        return
      }
      if message.name == "yishankanbanEmbed" {
        guard let item = message.body as? [String: String], let type = item["type"],
              let id = item["id"], let view = message.webView else { return }
        Task { [weak view] in
          let target = await editor.resolve(type, id)
          guard let view, view === editor.bridge.webView else { return }
          let preview = target.map { String($0.content.prefix(180)) } ?? ""
          _ = try? await view.callAsyncJavaScript("showEmbed(type,id,title,preview)",
            arguments: ["type": type, "id": id, "title": target?.title ?? "引用目标不可用", "preview": preview],
            in: nil, contentWorld: .page)
        }
        return
      }
      if message.name == "yishankanbanOpenLink" {
        guard let raw = message.body as? String, let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), ["http", "https", "mailto", "tel"].contains(scheme),
              url.user == nil, url.password == nil,
              scheme == "mailto" || scheme == "tel" || url.host?.isEmpty == false else { return }
        UIApplication.shared.open(url)
        return
      }
      if message.name == "yishankanbanPicker" {
        switch message.body as? String {
        case "image": editor.bridge.pickingPhoto = true
        case "reference": editor.bridge.pickingReference = true
        default: break
        }
        return
      }
      if message.name == "yishankanbanReference" {
        guard let item = message.body as? [String: String], let type = item["type"],
              let id = item["id"], !id.isEmpty, ["note", "note_block", "card", "bound_task"].contains(type) else { return }
        editor.follow(type, id)
        return
      }
      guard let raw = message.body as? String, let data = raw.data(using: .utf8),
            let value = try? JSONDecoder().decode([String: JSONValue].self, from: data),
            let payload = IOSNoteEncoding.payload(value) else { return }
      loadedDigest = payload
      editor.document = value
    }

    private static func html(payload: String, folds: String, reading: String) -> String {
      #"""
      <!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src yishankanban-attachment:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><meta name='viewport'  content='width=device-width,initial-scale=1'>
      <style>
      :root{color-scheme:light dark}*{box-sizing:border-box}body{margin:0;padding:10px;background:transparent;font:-apple-system-body;color:CanvasText}
      #toolbar{position:sticky;top:0;z-index:2;padding:6px 0;background:Canvas;display:flex;gap:5px;overflow-x:auto}button{font:inherit;color:inherit;background:color-mix(in srgb,CanvasText 8%,Canvas);border:0;border-radius:7px;padding:6px 9px;white-space:nowrap}
      .block{position:relative;margin:4px 0;padding:8px 38px 8px 10px;border-radius:8px}.block:focus-within{background:color-mix(in srgb,Highlight 10%,transparent)}
      .text{outline:none;min-height:1.35em;white-space:pre-wrap}.heading .text{font-size:1.25em;font-weight:650}.blockquote{border-left:3px solid GrayText}.code_block{font-family:ui-monospace,monospace;background:color-mix(in srgb,CanvasText 7%,Canvas)}
      .task_list_item{display:grid;grid-template-columns:22px minmax(0,1fr);align-items:start}.task_list_item>.actions,.task_list_item>.children{grid-column:2}.task_list_item>input{margin-top:3px}
      .block.located{outline:2px solid Highlight;background:color-mix(in srgb,Highlight 16%,transparent)}
      .block{scroll-margin-top:62px;padding-right:43px}.block .block{padding-right:4px;padding-top:34px}.inline-ref{padding:1px 5px;color:LinkText;white-space:normal;overflow-wrap:anywhere}
      .rich-run{outline:none;white-space:pre-wrap;overflow-wrap:anywhere}.rich-run:focus{background:color-mix(in srgb,Highlight 10%,transparent)}
      .children{padding-left:18px}.actions{position:absolute;right:4px;top:4px;display:flex;gap:2px}.actions button{padding:6px 10px;color:GrayText}
      .actions.open{z-index:3;flex-wrap:wrap;justify-content:end;background:Canvas;padding:4px;border-radius:10px;box-shadow:0 3px 16px #8885}
      .actions.open button{min-height:36px;color:CanvasText}
      .actions.open button:last-child{color:#d33}
      .embed{display:block;width:100%;padding:9px;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere}.readonly{color:GrayText;font-size:.9em}
      body:not(.mobile-note):not(:has(#root [contenteditable]:focus)) > #toolbar{display:none}
      </style></head><body><div id='toolbar' onmousedown="event.preventDefault()">
      <button onclick="addBlock('paragraph')">＋ 段落</button><button onclick="addBlock('heading')">标题</button>
      <button onclick="addBlock('bullet_list_item')">列表</button><button onclick="addBlock('task_list_item')">待办</button>
      </div><main id='root'></main>
      <script>
      const bytes=Uint8Array.from(atob('\#(payload)'),c=>c.charCodeAt(0));let doc=JSON.parse(new TextDecoder().decode(bytes));
      const editableTypes=new Set(['paragraph','heading','blockquote','code_block','list_item','bullet_list_item','ordered_list_item','task_list_item','details_summary','details_content','table_cell','table_header']);
      function find(list,id){for(const b of list||[]){if(b.id===id)return b;const v=find(b.children,id);if(v)return v}return null}
      function textOf(b){return(b.content||[]).map(n=>n.type==='text'?n.text:n.type==='line_break'?'\n':'').join('')}
      const blockElements=new Map();
      function revealBlock(id){
        const node=blockElements.get(id);
        if(!node)return false;
        node.scrollIntoView({block:'center',behavior:'smooth'});
        node.classList.add('located');
        clearTimeout(node.highlightTimer);
        node.highlightTimer=setTimeout(()=>node.classList.remove('located'),2000);
        return true;
      }
      function safelyEditable(b){
        return editableTypes.has(b.type)&&(b.content||[]).every(n=>
          n.type==='text'&&typeof n.text==='string'&&Object.keys(n).every(k=>k==='type'||k==='text') ||
          n.type==='line_break'&&Object.keys(n).length===1);
      }
      function referenceButton(node){
        const button=document.createElement('button');
        button.className='inline-ref';
        button.textContent=node.label||'引用';
        button.onclick=()=>window.webkit.messageHandlers.yishankanbanReference.postMessage({type:node.targetType,id:node.targetId});
        return button;
      }
      function imageNode(node){
        const props=node.props||{};
        const img=document.createElement('img');
        img.alt=props.alt||'[图片暂不可用]';
        img.style.maxWidth='100%';
        img.style.width=(Math.min(1,Math.max(0.01,Number(props.ratio)||1))*100)+'%';
        img.loading='lazy';
        if(/^yishankanban-attachment:\/\/image\/[a-f0-9]{64}\.(png|jpg|gif|webp|avif)$/.test(props.src||''))img.src=props.src;
        return img;
      }
      const embeds=new Map();
      function showEmbed(type,id,title,preview){
        for(const button of embeds.get(JSON.stringify([type,id]))||[]){
          button.textContent=title+(preview?'\n'+preview:'');
        }
      }
      function refreshEmbeds(){
        for(const key of embeds.keys()){
          const [type,id]=JSON.parse(key);
          window.webkit.messageHandlers.yishankanbanEmbed.postMessage({type,id});
        }
      }
      window.addEventListener?.('focus',refreshEmbeds);
      function renderRich(b,t){
        t.textContent='';
        if(b.type==='image'){t.appendChild(imageNode(b));return}
        if(b.type==='block_embed'&&b.props?.targetId){
          const props={targetType:'note_block',...b.props};
          const button=referenceButton(props);button.className='embed';
          const key=JSON.stringify([props.targetType,props.targetId]);
          if(!embeds.has(key))embeds.set(key,[]);
          embeds.get(key).push(button);t.appendChild(button);return
        }
        for(const n of b.content||[]){
          if(n.type==='entity_reference'){t.appendChild(referenceButton(n));continue}
          if(n.type==='image'){t.appendChild(imageNode(n));continue}
          const run=document.createElement('span');
          if(n.type==='text'&&typeof n.text==='string'){
            run.textContent=n.text;
            if(editableTypes.has(b.type)){
              run.className='rich-run';run.contentEditable='plaintext-only';
              run.oninput=()=>{n.text=run.innerText;emit()};
            }
          }else{
            run.className='readonly';
            run.textContent=n.type==='line_break'?'\n':n.type==='math_inline'?n.latex:'[保留内容]';
          }
          t.appendChild(run);
        }
        if(!t.children.length){t.classList.add('readonly');t.textContent='['+b.type+'] 此块会被完整保留'}
      }
      function renderBlock(b,parent,index){const el=document.createElement('div');el.className='block '+b.type;el.dataset.id=b.id;blockElements.set(b.id,el);
        if(b.type==='task_list_item'){const check=document.createElement('input');check.type='checkbox';check.checked=!!b.props?.checked;check.onchange=()=>{b.props={...(b.props||{}),checked:check.checked};emit()};el.appendChild(check)}
        const t=document.createElement('div');t.className='text';t.textContent=textOf(b)||'';
        if(safelyEditable(b)){t.contentEditable='true';t.oninput=()=>{b.content=t.innerText.split('\n').flatMap((line,i,a)=>i<a.length-1?[{type:'text',text:line},{type:'line_break'}]:[{type:'text',text:line}]);emit()}}
        else{renderRich(b,t)}el.appendChild(t);
        const a=document.createElement('div');a.className='actions';
        const more=document.createElement('button');more.textContent='•••';more.title='块操作';
        more.onclick=()=>{
          if(openActions===a){closeActions();return}
          closeActions();openActions=a;a.className='actions open';a.replaceChildren();
          for(const [label,action] of [['上移',-1],['下移',1],['复制',2],['删除',0]]){
            const x=document.createElement('button');x.textContent=label;
            x.disabled=action===-1&&index===0||action===1&&index===parent.length-1;
            x.onclick=()=>{closeActions();changeBlock(parent,index,action)};
            a.appendChild(x);
          }
        };
        a.restore=()=>{a.className='actions';a.replaceChildren();a.appendChild(more)};
        a.restore();el.appendChild(a);
        if(b.children?.length){const c=document.createElement('div');c.className='children';b.children.forEach((child,i)=>c.appendChild(renderBlock(child,b.children,i)));el.appendChild(c)}return el}
      let openActions=null;
      function closeActions(){openActions?.restore();openActions=null}
      document.body.addEventListener('pointerdown',e=>{if(openActions&&!openActions.contains(e.target))closeActions()});
      function duplicateBlock(original){
        const copy=JSON.parse(JSON.stringify(original));
        function renew(b){
          b.id=crypto.randomUUID();
          for(const n of b.content||[])if(n.type==='image')n.id=crypto.randomUUID();
          if(b.type==='task_list_item'&&b.props){
            for(const key of ['boundTaskId','boundTaskTitle','bindingState','reopenStatus'])delete b.props[key];
          }
          for(const child of b.children||[])renew(child);
        }
        renew(copy);return copy;
      }
      function changeBlock(parent,index,action){
        const b=parent[index];let target=b.id;
        if(action===0){
          if(hasTodo(b)&&!window.confirm('删除待办？'))return;
          parent.splice(index,1);target=null;
        }else if(action===2){
          const copy=duplicateBlock(b);parent.splice(index+1,0,copy);target=copy.id;
        }else{
          const to=index+action;if(to<0||to>=parent.length)return;
          [parent[index],parent[to]]=[parent[to],parent[index]];
        }
        render();emit();if(target)revealBlock(target);
      }
      function insertReference(targetType,targetId,label,embed){
        const id=crypto.randomUUID();
        const ref={targetType,targetId,label};
        doc.blocks.push(embed?{id,type:'block_embed',props:ref}:
          {id,type:'paragraph',content:[{type:'entity_reference',...ref}]});
        render();emit();revealBlock(id);
      }
      function render(){closeActions();embeds.clear();blockElements.clear();const root=document.getElementById('root');root.replaceChildren();(doc.blocks||[]).forEach((b,i)=>root.appendChild(renderBlock(b,doc.blocks,i)));refreshEmbeds()}
      function hasTodo(b){return b.type==='task_list_item'||(b.children||[]).some(hasTodo)}
      function mergeBindings(saved){
        const bindings=new Map();
        function visit(blocks,fn){for(const b of blocks||[]){if(b.type==='task_list_item')fn(b);visit(b.children,fn)}}
        visit(saved.blocks,b=>bindings.set(b.id,b.props||{}));
        visit(doc.blocks,b=>{
          const props=bindings.get(b.id);
          if(!props||!props.boundTaskId||b.props?.boundTaskId&&b.props.boundTaskId!==props.boundTaskId)return;
          b.props=b.props||{};
          for(const key of ['boundTaskId','boundTaskTitle','bindingState','reopenStatus']){
            if(key in props)b.props[key]=props[key];
          }
        });
      }
      function insertImage(src){
        const id=crypto.randomUUID();
        doc.blocks.push({type:'image',id,props:{src,ratio:1,alt:''}});
        render();emit();revealBlock(id);
      }
      function addBlock(type){doc.blocks=doc.blocks||[];const block={id:crypto.randomUUID(),type,content:[{type:'text',text:''}]};if(type==='heading')block.props={level:2};if(type==='task_list_item')block.props={checked:false};doc.blocks.push(block);render();emit();setTimeout(()=>document.querySelector('.block:last-child .text')?.focus(),0)}
      let timer, composing=false, waitingBindings;
      function receiveBindings(saved){
        if(composing){waitingBindings=saved;return}
        mergeBindings(saved);
        clearTimeout(timer);timer=0;
        window.webkit.messageHandlers.yishankanbanDocument.postMessage(JSON.stringify(doc));
      }
      function emit(){
        if(composing)return;
        if(timer)return;
        timer=setTimeout(()=>{timer=0;if(!composing)window.webkit.messageHandlers.yishankanbanDocument.postMessage(JSON.stringify(doc))},100);
      }
      document.addEventListener('compositionstart',()=>{composing=true;clearTimeout(timer);timer=0},true);
      document.addEventListener('compositionend',()=>{
        composing=false;
        if(waitingBindings){
          const saved=waitingBindings;waitingBindings=null;
          setTimeout(()=>receiveBindings(saved),0);
        }
        emit();
      },true);
      document.body.addEventListener('click',event=>{if(event.target!==document.body&&event.target.id!=='root')return;const texts=document.querySelectorAll('.block .text[contenteditable=true]');const last=texts[texts.length-1];if(last){last.focus();const range=document.createRange();range.selectNodeContents(last);range.collapse(false);const selection=getSelection();selection.removeAllRanges();selection.addRange(range)}});
      let mounted=false;
      try {
        mounted=window.YishanEditor?.mount(doc,next=>{doc=next;emit()},
          (name,body)=>window.webkit.messageHandlers[name].postMessage(body),
          JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('\#(folds)'),c=>c.charCodeAt(0)))));
      } catch { mounted=false }
      if(!mounted)render();
      window.noteReading=window.YishanEditor?.trackReadingPosition(
        JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('\#(reading)'),c=>c.charCodeAt(0)))),
        position=>window.webkit.messageHandlers.yishankanbanReading.postMessage(position));
      </script></body></html>
      """#
    }
  }
}
#endif

private struct SidebarHandle: View {
  @Binding var expanded: Bool
  let translation: GestureState<CGFloat>
  let placement: (CGFloat) -> SidebarPlacement
  let label: LocalizedStringKey
  @AppStorage("yishankanban.ios.quick-sidebar-lift") private var sidebarLift = 0.0

  var body: some View {
      Image("Nav-Up")
        .font(.system(size: 13, weight: .bold))
        .rotationEffect(.degrees(expanded ? 180 : 0))
        .frame(width: 34, height: 42)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 6, coordinateSpace: .global)
          .updating(translation) { value, state, _ in state = value.translation.height }
          .onEnded { value in
            sidebarLift = Double(placement(value.translation.height).lift)
          }
          .exclusively(before: TapGesture().onEnded { expanded.toggle() }))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { expanded.toggle() }
        .accessibilityAdjustableAction { direction in
          sidebarLift = Double(placement(direction == .increment ? -44 : 44).lift)
        }
        .accessibilityHint("上下拖动调整位置")
        .foregroundStyle(.primary)
        .background(.ultraThinMaterial, in: Capsule())
        .overlay { Capsule().stroke(Color.secondary.opacity(0.18), lineWidth: 0.5) }
        .shadow(color: .black.opacity(0.1), radius: 8, y: 3)
        .accessibilityLabel(label)
  }
}

private extension View {
  @ViewBuilder func cardPresentation<Detail: View>(_ card: BoardCard?, isPresented: Binding<Bool>,
    onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Detail) -> some View {
#if os(iOS)
    let note = card?.cardType == .note
    // Keep the presenting view mounted when selection changes.
    self.fullScreenCover(isPresented: Binding(get: { !note && isPresented.wrappedValue },
      set: { if !note { isPresented.wrappedValue = $0 } }), onDismiss: onDismiss, content: content)
      .fullScreenCover(isPresented: Binding(get: { note && isPresented.wrappedValue },
        set: { if note { isPresented.wrappedValue = $0 } }), onDismiss: onDismiss, content: content)
#else
    self.sheet(isPresented: isPresented, onDismiss: onDismiss, content: content)
#endif
  }

  @ViewBuilder func linkedNotePresentation<Detail: View>(_ selection: Binding<NoteHistoryTarget?>,
    @ViewBuilder content: @escaping (NoteHistoryTarget) -> Detail) -> some View {
#if os(iOS)
    self.fullScreenCover(item: selection, content: content)
#else
    self.sheet(item: selection, content: content)
#endif
  }
}

private enum CardTextField: Hashable { case title, content }

// Keep a single full-screen presentation. Key only the editor so each note
// owns its draft, history, reading position and web view.
private final class NoteTrail: ObservableObject {
  @Published var back: [BoardCard] = []
  @Published var forward: [BoardCard] = []
  var blockId: String?
  var focusBody = false
  func leave(_ source: BoardCard, direction: Int) {
    if direction < 0 {
      _ = back.popLast()
      forward.append(source)
    } else {
      if direction > 0 { _ = forward.popLast() } else { forward.removeAll() }
      back.append(source)
      if back.count > 30 { back.removeFirst() }
    }
  }
}

private struct CardDetailSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let kanbans: [KanbanShell]
  @Binding var presented: Bool
  var initialBlockId: String? = nil
  @State private var selected: BoardCard?
  var focusBody = false
  @StateObject private var trail = NoteTrail()
  @State private var outlineBoards: [KanbanShell]?
  @State private var drawerOpen = false
  @State private var drawerFolds = NoteOutlineFolds()

  var body: some View {
    let active = selected ?? card
    CardDetailContent(model: model, card: active, kanbans: outlineBoards ?? kanbans,
      presented: $presented, initialBlockId: selected == nil ? initialBlockId : trail.blockId,
      drawerOpen: $drawerOpen, drawerFolds: $drawerFolds) { next, boards in
        drawerOpen = false
        outlineBoards = boards
        selected = next
      }
      .environmentObject(trail)
      .onAppear { trail.focusBody = focusBody && selected == nil }
      .id(active.id)
  }
}

private struct FocusSwitchPrompt {
  let previous: IOSFocusState
  let title: String
  let generation: UInt64
  let action: @MainActor () async -> Void

  @MainActor static func ask(_ model: YishanKanbanWorkspaceModel, key: String, title: String,
    prompt: Binding<Self?>, action: @escaping @MainActor () async -> Void) {
    if let head = model.focusState, head.running, head.targetKey != key, model.askBeforeSwitching {
      prompt.wrappedValue = Self(previous: head, title: title, generation: model.workspaceCacheGeneration, action: action)
    } else { Task { await action() } }
  }
}

private extension View {
  @MainActor func confirmFocusSwitch(_ model: YishanKanbanWorkspaceModel, _ request: Binding<FocusSwitchPrompt?>) -> some View {
    alert("切换推进任务？", isPresented: Binding(get: { request.wrappedValue != nil },
      set: { if !$0 { request.wrappedValue = nil } }), presenting: request.wrappedValue) { pending in
      Button("取消", role: .cancel) {}
      Button("切换") {
        Task { @MainActor in
          guard model.workspaceCacheGeneration == pending.generation, model.focusState == pending.previous else { return }
          await pending.action()
        }
      }
    } message: { pending in
      Text("切换到“\(pending.title)”后，“\(model.focusTargetTitle(pending.previous))”将暂停，进度会保留。")
    }
  }
}

private struct TaskFocusControls: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  @State private var prompt: FocusSwitchPrompt?
  @State private var countUp = false
  @State private var untimed = false
  @State private var minutes = 25
  @State private var history = false
  var body: some View {
    let reasons = model.waitingReasonsByCardId[card.id] ?? []
    let session = model.focusState?.sessions.first { $0.targetKey == "card:" + card.id }
    if let session {
      TimelineView(.periodic(from: .now, by: 1)) { context in
        HStack(spacing: 8) {
          FocusHeading(state: session)
          Spacer(minLength: 0)
          if !session.isUntimed {
            Text(FocusTimerBanner.duration(session.clockMs(at: context.date))).monospacedDigit()
            Button(session.running ? "暂停" : "继续") {
              guard model.focusState?.sessions.contains(session) == true else { return }
              if model.focusState == session {
                Task { if model.focusState == session { await model.toggleFocusPause() } }
              } else {
                FocusSwitchPrompt.ask(model, key: session.targetKey, title: card.title, prompt: $prompt) {
                  await model.startFocus(targetId: card.id, targetType: "card")
                }
              }
            }.disabled(!session.running && !reasons.isEmpty)
          }
          FocusEndButton(model: model, item: session) { Text("结束推进") }
        }
        .buttonStyle(.borderless)
        .padding(10)
        .background(FocusBannerPalette.warning.opacity(0.11), in: RoundedRectangle(cornerRadius: 10))
      }
    }
    if session == nil && IOSCardActionPolicy.canStartFocus(card) {
      Picker("计时方式", selection: Binding<Int>(
        get: { untimed ? 2 : (countUp ? 1 : 0) },
        set: { untimed = $0 == 2; countUp = $0 == 1 })) {
        Text("倒计时").tag(0)
        Text("正计时").tag(1)
        Text("不计时").tag(2)
      }.pickerStyle(.segmented)
      if !countUp && !untimed {
        HStack {
          ForEach([15,30,45,60], id: \.self) { value in
            Button("\(value) 分钟") { minutes = value }
              .buttonStyle(.bordered).tint(minutes == value ? Color.accentColor : .secondary)
          }
        }
        Stepper("\(minutes) 分钟",value: $minutes,in: 10...120)
      }
      Button {
        if untimed {
          Task { await model.startFocus(targetId: card.id, targetType: "card", untimed: true) }
          return
        }
        let key = model.focusPreferenceKey(card.id)
        FocusSwitchPrompt.ask(model,key: "card:" + card.id,title: card.title,prompt: $prompt) {
          await model.startFocus(targetId: card.id, targetType: "card", durationMinutes: minutes, countUp: countUp)
          if model.focusState?.targetKey == "card:" + card.id && key == model.focusPreferenceKey(card.id) {
            UserDefaults.standard.set(["minutes": minutes, "countUp": countUp] as [String:Any], forKey: key)
          }
        }
      } label: {
        Label("开始推进", image: "FocusTomato").frame(maxWidth: .infinity)
      }
      .buttonStyle(.borderedProminent)
      .controlSize(.large)
      .disabled(!reasons.isEmpty)
    }
    if !reasons.isEmpty && session?.running != true {
      Text(reasons.joined(separator: "\n")).font(.caption).foregroundStyle(.secondary)
    }
    Button("查看推进记录") { history = true }
      .confirmFocusSwitch(model, $prompt)
      .sheet(isPresented: $history) { TaskFocusHistory(model: model, id: card.id) }
      .task(id: card.id) {
        model.enqueueWaitingReasonLoad(for: card)
        let saved = UserDefaults.standard.dictionary(forKey: model.focusPreferenceKey(card.id))
        countUp = saved?["countUp"] as? Bool ?? false
        minutes = min(120,max(10,saved?["minutes"] as? Int ?? model.focusMinutesPerSession))
      }
  }
}

private struct TaskFocusHistory: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let id: String
  var body: some View { FocusRecordList(model: model, cardId: id) }
}

private struct TriggerPreview: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let start: Date
  let unit: RepeatUnit
  let interval: Int
  let weekdays, monthDays: Set<Int64>
  let policy: IOSRepeatPolicy
  @State private var items: [String]?
  @State private var failed = false
  var body: some View {
    Group {
      if failed { Text("无法预览，请检查重复设置。") }
      else if let items {
        if let first = items.first {
          DisclosureGroup("下次触发 \(display(first))") {
            ForEach(items.dropFirst(), id: \.self) { Text(display($0)) }
          }
        } else { Text("已无后续触发") }
      } else { ProgressView() }
    }.task(id: "\(start.timeIntervalSince1970)|\(unit)|\(interval)|\(weekdays.sorted())|\(monthDays.sorted())|\(policy)") {
      items = nil; failed = false
      do {
        try await Task.sleep(nanoseconds: 180_000_000)
        let values = try await model.previewTriggers(start: start, unit: unit, interval: interval,
          weekdays: weekdays, monthDays: monthDays, policy: policy)
        if !Task.isCancelled { items = values }
      } catch { if !Task.isCancelled { failed = true } }
    }
  }
  private func display(_ text: String) -> String {
    ISO8601DateFormatter().date(from: text)?.formatted(date: .abbreviated,time: .standard) ?? text
  }
}

private struct CardInformation: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  @State private var open = false
  @State private var details: (String, HierarchySummary)?
  @State private var failed = false
  var body: some View {
    DisclosureGroup(card.cardType == .note ? "笔记信息" : "卡片信息", isExpanded: $open) {
      if let details {
        Text(details.0).font(.callout).textSelection(.enabled)
        LabeledContent("直接子卡片",value: String(details.1.directChildCount))
        LabeledContent("全部下游卡片",value: String(details.1.descendantCount))
      } else if failed { Text("无法读取层级，请重新展开。") }
      else { ProgressView() }
      LabeledContent("创建时间",value: card.createdAt)
      LabeledContent("更新时间",value: card.updatedAt)
      if let at = card.startedAt { LabeledContent("实际开始",value: at) }
      if card.cardType == .task { LabeledContent("累计推进（分钟）", value: card.focusMinutes.formatted()) }
      LabeledContent("ID", value: card.id).textSelection(.enabled)
    }.task(id: open) {
      guard open else { return }
      failed = false
      let value = try? await model.cardInformation(card)
      if !Task.isCancelled { details = value; failed = value == nil }
    }
  }
}

private enum NotePanel: String, Identifiable, CaseIterable {
  case fields = "笔记属性", mentions = "未链接提及", images = "项目图片", comparison = "分屏阅读"
  var id: String { rawValue }
}

#if os(iOS)
private struct NoteReadOnlyPreview: UIViewRepresentable {
  let html: String
  let workspace: URL?
  let follow: (String, String) -> Void

  @MainActor final class Navigation: NSObject, WKNavigationDelegate {
    let follow: (String, String) -> Void
    init(_ follow: @escaping (String, String) -> Void) { self.follow = follow }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
      if action.navigationType == .other && action.request.url?.absoluteString == "about:blank" {
        decisionHandler(.allow)
        return
      }
      decisionHandler(.cancel)
      guard action.navigationType == .linkActivated, let fragment = action.request.url?.fragment else { return }
      let parts = fragment.split(separator: "/", maxSplits: 2).map(String.init)
      guard parts.count == 3, parts[0] == "ys-link", ["note","note_block","card"].contains(parts[1]),
            let target = parts[2].removingPercentEncoding, !target.isEmpty else { return }
      follow(parts[1], target)
    }
  }
  func makeCoordinator() -> Navigation { Navigation(follow) }
  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.defaultWebpagePreferences.allowsContentJavaScript = false
    config.setURLSchemeHandler(NoteImageHandler(workspace: workspace), forURLScheme: "yishankanban-attachment")
    let view = WKWebView(frame: .zero, configuration: config)
    view.navigationDelegate = context.coordinator
    view.loadHTMLString("""
      <!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src yishankanban-attachment:; style-src 'unsafe-inline'">
      <style>:root{color-scheme:light dark}body{font:-apple-system-body;overflow-wrap:anywhere}img{max-width:100%}pre{white-space:pre-wrap}</style>
      \(html)
      """, baseURL: nil)
    return view
  }
  func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif

private struct NoteComparison: View {
  let follow: (String, String) -> Void
  let activate: () -> Void
  @State private var html: String?
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let note: BoardCard
  let close: () -> Void
  @State private var text: String?
  @State private var failed = false
  var body: some View {
    VStack {
      HStack {
        Text(note.title).font(.headline).lineLimit(1)
        Spacer()
        Button("切换", action: activate)
        Button("关闭分屏", action: close)
      }
      if let html {
#if os(iOS)
        NoteReadOnlyPreview(html: html, workspace: model.editorWorkspace, follow: follow).id(html)
#endif
      } else if let text {
        ScrollView { Text(verbatim: text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
      } else if failed { Text("无法读取笔记") }
      else { ProgressView() }
    }.padding().frame(maxWidth: .infinity, maxHeight: .infinity)
      .task(id: "\(model.workspaceCacheGeneration):\(model.remoteChangeVersion)") {
        let doc = await model.loadNoteDocument(noteId: note.id)
        guard !Task.isCancelled else { return }
        failed = doc == nil
        guard let doc else { return }
#if os(iOS)
        let rendered = try? await NoteTransferWeb().run("return YishanEditor.noteSplitHtml(markdown)",
          ["markdown": doc.markdownProjection])
        guard !Task.isCancelled else { return }
        html = rendered
#endif
        text = doc.plainTextProjection
      }
  }
}

#if os(iOS)
private struct NoteAssetThumbnail: View {
  let source: String
  let workspace: URL?
  @State private var image: UIImage?
  @State private var size: Int?
  var body: some View {
    VStack {
      if let image { Image(uiImage: image).resizable().scaledToFit().frame(width: 60, height: 48) }
      if let size { Text(size > 0 ? "\((size + 1023) / 1024) KB" : "图片缺失").font(.caption2) }
      else { ProgressView() }
    }.task(id: source) {
      guard let workspace, let url = URL(string: source), url.scheme == "yishankanban-attachment",
            let bytes = try? await Task.detached(operation: {
              try NoteSyncImages.readLocal(url, workspace: workspace).0
            }).value, !Task.isCancelled else { size = 0; return }
      size = bytes.count
      image = await UIImage(data: bytes)?.byPreparingThumbnail(ofSize: CGSize(width: 120, height: 96))
    }
  }
}
#endif

private struct NotePanelView: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let mode: NotePanel
  let project: String
  let current: BoardCard
  let title: String
  let generation: UInt64
  let original: MobileNoteFields?
  @State var fields: MobileNoteFields
  let apply: (MobileNoteFields) async -> Bool
  let compare: (BoardCard) -> Void
  let open: (NoteHistoryTarget) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var notes = [BoardCard]()
  @State private var hits = [NoteDiscoveryHit]()
  @State private var loading = true
  @State private var busy = false
  @State private var error = ""
  @State private var query = ""

  private func list(_ values: Binding<[String]>) -> Binding<String> {
    Binding(get: { values.wrappedValue.joined(separator: "，") },
            set: { values.wrappedValue = $0.components(separatedBy: CharacterSet(charactersIn: ",，")) })
  }

  private func clean(_ list: [String]) -> [String] {
    var seen = Set<String>()
    return list.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty && seen.insert($0).inserted }
  }

  @ViewBuilder private func property(_ p: Binding<MobileNoteFields.Property>) -> some View {
    let item = p.wrappedValue
    let value = Binding<String>(get: { p.wrappedValue.value.first ?? "" },
      set: { p.wrappedValue.value = $0.isEmpty ? [] : [$0] })
    TextField("属性名称", text: p.name)
    AppSelect("类型", selection: Binding(get: { p.wrappedValue.type }, set: {
      p.wrappedValue.type = $0
      p.wrappedValue.value = []
      p.wrappedValue.options = []
    }),
      options: [("text", "文本"), ("number", "数字"), ("date", "日期"), ("checkbox", "复选框"), ("select", "单选"), ("multi", "多选"), ("note", "笔记")])
    if item.type == "select" || item.type == "multi" {
      TextField("选项，用逗号分隔", text: list(p.options))
    }
    switch item.type {
    case "checkbox":
      Toggle("已勾选", isOn: Binding(get: { value.wrappedValue == "1" }, set: { value.wrappedValue = $0 ? "1" : "0" }))
    case "multi":
      ForEach(clean(item.options), id: \.self) { option in
        Toggle(option, isOn: Binding(get: { p.wrappedValue.value.contains(option) }, set: { enabled in
          p.wrappedValue.value.removeAll { $0 == option }
          if enabled { p.wrappedValue.value.append(option) }
        }))
      }
    case "select", "note":
      let propertyChoices: [(String, String)] = {
        if item.type == "note" {
          let missing = !value.wrappedValue.isEmpty && !notes.contains { $0.id == value.wrappedValue }
          return (missing ? [(value.wrappedValue, "其他笔记")] : []) + notes.map { ($0.id, $0.title) }
        }
        return clean(item.options + item.value).map { ($0, $0) }
      }()
      AppSelect("属性值", selection: value,
        options: [("", "未选择")] + propertyChoices)
    default:
      TextField(item.type == "date" ? "YYYY-MM-DD" : "属性值", text: value)
    }
  }

  @ViewBuilder private var form: some View {
    if original == nil { Text("当前笔记属性暂不支持编辑") }
    else {
      Section("用逗号分隔") {
        TextField("标签", text: list($fields.tags))
        TextField("别名", text: list($fields.aliases))
      }
      ForEach(fields.properties.indices, id: \.self) { index in
        Section { property($fields.properties[index]) }
      }.onDelete { fields.properties.remove(atOffsets: $0) }
      Button("添加属性") { fields.properties.append(.init()) }
    }
  }

  private func submit() async {
    var updated = fields
    updated.tags = clean(fields.tags)
    updated.aliases = clean(fields.aliases)
    var names = Set<String>()
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd"
    for i in updated.properties.indices {
      var item = updated.properties[i]
      item.name = item.name.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !item.name.isEmpty, names.insert(item.name).inserted else { error = "属性名称不能为空或重复"; return }
      if ["select","multi"].contains(item.type) {
        item.options = clean(item.options)
        guard Set(item.value).isSubset(of: item.options) else { error = "请先取消已移除的选项"; return }
      }
      if let value = item.value.first, !value.isEmpty {
        if item.type == "number", Double(value)?.isFinite != true { error = "请输入有效数字"; return }
        if item.type == "date", formatter.date(from: value).map({ formatter.string(from: $0) }) != value {
          error = "请使用 YYYY-MM-DD 日期格式"; return
        }
      }
      updated.properties[i] = item
    }
    if updated == original { dismiss(); return }
    if await apply(updated) { dismiss() }
    else { error = "笔记已变化，请重新打开属性后再试" }
  }

  private func load() async {
    defer { loading = false }
    do {
      let catalog = try await model.noteCatalog(projects: [project])
      guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
      notes = catalog.candidates(board: "", folder: "", tag: "").filter { $0.id != current.id }
      guard mode == .mentions || mode == .images else { return }
      let terms = clean([title] + (original?.aliases ?? [])).sorted { $0.count > $1.count }
      for note in catalog.candidates(board: "", folder: "", tag: "") {
        if mode == .mentions && (note.id == current.id || !terms.contains(where: { note.content.contains($0) })) { continue }
        guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
        let doc = await model.loadNoteDocument(noteId: note.id)
        guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
        guard let doc else { error = "部分笔记读取失败"; continue }
        hits += NoteDiscoveryHit.scan(doc.document, noteId: note.id, title: note.title, terms: terms, images: mode == .images)
      }
    } catch { self.error = "读取项目笔记失败，请重试" }
  }

  private func link(_ hit: NoteDiscoveryHit) async {
    guard !busy else { return }
    busy = true
    defer { busy = false }
    guard generation == model.workspaceCacheGeneration,
          let base = await model.loadNoteDocument(noteId: hit.noteId),
          generation == model.workspaceCacheGeneration,
          let payload = hit.linking(base.document, to: current.id),
          await model.saveNoteDocument(base, payload: payload) != nil else {
      error = "无法转换这段文字，请打开来源笔记检查内容和格式"
      return
    }
    hits.removeAll { $0.id == hit.id }
  }

  var body: some View {
    NavigationStack {
      List {
        if mode == .fields { form }
        else if mode == .comparison {
          TextField("筛选笔记", text: $query)
          ForEach(notes.filter { NoteCatalog.matches($0.title, query) }, id: \.id) { note in
            Button(note.title) { compare(note); dismiss() }
          }
          if !loading && notes.isEmpty { Text("暂无其他笔记") }
        } else {
          if mode == .images {
            let grouped = Dictionary(grouping: hits, by: { $0.asset ?? "" })
            ForEach(grouped.keys.sorted(), id: \.self) { source in
              let sources = grouped[source] ?? []
              HStack {
#if os(iOS)
                NoteAssetThumbnail(source: source, workspace: model.editorWorkspace)
#endif
                VStack(alignment: .leading, spacing: 8) {
                  Text("\(sources.count) 篇引用").font(.caption).foregroundStyle(.secondary)
                  ForEach(sources) { hit in
                    Button(hit.title) {
                      open(NoteHistoryTarget(projectId: project, noteId: hit.noteId, blockId: hit.block))
                      dismiss()
                    }.buttonStyle(.borderless)
                  }
                }
              }
            }
          } else {
            ForEach(hits) { hit in
              HStack {
                Button {
                  open(NoteHistoryTarget(projectId: project, noteId: hit.noteId, blockId: hit.block))
                  dismiss()
                } label: {
                  HStack {
                    VStack(alignment: .leading) {
                      Text(hit.title).font(.headline)
                      if !hit.text.isEmpty { Text(hit.text).font(.caption).lineLimit(3) }
                    }
                  }
                }.buttonStyle(.borderless)
                if hit.term != nil {
                  Spacer()
                  Button("转为引用") { Task { await link(hit) } }.buttonStyle(.borderless).disabled(busy)
                }
              }
            }
          }
          if !loading && hits.isEmpty && error.isEmpty { Text("暂无匹配结果") }
        }
        if loading { ProgressView() }
      }
      .navigationTitle(mode.rawValue).detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
        if mode == .fields && original != nil {
          ToolbarItem(placement: .confirmationAction) {
            Button("完成") { Task { busy = true; await submit(); busy = false } }.disabled(busy)
          }
        }
      }
      .overlay(alignment: .bottom) {
        if !error.isEmpty { Button(error) { error = "" }.padding().background(.regularMaterial, in: Capsule()) }
      }
      .task { await load() }
    }
  }
}

private struct CardDetailContent: View {
  @Environment(\.horizontalSizeClass) private var noteWidth
  @State private var comparison: BoardCard?
  @State private var panel: NotePanel?
  @State private var pendingLink: NoteHistoryTarget?
  @State private var panelFields: MobileNoteFields?
  private var noteLayout: AnyLayout {
    noteWidth == .regular ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
  }

  @Binding var drawerOpen: Bool
  @Binding var drawerFolds: NoteOutlineFolds
  @EnvironmentObject private var trail: NoteTrail
  let selectNote: (BoardCard, [KanbanShell]) -> Void
  let initialBlockId: String?
  @FocusState private var focusedField: CardTextField?
  @State private var savedMetadata: BoardCard?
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
  @State private var allDay: Bool
  @State private var hasStart: Bool
  @State private var start: Date
  @State private var hasDue: Bool
  @State private var due: Date
  @State private var destinationKanbanId: String
  @MainActor private func reloadDetailChildren() async {
    await childPages.load(model, parent: card.id, notes: card.cardType == .note, restart: true)
  }
  @StateObject private var childPages = ChildCardPages()
  private var children: [BoardCard] { childPages.rows }
  @State private var showingSingleChild = false
  @State private var selectedChild: BoardCard?
  @State private var directory: Bool
  @State private var availableTags: [Tag] = []
  @State private var selectedTagIds: Set<String>
  @State private var showingTagPicker = false
  @State private var repeatInterval: Int
  @State private var repeatUnit: RepeatUnit
  @State private var repeatStart: Date
  @State private var repeatWeekdays: Set<Int64>
  @State private var repeatPolicy: IOSRepeatPolicy
  @State private var repeatMonthDays: Set<Int64>
  @State private var repeatPaused: Bool
  @State private var repeatDueEnabled: Bool
  @State private var repeatDueInterval: Int
  @State private var repeatDueUnit: RepeatDueUnit
  @State private var repeatAutoPause: Bool
  @State private var repeatAutoPauseAfter: Int
  @State private var noteDocument: NoteDocument?
  @State private var foldedIds: [String] = []
  @State private var noteGeneration: UInt64 = 0
  @State private var selectedTaskText: String?
  @State private var noteDraft: [String: JSONValue]?
  @State private var unresolvedDraft: NoteCrashDraft?
  @State private var draftReadFailed = false
  @State private var showingConflictDraft = false
  @State private var discardConflictDraft = false
  @State private var noteSaveDeadline: TimeInterval?
  @State private var noteSaveTask: Task<Void, Never>?
  @State private var noteSaveInFlight = false
  @State private var showingNoteInfo = false
  @State private var noteSaveStatus = ""
  @State private var showingDescendants = false
  @State private var descendants: HierarchyStatistics?
  @State private var descendantError = false
  @State private var showingVersions = false
  @State private var historyCursor: KernelClient.HistoryCursor?
  @State private var versionName = ""
  @State private var renameID: String?
  @State private var namingVersion = false
  @State private var historyBusy = false
  @State private var previewMarkdown = false
  @State private var versions: [KernelClient.VersionPreview]?
  @State private var versionError = ""
  @State private var restoreTarget: KernelClient.VersionPreview?
  @State private var restoringVersion = false
  @State private var confirmingDiscardNote = false
#if os(iOS)
  @State private var selectedPhoto: PhotosPickerItem?
  @State private var photoError = false
  @StateObject private var noteEditorBridge = IOSBlockNoteEditorBridge()
#endif
  @State private var references: [CardReference] = []
  @State private var backlinks: [EntityBacklink] = []
  @State private var waitingReasons: [IOSWaitingBlocker] = []
  private var isNoteHome: Bool { card.id.hasPrefix("ys-home-v1:") }
  @State private var todoMenu: TodoMenuTarget?
  @State private var pendingTodo: BoardCard?
  @State private var openingBoundTask = false
  @State private var boundTaskUnavailable = false
  @State private var selectedReferenceCard: BoardCard?
  @State private var selectedReferenceNote: NoteHistoryTarget?
  @State private var showingBatchAddChildren = false
  @State private var fixedReminderDate = Date().addingTimeInterval(3600)
  @State private var customReminderMinutes = "15"
  @State private var reminderSpecs: Set<IOSReminderSpec> = []
  @State private var originalReminderSpecs: Set<IOSReminderSpec>?
  @State private var showRepeatSettings = false
  @State private var convertToRule = false
  private var isRule: Bool { card.cardType == .recurrenceRule || card.repeatEnabled }
  private var conversionBlock: LocalizedStringKey? {
    if card.repeatInstance || card.generatedByRuleId != nil { return "请在所属重复规则中修改周期。" }
    if card.sourceNoteId != nil || card.parentId != nil || !children.isEmpty || (card.directChildCount ?? 0) > 0 {
      return "仅独立且没有子卡片的任务可以设为重复。"
    }
    if currentTask.status != .inProgress || status != .inProgress { return "请先将任务设为进行中并保存。" }
    if currentTask.focusMinutes > 0 || currentTask.pomodoroCount > 0 || model.focusState?.sessions.contains(where: { $0.cardId == card.id }) == true {
      return "已有推进记录，请新建重复规则。"
    }
    if !reminderSpecs.isEmpty || originalReminderSpecs?.isEmpty != true { return "请先确认提醒已清空并保存。" }
    if destinationKanbanId != card.boardId { return "请先保存看板变更。" }
    return nil
  }
  @State private var startedCard: BoardCard?
  @State private var editingTime = false
  @State private var editingLocation = false
  @State private var viewingInstance = false
  @State private var panelGeneration: UInt64
  @State private var panelDelay: Task<Void, Never>?
  @State private var panelWriting = false
  @State private var panelFailed = false
  @State private var discardPanel = false
  @State private var finishAfterWrite = false
  private struct RuleDraft: Equatable {
    let convertToRule: Bool
    let repeatInterval: Int
    let repeatUnit: RepeatUnit
    let repeatStart: Date
    let repeatWeekdays: Set<Int64>
    let repeatPolicy: IOSRepeatPolicy
    let repeatMonthDays: Set<Int64>
    let repeatPaused: Bool
    let repeatDueEnabled: Bool
    let repeatDueInterval: Int
    let repeatDueUnit: RepeatDueUnit
    let repeatAutoPause: Bool
    let repeatAutoPauseAfter: Int
  }
  @State private var ruleBeforeEditing: RuleDraft?
  private var ruleDraft: RuleDraft {
    get {
      RuleDraft(convertToRule: convertToRule,
        repeatInterval: repeatInterval,
        repeatUnit: repeatUnit,
        repeatStart: repeatStart,
        repeatWeekdays: repeatWeekdays,
        repeatPolicy: repeatPolicy,
        repeatMonthDays: repeatMonthDays,
        repeatPaused: repeatPaused,
        repeatDueEnabled: repeatDueEnabled,
        repeatDueInterval: repeatDueInterval,
        repeatDueUnit: repeatDueUnit,
        repeatAutoPause: repeatAutoPause,
        repeatAutoPauseAfter: repeatAutoPauseAfter)
    }
    nonmutating set {
      convertToRule = newValue.convertToRule
      repeatInterval = newValue.repeatInterval
      repeatUnit = newValue.repeatUnit
      repeatStart = newValue.repeatStart
      repeatWeekdays = newValue.repeatWeekdays
      repeatPolicy = newValue.repeatPolicy
      repeatMonthDays = newValue.repeatMonthDays
      repeatPaused = newValue.repeatPaused
      repeatDueEnabled = newValue.repeatDueEnabled
      repeatDueInterval = newValue.repeatDueInterval
      repeatDueUnit = newValue.repeatDueUnit
      repeatAutoPause = newValue.repeatAutoPause
      repeatAutoPauseAfter = newValue.repeatAutoPauseAfter
    }
  }
  @State private var repeatEdited = false

  init(model: YishanKanbanWorkspaceModel, card: BoardCard, kanbans: [KanbanShell], presented: Binding<Bool>,
       initialBlockId: String?, drawerOpen: Binding<Bool>, drawerFolds: Binding<NoteOutlineFolds>,
       selectNote: @escaping (BoardCard, [KanbanShell]) -> Void) {
    _drawerOpen = drawerOpen
    _drawerFolds = drawerFolds
    _panelGeneration = State(initialValue: model.workspaceCacheGeneration)
    self.selectNote = selectNote
    self.initialBlockId = initialBlockId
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
    _allDay = State(initialValue: PlanningTimeRange.isAllDay(start: card.availableAt, end: card.dueAt))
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
    _repeatPolicy = State(initialValue: IOSRepeatPolicy(raw: card.repeatPolicy))
    _repeatMonthDays = State(initialValue: Set(card.repeatMonthDays))
    _repeatPaused = State(initialValue: card.repeatPaused)
    _repeatDueEnabled = State(initialValue: card.repeatDueEnabled)
    _repeatDueInterval = State(initialValue: max(1, Int(card.repeatDueInterval)))
    _repeatDueUnit = State(initialValue: card.repeatDueUnit)
    _repeatAutoPause = State(initialValue: card.repeatAutoAbandonEnabled)
    _repeatAutoPauseAfter = State(initialValue: max(1, Int(card.repeatAutoAbandonAfter)))
    _noteDocument = State(initialValue: nil)
  }

#if os(iOS)
  private var noteTools: some View {
    HStack(spacing: 15) {
      let insertingPhoto = selectedPhoto != nil
      Button { noteEditorBridge.pickingPhoto = true } label: {
        Label(!insertingPhoto ? "插入图片" : "正在插入图片…", image: "Nav-PictureOutlined")
      }
      .disabled(insertingPhoto)
      .photosPicker(isPresented: $noteEditorBridge.pickingPhoto, selection: $selectedPhoto, matching: .images)
      .task(id: selectedPhoto) {
        guard let item = selectedPhoto else { return }
        defer { selectedPhoto = nil }
        guard let workspace = model.editorWorkspace, let webView = noteEditorBridge.webView else { return }
        do {
          guard let bytes = try await item.loadTransferable(type: Data.self) else {
            throw URLError(.cannotDecodeContentData)
          }
          let (source, width) = try await Task.detached(priority: .userInitiated) {
            guard bytes.count <= 20 * 1024 * 1024, let image = UIImage(data: bytes),
                  image.size.width * image.size.height <= 32000000,
                  let png = image.pngData() else { throw URLError(.cannotDecodeContentData) }
            return (try NoteSyncImages.storePNG(png, workspace: workspace), Int(image.size.width * image.scale))
          }.value
          guard !Task.isCancelled, workspace == model.editorWorkspace,
                webView === noteEditorBridge.webView else { return }
          _ = try await webView.callAsyncJavaScript("insertImage(source, width)",
            arguments: ["source": source, "width": width], in: nil, contentWorld: .page)
        } catch { if !Task.isCancelled { photoError = true } }
      }
      .alert("无法插入图片", isPresented: $photoError) {
        Button("知道了", role: .cancel) {}
      } message: { Text("请检查存储空间，或选择一张更小的图片。") }
      Button { noteEditorBridge.pickingReference = true } label: { Label("插入引用", image: "Nav-LinkOutlined") }
        .disabled(insertingPhoto)
        .sheet(isPresented: $noteEditorBridge.pickingReference) {
          NoteReferencePickerSheet(model: model, presented: $noteEditorBridge.pickingReference, insert: insertNoteReference)
        }
      if noteEditorBridge.canFind {
        Button {
          noteEditorBridge.webView?.evaluateJavaScript("window.toggleNoteFind()")
        } label: { Label("查找与替换", image: "Nav-SearchIcon") }
      }
    }.labelStyle(.iconOnly).buttonStyle(.borderless)
  }
  @MainActor private func insertNoteReference(_ target: ReferenceTarget, embed: Bool) async -> Bool {
    guard let view = noteEditorBridge.webView,
          let location = await model.referenceLocation(target.targetType, target.targetId),
          view === noteEditorBridge.webView else { return false }
    do {
      _ = try await view.callAsyncJavaScript("insertReference(type,id,label,embed)",
        arguments: ["type": target.targetType, "id": target.targetId,
          "label": target.title.isEmpty ? location.title : target.title, "embed": embed],
        in: nil, contentWorld: .page)
      return true
    } catch { return false }
  }

#endif
  private var repeatSettings: some View {
    NavigationStack {
      Form {
        if !isRule, let reason = conversionBlock {
          Text(reason).foregroundStyle(.secondary)
          if convertToRule { Button("不重复") { convertToRule = false } }
        } else {
          RepeatChoices(enabled: isRule ? .constant(true) : $convertToRule, unit: $repeatUnit,
            interval: $repeatInterval, start: $repeatStart, weekdays: $repeatWeekdays,
            monthDays: $repeatMonthDays, existing: isRule)
          if isRule || convertToRule {
            Section("重复规则") {
              if isRule && status == .done {
                Text("规则已完成，重新打开后从下一次触发开始生成。").font(.footnote)
              } else if isRule {
                Toggle("暂停生成新实例", isOn: $repeatPaused)
                if repeatPaused || card.repeatPaused {
                  Text("已生成的任务保持不变，恢复后不会补生成暂停期间的任务。")
                    .font(.caption).foregroundStyle(.secondary)
                }
              }
              DatePicker("开始时间", selection: $repeatStart)
              if repeatUnit == .minute {
                Stepper("触发后第 \(Calendar.current.component(.second, from: repeatStart)) 秒",
                  value: repeatStartSecond, in: 0...59)
              }
              RepeatPolicyFields(policy: $repeatPolicy, start: repeatStart)
              if !repeatPaused && status != .done && repeatPolicy.valid {
                TriggerPreview(model: model, start: repeatStart, unit: repeatUnit, interval: repeatInterval,
                  weekdays: repeatWeekdays, monthDays: repeatMonthDays, policy: repeatPolicy)
              }
              RecurrenceDates(unit: repeatUnit, weekdays: $repeatWeekdays, monthDays: $repeatMonthDays)
            }
            Section("重复实例截止时间") {
              Toggle("设置截止时间", isOn: $repeatDueEnabled)
              if repeatDueEnabled {
                Stepper("开始时间后 \(repeatDueInterval)", value: $repeatDueInterval, in: 1...9999)
                if repeatUnit == .minute {
                  LabeledContent("单位", value: "秒")
                } else {
                  AppSelect("单位", selection: $repeatDueUnit,
                    options: [(RepeatDueUnit.minute, "分钟"), (RepeatDueUnit.hour, "小时"), (RepeatDueUnit.day, "天"), (RepeatDueUnit.week, "周"), (RepeatDueUnit.month, "月")])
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
        }
      }.navigationTitle("重复").detailTitleStyle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("取消") {
              if let ruleBeforeEditing { ruleDraft = ruleBeforeEditing }
              showRepeatSettings = false
            }
          }
          ToolbarItem(placement: .confirmationAction) {
            Button("完成") {
              if isRule && ruleBeforeEditing != ruleDraft { repeatEdited = true }
              showRepeatSettings = false
            }.disabled(!recurrenceIsValid)
          }
        }
        .interactiveDismissDisabled()
    }
  }

  private var noteCanvas: some View {
    VStack(alignment: .leading, spacing: 0) {
      Group {
        if isNoteHome {
          Text(card.title)
        } else {
          TextField("标题", text: $title)
            .focused($focusedField, equals: .title)
            .submitLabel(.next)
            .onSubmit {
#if os(iOS)
              noteEditorBridge.webView?.evaluateJavaScript("document.querySelector('[contenteditable=true]')?.focus()")
#endif
            }
        }
      }
      .font(.title2.bold()).lineLimit(1...3).padding(.horizontal, 18).padding(.vertical, 10)
      Divider()
      if let noteDraft {
#if os(iOS)
        noteLayout {
          IOSBlockNoteEditor(document: Binding(get: { noteDraft }, set: { self.noteDraft = $0 }),
            bridge: noteEditorBridge, workspace: model.editorWorkspace, initialBlockId: initialBlockId,
            readingKey: model.noteReadingKey(card.id), foldedIds: foldedIds,
            saveFolds: { ids in
              foldedIds = ids
              model.saveNoteFolds(ids, noteId: card.id, generation: noteGeneration)
            }, convertSelection: { selectedTaskText = $0 },
            resolve: { type, id in await model.referenceLocation(type, id) },
            follow: { type, id in Task {
              if type == "bound_task" { await openBoundTask(id); return }
              if type == "note_block" || type == "note" {
                guard let location = await model.referenceLocation(type, id),
                      let target = NoteHistoryTarget.resolve(location) else {
                  noteSaveStatus = "引用目标不可用"
                  return
                }
                if target.noteId == card.id {
                  if let block = target.blockId { _ = await noteEditorBridge.reveal(block) }
                  return
                }
                if kanbans.contains(where: { $0.id == card.boardId && $0.projectId == target.projectId }),
                   let destination = await model.loadCardEntity(target.noteId) {
                  await switchNote(destination, boards: kanbans, blockId: target.blockId)
                  return
                }
                guard await captureLatestNoteDraft() else { return }
                await saveNoteDraftIfNeeded()
                guard !noteIsDirty, !noteSaveInFlight else { return }
                selectedReferenceNote = target
                return
              }
              if let target = await model.resolveReferenceCard(targetType: type, targetId: id) {
                await openReferenceTarget(target)
              } else { noteSaveStatus = "引用目标不可用" }
            } }, unavailable: { noteSaveStatus = "引用目标不可用" })
            .sheet(isPresented: Binding(get: { selectedTaskText != nil }, set: { if !$0 { selectedTaskText = nil } })) {
              NoteSelectionSheet(model: model, generation: noteGeneration,
                entries: parseBatchCardEntries(selectedTaskText ?? ""))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
          if let comparison {
            Divider()
            NoteComparison(follow: { type, id in
              Task {
                guard await captureLatestNoteDraft() else { return }
                await saveNoteDraftIfNeeded()
                guard !noteIsDirty, !noteSaveInFlight, noteGeneration == model.workspaceCacheGeneration else { return }
                if type == "card", let target = await model.resolveReferenceCard(targetType: type, targetId: id) {
                  await openReferenceTarget(target)
                } else if let location = await model.referenceLocation(type, id),
                          let target = NoteHistoryTarget.resolve(location) {
                  selectedReferenceNote = target
                } else { noteSaveStatus = "引用目标不可用" }
              }
            }, activate: { Task { await switchNote(comparison, boards: kanbans) } },
              model: model, note: comparison, close: { self.comparison = nil }).id(comparison.id)
          }
        }
#else
        TextEditor(text: $content)
#endif
      } else {
        ProgressView("正在加载块文档…").frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }.overlay(alignment: .bottom) {
      if unresolvedDraft != nil && ["已保存", "尚未保存", "正在保存…"].contains(noteSaveStatus) {
        Button("版本冲突，查看未合并的本机草稿") { showingConflictDraft = true }
          .padding(10).background(.regularMaterial, in: Capsule()).padding()
      } else if !noteSaveStatus.isEmpty && !["已保存", "尚未保存", "正在保存…"].contains(noteSaveStatus) {
        Text(noteSaveStatus).font(.caption).foregroundStyle(.red).padding(10)
          .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
          .padding().allowsHitTesting(false)
      }
    }
  }

  private var currentTask: BoardCard { startedCard ?? card }
  private var ordinaryTask: Bool { IOSCardActionPolicy.usesTaskPanel(card) }
  private var automatic: Bool { ordinaryTask && !convertToRule && !directory }
  private var panelDraft: IOSTaskPanelDraft {
    IOSTaskPanelDraft(title: title, content: content, flagged: flagged, tags: selectedTagIds)
  }
  private var panelDirty: Bool {
    automatic && (panelDraft.differs(from: currentTask)
      || originalReminderSpecs.map { $0 != reminderSpecs } == true)
  }
  private var busy: Bool { saving || panelWriting || finishAfterWrite }
  private var ruleFieldsChanged: Bool {
    repeatEdited || panelDraft.differs(from: currentTask) || status != currentTask.status
  }
  private var reminderHasStart: Bool {
    isRule || hasStart || (card.generatedByRuleId != nil && card.triggerAt != nil)
  }
  private var reminderHasDue: Bool { isRule ? repeatDueEnabled : hasDue }
  private var needsConfirmation: Bool {
    convertToRule || directory != card.isDirectory || (isRule && (ruleFieldsChanged
      || originalReminderSpecs.map { $0 != reminderSpecs } == true))
  }

  // Cancel only the typing pause. Once submitted, a write owns its revision
  // until the Kernel replies, then any newer input is sent against that reply.
  private func queuePanelSave(typing: Bool = false) {
    panelDelay?.cancel()
    guard automatic, !panelWriting, panelDirty, !panelFailed else { return }
    panelDelay = Task { @MainActor in
      if typing { try? await Task.sleep(nanoseconds: 380_000_000) }
      guard !Task.isCancelled else { return }
      panelDelay = nil
      await flushPanel()
    }
  }

  @MainActor private func flushPanel() async {
    guard automatic, !panelWriting else { return }
    panelWriting = true
    defer {
      panelWriting = false
      if finishAfterWrite && !panelDirty && !panelFailed {
        model.prepareDetailFeedback(card, status: status)
        finishPresentation()
      }
      finishAfterWrite = false
    }
    while panelDirty {
      let draft = panelDraft
      let base = currentTask
      guard model.workspaceCacheGeneration == panelGeneration, !draft.normalizedTitle.isEmpty else {
        panelFailed = true
        return
      }
      if draft.differs(from: base) {
        var committed: BoardCard?
        guard await model.updateCard(base.id, title: draft.normalizedTitle, content: draft.content,
          status: base.status, flagged: draft.flagged, tagIds: draft.tags.sorted(), sourceCard: base,
          panelCommit: { committed = $0 }), let committed, model.workspaceCacheGeneration == panelGeneration
        else { panelFailed = true; return }
        startedCard = committed
        // Normalization by the Kernel must not leave a self-repeating write.
        if panelDraft == draft && draft.differs(from: committed) { panelFailed = true; return }
      }
      if let originalReminderSpecs, originalReminderSpecs != reminderSpecs {
        let submitted = reminderSpecs
        guard await saveEditedReminders(submitted), model.workspaceCacheGeneration == panelGeneration
        else { panelFailed = true; return }
        self.originalReminderSpecs = submitted
      }
    }
  }

  @State private var leaving = false

  private func finishPresentation() {
    if card.cardType == .note { presented = false }
    else { leaving = true }
  }

  private func closePanel() {
    guard !leaving, !saving, !finishAfterWrite else { return }
    if needsConfirmation || panelFailed || (panelDirty && panelDraft.normalizedTitle.isEmpty) {
      discardPanel = true
    } else if panelDirty || panelWriting {
      focusedField = nil
      finishAfterWrite = true
      panelDelay?.cancel()
      Task { await flushPanel() }
    } else if !saving {
      finishPresentation()
    }
  }

  private var taskStatus: Binding<CardStatus> {
    Binding(get: { status }, set: { next in
      guard automatic else { status = next; return }
      guard !busy, !panelDirty, next != status, panelGeneration == model.workspaceCacheGeneration else { return }
      let base = currentTask
      saving = true
      Task { @MainActor in
        defer { saving = false }
        if next == .done {
          // The completion prompt can be cancelled or start the waiting task.
          guard await model.toggleCardCompletion(base.id, sourceCard: base),
                panelGeneration == model.workspaceCacheGeneration else { return }
          model.prepareDetailFeedback(card, status: .done)
          finishPresentation()
          return
        }
        var result: BoardCard?
        guard await model.updateCard(base.id, title: base.title, content: base.content, status: next,
          flagged: base.flagged, sourceCard: base, panelCommit: { result = $0 }),
          let result, panelGeneration == model.workspaceCacheGeneration else { panelFailed = true; return }
        startedCard = result
        status = result.status
        waitingReasons = await model.loadWaitingBlockers(result)
      }
    })
  }

  @MainActor private func applySchedule(_ result: BoardCard) async {
    guard panelGeneration == model.workspaceCacheGeneration else { return }
    startedCard = result
    hasStart = result.availableAt != nil
    hasDue = result.dueAt != nil
    allDay = PlanningTimeRange.isAllDay(start: result.availableAt, end: result.dueAt)
    start = result.availableAt.flatMap(Self.parseDate) ?? Date()
    due = result.dueAt.flatMap(Self.parseDate) ?? start.addingTimeInterval(3600)
    originalReminderSpecs = nil
    if let loaded = await model.loadReminderSettings(cardId: result.id) {
      originalReminderSpecs = Set(loaded)
      reminderSpecs = Set(loaded)
    }
    waitingReasons = await model.loadWaitingBlockers(result)
  }

  private var primaryFields: some View {
    HStack(alignment: .top, spacing: 12) {
      if automatic {
        Button { taskStatus.wrappedValue = status == .done ? .inProgress : .done } label: {
          TaskStateMark(status: status, waiting: !waitingReasons.isEmpty)
            .frame(width: 32, height: 32).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(busy || panelDirty)
          .accessibilityHint(status == .done ? Text("重新打开") : Text("标记为完成"))
      }
      VStack(alignment: .leading, spacing: 6) {
        TextField("标题", text: $title).font(.headline)
          .focused($focusedField, equals: .title)
          .submitLabel(.next)
          .onSubmit { focusedField = .content }
        TextField("内容", text: $content, axis: .vertical)
          .lineLimit(2...18)
          .focused($focusedField, equals: .content)
          .font(.subheadline).foregroundStyle(.secondary)
      }.disabled(saving || finishAfterWrite).padding(.vertical, 4).frame(maxWidth: .infinity, alignment: .leading)
      if automatic {
        Button { flagged.toggle() } label: {
          Image(flagged ? "Nav-FlagFilled" : "Nav-FlagIcon")
            .foregroundStyle(flagged ? Color.orange : Color.secondary)
            .frame(width: 34, height: 34).contentShape(Rectangle())
        }.buttonStyle(.plain)
          .accessibilityLabel(flagged ? "取消重要" : "标记为重要")
          .disabled(saving || finishAfterWrite)
      }
    }
  }

  private var scheduleRow: some View {
    Button { editingTime = true } label: {
      HStack {
        Label("时间", image: "Nav-ClockIcon")
        Spacer()
        Group {
          if allDay { Text(start, format: .dateTime.month().day()) }
          else if hasDue { Text(due, format: .dateTime.month().day().hour().minute()) }
          else if hasStart { Text(start, format: .dateTime.month().day().hour().minute()) }
          else { Text("未设置") }
        }.foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
        Image("Nav-RightOutlined").foregroundStyle(.tertiary)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain).disabled(busy || panelDirty)
  }

  private var taskTags: some View {
    Button { showingTagPicker = true } label: {
      HStack {
        Label("标签", image: "Nav-TagOutlined").fixedSize()
        Spacer()
        if selectedTagIds.isEmpty {
          Text("添加").foregroundStyle(.secondary)
        } else {
          Text(verbatim: availableTags.filter { selectedTagIds.contains($0.id) }
            .map(\.title).joined(separator: " · ")).lineLimit(1).foregroundStyle(.secondary)
        }
        Image("Nav-RightOutlined").foregroundStyle(.tertiary)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  private func openRepeatEditor() {
    ruleBeforeEditing = ruleDraft
    if !isRule && !convertToRule {
      let now = Date()
      let parts = model.cardDefaults.repeatDefaultStartTime.split(separator: ":").compactMap { Int($0) }
      let first = parts.count == 2 ? Calendar.current.nextDate(after: now, matching: DateComponents(hour: parts[0], minute: parts[1]), matchingPolicy: .nextTime) : nil
      repeatStart = hasStart && start > now ? start : (first ?? now)
      repeatUnit = .day
      repeatInterval = 1
      repeatDueEnabled = true
      repeatDueUnit = .hour
      repeatDueInterval = Int(model.cardDefaults.repeatLongDurationHours)
    }
    showRepeatSettings = true
  }

  @ViewBuilder private var panelNotice: some View {
    if automatic && (panelFailed || panelDraft.normalizedTitle.isEmpty) {
      HStack {
        if panelDraft.normalizedTitle.isEmpty { Text("请输入标题") }
        else {
          Text("保存失败")
          Button("重试") { panelFailed = false; queuePanelSave() }
        }
      }.font(.callout).padding(12).background(.regularMaterial, in: Capsule())
        .padding(.bottom, 12)
    }
  }

  private var propertiesForm: some View {
    Form {
        Section {
          if card.cardType == .note {
            if let project = (kanbans + model.kanbans).first(where: { $0.id == card.boardId })?.projectId, !project.isEmpty {
              if !isNoteHome {
                ForEach(NotePanel.allCases) { mode in
                  Button(mode.rawValue) {
                    Task {
                      guard await captureLatestNoteDraft() else { return }
                      await saveNoteDraftIfNeeded()
                      guard !noteSaveInFlight, !noteIsDirty, let draft = noteDraft,
                            noteGeneration == model.workspaceCacheGeneration else { return }
                      panelFields = MobileNoteFields.read(draft)
                      panel = mode
                    }
                  }.disabled(noteSaveInFlight || noteDocument == nil)
                }
                .sheet(item: $panel, onDismiss: {
                  if let link = pendingLink {
                    pendingLink = nil
                    if link.noteId == card.id, let block = link.blockId {
                      showingNoteInfo = false
#if os(iOS)
                      Task { _ = await noteEditorBridge.reveal(block) }
#endif
                    } else { selectedReferenceNote = link }
                  }
                }) { mode in
                  NotePanelView(model: model, mode: mode, project: project, current: card, title: title,
                    generation: noteGeneration, original: panelFields, fields: panelFields ?? .init(),
                    apply: { fields in
                      guard let expected = panelFields, !noteSaveInFlight,
                            noteGeneration == model.workspaceCacheGeneration,
                            let draft = noteDraft, let updated = fields.applying(to: draft, expected: expected)
                      else { return false }
                      noteDraft = updated
                      return true
                    }, compare: { note in
                      comparison = note
                      showingNoteInfo = false
                    }, open: { pendingLink = $0 })
                }
              }
              Button(LocalizedStringKey(model.favoriteIDs(project).contains(card.id) ? "取消收藏" : "添加到收藏")) {
                model.toggleFavorite(card.id, project: project)
              }
            }
            Button("Markdown 预览") { previewMarkdown = true }
              .disabled(noteDocument == nil || noteSaveInFlight || noteIsDirty)
              .sheet(isPresented: $previewMarkdown) {
                NavigationStack {
                  ScrollView {
                    Text(verbatim: noteDocument?.markdownProjection ?? "").font(.system(.body, design: .monospaced))
                      .frame(maxWidth: .infinity, alignment: .leading).padding().textSelection(.enabled)
                  }.navigationTitle("Markdown 预览").detailTitleStyle()
                    .toolbar { Button("关闭") { previewMarkdown = false } }
                }
              }
            Button("版本历史") { versions = nil; showingVersions = true }
              .disabled(noteDocument == nil || noteSaveInFlight || noteIsDirty)
              .sheet(isPresented: $showingVersions) { versionSheet }
            if !noteSaveStatus.isEmpty {
              Text(noteSaveStatus).font(.caption2)
                .foregroundStyle(noteSaveStatus == "保存失败" ? Color.red : .secondary)
            }
          } else {
            primaryFields
          }
          if isRule || (card.cardType == .task && !directory) {
            if automatic { scheduleRow }
            if card.repeatInstance || card.generatedByRuleId != nil {
              Button { viewingInstance = true } label: {
                HStack {
                  Label("重复任务实例", image: "Nav-SyncOutlined")
                  Spacer()
                  Image("Nav-RightOutlined").foregroundStyle(.tertiary)
                }.contentShape(Rectangle())
              }.buttonStyle(.plain).disabled(busy || panelDirty)
            } else {
              RepeatEntry(enabled: isRule || convertToRule, interval: repeatInterval, unit: repeatUnit) {
                openRepeatEditor()
              }
              .disabled(busy || panelDirty)
            }
            if ordinaryTask { taskTags }
            if convertToRule { Text("保存后将改为重复规则，原来的时间和重要标记会清除。").font(.caption).foregroundStyle(.secondary) }
          }
        }
        if !isNoteHome {
        if (!directory || isRule) && !convertToRule {
          Section("状态") {
          AppSelect("执行状态", selection: taskStatus,
            options: [(CardStatus.staged, "将来某时"), (CardStatus.inProgress, "进行中"), (CardStatus.done, "已完成"), (CardStatus.abandoned, "已暂停")], icon: { taskMenuIcon($0.rawValue) })
            .disabled(busy || panelDirty)
          if !ordinaryTask && !isRule { Toggle("重要", isOn: $flagged) }
          }
        }
        if card.cardType != .directory && !directory && !ordinaryTask {
          Section {
            let tagPaths = IOSTagTree(availableTags).paths
            let visibleTags = availableTags.filter { selectedTagIds.contains($0.id) }
            if !visibleTags.isEmpty {
              ForEach(visibleTags, id: \.id) { tag in
                HStack {
                  Label(tagPaths[tag.id] ?? tag.title, image: "Nav-TagOutlined")
                  Spacer()
                  Button { selectedTagIds.remove(tag.id) } label: { Image("Nav-Close") }
                    .buttonStyle(.plain).accessibilityLabel("移除 \(tag.title)")
                }
              }
            }
            Button { showingTagPicker = true } label: {
              Label("添加或管理 Tag", image: "Nav-TagOutlined")
            }
          }
        }
        if !waitingReasons.isEmpty {
          Section("等待原因") {
            WaitingBlockerList(model: model, blockers: waitingReasons)
            Button("立即开始", glyph: "Nav-PlayCircleOutlined") {
              Task {
                if await model.startCardNow(currentTask) {
                  waitingReasons = await model.loadWaitingBlockers(card)
                }
              }
            }
            Button("仍然完成", glyph: "Nav-Done") {
              Task {
                if await model.toggleCardCompletion(card.id, sourceCard: currentTask,
                  bypassWaitingPrompt: true) {
                  status = .done
                  waitingReasons = []
                  if automatic { finishPresentation() }
                }
              }
            }
          }.disabled(busy || panelDirty)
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
                    title: reference.title, path: nil, preview: reference.preview)
                  if await model.setCardReference(cardId: card.id, target: target, add: false, kind: reference.kind) {
                    references = await model.loadCardReferences(card.id)
                  }
                }
              } label: { Image("Nav-Close") }.buttonStyle(.plain)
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
        if isRule || (card.cardType == .task && !directory && !convertToRule) {
          Section {
            DisclosureGroup {
            if isRule {
              Text("适用于已有和新生成的任务，单独设置过提醒的任务除外。").font(.caption).foregroundStyle(.secondary)
            } else if card.generatedByRuleId != nil {
              Text("修改或清空提醒只影响本次任务。").font(.caption).foregroundStyle(.secondary)
            }
            if reminderSpecs.isEmpty {
              Text("未设置提醒").foregroundStyle(.secondary)
            } else {
              ForEach(reminderSpecs.sorted(by: Self.reminderOrder), id: \.self) { spec in
                HStack {
                  Text(Self.reminderLabel(spec))
                  Spacer()
                  Button { reminderSpecs.remove(spec) } label: { Image("Nav-Close") }
                    .buttonStyle(.plain).accessibilityLabel("移除提醒")
                }
              }
            }
            AppMenu {
              if reminderHasStart {
                reminderChoices(anchor: "start", title: "开始时间")
              }
              if reminderHasDue {
                reminderChoices(anchor: "due", title: "截止时间")
              }
            } label: { Label("添加提醒", image: "Nav-reminders") }.disabled(reminderSpecs.count >= 12 || (!reminderHasStart && !reminderHasDue))
            reminderCustomControls
            } label: {
              HStack {
                if isRule { Label("规则提醒", image: "Nav-reminders") }
                else { Label("提醒", image: "Nav-reminders") }
                Spacer()
                if reminderSpecs.isEmpty { Text("未设置提醒").foregroundStyle(.secondary) }
                else { Text(reminderSpecs.count.formatted()).foregroundStyle(.secondary) }
              }
            }.disabled(originalReminderSpecs == nil)
          }
        }
        if !card.repeatInstance && card.generatedByRuleId == nil
            && card.cardType != .recurrenceRule && !card.repeatEnabled && !convertToRule {
          Section("位置") {
            if ordinaryTask {
              if let board = (kanbans + model.kanbans).first(where: { $0.id == card.boardId }),
                 let project = model.visibleProjects.first(where: { $0.id == board.projectId }) {
                LabeledContent("所属项目", value: project.title)
              }
              Button { editingLocation = true } label: {
                HStack {
                  Label("移动到", image: "Nav-AssignIcon")
                  Spacer()
                  Text(verbatim: kanbans.first { $0.id == card.boardId }?.displayTitle ?? "")
                    .lineLimit(1).foregroundStyle(.secondary)
                  Image("Nav-RightOutlined").foregroundStyle(.tertiary)
                }.contentShape(Rectangle())
              }.buttonStyle(.plain).disabled(busy || panelDirty)
            } else {
              AppSelect("看板", selection: $destinationKanbanId,
                options: kanbans.map { ($0.id, $0.displayTitle) })
              if destinationKanbanId != card.boardId && card.parentId != nil {
                Text("移动到其他看板后，这张卡片会成为根卡片。")
                  .font(.footnote).foregroundStyle(.secondary)
              }
            }
          }
        }
        if canAddChild || !children.isEmpty || childPages.failed || childPages.hasMore {
          if card.cardType != .recurrenceRule && !card.repeatEnabled && card.cardType != .note && ((card.directChildCount ?? 0) > 0 || !children.isEmpty) {
            Section("子卡片执行方式") {
              Picker("子卡片执行方式", selection: Binding(
                get: { (startedCard ?? card).childMode },
                set: { mode in
                  let base = startedCard ?? card
                  guard !saving, base.childMode != mode else { return }
                  saving = true
                  Task {
                    defer { saving = false }
                    if let updated = await model.setChildExecution(base, mode: mode) {
                      startedCard = updated
                      await reloadDetailChildren()
                    }
                  }
                }
              )) {
                Text("并行").tag("parallel")
                Text("顺序").tag("serial")
              }.pickerStyle(.segmented).disabled(busy || panelDirty)
            }
          }
          if !convertToRule {
          Section("子卡片") {
            ForEach(children, id: \.id) { child in
              YishanKanbanTaskRow(model: model, card: child, toggleCompletion: {
                Task {
                  await model.toggleCardCompletion(child.id, sourceCard: child)
                  await reloadDetailChildren()
                }
              }, changed: { await reloadDetailChildren() })
              .contentShape(Rectangle())
              .cardManagementMenu(model: model, card: child, edit: { selectedChild = child },
                changed: { await reloadDetailChildren() })
            }
            ChildPageFooter(pages: childPages) {
              await childPages.load(model, parent: card.id, notes: card.cardType == .note)
            }
            if canAddChild {
              Button("添加子卡片", glyph: "Nav-PlusOutlined") { showingSingleChild = true }
            }
          }
        }
        }
        if card.cardType == .task && !directory && !convertToRule {
          Section {
            DisclosureGroup("推进") {
            if let focus = model.focusState, !focus.isUntimed, focus.cardId == card.id, focus.targetType == "card" {
              TimelineView(.periodic(from: .now, by: 1)) { timeline in
                LabeledContent(focus.running ? "正在推进" : "已暂停", value: Self.focusDuration(focus.clockMs(at: timeline.date)))
              }
            }
            LabeledContent("推进次数", value: card.pomodoroCount.formatted())
            TaskFocusControls(model: model, card: card)
            }
          }
        }
        Section("更多设置") {
          CardInformation(model: model, card: card)
          DisclosureGroup("子卡片统计", isExpanded: $showingDescendants) {
            if let descendants {
              Text("共 \(descendants.descendantCount) · 完成 \(descendants.completedDescendantCount) · 逾期 \(descendants.overdueDescendantCount)")
            } else if descendantError { Text("暂时无法读取统计，请收起后重试。") }
            else { ProgressView() }
          }
          .task(id: showingDescendants) {
            guard showingDescendants else { return }
            descendants = nil
            descendantError = false
            let result = try? await model.descendantStatistics(card.id)
            guard !Task.isCancelled else { return }
            descendants = result
            descendantError = result == nil
          }
          if canChangeDirectory && !convertToRule { Toggle("作为目录", isOn: $directory).disabled(busy || panelDirty) }
        }
        Section {
          Button("删除卡片", role: .destructive) { confirmingDelete = true }.disabled(busy || panelDirty)
        }
        }
    }
  }

  var body: some View {
    NavigationStack {
      ZStack {
        // Keep WebKit mounted while editing metadata to preserve selection and pending edits.
        if card.cardType == .note {
          noteCanvas.opacity(showingNoteInfo ? 0 : 1)
#if os(iOS)
            .onChange(of: noteEditorBridge.ready) { ready in
              if ready && trail.focusBody && !showingNoteInfo {
                trail.focusBody = false
                noteEditorBridge.webView?.evaluateJavaScript("document.querySelector('[contenteditable=true]')?.focus()")
              }
            }
#endif
            .allowsHitTesting(!showingNoteInfo).accessibilityHidden(showingNoteInfo)
        }
        if card.cardType != .note || showingNoteInfo { propertiesForm }
      }
      .overlay(alignment: .bottom) { panelNotice }
      .sheet(isPresented: $editingTime) {
        TaskScheduleEditor(model: model, card: currentTask, committed: applySchedule)
      }
      .sheet(isPresented: $editingLocation) {
        InboxAssignment(model: model, card: currentTask, moving: !IOSCardActionPolicy.canAssign(currentTask)) {
          finishPresentation()
        }
      }
      .sheet(isPresented: $viewingInstance) {
        OccurrenceInfo(model: model, card: currentTask) {
          if let result = await model.loadCardEntity(card.id), !panelDirty {
            startedCard = result
            title = result.title
            content = result.content
            flagged = result.flagged
            selectedTagIds = Set(result.tagIds)
            status = result.status
            await applySchedule(result)
          }
        }
      }
      // Keep the sheet attached when changing the repeat draft removes schedule rows.
      .sheet(isPresented: $showRepeatSettings) { repeatSettings }
      .navigationTitle(card.cardType == .note ? (showingNoteInfo ? "笔记信息" : "") : "卡片详情")
#if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
#endif
      .toolbar {
#if os(iOS)
        if card.cardType == .note && !showingNoteInfo && noteEditorBridge.ready {
          ToolbarItem(placement: .principal) { noteTools }
        }
#endif
        ToolbarItem(placement: .cancellationAction) {
          Button {
              if showingNoteInfo {
                showingNoteInfo = false
                scheduleNoteAutosave()
              } else if card.cardType == .note {
                Task { await flushNoteAndDismiss() }
              } else {
                closePanel()
              }
            } label: {
              Label("返回", image: "Nav-Left")
            }.disabled(card.cardType != .note && (saving || finishAfterWrite))
        }
        ToolbarItemGroup(placement: .confirmationAction) {
          if card.cardType == .note && !showingNoteInfo {
            Button {
#if os(iOS)
              UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
#endif
              drawerOpen = false
              showingNoteInfo = true
            } label: { Label("笔记信息", image: "Nav-Info") }
          } else if canAddChild {
            AppMenu {
              AppMenuAction("批量添加子卡片", glyph: "Nav-UnorderedListOutlined") {
                showingBatchAddChildren = true
              }
            } label: { Image("Nav-MoreIcon") }
              .disabled(busy || panelDirty)
          }
          if !automatic && card.cardType != .note {
            Button("保存") {
              Task {
                saving = true
                let recurrenceRule = isRule || convertToRule
                let updated = isRule && !ruleFieldsChanged ? true : recurrenceRule
                  ? await model.updateRecurrenceRule(currentTask, title: title, content: content,
                      status: status, flagged: flagged, tagIds: Array(selectedTagIds).sorted(),
                      interval: Int64(repeatInterval), unit: repeatUnit, start: repeatStart,
                      weekdays: repeatWeekdays.sorted(), monthDays: repeatMonthDays.sorted(),
                      paused: repeatPaused, dueEnabled: repeatDueEnabled,
                      dueInterval: Int64(repeatDueInterval),
                      dueUnit: repeatUnit == .minute ? .second : repeatDueUnit,
                      autoPause: repeatAutoPause, autoPauseAfter: Int64(repeatAutoPauseAfter), policy: repeatPolicy, convertTask: convertToRule)
                  : await model.updateCard(card.id, title: title, content: content,
                      status: status, flagged: flagged,
                      availableAt: allDay ? PlanningTimeRange.fullDay(start).start : hasStart ? WorkspaceTime.encode(start, original: (startedCard ?? card).availableAt) : nil,
                      dueAt: allDay ? PlanningTimeRange.fullDay(start).end : hasDue ? WorkspaceTime.encode(due, original: card.dueAt) : nil,
                      updateSchedule: card.cardType == .task && !card.isDirectory,
                      directory: canChangeDirectory ? directory : nil,
                      tagIds: Array(selectedTagIds).sorted(), sourceCard: startedCard ?? card)
                let remindersSaved = if updated && (isRule || (card.cardType == .task && !directory && !convertToRule))
                  && originalReminderSpecs.map({ $0 != reminderSpecs }) == true {
                  await saveEditedReminders(reminderSpecs)
                } else { true }
                let moved = recurrenceRule || !updated ? updated : (destinationKanbanId == card.boardId
                  ? true : await model.moveCard(card.id, to: destinationKanbanId, sourceCard: card))
                if updated && remindersSaved && moved {
                  if destinationKanbanId == card.boardId { model.prepareDetailFeedback(card, status: status) }
                  finishPresentation()
                }
                saving = false
              }
            }.disabled(busy
              || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              || (!convertToRule && !scheduleIsValid) || !recurrenceIsValid || (convertToRule && conversionBlock != nil))
          }
        }
      }
      .confirmationDialog("放弃未保存的更改？", isPresented: $discardPanel, titleVisibility: .visible) {
        Button("继续编辑", role: .cancel) {}
        Button("不保存并返回", role: .destructive) { panelDelay?.cancel(); finishPresentation() }
      }
      .confirmationDialog(card.cardType == .note ? "确认删除笔记" : "确认删除卡片",
        isPresented: $confirmingDelete, titleVisibility: .visible) {
        Button("删除", role: .destructive) { Task {
          if await model.deleteCard(card.id, sourceCard: card) { finishPresentation() }
        } }
        Button("取消", role: .cancel) {}
      } message: {
        if card.repeatInstance || card.generatedByRuleId != nil {
          Text("仅将本次任务移到已删除，可恢复。后续任务不受影响。")
        } else {
          Text("“\(card.title)”将移到已删除。")
        }
      }
      .confirmationDialog("笔记尚未保存", isPresented: $confirmingDiscardNote,
        titleVisibility: .visible) {
        Button("继续编辑", role: .cancel) {}
        Button("不保存并返回", role: .destructive) {
          if unresolvedDraft == nil, !draftReadFailed, let file = model.crashDraftFile(note: card.id, generation: noteGeneration) {
            NoteCrashDraft.write(nil, at: file)
          }
          finishPresentation()
        }
      } message: {
        if noteSaveStatus.hasPrefix("版本冲突") { Text(noteSaveStatus) }
        else { Text("当前修改未能保存。你可以继续编辑并重试，或者放弃这次尚未保存的修改后返回。") }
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
          Button("立即开始") { model.resolveWaitingPrompt(.startNow) }
          Button("仍然完成") { model.resolveWaitingPrompt(.completeAnyway) }
          Button("取消", role: .cancel) { model.resolveWaitingPrompt(.cancel) }
        } message: { Text(detailWaitingPromptMessage) }
    }
    .onChange(of: focusedField) { value in
      if value == nil { queuePanelSave() }
    }
    .onChange(of: panelDraft) { draft in
      if !draft.normalizedTitle.isEmpty { panelFailed = false }
      queuePanelSave(typing: focusedField != nil && draft.flagged == currentTask.flagged
        && draft.tags == Set(currentTask.tagIds))
    }
    .onChange(of: reminderSpecs) { _ in queuePanelSave() }
    .onChange(of: automatic) { active in if active { queuePanelSave() } }
    .onChange(of: model.startResult?.id) { _ in
      guard let current = model.startResult?.card, current.id == card.id else { return }
      startedCard = current
      status = current.status
      if let date = current.availableAt.flatMap(Self.parseDate), current.availableAt != card.availableAt {
        allDay = false
        hasStart = true
        start = date
      }
      waitingReasons = model.blockersByCardId[card.id] ?? []
    }
    .task {
      if !isNoteHome {
      async let loadedChildren: Void = reloadDetailChildren()
      async let loadedTags = model.loadTags()
      async let loadedReferences = model.loadCardReferences(card.id)
      async let loadedBacklinks = model.loadBacklinks(
        targetType: card.cardType == .note ? "note" : "card", targetId: card.id)
      async let loadedWaitingReasons = model.loadWaitingBlockers(card)
      await loadedChildren
      availableTags = await loadedTags
      references = await loadedReferences
      backlinks = await loadedBacklinks
      waitingReasons = await loadedWaitingReasons
      if isRule || (card.cardType == .task && !card.isDirectory) {
        guard let loaded = await model.loadReminderSettings(cardId: card.id) else { return }
        originalReminderSpecs = Set(loaded)
        reminderSpecs = Set(loaded)
        if let fixed = reminderSpecs.first(where: { $0.anchor == "at" })?.at,
           let date = WorkspaceTime.parse(fixed), date > Date() { fixedReminderDate = date }
      }
      }
      noteGeneration = model.workspaceCacheGeneration
      if card.cardType == .note, let document = await model.loadNoteDocument(noteId: card.id) {
        foldedIds = await model.noteFolds(card.id)
        guard noteGeneration == model.workspaceCacheGeneration else { return }
        if !Task.isCancelled, !isNoteHome,
           let project = (kanbans + model.kanbans).first(where: { $0.id == card.boardId })?.projectId {
          model.recordRecentNote(card.id, project: project)
        }
        noteDocument = document
        noteDraft = document.document
        content = document.markdownProjection
        noteSaveStatus = "已保存"
        if let file = model.crashDraftFile(note: card.id, generation: noteGeneration) {
          do {
            if let draft = try NoteCrashDraft.load(at: file) {
              if digest(draft.document) == digest(document.document) {
                NoteCrashDraft.write(nil, at: file)
              } else if draft.matches(document.document, revision: document.revision) {
                noteDraft = draft.document
              } else {
                unresolvedDraft = draft
                showingConflictDraft = true
              }
            }
          } catch {
            draftReadFailed = true
            noteSaveStatus = "无法读取本机草稿，已保留原文件"
          }
        }
      }
    }
    .onChange(of: model.remoteChangeVersion) { _ in
      guard card.cardType == .note else { return }
      Task { await refreshCleanNote() }
    }
    .onChange(of: title) { _ in scheduleNoteAutosave() }
    .onChange(of: status) { _ in scheduleNoteAutosave() }
    .onChange(of: flagged) { _ in scheduleNoteAutosave() }
    .onChange(of: selectedTagIds) { _ in scheduleNoteAutosave() }
    .onChange(of: destinationKanbanId) { _ in scheduleNoteAutosave() }
    .onChange(of: noteDraftDigest) { _ in
      journalBody()
      scheduleNoteAutosave()
    }
    .sheet(isPresented: $showingConflictDraft) {
      if let draft = unresolvedDraft {
        NavigationStack {
          ScrollView {
            Text(verbatim: draft.text).textSelection(.enabled)
              .frame(maxWidth: .infinity, alignment: .leading).padding()
          }
          .navigationTitle("版本冲突 · 本机草稿")
          .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("关闭") { showingConflictDraft = false } }
            ToolbarItem(placement: .confirmationAction) {
              Button("放弃草稿", role: .destructive) { discardConflictDraft = true }
            }
          }
          .confirmationDialog("确认放弃这份未合并的本机草稿？", isPresented: $discardConflictDraft, titleVisibility: .visible) {
            Button("放弃草稿", role: .destructive) {
              guard let file = model.crashDraftFile(note: card.id, generation: noteGeneration) else { return }
              NoteCrashDraft.write(nil, at: file)
              unresolvedDraft = nil
              showingConflictDraft = false
              journalBody()
            }
          }
        }
      }
    }
    .onChange(of: scenePhase) { phase in
      if automatic && phase != .active { focusedField = nil; queuePanelSave() }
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
#if os(iOS)
    .overlay {
      if card.cardType == .note, !showingNoteInfo, let noteDraft {
        NoteDrawer(bridge: noteEditorBridge, blocks: noteDraft["blocks"], model: model,
          current: savedMetadata ?? card, currentTitle: title, boards: kanbans,
          expanded: $drawerOpen, folds: $drawerFolds, select: { target, list, block in await switchNote(target, boards: list, blockId: block) }, navigate: { target, step in await switchNote(target, boards: kanbans, direction: step) })
      }
    }
#endif
    .interactiveDismissDisabled(card.cardType == .note || busy || panelDirty || needsConfirmation || panelFailed)
    .modifier(SlidingCardPage(isNote: card.cardType == .note, leaving: leaving,
      enabled: !saving && !finishAfterWrite && selectedChild == nil && selectedReferenceCard == nil,
      back: closePanel, dismissed: { presented = false }))
    .onDisappear {
      guard card.cardType == .note else { return }
      noteSaveTask?.cancel()
      Task { await saveNoteDraftIfNeeded() }
    }
    .sheet(isPresented: $showingTagPicker) {
      TagSelectionSheet(model: model, tags: $availableTags, selection: selectedTagIds) { ids in
        selectedTagIds = ids
        showingTagPicker = false
      }
    }
    .sheet(isPresented: $showingSingleChild) {
      CardEntrySheet(isChild: true, contextTitle: card.title) { name, body in
        guard await model.addChild(to: currentTask, title: name, content: body) != nil else { return false }
        await reloadDetailChildren()
        return true
      }
    }
    .sheet(isPresented: $showingBatchAddChildren, onDismiss: {
      Task { await reloadDetailChildren() }
    }) {
      BatchAddChildCardsSheet(model: model, parent: currentTask, presented: $showingBatchAddChildren)
    }
    .cardPresentation(selectedChild, isPresented: Binding(get: { selectedChild != nil }, set: { if !$0 { selectedChild = nil } }),
      onDismiss: { Task { await reloadDetailChildren() } }) {
      if let child = selectedChild {
        CardDetailSheet(model: model, card: child, kanbans: kanbans,
          presented: Binding(get: { selectedChild != nil }, set: { if !$0 { selectedChild = nil } }))
      }
    }
    .cardPresentation(selectedReferenceCard, isPresented: Binding(get: { selectedReferenceCard != nil },
      set: { if !$0 { selectedReferenceCard = nil } }), onDismiss: {
        if card.cardType == .note { Task { await refreshCleanNote() } }
      }) {
      if let target = selectedReferenceCard {
        CardDetailSheet(model: model, card: target, kanbans: kanbans,
          presented: Binding(get: { selectedReferenceCard != nil },
            set: { if !$0 { selectedReferenceCard = nil } }))
      }
    }
    .sheet(item: $todoMenu, onDismiss: {
      if let pendingTodo { selectedReferenceCard = pendingTodo }
      pendingTodo = nil
    }) { menu in
      TodoMenu(model: model, target: menu) { action in
        await handleTodo(action, menu: menu)
      }
    }
    .alert("绑定的任务暂时无法打开，请刷新笔记后重试。", isPresented: $boundTaskUnavailable) {
      Button("关闭") {}
    }
    .linkedNotePresentation($selectedReferenceNote) { target in
      LinkedNoteView(model: model, target: target, selection: $selectedReferenceNote)
    }
  }

  @MainActor private func openBoundTask(_ blockId: String) async {
    guard !openingBoundTask, selectedReferenceCard == nil else { return }
    openingBoundTask = true
    defer { openingBoundTask = false }
    guard await captureLatestNoteDraft() else { return }
    await saveNoteDraftIfNeeded()
    guard !noteSaveInFlight, !noteIsDirty, let base = noteDocument,
          noteGeneration == model.workspaceCacheGeneration else { boundTaskUnavailable = true; return }
    let id = NoteTaskLink.target(blockId: blockId, document: base.document)
    var task: BoardCard?
    if let id { task = await model.resolveReferenceCard(targetType: "card", targetId: id) }
    guard noteGeneration == model.workspaceCacheGeneration, noteDocument?.revision == base.revision,
          await captureLatestNoteDraft(), !noteIsDirty, !noteSaveInFlight else { return }
    todoMenu = TodoMenuTarget(id: blockId, revision: base.revision, taskId: id, task: task)
  }

  @MainActor private func handleTodo(_ action: TodoAction, menu: TodoMenuTarget) async -> Bool {
    guard noteGeneration == model.workspaceCacheGeneration, !noteSaveInFlight, !noteIsDirty,
          let base = noteDocument, base.revision == menu.revision, await captureLatestNoteDraft(),
          !noteIsDirty else { return false }
    let change: NoteTaskLink.Change
    switch action {
    case .detach: change = .detach
    case .create: change = .create
    case .open, .move, .link:
      let id: String
      if case .link(let selected) = action { id = selected }
      else if let existing = menu.taskId { id = existing }
      else { return false }
      guard let task = await model.resolveReferenceCard(targetType: "card", targetId: id),
            task.id == id, task.cardType == .task, task.lifecycleStatus == .normal,
            noteGeneration == model.workspaceCacheGeneration else { return false }
      if case .open = action { pendingTodo = task; return true }
      if case .move = action {
        return await model.returnBoundTask(task, to: card, blockId: menu.id, base: base)
      }
      guard !task.repeatInstance, task.generatedByRuleId == nil,
            task.sourceNoteMissing == true || task.sourceNoteId == nil ||
              (task.sourceNoteId == card.id && task.sourceNoteBlockId == menu.id) else { return false }
      change = .manual(id: task.id, title: task.title, status: task.status.rawValue)
    }
    guard let next = NoteTaskLink.change(change, blockId: menu.id, in: base.document),
          noteDocument?.revision == base.revision, !noteIsDirty, !noteSaveInFlight else { return false }
    noteSaveTask?.cancel()
    noteSaveInFlight = true
    defer { noteSaveInFlight = false }
    guard let saved = await model.saveNoteDocument(base, payload: next, editorSave: true),
          noteGeneration == model.workspaceCacheGeneration else { return false }
    noteDocument = saved
    noteDraft = saved.document
    content = saved.markdownProjection
    noteSaveStatus = "已保存"
    if case .create = action { return NoteTaskLink.target(blockId: menu.id, document: saved.document) != nil }
    return true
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

  private var noteMetadataChanged: Bool {
    guard card.cardType == .note, !card.id.hasPrefix("ys-home-v1:") else { return false }
    let base = savedMetadata ?? card
    return title.trimmingCharacters(in: .whitespacesAndNewlines) != base.title ||
      flagged != base.flagged || status != base.status || selectedTagIds != Set(base.tagIds) ||
      destinationKanbanId != base.boardId
  }

  private var noteIsDirty: Bool {
    if noteMetadataChanged { return true }
    guard let noteDraft, let noteDocument else { return false }
    return digest(noteDraft) != digest(noteDocument.document)
  }

  private func digest(_ value: [String: JSONValue]) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let data = try? encoder.encode(value) else { return "" }
    return data.base64EncodedString()
  }

  private func versionRow(_ version: KernelClient.VersionPreview) -> some View {
    DisclosureGroup {
      if let current = noteDocument {
        NavigationLink("与当前版本对比") {
          NoteVersionComparison(before: version.markdown ?? version.plainText,
            after: version.markdown == nil ? current.plainTextProjection : current.markdownProjection)
        }
      }
      Text(verbatim: version.markdown ?? version.plainText).textSelection(.enabled)
      Button("重命名") {
        renameID = version.id
        versionName = version.name ?? ""
        namingVersion = true
      }.buttonStyle(.borderless)
      Button(LocalizedStringKey(version.pinned == true ? "取消保留" : "永久保留")) {
        Task { await changeVersion("pin", id: version.id, pin: version.pinned != true) }
      }.buttonStyle(.borderless)
      Button("恢复这个版本") { restoreTarget = version }.buttonStyle(.borderless)
    } label: {
      VStack(alignment: .leading, spacing: 6) {
        Text((version.pinned == true ? String(localized: "永久保留 · ") : "") + version.displayName).font(.headline)
        if let date = WorkspaceTime.parse(version.createdAt) {
          Text(date.formatted(date: .abbreviated, time: .standard)).font(.caption).foregroundStyle(.secondary)
        }
        Text(version.plainText.isEmpty ? "空白或非文字内容" : version.plainText)
          .lineLimit(5).foregroundStyle(.primary)
      }
    }
    .disabled(restoringVersion)
  }

  private var versionSheet: some View {
    NavigationStack {
      List {
        if !versionError.isEmpty { Text(versionError).foregroundStyle(.red) }
        if let versions {
          if versions.isEmpty { Text("暂无历史版本") }
          let now = Date()
          let groups = Dictionary(grouping: versions) {
            NoteHistoryPeriod.classify(WorkspaceTime.parse($0.createdAt), now: now)
          }
          ForEach(NoteHistoryPeriod.allCases, id: \.rawValue) { period in
            if let items = groups[period] {
              Section(LocalizedStringKey(period == .today ? "今天" : period == .yesterday ? "昨天" : "更早")) {
                ForEach(items) { version in versionRow(version) }
              }
            }
          }
          if historyCursor != nil { Button("加载更多") { Task { await loadVersions(more: true) } } }
        } else if versionError.isEmpty { ProgressView() }
        else { Button("重试") { Task { await loadVersions() } } }
      }
      .disabled(historyBusy)
      .navigationTitle("版本历史").detailTitleStyle()
      .toolbar {
        Button("保留版本") { renameID = nil; versionName = ""; namingVersion = true }
          .disabled(historyBusy || restoringVersion)
      }
      .alert("版本名称", isPresented: $namingVersion) {
        TextField("名称", text: $versionName)
        Button("取消", role: .cancel) {}
        Button("确定") { Task { await changeVersion(renameID == nil ? "capture" : "rename", id: renameID) } }
      }
      .toolbar { Button("关闭") { showingVersions = false }.disabled(restoringVersion) }
      .task { if versions == nil { await loadVersions() } }
      .alert("恢复这个版本？", isPresented: Binding(get: { restoreTarget != nil },
        set: { if !$0 { restoreTarget = nil } }), presenting: restoreTarget) { version in
        Button("取消", role: .cancel) {}
        Button("恢复", role: .destructive) { Task { await restoreNote(version.id) } }
      } message: { _ in Text("当前笔记内容将由所选版本替换。") }
    }
    .interactiveDismissDisabled(restoringVersion)
  }

  @MainActor private func changeVersion(_ action: String, id: String?, pin: Bool? = nil) async {
    guard !historyBusy else { return }
    historyBusy = true
    defer { historyBusy = false }
    do {
      let result = try await model.noteHistory(card.id, action: action, version: id, name: versionName, pinned: pin)
      guard result.changed else { versionError = String(localized: "版本已变更，请重新打开。"); return }
      await loadVersions(through: id)
    } catch { versionError = String(localized: "版本修改失败，请重试。") }
  }

  @MainActor private func loadVersions(more: Bool = false, through target: String? = nil) async {
    let previousCount = versions?.count ?? 0
    historyBusy = true
    defer { historyBusy = false }
    versionError = ""
    do {
      var cursor = more ? historyCursor : nil
      var rows = more ? versions ?? [] : []
      var seen = Set(rows.map(\.id))
      repeat {
        let page = try await model.noteHistory(card.id, cursor: cursor)
        try Task.checkCancellation()
        let count = rows.count
        rows.append(contentsOf: page.items.filter { seen.insert($0.id).inserted })
        cursor = page.nextCursor
        guard let target, !seen.contains(target), rows.count > count else { break }
      } while cursor != nil && rows.count < previousCount
      versions = rows
      historyCursor = cursor
    }
    catch { if !Task.isCancelled { versionError = "无法读取版本，请重试。" } }
  }

  @MainActor private func restoreNote(_ id: String) async {
    guard !restoringVersion else { return }
    restoringVersion = true
    defer { restoringVersion = false }
    guard let base = noteDocument, await captureLatestNoteDraft(),
          !noteSaveInFlight, !noteIsDirty, noteDocument?.revision == base.revision else {
      versionError = "笔记有改动，请关闭版本历史并等待保存后重试。"
      return
    }
    noteSaveTask?.cancel()
    noteSaveInFlight = true
    defer { noteSaveInFlight = false }
    guard let restored = await model.saveNoteDocument(base, payload: base.document, restoreVersionId: id) else {
      versionError = "未能恢复，请重新打开笔记核对最新内容。"
      return
    }
    noteDocument = restored
    noteDraft = restored.document
    content = restored.markdownProjection
    noteSaveStatus = "已保存"
    showingVersions = false
  }

  @MainActor private func refreshCleanNote() async {
    guard let base = noteDocument, !noteSaveInFlight, !noteIsDirty,
          let incoming = await model.loadNoteDocument(noteId: card.id),
          incoming.revision > base.revision else { return }
#if os(iOS)
    // SwiftUI may not have received the most recent WebKit input event yet.
    guard let live = await noteEditorBridge.snapshot(), digest(live) == digest(base.document) else { return }
#endif
    guard noteDocument?.revision == base.revision, !noteSaveInFlight, !noteIsDirty else { return }
    noteDocument = incoming
    noteDraft = incoming.document
    content = incoming.markdownProjection
  }

  @MainActor private func persistNoteMetadata() async -> Bool {
    let base = savedMetadata ?? card
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty, noteGeneration == model.workspaceCacheGeneration,
          let current = await model.loadAuthoritativeCard(card.id),
          current.recordVersion == base.recordVersion, current.cardType == .note,
          current.lifecycleStatus == .normal else { return false }
    let target = destinationKanbanId
    guard await model.updateCard(card.id, title: name, content: current.content,
      status: status, flagged: flagged, tagIds: selectedTagIds.sorted(), sourceCard: current),
      noteGeneration == model.workspaceCacheGeneration,
      let updated = await model.loadAuthoritativeCard(card.id) else { return false }
    savedMetadata = updated
    if target != updated.boardId {
      guard await model.moveCard(card.id, to: target, sourceCard: updated),
            noteGeneration == model.workspaceCacheGeneration,
            let moved = await model.loadAuthoritativeCard(card.id) else { return false }
      savedMetadata = moved
    }
    return true
  }

  @MainActor private func journalBody() {
    guard unresolvedDraft == nil, !draftReadFailed, let draft = noteDraft, let base = noteDocument,
          let file = model.crashDraftFile(note: card.id, generation: noteGeneration),
          let hash = try? NoteCrashDraft.hash(base.document) else { return }
    let entry = digest(draft) == digest(base.document) ? nil :
      NoteCrashDraft(revision: base.revision, baseHash: hash, document: draft)
    NoteCrashDraft.write(entry, at: file)
  }

  @MainActor private func scheduleNoteAutosave() {
    guard card.cardType == .note, noteDocument != nil else { return }
    guard noteIsDirty else { noteSaveDeadline = nil; noteSaveTask?.cancel(); return }
    noteSaveStatus = "尚未保存"
    guard !noteSaveInFlight else { return }
    noteSaveTask?.cancel()
    let now = ProcessInfo.processInfo.systemUptime
    let plan = NoteSavePlan(now: now, deadline: noteSaveDeadline)
    noteSaveDeadline = plan.deadline
    let delay = plan.nanoseconds
    noteSaveTask = Task {
      try? await Task.sleep(nanoseconds: delay)
      guard !Task.isCancelled else { return }
      await saveNoteDraftIfNeeded()
    }
  }

  @MainActor private func saveNoteDraftIfNeeded() async {
    guard !noteSaveInFlight, let currentDocument = noteDocument, let draft = noteDraft,
          noteGeneration == model.workspaceCacheGeneration, noteIsDirty else { return }
    noteSaveDeadline = nil
    noteSaveTask = nil
    noteSaveInFlight = true
    defer { noteSaveInFlight = false }
    noteSaveStatus = "正在保存…"
    if digest(draft) != digest(currentDocument.document) {
      guard let saved = await model.saveNoteDocument(currentDocument, payload: draft, editorSave: true),
            noteGeneration == model.workspaceCacheGeneration else {
        guard noteGeneration == model.workspaceCacheGeneration else { return }
        if let latest = await model.loadNoteDocument(noteId: currentDocument.noteId),
           latest.revision != currentDocument.revision {
          noteSaveStatus = "版本冲突，已保留当前草稿。请先复制修改内容，再重新打开笔记。"
        } else { noteSaveStatus = "保存失败，请重试" }
        return
      }
      noteDocument = saved
      if digest(saved.document) == digest(draft) { journalBody() }
#if os(iOS)
      // Patch bindings into the live editor without replacing text typed during the save.
      if digest(saved.document) != digest(draft), let view = noteEditorBridge.webView {
        do {
          let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(saved.document))
          _ = try await view.callAsyncJavaScript("""
            receiveBindings(saved);
            """, arguments: ["saved": object], in: nil, contentWorld: .page)
        } catch {
          noteSaveStatus = "保存失败，请重试"
          return
        }
      }
#endif
    }
    if noteMetadataChanged, !(await persistNoteMetadata()) {
      noteSaveStatus = title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        ? "标题不能为空" : "保存失败，请重试"
      return
    }
    noteSaveInFlight = false
    noteSaveStatus = "已保存"
    if noteIsDirty { scheduleNoteAutosave() }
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

  @MainActor private func switchNote(_ target: BoardCard, boards: [KanbanShell], direction: Int = 0, blockId: String? = nil) async {
    guard !saving, target.id != card.id, target.cardType == .note || target.cardType == .directory,
          noteGeneration == model.workspaceCacheGeneration else { return }
    saving = true
    defer { saving = false }
    let resolved: BoardCard?
    if target.id.hasPrefix("ys-home-v1:") {
      resolved = await model.openNoteHome(boardId: target.boardId, directoryId: target.parentId, title: target.title)
    } else if target.cardType == .directory {
      resolved = await model.openNoteHome(boardId: target.boardId, directoryId: target.id, title: target.title)
    } else {
      resolved = await model.loadCardEntity(target.id)
    }
    guard let next = resolved, next.id != card.id, next.cardType == .note,
          next.lifecycleStatus == .normal, next.boardId == target.boardId,
          noteGeneration == model.workspaceCacheGeneration, !Task.isCancelled else { return }
    await flushNoteAndDismiss {
      guard noteGeneration == model.workspaceCacheGeneration, !Task.isCancelled else { return }
      trail.blockId = blockId
      trail.leave(savedMetadata ?? card, direction: direction)
      selectNote(next, boards)
    }
  }

  @MainActor private func flushNoteAndDismiss(onSaved: (() -> Void)? = nil) async {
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
      if let onSaved { onSaved() } else { finishPresentation() }
    } else {
      if !noteSaveStatus.hasPrefix("版本冲突") { noteSaveStatus = "保存失败，请重试" }
      confirmingDiscardNote = true
    }
  }

  private static func focusDuration(_ milliseconds: Double) -> String {
    let seconds = max(0, Int(milliseconds / 1_000))
    return String(format: "%02d:%02d", seconds / 60, seconds % 60)
  }

  private func saveEditedReminders(_ submitted: Set<IOSReminderSpec>) async -> Bool {
    // Kernel may have attached defaults in the schedule write. Only replace anchors edited here.
    guard let originalReminderSpecs, let latest = await model.loadReminderSettings(cardId: card.id) else { return false }
    var merged = Set(latest)
    for anchor in ["start", "due", "at"] {
      let edited = submitted.filter { $0.anchor == anchor }
      if edited != originalReminderSpecs.filter({ $0.anchor == anchor }) {
        merged = merged.filter { $0.anchor != anchor }.union(edited)
      }
    }
    return await model.saveReminderSettings(cardId: card.id, title: title, specs: merged.sorted(by: Self.reminderOrder), isRule: isRule)
  }

  @ViewBuilder
  private var reminderCustomControls: some View {
    if reminderHasStart || reminderHasDue {
      DisclosureGroup("自定义提前时间") {
        TextField("分钟", text: $customReminderMinutes).keyboardType(.numberPad)
        if let minutes = Int64(customReminderMinutes), (1...525600).contains(minutes) {
          ForEach(["start", "due"], id: \.self) { anchor in
            if anchor == "start" ? reminderHasStart : reminderHasDue {
              let spec = IOSReminderSpec(anchor: anchor, offsetMinutes: minutes)
              Button(Self.reminderLabel(spec)) { reminderSpecs.insert(spec) }
                .disabled(reminderSpecs.count >= 12 || reminderSpecs.contains(spec))
            }
          }
        } else { Text("请输入 1 至 525600 分钟").foregroundStyle(.secondary) }
      }
    }
    if !isRule {
      fixedReminderControls
    }
  }

  private var fixedReminderControls: some View {
    DisclosureGroup("指定时间") {
      DatePicker("提醒时间", selection: $fixedReminderDate, in: Date()...)
      let existing = reminderSpecs.first { $0.anchor == "at" }
      Button(existing == nil ? "添加提醒" : "更新提醒") {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = Calendar.current.dateInterval(of: .minute, for: fixedReminderDate)?.start ?? fixedReminderDate
        guard date > Date() else { return }
        if let existing { reminderSpecs.remove(existing) }
        reminderSpecs.insert(IOSReminderSpec(anchor: "at", offsetMinutes: 0, at: formatter.string(from: date)))
      }.disabled((existing == nil && reminderSpecs.count >= 12) || fixedReminderDate <= Date())
    }
  }

  @ViewBuilder
  private func reminderChoices(anchor: String, title: String) -> some View {
    ForEach([0, 5, 10, 30, 60, 1440], id: \.self) { offset in
      let spec = IOSReminderSpec(anchor: anchor, offsetMinutes: Int64(offset))
      if !reminderSpecs.contains(spec) {
        AppMenuAction(Self.reminderChoiceLabel(anchorTitle: title, offset: offset)) { reminderSpecs.insert(spec) }
      }
    }
  }

  private static func reminderOrder(_ lhs: IOSReminderSpec, _ rhs: IOSReminderSpec) -> Bool {
    lhs.anchor == rhs.anchor ? lhs.offsetMinutes < rhs.offsetMinutes : lhs.anchor < rhs.anchor
  }

  private static func reminderLabel(_ spec: IOSReminderSpec) -> String {
    if let instant = spec.at {
      let formatter = ISO8601DateFormatter()
      formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      return "指定时间 " + (formatter.date(from: instant)?.formatted(date: .abbreviated, time: .shortened) ?? instant)
    }
    return reminderChoiceLabel(anchorTitle: spec.anchor == "start" ? "开始时间" : "截止时间",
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

  private var canAddChild: Bool { !convertToRule && IOSCardActionPolicy.canAddChild(currentTask) }
  private var canChangeDirectory: Bool {
    (card.cardType == .task || card.cardType == .directory) && card.parentId == nil
      && !card.repeatEnabled && !card.repeatInstance && card.generatedByRuleId == nil
  }
  private var scheduleIsValid: Bool { allDay || !hasStart || !hasDue || due > start }
  private var recurrenceIsValid: Bool {
    guard isRule || convertToRule else { return true }
    guard repeatPolicy.valid else { return false }
    if repeatUnit == .week { return !repeatWeekdays.isEmpty }
    if repeatUnit == .month { return !repeatMonthDays.isEmpty }
    return true
  }
  private static func parseDate(_ value: String) -> Date? { WorkspaceTime.parse(value) }
}

#if os(iOS)
private struct NoteReferencePickerSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var presented: Bool
  let insert: (ReferenceTarget, Bool) async -> Bool
  @State private var embed = false
  @State private var failed = false
  @State private var query = ""
  @State private var results: [ReferenceTarget] = []
  @State private var savingTargetId: String?

  var body: some View {
    NavigationStack {
      List(results, id: \.targetId) { target in
        Button {
          Task {
            savingTargetId = target.targetId
            if await insert(target, embed) { presented = false } else { failed = true }
            savingTargetId = nil
          }
        } label: {
          HStack {
            Image(target.targetType == "card" ? "Nav-CardTextIcon" : "Nav-FileTextOutlined")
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
      .safeAreaInset(edge: .top) {
        Picker("插入方式", selection: $embed) {
          Text("引用").tag(false)
          Text("嵌入").tag(true)
        }.pickerStyle(.segmented).padding().background(.regularMaterial)
      }
      .alert("引用目标已不可用，请重新选择", isPresented: $failed) { Button("知道了", role: .cancel) {} }
      .navigationTitle("插入引用").navigationBarTitleDisplayMode(.inline)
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
        let found = await model.searchReferenceTargets(query)
        guard !Task.isCancelled else { return }
        results = found
      }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false } }
      }
    }
  }
}

#endif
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
            Image(target.targetType == "card" ? "Nav-CardTextIcon" : "Nav-FileTextOutlined")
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
      .navigationTitle("添加引用").detailTitleStyle()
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
  var body: some View {
    BatchCardInput(title: "批量添加子卡片", destination: parent.title, presented: $presented) { entries, after, progress in
      await model.addChildren(to: parent, entries: entries, after: after, progress: progress)
    }
  }
}

private struct NoteSelectionSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let generation: UInt64
  let entries: [(title: String, content: String)]
  @Environment(\.dismiss) private var dismiss
  @State private var project = ""
  @State private var board = ""
  @State private var preferredBoard: String?
  @State private var boards: [KanbanShell] = []
  @State private var path: [BoardCard] = []
  @State private var choices: [BoardCard] = []
  @State private var cursor: CardPageCursor?
  @State private var loading = false
  @State private var saving = false
  @State private var issue: String?
  @State private var command = newKernelCommandID()

  private var parent: String? { path.last?.id }
  private var ready: Bool {
    generation == model.workspaceCacheGeneration && !saving && !loading &&
      (1...500).contains(entries.count) && boards.contains { $0.id == board && $0.projectId == project }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("创建位置") {
          AppSelect("项目", selection: $project,
            options: [("", "选择项目")] + model.visibleProjects.map { ($0.id, $0.title) }, dot: { id in model.visibleProjects.first { $0.id == id }.map { Color.yishankanban(hex: $0.color) } ?? .clear })
          if model.canLoadMoreProjects {
            Button("加载更多项目") { Task { try? await model.loadMoreProjects() } }
          }
          AppSelect("看板", selection: $board,
            options: [("", "选择看板")] + boards.map { ($0.id, $0.title) })
          if !board.isEmpty { parentMenu }
        }
        if let issue { Text(issue).foregroundStyle(.red) }
        if !(1...500).contains(entries.count) {
          Text("请选择 1 到 500 行带有标题的文字。").foregroundStyle(.red)
        } else {
          Section("将创建 \(entries.count) 张任务卡片，原笔记保留") {
            ForEach(entries.indices, id: \.self) { i in
              VStack(alignment: .leading) {
                Text(entries[i].title)
                if !entries[i].content.isEmpty {
                  Text(entries[i].content).font(.caption).foregroundStyle(.secondary)
                }
              }
            }
          }
        }
      }
      .disabled(saving)
      .navigationTitle("转为任务卡片").detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
          Button("创建", action: submit).disabled(!ready)
        }
      }
    }
    .interactiveDismissDisabled(saving)
    .task {
      let last = await model.lastNoteTaskDestination()
      guard !Task.isCancelled, generation == model.workspaceCacheGeneration, project.isEmpty else { return }
      let projects = model.visibleProjects
      if let id = last.project, projects.contains(where: { $0.id == id }) {
        preferredBoard = last.board
        project = id
      } else { project = projects.first(where: { $0.id == model.selectedProjectId })?.id ?? projects.first?.id ?? "" }
    }
    .task(id: project) {
      board = ""
      boards = []
      issue = nil
      guard !project.isEmpty else { return }
      do {
        let loaded = try await model.noteTaskBoards(project)
        guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
        boards = loaded
        board = loaded.first(where: { $0.id == preferredBoard })?.id ?? loaded.first?.id ?? ""
        preferredBoard = nil
        if loaded.isEmpty { issue = "项目中没有可用看板。" }
      } catch { if !Task.isCancelled { issue = "无法读取看板，请重新选择项目。" } }
    }
    .onChange(of: board) { _ in path = []; command = newKernelCommandID() }
    .onChange(of: parent) { _ in command = newKernelCommandID() }
    .task(id: [board, parent ?? ""]) { await loadParents(more: false) }
    #if YISHAN_SMOKE && targetEnvironment(simulator)
    .task {
      guard ProcessInfo.processInfo.arguments.contains("-TestConvert") else { return }
      for _ in 0..<40 where !ready { try? await Task.sleep(nanoseconds: 250_000_000) }
      guard ready, !Task.isCancelled else { return }
      try? Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("selection-ready"))
      try? await Task.sleep(nanoseconds: 4_000_000_000)
      if !Task.isCancelled { submit() }
    }
    #endif
  }

  private func submit() {
    guard ready else { return }
    saving = true
    Task {
      if await model.convertNoteSelection(entries, project: project, board: board, parent: parent,
        commandId: command, generation: generation) { dismiss() }
      else { issue = "创建失败，请检查目标看板和父卡片后重试。" }
      saving = false
    }
  }

  private var parentMenu: some View {
    AppMenu {
      AppMenuAction("看板根目录") { path = [] }
      ForEach(path.dropLast().reversed(), id: \.id) { ancestor in
        AppMenuAction("返回到“\(ancestor.title.isEmpty ? "未命名" : ancestor.title)”") {
          if let index = path.firstIndex(where: { $0.id == ancestor.id }) {
            path = Array(path.prefix(index + 1))
          }
        }
      }
      if !path.isEmpty && !choices.isEmpty { Divider() }
      ForEach(choices, id: \.id) { item in
        AppMenuAction(item.title.isEmpty ? "未命名" : item.title) { path.append(item) }
      }
      if cursor != nil { AppMenuAction("加载更多") { Task { await loadParents(more: true) } } }
    } label: {
      LabeledContent("父卡片", value: path.isEmpty ? "看板根目录" :
        path.map { $0.title.isEmpty ? "未命名" : $0.title }.joined(separator: " › "))
        .multilineTextAlignment(.trailing)
    }.disabled(loading)
  }

  private func loadParents(more: Bool) async {
    let target = board, ancestor = parent
    if !more { choices = []; cursor = nil }
    guard !target.isEmpty else { loading = false; return }
    loading = true
    defer { if !Task.isCancelled && target == board && ancestor == parent { loading = false } }
    do {
      let page = try await model.noteTaskParents(board: target, under: ancestor, cursor: cursor)
      guard !Task.isCancelled, target == board, ancestor == parent else { return }
      var seen = Set((path + choices).map(\.id))
      choices += page.cards.filter { card in
        card.boardId == target && card.parentId == ancestor &&
          IOSCardActionPolicy.canAddChild(card) && seen.insert(card.id).inserted
      }
      cursor = page.nextCursor
      issue = nil
    } catch { if !Task.isCancelled { issue = "读取父卡片失败，请重新选择看板。" } }
  }
}

private struct BatchAddCardsSheet: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let kanbanId: String
  var initialText = ""
  @Binding var presented: Bool
  var body: some View {
    BatchCardInput(title: "批量添加卡片",
      destination: kanbanId == "__yishankanban_inbox__" ? "系统收件箱" :
        model.kanbans.first(where: { $0.id == kanbanId })?.displayTitle ?? "当前看板", presented: $presented, text: initialText) { entries, after, progress in
      await model.addTasks(entries, kanbanId: kanbanId, after: after, progress: progress)
    }
  }
}

private struct BatchCardInput: View {
  let title: String
  let destination: String
  var notes = false
  private var itemName: String { notes ? "篇笔记" : "张卡片" }
  private var count: Int { parseBatchCardEntries(text).count }
  private var overLimit: Bool { notes && count > 500 }
  @FocusState private var editing: Bool
  @Binding var presented: Bool
  @State private var lastSort: Double?
  @State var text = ""
  @State private var saving = false
  @State private var issue: String?

  let create: @MainActor ([(title: String, content: String)], Double?, (Double) -> Void) async -> Int

  private func submit() {
    let entries = parseBatchCardEntries(text)
    guard !saving, !overLimit, !entries.isEmpty else { return }
    saving = true
    issue = nil
    Task {
      let count = await create(entries, lastSort) { lastSort = $0 }
      saving = false
      if count == entries.count { presented = false; return }
      text = pendingBatchText(text, created: count)
      issue = notes ? "未能添加笔记，请检查目标位置后重试。" : "已添加 \(count) 张，剩余 \(entries.count - count) 张未添加。请检查后重试。"
    }
  }

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 12) {
        Text("添加到：\(destination)").lineLimit(2)
        Text(notes ? LocalizedStringKey("每行一篇笔记，用 | 分隔标题和正文。") : LocalizedStringKey("每行一个任务，用 | 分隔标题和内容。"))
          .font(.footnote).foregroundStyle(.secondary)
        if let issue { Text(issue).foregroundStyle(.red) }
        TextEditor(text: $text).focused($editing).onAppear { editing = true }.disabled(saving)
          .font(.body.monospaced()).padding(8)
          .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
          .overlay { RoundedRectangle(cornerRadius: 10).stroke(Color.secondary.opacity(0.18)) }
        Text(overLimit ? "一次最多添加 500 篇笔记，请分批提交。" : "将创建 \(count) \(itemName)")
          .font(.caption).foregroundStyle(.secondary)
      }
      .padding().navigationTitle(title).detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { presented = false }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
          Button("添加", action: submit).disabled(saving || overLimit || count == 0)
        }
      }
    }
    .interactiveDismissDisabled(saving)
  }
}
private struct RepeatPolicyFields: View {
  @Binding var policy: IOSRepeatPolicy
  let start: Date

  var body: some View {
    if policy.supported {
      Toggle("设置结束日期", isOn: Binding(get: { policy.date != nil }, set: {
        policy.date = $0 ? IOSRepeatPolicy.day(max(Date(), start)) : nil
      }))
      if let day = policy.date {
        DatePicker("结束日期", selection: Binding(get: {
          WorkspaceTime.parse(day + "T12:00") ?? start
        }, set: { policy.date = IOSRepeatPolicy.day($0) }), displayedComponents: .date)
      }
      HStack {
        Text("最多触发次数")
        Spacer()
        TextField("不限", text: $policy.countText).keyboardType(.numberPad)
          .multilineTextAlignment(.trailing).frame(maxWidth: 112)
      }
      if !policy.valid {
        Text("请输入 1 至 10000 的整数，留空表示不限。").font(.footnote).foregroundStyle(.red)
      } else if policy.date != nil || !policy.countText.isEmpty {
        Text("从首次触发起计数，先达到的限制生效。结束日期当天仍可触发，已生成的任务会保留。")
          .font(.footnote).foregroundStyle(.secondary)
      }
    } else {
      Text("此规则包含无法识别的设置，请在创建它的设备上编辑。").font(.footnote).foregroundStyle(.secondary)
    }
  }
}

private struct RecurrenceDates: View {
  let unit: RepeatUnit
  @Binding var weekdays: Set<Int64>
  @Binding var monthDays: Set<Int64>

  var body: some View {
    if unit == .week || unit == .month {
      let weekly = unit == .week
      let selection = weekly ? $weekdays : $monthDays
      let names = ["日", "一", "二", "三", "四", "五", "六"]
      VStack(alignment: .leading, spacing: 8) {
        Text(weekly ? "每周重复日" : "每月重复日")
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 7), spacing: 6) {
          ForEach(weekly ? 0..<7 : 1..<32, id: \.self) { index in
            let day = Int64(index)
            let selected = selection.wrappedValue.contains(day)
            Button {
              if selected { selection.wrappedValue.remove(day) }
              else { selection.wrappedValue.insert(day) }
            } label: {
              Text(weekly ? names[index] : String(index))
                .font(.subheadline.weight(.medium))
                .frame(maxWidth: .infinity, minHeight: 38)
                .foregroundStyle(selected ? Color.white : Color.primary)
                .background(selected ? Color.accentColor : Color.secondary.opacity(0.1),
                  in: RoundedRectangle(cornerRadius: 8))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(weekly ? "星期" + names[index] : "\(index) 日")
            .accessibilityAddTraits(selected ? .isSelected : [])
          }
        }
        if selection.wrappedValue.isEmpty {
          Text("请至少选择一天").font(.caption).foregroundStyle(.red)
        } else if !weekly {
          Text("当月没有所选日期时，跳过该日期。").font(.caption).foregroundStyle(.secondary)
        }
      }
    }
  }
}

private struct NewTaskSheet: View {
  @FocusState private var focusedField: CardTextField?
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
  @State private var showingRepeat = false
  @State private var repeatRule = false
  @State private var repeatInterval = 1
  @State private var repeatUnit = RepeatUnit.day
  @State private var repeatStart = Date()
  @State private var weekdays: Set<Int64> = []
  @State private var repeatPolicy = IOSRepeatPolicy()
  @State private var monthDays: Set<Int64> = []
  @State private var allDay: Bool
  @State private var hasStart = false
  @State private var start = Date()
  @State private var hasDue = false
  @State private var due = Calendar.current.date(byAdding: .hour, value: 1, to: Date()) ?? Date()

  init(model: YishanKanbanWorkspaceModel, destinationKanbanId: String? = nil,
       initialStart: Date? = nil, initialAllDay: Bool = false, presented: Binding<Bool>) {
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
    _allDay = State(initialValue: initialAllDay)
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
          TextField("标题", text: $title).font(.headline)
            .focused($focusedField, equals: .title)
            .submitLabel(.next)
            .onSubmit { focusedField = .content }
            .onAppear {
              if destinationKanbanId == "__yishankanban_inbox__" { focusedField = .title }
            }
          TextField("内容", text: $content, axis: .vertical).lineLimit(2...10)
            .focused($focusedField, equals: .content)
        }
        if !directory {
          Section {
            RepeatEntry(enabled: repeatRule, interval: repeatInterval, unit: repeatUnit) { showingRepeat = true }
          }
        }
        if !repeatRule && !directory {
          Section("状态") {
            AppSelect("执行状态", selection: $status,
              options: [(CardStatus.staged, "将来某时"), (CardStatus.inProgress, "进行中"), (CardStatus.done, "已完成"), (CardStatus.abandoned, "已暂停")], icon: { taskMenuIcon($0.rawValue) })
            Toggle("重要", isOn: $flagged)
          }
          TaskTimeFields(allDay: $allDay, hasStart: $hasStart, start: $start,
            hasDue: $hasDue, due: $due, valid: scheduleIsValid)
        }
        if !repeatRule { Section { Toggle("作为目录", isOn: $directory) } }
      }
      .navigationTitle("添加卡片")
#if os(iOS)
      .navigationBarItems(leading: cancelButton, trailing: addButton)
#else
      .toolbar { formToolbar }
#endif
    }
    .sheet(isPresented: $showingRepeat) {
      NavigationStack {
        Form {
          RepeatChoices(enabled: $repeatRule, unit: $repeatUnit, interval: $repeatInterval,
            start: $repeatStart, weekdays: $weekdays, monthDays: $monthDays, existing: false)
          if repeatRule {
            Section {
              DatePicker("首次开始时间", selection: $repeatStart)
              RecurrenceDates(unit: repeatUnit, weekdays: $weekdays, monthDays: $monthDays)
              RepeatPolicyFields(policy: $repeatPolicy, start: repeatStart)
              if repeatPolicy.valid {
                TriggerPreview(model: model, start: repeatStart, unit: repeatUnit, interval: repeatInterval,
                  weekdays: weekdays, monthDays: monthDays, policy: repeatPolicy)
              }
            }
          }
        }.navigationTitle("重复").detailTitleStyle()
          .toolbar { Button("完成") { showingRepeat = false } }
      }
    }
    .onChange(of: repeatUnit) { unit in
      guard repeatRule else { return }
      let calendar = Calendar.current
      if unit == .week && weekdays.isEmpty {
        weekdays = [Int64(calendar.component(.weekday, from: repeatStart) - 1)]
      }
      if unit == .month && monthDays.isEmpty {
        monthDays = [Int64(calendar.component(.day, from: repeatStart))]
      }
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
            weekdays: weekdays, monthDays: monthDays, policy: repeatPolicy, kanbanId: destinationKanbanId)
        : await model.addTask(title: title, content: content, status: status,
            flagged: directory ? false : flagged,
            availableAt: !directory && allDay ? PlanningTimeRange.fullDay(start).start : !directory && hasStart ? ISO8601DateFormatter().string(from: start) : nil,
            dueAt: !directory && allDay ? PlanningTimeRange.fullDay(start).end : !directory && hasDue ? ISO8601DateFormatter().string(from: due) : nil,
            directory: directory, kanbanId: destinationKanbanId)
      if created { presented = false }
      saving = false
    }}.disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || (repeatRule ? !repeatPolicy.valid || (repeatUnit == .week && weekdays.isEmpty) || (repeatUnit == .month && monthDays.isEmpty)
                     : !directory && !scheduleIsValid))
  }
  private var scheduleIsValid: Bool { directory || repeatRule || allDay || !hasStart || !hasDue || due > start }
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
            Image(mode == "visits" ? "Nav-visitHistory" : "Nav-VersionHistoryIcon")
              .font(.system(size: 38)).foregroundStyle(.secondary)
            Text(mode == "visits" ? "暂无访问记录" : "暂无操作记录").font(.headline)
            Text(mode == "visits" ? "访问项目、看板、卡片或其他页面后会显示在这里。" : "数据变更后会显示在这里。")
              .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
          }.padding(28).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if mode == "visits" {
          List(model.visitHistory) { entry in
            Button { open(entry) } label: {
              HStack(spacing: 11) {
                Image(symbol(entry)).foregroundStyle(.tint).frame(width: 22)
                VStack(alignment: .leading, spacing: 3) {
                  Text(SearchDisplay.path(entry.label)).foregroundStyle(.primary).lineLimit(2)
                  HStack(spacing: 6) {
                    if let detail = entry.detail { Text(detail) }
                    Text(Date(timeIntervalSince1970: entry.visitedAt), style: .relative)
                  }.font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Image("Nav-RightOutlined").font(.caption).foregroundStyle(.tertiary)
              }
            }.buttonStyle(.plain)
          }
        } else {
          List(events, id: \.eventId) { event in
            HStack(alignment: .top, spacing: 11) {
              (event.entityType.rawValue == "focus_record" ? Image("FocusTomato") : Image(eventSymbol(event))).foregroundStyle(.tint).frame(width: 22)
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
    case "focus_record": type = "推进记录"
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
    case "project": return "Nav-FolderOutlined"
    case "kanban": return "Nav-boards"
    case "tag": return "Nav-TagOutlined"
    case "habit": return "Nav-habits"
    case "focus_record": return "Nav-globalFocus"
    default: return "Nav-CardTextIcon"
    }
  }

  private func eventDate(_ value: String) -> Date? {
    return WorkspaceTime.parse(value)
  }

  private func symbol(_ entry: IOSVisitHistoryEntry) -> String {
    if entry.cardId != nil { return entry.detail == "笔记" ? "Nav-FileTextOutlined" : "Nav-CardTextIcon" }
    if entry.kanbanId != nil { return "Nav-boards" }
    if entry.projectId != nil { return "Nav-FolderOutlined" }
    switch entry.page {
    case "inbox": return "Nav-inbox"
    case "planning": return "Nav-overdue"
    case "search": return "Nav-SearchIcon"
    case "important": return "Nav-FlagIcon"
    case "habits": return "Nav-habits"
    case "tags": return "Nav-tags"
    case "statistics": return "Nav-statistics"
    default: return "Nav-settings"
    }
  }
}

private struct FocusEndRequest: Identifiable {
  let id = UUID()
  let item: IOSFocusState
  let parked: Bool
  let resumeOnCancel: Bool
  let generation: UInt64

  @MainActor func matches(_ model: YishanKanbanWorkspaceModel) -> Bool {
    guard generation == model.workspaceCacheGeneration else { return false }
    return parked ? model.focusState?.pausedSessions?.contains(item) == true : model.focusState == item
  }
}

private struct FocusEndButton<Content: View>: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let item: IOSFocusState
  @ViewBuilder let label: () -> Content
  @State private var request: FocusEndRequest?
  @State private var preparing = false

  var body: some View {
    Button {
      guard !preparing, let head = model.focusState else { return }
      let parked = head != item
      guard !parked || head.pausedSessions?.contains(item) == true else { return }
      let generation = model.workspaceCacheGeneration
      preparing = true
      Task {
        defer { preparing = false }
        guard model.focusState == head, generation == model.workspaceCacheGeneration else { return }
        if item.running { await model.toggleFocusPause() }
        guard generation == model.workspaceCacheGeneration,
              let paused = parked ? item : model.focusState, paused.targetKey == item.targetKey,
              paused.endsAt == item.endsAt, !paused.running else { return }
        request = FocusEndRequest(item: paused, parked: parked, resumeOnCancel: item.running, generation: generation)
      }
    } label: { label() }
    .disabled(preparing)
    .sheet(item: $request) { pending in
      FocusEndSheet(model: model, request: pending, journal: model.journal(for: pending.item))
        .interactiveDismissDisabled()
    }
  }
}

private struct FocusEndSheet: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let request: FocusEndRequest
  @State var journal: String
  @State private var choice: IOSFocusAllocation?
  @State private var destination = ""
  @State private var picking = false
  @State private var discarding = false
  @State private var saving = false
  @State private var failed = false
  private var elapsed: Double { request.item.creditedElapsed(at: Date()) }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(model.focusTargetTitle(request.item)).font(.headline)
          if request.item.isUntimed { Text("本次计入 1 次推进，不增加时长。") }
          else { LabeledContent("本次用时", value: FocusTimerBanner.duration(elapsed)) }
        }
        if request.item.isUntimed || elapsed >= 60_000 {
          Section {
            if !request.item.isUntimed { Button { picking = true } label: {
              LabeledContent("推进归属", value: choice == nil ? model.focusTargetTitle(request.item) : destination)
            } }
            TextField("推进日志（选填）", text: $journal, axis: .vertical)
          }
          Button("结束并计入") { finish(discard: false) }
        } else {
          Text("本次推进未满 1 分钟，结束后不记录次数和时长。")
          Button("结束且不计入", role: .destructive) { finish(discard: true) }
        }
        Button("放弃本次推进", role: .destructive) { discarding = true }
          .confirmationDialog("放弃本次推进？", isPresented: $discarding, titleVisibility: .visible) {
            Button("放弃", role: .destructive) { finish(discard: true) }
            Button("取消", role: .cancel) {}
          }
        if failed { Text("未能保存推进记录，请重新选择或重试。").foregroundStyle(.red) }
      }
      .navigationTitle("结束推进").detailTitleStyle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(request.resumeOnCancel ? "继续推进" : "返回") {
            saving = true
            Task {
              if request.resumeOnCancel && request.matches(model) { await model.toggleFocusPause() }
              dismiss()
            }
          }
        }
      }
      .sheet(isPresented: $picking) {
        NavigationStack {
          FocusAllocationList(model: model, select: { type, id, title in
            choice = IOSFocusAllocation(type: type, id: id)
            destination = title
            picking = false
          }, kind: "project", parent: "", title: "分配推进")
          .toolbar { Button("取消") { picking = false } }
        }
      }
    }.disabled(saving)
  }

  private func finish(discard: Bool) {
    guard !saving else { return }
    saving = true
    Task {
      guard request.matches(model) else { dismiss(); return }
      if discard {
        if request.parked { await model.discardPaused(request.item) }
        else { await model.cancelFocus() }
      } else {
        await model.completeFocus(allocation: choice, paused: request.parked ? request.item : nil, journalOverride: journal)
      }
      if request.matches(model) { failed = true; saving = false }
      else { dismiss() }
    }
  }
}

private struct FocusSettingsRows: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  var body: some View {
    Toggle("切换前询问", isOn: $model.askBeforeSwitching)
    Toggle("应用内推进条", isOn: $model.showTimerBanner)
    AppSelect("单次推进时长", selection: Binding(get: { model.focusMinutesPerSession },
      set: { minutes in Task { await model.saveFocusDuration(minutes) } }),
      options: Array(Set(FocusDuration.choices + [model.focusMinutesPerSession])).sorted().map { ($0, String(localized: "\($0) 分钟")) }).disabled(model.savingFocusDuration)
  }
}

private struct FocusAllocationList: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let select: (String, String, String) -> Void
  let kind: String
  let parent: String
  let title: String
  @State private var choices: [IOSFocusChoice] = []
  @State private var loading = false
  @State private var more = true
  @State private var failed = false


  var body: some View {
    List {
      Section {
        if kind == "project" {
          Button("快速推进") { select("global", "__global_focus__", "快速推进") }
          NavigationLink("系统收件箱") {
            FocusAllocationList(model: model, select: select, kind: "card", parent: "__yishankanban_inbox__", title: "系统收件箱")
          }
        } else if parent != "__yishankanban_inbox__" {
          Button(kind == "board" ? "计入此项目" : "计入此看板") {
            select(kind == "board" ? "project" : "board", parent, title)
          }
        }
      }
      Section(kind == "project" ? "选择项目" : kind == "board" ? "选择看板" : "选择任务") {
        ForEach(choices) { choice in
          let name = choice.id.hasPrefix("__yishankanban_project_inbox__:") ? "项目收件箱" :
            (choice.title.isEmpty ? "未命名" : choice.title)
          if kind == "card" {
            Button(name) { select("card", choice.id, name) }
          } else {
            NavigationLink(name) {
              FocusAllocationList(model: model, select: select, kind: kind == "project" ? "board" : "card",
                parent: choice.id, title: name)
            }
          }
        }
        if loading { ProgressView() }
        else if more { Button(failed ? "加载失败，重试" : "加载更多") { Task { await load() } } }
        else if choices.isEmpty { Text("没有可选项").foregroundStyle(.secondary) }
      }
    }
    .navigationTitle(title)
    .detailTitleStyle()
    .task { if choices.isEmpty { await load() } }
  }

  private func load() async {
    guard !loading, more else { return }
    loading = true
    defer { loading = false }
    do {
      let page = try await model.focusChoices(kind: kind, parent: parent, offset: choices.count)
      choices += page
      more = page.count == 50
      failed = false
    } catch { failed = true }
  }

}

// Match the warning mixes in Mac tokens.css, ui-refresh.css and focus.css.
private struct ActiveFocusSweep: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var moving = false
  var body: some View {
    GeometryReader { bounds in
      let tint = FocusBannerPalette.warning
      if reduceMotion {
        tint.opacity(0.1)
      } else {
        LinearGradient(colors: [tint.opacity(0), tint.opacity(0.18), tint.opacity(0)],
          startPoint: .leading, endPoint: .trailing)
          .frame(width: bounds.size.width * 0.62)
          .offset(x: bounds.size.width * (moving ? 1 : -0.62))
          .onAppear { withAnimation(.easeInOut(duration: 3.2).repeatForever(autoreverses: false)) { moving = true } }
      }
    }.clipped().allowsHitTesting(false).accessibilityHidden(true)
  }
}

private struct ResumeFocusIcon: View {
  var body: some View {
    Image("Nav-Pause").renderingMode(.template).resizable().scaledToFit()
      .frame(width: 22, height: 22).foregroundStyle(FocusBannerPalette.warning)
      .frame(width: 36, height: 36).background(FocusBannerPalette.warning.opacity(0.14), in: Circle())
      .accessibilityLabel("继续推进")
  }
}

private enum FocusBannerPalette {
  static let warning = Color.yishankanban(hex: "c9862d")
  static let panel = Color(uiColor: .systemBackground)
}

private struct FocusBannerProgress: View {
  let state: IOSFocusState
  let fraction: Double?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let tint = state.running ? FocusBannerPalette.warning : Color.secondary
    GeometryReader { bounds in
      if let fraction {
        tint.frame(width: bounds.size.width * fraction)
      } else {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !state.running || reduceMotion)) { tick in
          LinearGradient(colors: [tint.opacity(0), tint, tint.opacity(0)], startPoint: .leading, endPoint: .trailing)
            .frame(width: bounds.size.width * 0.24)
            .offset(x: bounds.size.width * state.sweepOffset(at: tick.date, reduceMotion: reduceMotion))
        }
      }
    }
    .opacity(0.18)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

private struct FocusHeading: View {
  let state: IOSFocusState
  private var heading: LocalizedStringKey {
    if state.isUntimed { return "卡片推进中 · 不计时" }
    switch state.targetType {
    case "global": return state.running ? "快速推进中" : "快速推进已暂停"
    case "project": return state.running ? "项目推进中" : "项目推进已暂停"
    case "board": return state.running ? "看板推进中" : "看板推进已暂停"
    default: return state.running ? "卡片推进中" : "卡片推进已暂停"
    }
  }
  var body: some View {
    HStack(spacing: 2) {
      Text(heading)
      if state.elapsedMs != nil { Text("· 正计时") }
    }.font(.caption2).lineLimit(1).minimumScaleFactor(0.7)
  }
}

private struct FocusSessionPanel: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Environment(\.dismiss) private var dismiss
  @State private var prompt: FocusSwitchPrompt?
  @State private var history = false
  @State private var countUp = false
  @State private var durationText: String?
  private var inputMinutes: String { durationText ?? String(model.focusMinutesPerSession) }
  private var minutes: Int? {
    guard let value = Int(inputMinutes), (10...120).contains(value) else { return nil }
    return value
  }
  @State private var switching = false
  @State private var latest: KernelClient.UnassignedFocus?
  @State private var pendingProject: Project?
  @Environment(\.locateFocusCard) private var locate

  private func activate(_ type: String, id: String, title: String) {
    let key = type + ":" + id
    FocusSwitchPrompt.ask(model, key: key, title: title, prompt: $prompt) {
      switching = true
      defer { switching = false }
      await model.startFocus(targetId: id, targetType: type, durationMinutes: minutes, countUp: countUp)
      if model.focusState?.targetKey == key && model.focusState?.running == true { dismiss() }
    }
  }

  private func row(_ item: IOSFocusState, current: Bool, now: Date) -> some View {
    let name = model.focusTargetTitle(item)
    return HStack(spacing: 4) {
      Button {
        if item.isUntimed { return }
        if current { Task { await model.toggleFocusPause() } }
        else { activate(item.targetType, id: item.cardId, title: name) }
      } label: {
        HStack(spacing: 6) {
          VStack(alignment: .leading, spacing: 3) {
            FocusHeading(state: item)
            if item.targetType != "global" { Text(name).font(.subheadline.bold()).lineLimit(2) }
          }
          Spacer(minLength: 0)
          if current { Text("当前").font(.caption).foregroundStyle(.secondary) }
          if !item.isUntimed && !item.running { ResumeFocusIcon() }
          if !item.isUntimed { Text(FocusTimerBanner.duration(item.clockMs(at: now))).monospacedDigit() }
        }.frame(minHeight: 48).contentShape(Rectangle())
      }
      if item.isUntimed && model.showTimerBanner {
        Button {
          model.showUntimedBanner(item)
          dismiss()
        } label: { Image("Nav-EyeIcon").frame(width: 40, height: 44) }
        .accessibilityLabel("显示推进条")
      }
      if item.targetType == "card" {
        Button {
          dismiss()
          Task { await locate(item.cardId) }
        } label: { Image("Nav-AimOutlined").frame(width: 40, height: 44) }
        .accessibilityLabel("在项目中定位")
      }
      FocusEndButton(model: model, item: item) { Text("结束").font(.caption).frame(minWidth: 44, minHeight: 44) }
    }
    .buttonStyle(.plain)
    .padding(.leading, 10)
    .background { if !item.isUntimed { FocusBannerProgress(state: item, fraction: item.countdownFraction(at: now)) } }
    .background { if item.isUntimed || (item.running && item.elapsedMs == nil) { ActiveFocusSweep() } }
    .background(FocusBannerPalette.warning.opacity(0.11))
    .clipShape(RoundedRectangle(cornerRadius: 9))
    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
    .listRowBackground(Color.clear)
  }

  var body: some View {
    NavigationStack {
      List {
        let items = model.focusState?.sessions ?? []
        if let quick = items.first(where: { $0.targetType == "global" }) {
          Section("快速推进") {
            TimelineView(.periodic(from: .now, by: 1)) { tick in
              row(quick, current: quick == model.focusState, now: tick.date)
            }
          }
        } else if items.count >= IOSFocusState.limit {
          Text("最多保留 60 个推进，请先结束一个。")
        } else {
          Section("快速推进") {
            Picker("计时方式", selection: $countUp) {
              Text("倒计时").tag(false)
              Text("正计时").tag(true)
            }.pickerStyle(.segmented)
            if !countUp {
              HStack {
                ForEach(FocusDuration.presets, id: \.self) { value in
                  Button("\(value) 分钟") { durationText = String(value) }
                    .buttonStyle(.bordered).tint(minutes == value ? Color.accentColor : .secondary)
                }
              }
              HStack {
                Text("自定义时长（分钟）")
                Spacer()
                TextField("分钟", text: Binding(get: { inputMinutes }, set: { durationText = $0 }))
                  .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                  .textFieldStyle(.roundedBorder).frame(width: 84)
              }
              if minutes == nil { Text("请输入 10 至 120 的整数").font(.caption).foregroundStyle(.red) }
            }
            Button {
              activate("global", id: "__global_focus__", title: "快速推进")
            } label: {
              Text("开始快速推进").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(!countUp && minutes == nil)
          }
        }
        if items.contains(where: { $0.targetType != "global" }) {
          Section("推进列表") {
            ForEach(items.filter { $0.targetType != "global" }, id: \.targetKey) { item in
              TimelineView(.periodic(from: .now, by: 1)) { tick in
                row(item, current: item == model.focusState, now: tick.date)
              }
            }
          }
        }
        if model.focusState == nil, let latest {
          AppMenu {
            ForEach(model.visibleProjects, id: \.id) { project in
              AppMenuAction(project.title, dot: Color.yishankanban(hex: project.color)) { pendingProject = project }
            }
            if model.canLoadMoreProjects {
              AppMenuAction("更多项目") { Task { try? await model.loadMoreProjects() } }
            }
          } label: {
            LabeledContent("分配最近一次快速推进", value: latest.minutes.formatted(.number.precision(.fractionLength(0...2))) + " min")
          }
          .confirmationDialog("计入当前项目？", isPresented: Binding(get: { pendingProject != nil },
            set: { if !$0 { pendingProject = nil } }), titleVisibility: .visible, presenting: pendingProject) { project in
            Button(project.title) {
              Task {
                await model.assignFocus(recordId: latest.id, projectId: project.id)
                self.latest = await model.latestFreeFocus()
              }
            }
            Button("取消", role: .cancel) {}
          }
        }
        Section("推进设置") { FocusSettingsRows(model: model) }
        Button("查看推进记录") { history = true }
      }
      .task(id: "\(model.workspaceCacheGeneration)|\(model.focusState == nil)") {
        latest = nil
        if model.focusState == nil { latest = await model.latestFreeFocus() }
      }
      .disabled(switching)
      .navigationTitle("推进面板").detailTitleStyle()
      .toolbar { Button("关闭") { dismiss() } }
      .confirmFocusSwitch(model, $prompt)
      .sheet(isPresented: $history) { FocusRecordList(model: model) }
    }
  }
}

private struct FocusSwitcher: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  @Binding var selectedMarker: String?
  @Environment(\.dismiss) private var dismiss
  @State private var prompt: FocusSwitchPrompt?
  @State private var switching = false

  var body: some View {
    List {
      if let head = model.focusState {
        ForEach(head.sessions, id: \.targetKey) { item in
          Button {
            if item.isUntimed || (item == head && item.running) {
              selectedMarker = item.isUntimed ? item.targetKey : nil
              dismiss()
              return
            }
            FocusSwitchPrompt.ask(model, key: item.targetKey, title: model.focusTargetTitle(item), prompt: $prompt) {
              switching = true
              defer { switching = false }
              await model.startFocus(targetId: item.cardId, targetType: item.targetType)
              if model.focusState?.targetKey == item.targetKey {
                selectedMarker = nil
                dismiss()
              }
            }
          } label: {
            HStack {
              VStack(alignment: .leading) {
                FocusHeading(state: item)
                if item.targetType != "global" { Text(model.focusTargetTitle(item)).lineLimit(2) }
              }
              Spacer()
              if item.targetKey == (selectedMarker ?? head.targetKey) { Text("当前").font(.caption) }
            }.padding(.horizontal, 10).frame(minHeight: 54).contentShape(Rectangle())
              .background { if item.running || item.isUntimed { ActiveFocusSweep() } }
              .background(FocusBannerPalette.warning.opacity(0.11))
              .clipShape(RoundedRectangle(cornerRadius: 10))
          }.buttonStyle(.plain)
            .listRowBackground(Color.clear).listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 3, leading: 10, bottom: 3, trailing: 10))
        }
      }
    }.listStyle(.plain).disabled(switching).confirmFocusSwitch(model, $prompt)
  }
}

private struct FocusTimerBanner: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let state: IOSFocusState
  @State private var sessions = false
  @Environment(\.locateFocusCard) private var locate

  @Environment(\.colorScheme) private var scheme

  private func color(_ light: String, _ dark: String) -> Color {
    .yishankanban(hex: scheme == .dark ? dark : light)
  }

  private var displayedSession: IOSFocusState {
    state.sessions.first { $0.isUntimed && $0.targetKey == model.selectedFocusMarker } ?? state
  }

  private var warningText: Color { color("8a621f", "ffd493") }

  private func actionLabel(_ title: LocalizedStringKey) -> some View {
    Text(title).font(.caption.weight(.medium)).foregroundStyle(warningText)
      .lineLimit(1).minimumScaleFactor(0.8)
      .padding(.horizontal, 6).frame(minHeight: 30)
      .background(FocusBannerPalette.warning.opacity(0.14), in: RoundedRectangle(cornerRadius: 7))
      .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
  }

  private func control(_ asset: String) -> some View {
    Image(asset).renderingMode(.template)
      .foregroundStyle(warningText)
      .frame(width: 30, height: 30)
      .background { FocusBannerPalette.panel.overlay(FocusBannerPalette.warning.opacity(0.14)).clipShape(RoundedRectangle(cornerRadius: 7)) }
      .frame(width: 44, height: 44).contentShape(Rectangle())
  }

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { context in
      let state = self.displayedSession
      let remaining = state.clockMs(at: context.date)
      let fraction = state.countdownFraction(at: context.date)
      HStack(spacing: 0) {
        VStack(alignment: .leading, spacing: 2) {
          FocusHeading(state: state).foregroundStyle(warningText)
          if state.targetType == "card" {
            Button { Task { await locate(state.cardId) } } label: {
              Text(model.focusTargetTitle(state)).font(.caption.weight(.semibold)).lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityHint("在项目中定位")
          } else if state.targetType != "global" {
            Text(model.focusTargetTitle(state)).font(.caption.weight(.semibold)).lineLimit(1)
          }
        }
        Spacer(minLength: 0)
        Button { sessions = true } label: { control("Nav-DownOutlined") }
          .buttonStyle(.plain).accessibilityLabel("切换推进记录")
        if !state.isUntimed {
        Text(Self.duration(remaining)).font(.system(.body, design: .monospaced).weight(.semibold))
          .fixedSize().accessibilityValue(Text(verbatim: fraction?.formatted(.percent.precision(.fractionLength(0))) ?? ""))
        Button { Task { await model.toggleFocusPause() } } label: {
          actionLabel(state.running ? "暂停" : "继续")
        }.buttonStyle(.plain).accessibilityLabel(state.running ? "暂停" : "继续")
        }
        FocusEndButton(model: model, item: state) { actionLabel("结束") }
          .buttonStyle(.plain).accessibilityLabel("结束推进")
        if state.isUntimed && model.showTimerBanner {
          Button { model.hideUntimedBanner() } label: { control("Nav-Close") }
            .buttonStyle(.plain).accessibilityLabel("隐藏推进条")
        }
      }
      .foregroundStyle(color("34413d", "fffafa"))
      .padding(.leading, 13).padding(.trailing, 4).frame(minHeight: 54)
      .background { if !state.isUntimed { FocusBannerProgress(state: state, fraction: fraction) } }
      .background { if state.isUntimed || (state.running && fraction != nil) { ActiveFocusSweep() } }
      .background { FocusBannerPalette.panel.overlay(FocusBannerPalette.warning.opacity(0.11)) }
      .clipShape(RoundedRectangle(cornerRadius: 12))
      .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(color("d8c5ab", "675339")).allowsHitTesting(false) }
      .padding(.horizontal, 10).padding(.vertical, 3)
      .sheet(isPresented: $sessions) {
        FocusSwitcher(model: model, selectedMarker: $model.selectedFocusMarker)
          .presentationDetents([.medium, .large])
      }
      .task(id: self.state.sessions.map(\.targetKey) + [String(model.workspaceCacheGeneration), String(describing: model.cardListRevision)]) { await model.refreshFocusCardTitle(self.state) }
      .task(id: self.state.elapsedMs == nil && self.state.running && self.state.clockMs(at: context.date) <= 0) {
        await model.finishFocusIfNeeded(at: context.date)
      }
    }
  }

  static func duration(_ milliseconds: Double) -> String {
    let seconds = max(0, Int(ceil(milliseconds / 1_000)))
    return String(format: "%02d:%02d", seconds / 60, seconds % 60)
  }
}

private func presentCardWithoutVerticalAnimation(_ action: () -> Void) {
  var transaction = Transaction()
  transaction.disablesAnimations = true
  withTransaction(transaction, action)
}

private struct SlidingCardPage: ViewModifier {
  let isNote: Bool
  let leaving: Bool
  let enabled: Bool
  let back: () -> Void
  let dismissed: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var entered = false
  @State private var distance: CGFloat = 0
  @State private var horizontal: Bool?
  @GestureState private var tracking = false

  func body(content: Content) -> some View {
    if isNote {
      content
    } else {
      GeometryReader { proxy in
        let width = proxy.size.width
        content.frame(width: width, height: proxy.size.height)
          .background(Color(uiColor: .systemGroupedBackground))
          .contentShape(Rectangle())
          .simultaneousGesture(backGesture(width: width), including: enabled ? .all : .subviews)
          .allowsHitTesting(!leaving)
          .offset(x: reduceMotion ? 0 : (entered && !leaving ? distance : width))
          .animation(reduceMotion ? nil : .easeOut(duration: 0.23), value: leaving)
          .onChange(of: tracking) { active in
            if !active { resetDrag() }
          }
          .onAppear {
            guard !entered else { return }
            DispatchQueue.main.async {
              withAnimation(reduceMotion ? nil : .easeOut(duration: 0.26)) { entered = true }
            }
          }
          .task(id: leaving) {
            guard leaving else { return }
            if !reduceMotion { try? await Task.sleep(nanoseconds: 230_000_000) }
            guard !Task.isCancelled else { return }
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { dismissed() }
          }
      }.modifier(CardPageBackground())
    }
  }

  private func backGesture(width: CGFloat) -> some Gesture {
    DragGesture(minimumDistance: 14, coordinateSpace: .global)
      .updating($tracking) { _, active, _ in active = true }
      .onChanged { value in
        guard enabled, entered, !leaving else { return }
        let delta = value.translation
        if horizontal == nil { horizontal = IOSCardSwipe.horizontal(x: delta.width, y: delta.height) }
        if horizontal == true { distance = min(width, max(0, delta.width)) }
      }
      .onEnded { value in
        if enabled && horizontal == true && IOSCardSwipe.shouldClose(
          x: value.translation.width, y: value.translation.height,
          projected: value.predictedEndTranslation.width, width: width) { back() }
        resetDrag()
      }
  }

  private func resetDrag() {
    horizontal = nil
    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.19)) { distance = 0 }
  }
}

private struct CardPageBackground: ViewModifier {
  func body(content: Content) -> some View {
    if #available(iOS 16.4, *) { content.presentationBackground(.clear) }
    else { content }
  }
}

private struct ExpandableCard<Summary: View, Tools: View>: View {
  @ObservedObject var selection: IOSInlineSelection
  let id: String
  let summary: Summary
  @ViewBuilder let tools: () -> Tools
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      summary.contentShape(Rectangle()).onTapGesture {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.17)) { selection.toggle(id) }
      }
      if selection.expanded == id {
        tools().transition(.opacity.combined(with: .move(edge: .top)))
      }
    }.clipped()
  }
}

private struct QuickCardTags: View {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  let changed: () async -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var tags: [Tag] = []
  @State private var base: BoardCard?
  @State private var saving = false
  @State private var failed = false
  @State private var generation: UInt64

  init(model: YishanKanbanWorkspaceModel, card: BoardCard, changed: @escaping () async -> Void) {
    self.model = model
    self.card = card
    self.changed = changed
    _generation = State(initialValue: model.workspaceCacheGeneration)
  }

  var body: some View {
    Group {
      if let base {
        TagSelectionSheet(model: model, tags: $tags, selection: Set(base.tagIds), complete: commit)
      } else {
        ProgressView().task {
          let catalog = await model.loadTags()
          guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
          let latest = await model.loadAuthoritativeCard(card.id)
          guard !Task.isCancelled, generation == model.workspaceCacheGeneration else { return }
          tags = catalog
          base = latest
          if latest == nil { dismiss() }
        }
      }
    }
      .disabled(saving)
      .interactiveDismissDisabled(saving)
      .alert("保存失败", isPresented: $failed) { Button("好") {} }
  }

  private func commit(_ selection: Set<String>) {
    guard let card = base, !saving else { return }
    if selection == Set(card.tagIds) { dismiss(); return }
    saving = true
    Task {
      defer { saving = false }
      var persisted: Set<String>?
      guard generation == model.workspaceCacheGeneration,
        await model.updateCard(card.id, title: card.title, content: card.content, status: card.status,
          flagged: card.flagged, tagIds: selection.sorted(), sourceCard: card,
          panelCommit: { persisted = Set($0.tagIds) }),
        generation == model.workspaceCacheGeneration, persisted == selection,
        let saved = await model.loadCardEntity(card.id), generation == model.workspaceCacheGeneration,
        Set(saved.tagIds) == selection else { failed = true; return }
      dismiss()
      await changed()
    }
  }
}

private struct CardManagementMenu<Additional: View>: ViewModifier {
  @ObservedObject var model: YishanKanbanWorkspaceModel
  let card: BoardCard
  var showsFocus = true
  let edit: () -> Void
  let changed: () async -> Void
  let childrenChanged: () async -> Void
  let additional: () -> Additional
  @State private var editingText = false
  @State private var editingTags = false
  @State private var assigningCard = false
  @State private var showingInstance = false
  @State private var showingAddChild = false
  @State private var showingBatchChildren = false
  @State private var editingTime = false
  @State private var moving = false
  @State private var showFocusPanel = false
  @State private var confirmingDelete = false

  @State private var restoreField: String?
  private let fieldNames = ["title": "标题", "content": "正文", "flagged": "重要标记", "tagIds": "标签", "reminders": "提醒"]

  private func openDetails() {
    if card.cardType == .note { edit(); return }
    presentCardWithoutVerticalAnimation(edit)
  }

  private func action(_ icon: String, _ name: LocalizedStringKey, tint: Color = .secondary,
                      perform: @escaping () -> Void) -> some View {
    Button(action: perform) {
      Image(icon).resizable().scaledToFit().frame(width: 18, height: 18)
        .foregroundStyle(tint).frame(minWidth: 40, maxWidth: .infinity, minHeight: 44)
        .contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityLabel(Text(name))
  }

  @ViewBuilder private var shortcuts: some View {
    if card.repeatInstance || card.generatedByRuleId != nil {
      action("Nav-SyncOutlined", "查看重复实例信息", tint: .accentColor) { showingInstance = true }
    } else if IOSCardActionPolicy.canAddChild(card) {
      action("Nav-PlusOutlined", "添加子卡片") { showingAddChild = true }
    }
    if showsFocus && IOSCardActionPolicy.canStartFocus(card) {
      action("FocusTomato", "开始推进") { showFocusPanel = true }
        .disabled(!(model.waitingReasonsByCardId[card.id] ?? []).isEmpty)
    }
    action("Nav-FormOutlined", "编辑内容") { editingText = true }
    action("Nav-TagOutlined", "标签") { editingTags = true }
    action("Nav-Delete", "删除卡片") { confirmingDelete = true }
    if IOSCardActionPolicy.canAssign(card) {
      action("Nav-AssignIcon", card.boardId == "__yishankanban_inbox__" ? "分配项目" : "分配看板") {
        assigningCard = true
      }
    }
    if IOSCardActionPolicy.usesTaskPanel(card) {
      action("Nav-ClockIcon", "设置时间", tint: card.dueAt != nil || card.availableAt != nil ? .accentColor : .secondary) {
        editingTime = true
      }
    }
    action("Nav-MoreIcon", "卡片详情", tint: .accentColor, perform: openDetails)
  }

  private var actionRow: some View {
    VStack(spacing: 0) {
      Divider().padding(.top, 6)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 0) { shortcuts }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 40), spacing: 0)], spacing: 0) { shortcuts }
      }
    }
  }

  @ViewBuilder private func surface(_ content: Content) -> some View {
    if IOSCardActionPolicy.showsInlineActions(card) {
      ExpandableCard(selection: model.inlineSelection, id: card.id, summary: content) { actionRow }
    } else {
      content.contentShape(Rectangle()).onTapGesture(perform: openDetails)
    }
  }

  func body(content: Content) -> some View {
    surface(content).contextMenu { managementMenu } preview: {
      VStack(alignment: .leading, spacing: 8) {
        Text(card.title).font(.headline).lineLimit(3)
        if showsFocus, let reasons = model.waitingReasonsByCardId[card.id], !reasons.isEmpty {
          Text(reasons.joined(separator: "\n")).font(.caption).foregroundStyle(.secondary)
        }
        if !card.content.isEmpty { Text(card.content).lineLimit(4).foregroundStyle(.secondary) }
      }.frame(width: 260, alignment: .leading).padding()
    }
    .sheet(isPresented: $editingText) {
      CardEntrySheet(isChild: false, contextTitle: "", editing: card) { title, body in
        guard await model.updateCard(card.id, title: title, content: body, status: card.status,
          flagged: card.flagged, sourceCard: card, panelCommit: { _ in }) else { return false }
        await changed()
        return true
      }
    }
    .sheet(isPresented: $editingTags) {
      QuickCardTags(model: model, card: card, changed: changed)
    }
    .sheet(isPresented: $assigningCard) {
      InboxAssignment(model: model, card: card, moved: changed)
    }
    .sheet(isPresented: $showingInstance) {
      OccurrenceInfo(model: model, card: card, changed: changed)
    }
    .sheet(isPresented: $editingTime) {
      TaskScheduleEditor(model: model, card: card) { _ in await changed() }
    }
    .sheet(isPresented: $moving) {
      InboxAssignment(model: model, card: card, moving: true, moved: changed)
    }
    .sheet(isPresented: $showFocusPanel) {
      NavigationStack {
        Form { TaskFocusControls(model: model, card: card) }.navigationTitle(card.title).detailTitleStyle()
          .toolbar { Button("关闭") { showFocusPanel = false } }
      }.presentationDetents([.medium,.large])
      .onChange(of: model.focusState?.isActiveCardFocus(card.id) == true) { active in if active { showFocusPanel = false } }
    }
    .confirmationDialog("恢复继承", isPresented: Binding(get: { restoreField != nil },
      set: { if !$0 { restoreField = nil } }), titleVisibility: .visible, presenting: restoreField) { field in
      Button("恢复继承") { Task {
        if await model.restoreInstanceField(field, for: card) { await changed() }
      } }
      Button("取消", role: .cancel) {}
    } message: { _ in Text("将移除这一次的独立设置，今后该字段跟随重复规则。") }
    .sheet(isPresented: $showingAddChild) {
      CardEntrySheet(isChild: true, contextTitle: card.title) { title, content in
        guard await model.addChild(to: card, title: title, content: content) != nil else { return false }
        await childrenChanged()
        return true
      }
    }
    .confirmationDialog("确认删除卡片", isPresented: $confirmingDelete, titleVisibility: .visible) {
      Button("删除", role: .destructive) { Task {
        if await model.deleteCard(card.id, sourceCard: card) { await changed() }
      } }
      Button("取消", role: .cancel) {}
    } message: {
      if card.repeatInstance || card.generatedByRuleId != nil {
        Text("仅将本次任务移到已删除，可恢复。后续任务不受影响。")
      } else {
        Text("“\(card.title)”将移到已删除，可在数据管理中恢复。")
      }
    }
    .sheet(isPresented: $showingBatchChildren, onDismiss: {
      Task { await childrenChanged() }
    }) {
      BatchAddChildCardsSheet(model: model, parent: card, presented: $showingBatchChildren)
    }
  }

  @ViewBuilder private var managementMenu: some View {
    if IOSCardActionPolicy.canToggleImportance(card) {
      Button(card.flagged ? "取消重要" : "标记为重要",
        glyph: card.flagged ? "Nav-FlagFilled" : "Nav-FlagIcon") {
        Task { _ = await model.toggleCardFlagged(card.id, sourceCard: card); await changed() }
      }
    }
    if IOSCardActionPolicy.usesTaskPanel(card) {
      Button("设置时间", glyph: "Nav-ClockIcon") { editingTime = true }
    }
    if showsFocus && IOSCardActionPolicy.canStartFocus(card) {
      Button("开始推进", glyph: "Nav-globalFocus") {
        showFocusPanel = true
      }.disabled(!(model.waitingReasonsByCardId[card.id] ?? []).isEmpty)
    }
    if IOSCardActionPolicy.canAddChild(card) {
      Button("添加子卡片", glyph: "Nav-PlusOutlined") { showingAddChild = true }
    }
    if IOSCardActionPolicy.movable(card) && !IOSCardActionPolicy.canAssign(card) {
      Button("移动到", glyph: "Nav-AssignIcon") { moving = true }
    }
    Menu("更多") {
      Button("编辑卡片", glyph: "Nav-FormOutlined") { openDetails() }
      if card.repeatInstance {
        ForEach(card.instanceOverrides ?? [], id: \.self) { field in
          if let name = fieldNames[field] {
            Button("恢复继承\(name)", glyph: "Nav-UndoOutlined") { restoreField = field }
          }
        }
      }
      if card.cardType != .directory && !card.isDirectory {
        Button(card.status == .done ? "重新打开" : "标记为完成",
          glyph: card.status == .done ? "Nav-UndoOutlined" : "Nav-Done") {
          Task { await model.toggleVisibleCard(card, statuses: nil); await changed() }
        }
      }
      if IOSCardActionPolicy.canAddChild(card) {
        Button("批量添加子卡片", glyph: "Nav-UnorderedListOutlined") { showingBatchChildren = true }
      }
      additional()
    }
    Divider()
    Button("删除卡片", glyph: "Nav-Delete", role: .destructive) { confirmingDelete = true }
  }

}

private extension View {
  func cardManagementMenu(model: YishanKanbanWorkspaceModel, card: BoardCard,
                          showsFocus: Bool = true, edit: @escaping () -> Void, changed: @escaping () async -> Void) -> some View {
    modifier(CardManagementMenu(model: model, card: card, showsFocus: showsFocus, edit: edit, changed: changed,
      childrenChanged: changed, additional: { EmptyView() }))
  }
}

public struct YishanTheme: ViewModifier {
  @AppStorage("ios.theme.accent") private var accent = ""

  public init() {}

  public func body(content: Content) -> some View {
    let resolved = Color.yishankanban(hex: accent.isEmpty ? "#168F83" : accent)
    content.tint(resolved).accentColor(resolved)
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
