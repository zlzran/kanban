#if canImport(YishanKanbanIOSFeatures)
import YishanKanbanIOSFeatures
#endif
#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import Mobilebridge
#if YISHAN_V2_DEPLOY
import CryptoKit
#endif
import SwiftUI
import Network
import StoreKit
@preconcurrency import UserNotifications
import UIKit
import UniformTypeIdentifiers

enum YishanKanbanSyncProvider: String, CaseIterable, Identifiable {
  case s3
  var id: String { rawValue }
  var title: String { "S3" }
}

enum YishanKanbanSyncProviderError: LocalizedError {
  case workspaceBound(existing: YishanKanbanSyncProvider, requested: YishanKanbanSyncProvider)

  var errorDescription: String? {
    switch self {
    case .workspaceBound(let existing, let requested):
      return "这个工作空间已绑定 \(existing.title) 同步，不能直接切换到 \(requested.title)。直接切换会导致两端历史不完整，请等待后续的安全迁移功能。"
    }
  }
}

private extension Notification.Name {
  static let yishankanbanOpenReminderCard = Notification.Name("yishankanban.open-reminder-card")
  static let yishankanbanRecordReminderActivity = Notification.Name("yishankanban.record-reminder-activity")
}

private enum YishanKanbanReminderNotification {
  static let category = "YISHANKANBAN_CARD_REMINDER"
  static let open = "YISHANKANBAN_REMINDER_OPEN"
  static let snooze10 = "YISHANKANBAN_REMINDER_SNOOZE_10"
}

@MainActor
final class YishanKanbanAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  func application(_ application: UIApplication,
                   didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    let open = UNNotificationAction(identifier: YishanKanbanReminderNotification.open,
      title: "打开", options: [.foreground])
    let snooze = UNNotificationAction(identifier: YishanKanbanReminderNotification.snooze10,
      title: "稍后 10 分钟", options: [])
    UNUserNotificationCenter.current().setNotificationCategories([
      UNNotificationCategory(identifier: YishanKanbanReminderNotification.category,
        actions: [snooze, open], intentIdentifiers: [], options: [])
    ])
    return true
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                              willPresent notification: UNNotification,
                              withCompletionHandler completionHandler:
                                @escaping (UNNotificationPresentationOptions) -> Void) {
    Self.postReminderActivity(content: notification.request.content, kind: "delivered")
    completionHandler([.banner, .sound, .badge])
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                              didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping @Sendable () -> Void) {
    let request = response.notification.request
    guard let cardId = request.content.userInfo["cardId"] as? String else {
      completionHandler(); return
    }
    Self.postReminderActivity(content: request.content, kind: "delivered")
    if response.actionIdentifier == YishanKanbanReminderNotification.snooze10 {
      guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
        completionHandler(); return
      }
      let now = Date()
      let nextDate = now.addingTimeInterval(10 * 60)
      var info = content.userInfo
      info["scheduledAt"] = ISO8601DateFormatter().string(from: nextDate)
      content.userInfo = info
      let delayed = LocalReminderPolicy().request(id: request.identifier, content: content, date: nextDate)
      center.add(delayed) { _ in
        Self.postReminderActivity(content: request.content, kind: "snoozed", at: now)
        completionHandler()
      }
      return
    }
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .yishankanbanOpenReminderCard, object: nil,
        userInfo: ["cardId": cardId,
          "workspaceId": request.content.userInfo["workspaceId"] as? String ?? ""])
    }
    completionHandler()
  }

  nonisolated private static func postReminderActivity(content: UNNotificationContent, kind: String, at: Date = Date()) {
    var info = content.userInfo
    info["kind"] = kind
    info["occurredAt"] = ISO8601DateFormatter().string(from: at)
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .yishankanbanRecordReminderActivity, object: nil, userInfo: info)
    }
  }
}

#if YISHAN_PERF
// Only the isolated simulator timing build mounts these transparent markers.
// Observe geometry on display ticks without saving images or card contents.
@MainActor final class StatusFrameProbe: NSObject {
  private let markers = NSHashTable<UIView>.weakObjects()
  private weak var anchor: UIView?
  private var targetID = ""
  private var initial = CGRect.zero
  private var frames = 0
  private var missing = 0
  private var drift: CGFloat = 0
  private var removed = false
  private var reappeared = false

  func track(_ marker: UIView) { markers.add(marker) }

  private func visibleFrame(_ view: UIView?) -> CGRect? {
    guard let view, let window = view.window else { return nil }
    let rect = view.convert(view.bounds, to: window)
    guard rect.height > 0, rect.width > 0, window.bounds.contains(rect) else { return nil }
    var current: UIView? = view
    while let node = current {
      if node.isHidden || node.alpha < 0.01 { return nil }
      current = node.superview
    }
    return rect
  }

  @objc private func sample() {
    frames += 1
    if let rect = visibleFrame(anchor) {
      drift = max(drift, abs(rect.minY - initial.minY), abs(rect.width - initial.width), abs(rect.height - initial.height))
    } else { missing += 1 }
    if !markers.allObjects.contains(where: { ($0 as? StatusRowMarker.Marker)?.card?.id == targetID && visibleFrame($0) != nil }) { removed = true }
    else if removed { reappeared = true }
  }

  func measure(_ model: YishanKanbanWorkspaceModel, excluding parentID: String, children: Bool = false) async throws -> String? {
    for _ in 0..<100 {
      if markers.allObjects.compactMap({ visibleFrame($0) }).count >= 2 { break }
      try await Task.sleep(for: .milliseconds(50))
    }
    try await Task.sleep(for: .milliseconds(250))
    let visible = markers.allObjects.compactMap { view -> (UIView, CGRect)? in
      guard let frame = visibleFrame(view) else { return nil }
      return (view, frame)
    }.sorted { $0.1.minY < $1.1.minY }
    // The hierarchy scenario leaves a parent and its last child in this
    // project. Completing either would wait for interactive confirmation.
    let rows = visible.filter { ($0.0 as? StatusRowMarker.Marker)?.card?.parentId == (children ? parentID : nil) }
    if children {
      guard rows.count >= 5, let root = visible.first,
            abs(rows[0].1.minX - root.1.minX - 12) <= 1 else { return nil }
    }
    let candidates = rows.dropFirst().compactMap { ($0.0 as? StatusRowMarker.Marker)?.card }
    guard let card = candidates.first(where: { $0.id != parentID && $0.status == .inProgress })
    else { return nil }
    anchor = rows[0].0
    initial = rows[0].1
    targetID = card.id
    let link = CADisplayLink(target: self, selector: #selector(sample))
    link.add(to: .main, forMode: .common)
    defer { link.invalidate() }
    await model.toggleVisibleCard(card, statuses: ["in_progress"])
    try await Task.sleep(for: .milliseconds(350))
    guard await model.loadAuthoritativeCard(card.id)?.status == .done else { return nil }
    if children {
      guard frames >= 3, missing == 0, drift <= 1, removed, !reappeared else { return nil }
      return "childFrames=\(frames) childDrift=\(drift)"
    }
    return "statusFrames=\(frames) missing=\(missing) drift=\(drift) removed=\(removed ? 1 : 0) reappeared=\(reappeared ? 1 : 0)"
  }
}

struct StatusRowMarker: UIViewRepresentable {
  final class Marker: UIView { var card: BoardCard? }
  let probe: StatusFrameProbe
  let card: BoardCard
  func makeUIView(context: Context) -> Marker {
    let marker = Marker()
    marker.isUserInteractionEnabled = false
    probe.track(marker)
    return marker
  }
  func updateUIView(_ view: Marker, context: Context) { view.card = card }
}

// Only compiled into local measurement builds. Never restore a remembered workspace.
private struct DeviceTimingView: View {
  @StateObject private var model = YishanKanbanWorkspaceModel(client: KernelClient(transport: EmbeddedKernelTransport()))
  @State private var statusProject: String?
  @State private var timingParent: BoardCard?
  @State private var childProbe = StatusFrameProbe()
  @State private var probe = StatusFrameProbe()
  @State private var ready = false
  var body: some View {
    ZStack {
      if let timingParent { hierarchyTimingView(model, parent: timingParent, probe: childProbe) }
      else if let statusProject { statusTimingView(model, project: statusProject, probe: probe) }
      else if ready { YishanKanbanWorkspaceView(model: model) }
      else { Text("正在准备独立测试数据") }
    }.task { await measure() }
  }

  @MainActor private func measure() async {
    let fm = FileManager.default
    let report = fm.temporaryDirectory.appendingPathComponent("ios-timing.txt")
    let id = UUID().uuidString.lowercased()
    let dir = fm.temporaryDirectory.appendingPathComponent(id)
    func log(_ value: String) { try? Data((id + " " + value).utf8).write(to: report, options: .atomic) }
    log("create")
    do {
      try fm.createDirectory(at: dir, withIntermediateDirectories: false)
      guard MobilebridgeCreateLocalWorkspace(dir.appendingPathComponent("data.sqlite").path, id, "Timing") else { return }
      let clock = ContinuousClock()
      let start = clock.now
      await model.open(workspacePath: dir.appendingPathComponent("data.sqlite").path, foregroundWillReplenish: true)
      let open = start.duration(to: clock.now)
      log("project")
      guard await model.createProject(title: "Timing"), await model.createKanban(title: "Tasks"),
            let board = model.selectedKanbanId else { return }
      log("seed")
      for batch in 0..<10 {
        let rows = (0..<100).map { (title: "Row \(batch)-\($0)", content: "Sample") }
        guard await model.addTasks(rows, kanbanId: board) == 100 else { return }
      }
      ready = true
      log("read")
      try await Task.sleep(for: .milliseconds(500))
      var readings = [Double]()
      var gaps = [Double]()
      let monitor = Task { @MainActor in
        while !Task.isCancelled {
          let t = CACurrentMediaTime()
          try? await Task.sleep(for: .milliseconds(10))
          gaps.append((CACurrentMediaTime() - t) * 1000)
        }
      }
      defer { monitor.cancel() }
      let background = Task(priority: .utility) {
        await KernelWork.$maintenance.withValue(true) {
          for _ in 0..<60 {
            guard await model.loadImportantPage() != nil else { return false }
          }
          return true
        }
      }
      for _ in 0..<40 {
        let t = CACurrentMediaTime()
        await model.refreshSelectedKanban()
        guard model.cards.count == 40, model.errorMessage == nil else { log("rows \(model.cards.count)"); return }
        readings.append((CACurrentMediaTime() - t) * 1000)
        try await Task.sleep(for: .milliseconds(10))
      }
      guard await background.value, let page = await model.loadKanbanPage(board), page.rootCount == 1000 else { log("count"); return }
      guard let project = model.selectedProjectId, let card = model.cards.first else { log("missing card"); return }
      log("mutations")
      let cutoff = InteractionMetrics.now
      guard await model.updateCard(card.id, title: "Updated", content: "", status: card.status,
                                   flagged: true, sourceCard: card),
            let edited = await model.loadAuthoritativeCard(card.id), edited.title == "Updated" else { log("edit"); return }
      await model.toggleVisibleCard(edited, statuses: ["in_progress"])
      guard let done = await model.loadAuthoritativeCard(card.id), done.status == .done,
            await model.toggleCardCompletion(card.id, sourceCard: done),
            let reopened = await model.loadAuthoritativeCard(card.id), reopened.status == .inProgress else { log("completion"); return }
      guard await model.addTask(title: "New task", kanbanId: board),
            await model.loadProjectStatistics(projectId: project) != nil,
            await model.searchPage("Updated") != nil,
            await model.loadCalendarPage(from: Date(), to: Date().addingTimeInterval(86400)) != nil,
            await model.resolveToday(day: "2026-01-01") != nil else { log("pages"); return }
      guard let note = await model.addNote(title: "Document", kanbanId: board),
            let doc = await model.loadNoteDocument(noteId: note.id),
            await model.savePlainNoteDocument(doc, text: "A short paragraph") != nil else { log("note"); return }
      guard await model.createKanban(title: "Destination"), let other = model.selectedKanbanId, other != board,
            await model.moveCard(card.id, to: other, sourceCard: reopened),
            let moved = await model.loadAuthoritativeCard(card.id), moved.boardId == other,
            await model.deleteCard(card.id, sourceCard: moved) else { log("move-delete"); return }
      await model.selectKanban(board)
      guard let parent = model.cards.first,
            await model.updateCard(parent.id, title: parent.title, content: parent.content,
                                   status: .abandoned, flagged: false, sourceCard: parent),
            let paused = await model.loadAuthoritativeCard(parent.id), paused.status == .abandoned,
            await model.updateCard(parent.id, title: paused.title, content: paused.content,
                                   status: .inProgress, flagged: false, sourceCard: paused),
            let resumed = await model.loadAuthoritativeCard(parent.id), resumed.status == .inProgress,
            let child = await model.addChild(to: resumed, title: "Child"),
            await model.loadChildren(of: resumed.id).contains(where: { $0.id == child.id }) else { log("hierarchy"); return }
      guard let shell = model.kanbans.first(where: { $0.id == board }) else { log("shell"); return }
      await model.toggleColumnStatus("done", in: shell)
      guard model.kanbans.first(where: { $0.id == board })?.filter.done != shell.filter.done,
            await model.createProject(title: "Second") else { log("filter"); return }
      await model.selectProject(project)
      guard model.selectedProjectId == project else { log("switch"); return }
      let metrics = InteractionMetrics.shared.snapshot().filter { $0.started >= cutoff && $0.stage.hasPrefix("ui.") }
      let reportRows = metrics.map { $0.stage + "=" + String(Int($0.milliseconds.rounded())) }.joined(separator: " ")
      readings.sort()
      monitor.cancel()
      log("status")
      statusProject = project
      guard let stability = try await probe.measure(model, excluding: parent.id) else { log("status-probe"); return }
      log("child-window")
      let extra = (1...5).map { (title: "Child \($0)", content: "") }
      guard await model.addChildren(to: parent, entries: extra) == 5 else { log("child-seed"); return }
      await model.selectKanban(board)
      await model.refreshSelectedKanban()
      guard let branch = model.cards.first(where: { $0.id == parent.id }), branch.directChildCount == 6 else {
        log("child-parent"); return
      }
      timingParent = branch
      guard let childWindow = try await childProbe.measure(model, excluding: parent.id, children: true) else {
        log("child-stability"); return
      }
      log("ok \(reportRows) \(childWindow) \(stability) open=\(open) rows=1000 n=40 medianMS=\(readings[19]) p95MS=\(readings[37]) maxMS=\(readings[39]) maxTickMS=\(gaps.max() ?? 0)")
    } catch { log("interrupted") }
  }
}
#endif

#if YISHAN_PERF
// This entry point is available only in the dedicated diagnostic target.
// It has no cloud service, no user-selected path and no export of card data.
private struct WorkspaceInteractionProbe: View {
  private let kernel: KernelClient
  @StateObject private var model: YishanKanbanWorkspaceModel
  @State private var ready = false
  @State private var started = false
  init() {
    let client = KernelClient(transport: EmbeddedKernelTransport())
    kernel = client
    _model = StateObject(wrappedValue: YishanKanbanWorkspaceModel(client: client))
  }
  var body: some View {
    Group {
      if ready { YishanKanbanWorkspaceView(model: model) }
      else { Text("正在验证隔离副本") }
    }.task {
      guard !started else { return }
      started = true
      await run()
    }
  }

  @MainActor private func run() async {
    let dir = FileManager.default.temporaryDirectory
    let report = dir.appendingPathComponent("metrics.json")
    var samples = [String: [Double]]()
    var phase = "configuration"
    func save(_ state: String) {
      let result: [String: Any] = ["state": state, "phase": phase, "samples": samples]
      try? JSONSerialization.data(withJSONObject: result).write(to: report, options: .atomic)
    }
    func measure(_ name: String, _ job: () async throws -> Bool) async throws {
      phase = name
      let t = InteractionMetrics.now
      guard try await job() else { throw CancellationError() }
      samples[name,default:[]].append(Double(InteractionMetrics.now - t)/1e6)
    }
    do {
      let config = try JSONDecoder().decode([String:String].self,from: Data(contentsOf:dir.appendingPathComponent("probe.json")))
      guard let board = config["board"], let project = config["project"],
            let count = Int64(config["count"] ?? ""), let stamp = config["stamp"] else { throw CancellationError() }
      let db = dir.appendingPathComponent("probe.sqlite")
      guard FileManager.default.fileExists(atPath: db.path) else { throw CancellationError() }
      save("running")
      try await measure("open") {
        await model.open(workspacePath: db.path, foregroundWillReplenish: true)
        if !model.workspaceReady { phase = "open." + model.openStage }
        return model.workspaceReady
      }
      if config["openProbe"] == "true" {
        for _ in 1..<10 {
          await model.close()
          try await measure("open") {
            await model.open(workspacePath: db.path, foregroundWillReplenish: true)
            if !model.workspaceReady { phase = "open." + model.openStage }
            return model.workspaceReady
          }
        }
        await model.close()
        save("ok")
        return
      }
      // Search-only QA uses expected page IDs from the unmodified kernel.
      // Never put identifiers, terms or text in the timing report.
      if let term = config["searchProbe"] {
        for merge in [true, false] {
          let filters = SearchFilters(cardScope: nil, sortBy: "relevance", dateField: nil,
            dateFrom: nil, dateUntil: nil, tagIds: nil, kanbanId: nil, folderId: nil,
            noteTag: nil, projectIds: [], resultTypes: [], lifecycles: [], cardStatuses: [],
            flaggedOnly: false, mergeRepeats: merge, projectId: nil)
          for _ in 0..<3 {
            var cursor: SearchPageCursor?
            for index in 0..<2 {
              let key = String(merge) + "-50-" + String(index)
              guard let ids = config[key], let total = config[key + "-total"] else { throw CancellationError() }
              let expected = try JSONDecoder().decode([String].self, from: Data(ids.utf8))
              try await measure(key) {
                guard let page = await model.searchPage(term, cursor: cursor, limit: 50, filters: filters),
                      String(page.total) == total, page.results.map(\.id) == expected,
                      let next = page.nextCursor else { return false }
                cursor = next
                return true
              }
            }
          }
        }
        // Allow idle index maintenance to run before a cold process restart.
        // Keep the wait outside the measured search and startup intervals.
        if config["waitForSearchIndex"] == "true" {
          save("idle")
          try await Task.sleep(nanoseconds: 12_000_000_000)
        }
        await kernel.close()
        save("ok")
        return
      }
      try await measure("project") {
        await model.selectProject(project)
        await model.selectKanban(board)
        return model.selectedKanbanId == board
      }
      ready = true
      let all = ["waiting","staged","in_progress","done","abandoned"]
      let check = { @MainActor () async throws -> Bool in
        let page = try await kernel.listRootCards(request: CardPageRequest(independentChildren: true, kanbanId: board,
          cursor: nil, limit: 40, statuses: all, cardTypes: ["task","directory","recurrence_rule"], now: stamp))
        return page.rootCount == count && Set(page.cards.map(\.id)).count == min(40, Int(count))
      }
      try await measure("preflight", check)
      for run in 0..<2 {
        let background = Task(priority: .utility) {
          if run == 0 { return 0 }
          return try await KernelWork.$maintenance.withValue(true) {
            var edits = 0
            for _ in 0..<30 {
              try Task.checkCancellation()
              _ = try await kernel.syncStatus()
              let due = try await kernel.listDueRecurrence(at: stamp, after: "", limit: 1)
              if let item = due.first {
                let batch = try await kernel.expandRecurrence(commandId: newKernelCommandID(), cardId: item.id,
                  expectedRecordVersion: item.recordVersion, at: stamp, maxChanges: 32)
                edits += batch.cards.count
              }
              try await Task.sleep(for: .milliseconds(20))
            }
            return edits
          }
        }
        defer { background.cancel() }
        let mode = run == 0 ? "idle." : "busy."
        for i in 0..<20 {
          try await measure(mode+"board",check)
          if i % 4 == 0 {
            try await measure(mode+"status") { await model.loadProjectStatusCards(projectId: project) != nil }
            try await measure(mode+"statistics") { await model.loadProjectStatistics(projectId: project) != nil }
            try await measure(mode+"calendar") { await model.loadCalendarPage(from: Date(),to: Date().addingTimeInterval(86400)) != nil }
            try await measure(mode+"search") { await model.searchPage("移山") != nil }
            try await measure(mode+"important") { await model.loadImportantPage() != nil }
            try await measure(mode+"inbox") { await model.loadSystemInboxPage() != nil }
            try await measure(mode+"overdue") { await model.loadOverduePage() != nil }
            try await measure(mode+"schedule") { await model.loadSchedulePage() != nil }
            try await measure(mode+"habits") { await model.loadHabits() != nil }
            save("running")
          }
        }
        phase = "maintenance"
        let edits = try await background.value
        if run == 1 { samples["backfill"] = [Double(edits)] }
      }
      try await measure("postflight",check)
      // Mutate only disposable rows after the unmodified snapshot checks.
      for _ in 0..<3 {
        let token = "QA-" + UUID().uuidString
        try await measure("create") { await model.addTask(title: token, kanbanId: board) }
        guard let row = model.cards.first(where: { $0.title == token }) else { throw CancellationError() }
        try await measure("completion") {
          await model.toggleVisibleCard(row, statuses: ["in_progress"])
          return await model.loadAuthoritativeCard(row.id)?.status == .done
        }
        try await measure("reopen") {
          guard let done = await model.loadAuthoritativeCard(row.id),
                await model.toggleCardCompletion(row.id, sourceCard: done) else { return false }
          return await model.loadAuthoritativeCard(row.id)?.status == .inProgress
        }
      }
      await kernel.close()
      save("ok")
    } catch {
      await kernel.close()
      save("failed")
    }
  }
}
#endif

@main
struct YishanKanbanIOSApp: App {
  @UIApplicationDelegateAdaptor(YishanKanbanAppDelegate.self) private var appDelegate
  @StateObject private var session = WorkspaceSession()

  var body: some Scene {
    WindowGroup {
      Group {
        #if YISHAN_PERF
        if Bundle.main.bundleIdentifier == "com.seanran.yishankanban.p345qa" {
          WorkspaceInteractionProbe()
        } else if ProcessInfo.processInfo.arguments.contains("-PerformanceCheck") {
          DeviceTimingView()
        } else { RootView(session: session) }
        #else
        RootView(session: session)
        #endif
      }
      .modifier(YishanTheme())
    }
  }
}

@MainActor
final class WorkspaceSession: ObservableObject {
  private struct LastWorkspace: Codable {
    enum Kind: String, Codable { case external, managed }
    let kind: Kind
    let managedId: String?
    let bookmark: Data?
  }

  private struct PendingReminderActivity: Codable {
    let workspaceId: String?
    let input: IOSReminderActivityInput
  }

  let model: YishanKanbanWorkspaceModel
  let syncService: WorkspaceCloudSyncService
  @Published var workspaceURL: URL?
  @Published var workspaceName: String?
  @Published var pickerPresented = false
  @Published var archiving = false
  @Published var archiveURL: URL?
  @Published var exportPresented = false
  @Published var exportError: String?
  private var archiveReferences: [String]?

  func exportArchive() async {
    guard let file = workspaceURL, !archiving, !switchingWorkspace, !syncing else { return }
    exportError = nil
    archiving = true
    defer { archiving = false }
    guard (try? await syncService.isManagedDatabase(file)) == true else {
      exportError = String(localized: "仅支持导出本机管理的工作空间。")
      return
    }
    guard file == workspaceURL, let privacy = model.privacy, privacy.pending != true,
          !privacy.configured || privacy.unlocked else {
      exportError = String(localized: "请先解锁隐私空间。")
      return
    }
    let target = FileManager.default.temporaryDirectory.appendingPathComponent("移山-" + UUID().uuidString + ".zip")
    let ok = await Task.detached {
      MobilebridgeExportWorkspaceZip(file.path, target.path, nil)
    }.value
    guard ok, FileManager.default.isReadableFile(atPath: target.path), file == workspaceURL, model.privacy?.configured == false || model.privacy?.unlocked == true else {
      try? FileManager.default.removeItem(at: target)
      exportError = String(localized: "无法导出备份，请检查空间和隐私设置。")
      return
    }
    archiveURL = target
    exportPresented = true
  }

  private func approveArchive(_ id: String) async -> Bool {
    archiveReferences = await admittedReferences("remote:" + id, importing: true)
    return archiveReferences != nil
  }

  func importArchive(_ file: URL) async {
    guard !archiving, !switchingWorkspace, !syncing else { return }
    archiving = true
    defer { archiving = false; archiveReferences = nil }
    let access = file.startAccessingSecurityScopedResource()
    defer { if access { file.stopAccessingSecurityScopedResource() } }
    do {
      guard let url = try await syncService.restoreLocalArchive(file, extract: {
        MobilebridgeExtractWorkspaceZip($0, $1, nil)
      }, admit: { [weak self] id in await self?.approveArchive(id) ?? false }) else { return }
      choosingWorkspace = false
      await openManaged(url, approved: archiveReferences)
    } catch CocoaError.fileWriteFileExists {
      accessError = String(localized: "本机已存在这个工作空间，未覆盖原文件。")
    } catch { accessError = String(localized: "无法读取备份，请选择完整的移山工作空间 ZIP 文件。") }
  }
  @Published var choosingWorkspace = false
  @Published var s3Presented = false
  @Published var syncProvider: YishanKanbanSyncProvider
  @Published var syncing = false
  @Published private(set) var quietSyncPoll = false
  @Published var syncMessage: String?
  @Published var accessError: String?
  @Published var lastSyncAt: Date?
  @Published var lastSyncError: String?
  @Published var purchaseIsPro = false
  @Published var purchasePrice: String?
  @Published var purchaseBusy = false
  @Published var purchaseError: String?
  @Published var pendingReminderCardId: String?
  @Published private(set) var restoringWorkspace = true
  private var scopedURL: URL?
  private var lastActivity = ProcessInfo.processInfo.systemUptime
  private var fastUntil: TimeInterval = 0
  private var retryAfter: TimeInterval = 0
  private var failureDelay: TimeInterval = 15
  private var wasOffline = false

  var pollDelay: UInt64 {
    SyncPollInterval.seconds(now: ProcessInfo.processInfo.systemUptime,
      lastActivity: lastActivity, fastUntil: fastUntil) * 1_000_000_000
  }

  func noteActivity() {
    let now = ProcessInfo.processInfo.systemUptime
    let idle = now - lastActivity >= 120
    lastActivity = now
    if idle { Task { await pollForegroundWorkspace(periodic: true) } }
  }

  func networkChanged(online: Bool) async {
    let recovered = online && wasOffline
    wasOffline = !online
    if recovered && UIApplication.shared.applicationState == .active {
      await wakeCloud(.networkRestored)
    }
  }

  private var automaticSyncTask: Task<Void, Never>?
  private var syncRequestedWhileRunning = false
  private var queuedSyncShowsCompletion = false
  private var manualSyncFeedback = false
  private var pendingReminderActivities: [PendingReminderActivity] = []
  private let workspaceQuotaKey = "yishankanban.ios.workspace-identities"
  private let lastWorkspaceKey = "yishankanban.ios.last-workspace"
  private let pendingReminderActivityKey = "yishankanban.ios.pending-reminder-activity"
  private let workspaceProviderKeyPrefix = "yishankanban.ios.workspace-sync-provider."
  private var attemptedWorkspaceRestore = false
  private var workspaceGeneration: UInt64 = 0

  init() {
    let client = KernelClient(transport: EmbeddedKernelTransport())
    model = YishanKanbanWorkspaceModel(client: client)
    syncService = WorkspaceCloudSyncService(client: client)
    syncProvider = .s3
    UserDefaults.standard.set(YishanKanbanSyncProvider.s3.rawValue, forKey: "yishankanban.sync.provider")
    model.onLocalMutation = { [weak self] in await self?.scheduleAutomaticSync() }
    pendingReminderActivities = Self.loadPendingReminderActivities(key: pendingReminderActivityKey)
    Task { await refreshPurchaseStatus() }
    Task { [weak self] in
      for await result in StoreKit.Transaction.updates {
        guard let self else { return }
        await self.processStoreUpdate(result)
      }
    }
    Task { [weak self] in
      for await result in StoreKit.Transaction.unfinished {
        await self?.processStoreUpdate(result)
      }
    }
  }

  private var switchingWorkspace = false

  func open(_ url: URL, rememberAsLast: Bool = true) async {
    guard !switchingWorkspace else { return }
    switchingWorkspace = true
    defer { switchingWorkspace = false }
    guard url.startAccessingSecurityScopedResource() else {
      accessError = "无法访问这个工作空间。请在“文件”中重新选择它。"
      return
    }
    guard let references = await admittedReferences(workspaceIdentity(url), importing: rememberAsLast) else {
      url.stopAccessingSecurityScopedResource()
      return
    }
    await close()
    scopedURL = url
    workspaceURL = url
    accessError = nil
    await model.open(workspacePath: url.path, foregroundWillReplenish: restoringWorkspace && !rememberAsLast)
    if model.workspaceReady {
      await rememberReminderWorkspace(url: url)
      await flushPendingReminderActivities()
      await restoreBoundProviderForCurrentWorkspace()
      // Launch restoration already has a foreground sync. Also wake on a manual open.
      if !restoringWorkspace { Task { [weak self] in await self?.pollForegroundWorkspace() } }
      workspaceName = (try? await currentWorkspaceName()) ?? url.deletingPathExtension().lastPathComponent
      UserDefaults.standard.set(references, forKey: workspaceQuotaKey)
      if rememberAsLast { saveExternalWorkspaceBookmark(url) }
    } else {
      scopedURL?.stopAccessingSecurityScopedResource()
      scopedURL = nil
      workspaceURL = nil
      workspaceName = nil
    }
  }

  func close() async {
    workspaceGeneration &+= 1
    fastUntil = 0
    retryAfter = 0
    failureDelay = 15
    lastSyncAt = nil
    lastSyncError = nil
    automaticSyncTask?.cancel()
    automaticSyncTask = nil
    await model.close()
    scopedURL?.stopAccessingSecurityScopedResource()
    scopedURL = nil
    workspaceURL = nil
    workspaceName = nil
  }

  @Published private(set) var creatingWorkspace = false

  func createLocal(name: String, project: String, task: String) async {
    guard !switchingWorkspace, !creatingWorkspace, !syncing else { return }
    let id = UUID().uuidString.lowercased()
    guard await admittedReferences("remote:" + id, importing: false) != nil else { return }
    creatingWorkspace = true
    defer { creatingWorkspace = false }
    do {
      let url = try await syncService.createLocalWorkspace(id: id, name: name, originDevice: LocalDeviceProfile.origin(type: UIDevice.current.model, code: syncService.displayCode)) {
        MobilebridgeCreateLocalWorkspace($0, $1, $2)
      }
      choosingWorkspace = false
      await openManaged(url)
      guard workspaceURL == url else {
        accessError = String(localized: "工作空间已保存在本机，请从本地列表重新打开。")
        return
      }
      guard await model.createProject(title: project), await model.createKanban(title: String(localized: "待办")) else { return }
      if !task.isEmpty { _ = await model.addTask(title: task) }
    } catch {
      accessError = String(localized: "创建失败，请检查本机剩余空间后重试。")
    }
  }

  func openManaged(_ url: URL, rememberAsLast: Bool = true, approved: [String]? = nil) async {
    guard !switchingWorkspace else { return }
    switchingWorkspace = true
    defer { switchingWorkspace = false }
    let identity = "remote:\(url.deletingLastPathComponent().lastPathComponent)"
    let references: [String]
    if let approved { references = approved }
    else if let allowed = await admittedReferences(identity, importing: rememberAsLast) { references = allowed }
    else { return }
    await close()
    workspaceURL = url
    accessError = nil
    await model.open(workspacePath: url.path, foregroundWillReplenish: restoringWorkspace && !rememberAsLast)
    if model.workspaceReady {
      await flushPendingReminderActivities()
      await restoreBoundProviderForCurrentWorkspace()
      // Launch restoration already has a foreground sync. Also wake on a manual open.
      if !restoringWorkspace { Task { [weak self] in await self?.pollForegroundWorkspace() } }
      workspaceName = (try? await currentWorkspaceName()) ?? url.deletingLastPathComponent().lastPathComponent
      UserDefaults.standard.set(references, forKey: workspaceQuotaKey)
      if rememberAsLast {
        saveLastWorkspace(LastWorkspace(kind: .managed,
          managedId: url.deletingLastPathComponent().lastPathComponent, bookmark: nil))
      }
    } else {
      workspaceURL = nil
      workspaceName = nil
    }
  }

  func importRemote(_ workspace: YishanKanbanRemoteWorkspace) async {
    guard purchaseIsPro else { accessError = syncUpgradeMessage; return }
    guard !switchingWorkspace else { return }
    switchingWorkspace = true
    defer { switchingWorkspace = false }
    guard !syncing, !creatingWorkspace else { return }
    syncing = true
    defer { syncing = false }
    do {
      let identity = "remote:\(workspace.workspaceId)"
      guard let references = await admittedReferences(identity, importing: true) else { return }
      await close()
      let url = try await downloadWorkspace(workspace)
      workspaceURL = url
      accessError = nil
      await model.open(workspacePath: url.path)
      guard model.workspaceReady else { await close(); accessError = "无法打开下载的工作空间。"; return }
      workspaceName = (try? await currentWorkspaceName()) ?? workspace.name
      _ = try await synchronizeWithProvider()
      try await bindCurrentWorkspace(to: syncProvider)
      await model.open(workspacePath: url.path)
      guard model.workspaceReady else { await close(); accessError = "同步后无法打开工作空间。"; return }
      lastSyncAt = Date()
      await flushPendingReminderActivities()
      UserDefaults.standard.set(references, forKey: workspaceQuotaKey)
      saveLastWorkspace(LastWorkspace(kind: .managed, managedId: workspace.workspaceId, bookmark: nil))
      s3Presented = false
    } catch {
      if workspaceURL != nil { await close() }
      accessError = "无法下载或同步工作空间，请检查同步配置后重试。"
    }
  }

  func selectSyncProvider(_ provider: YishanKanbanSyncProvider) {
    syncProvider = provider
    UserDefaults.standard.set(provider.rawValue, forKey: "yishankanban.sync.provider")
  }

  func recordReminderActivity(_ input: IOSReminderActivityInput, workspaceId: String?) async {
    let targetId = workspaceId?.isEmpty == false ? workspaceId : nil
    let currentId = workspaceURL == nil ? nil : try? await currentWorkspaceId()
    guard workspaceURL != nil, model.workspaceReady,
          targetId == nil || targetId == currentId else {
      enqueueReminderActivity(input, workspaceId: targetId)
      return
    }
    if !(await model.recordReminderActivity(input)) {
      enqueueReminderActivity(input, workspaceId: targetId)
    }
  }

  private func flushPendingReminderActivities() async {
    guard !pendingReminderActivities.isEmpty else { return }
    let currentId = try? await currentWorkspaceId()
    let ready = pendingReminderActivities.filter { $0.workspaceId == nil || $0.workspaceId == currentId }
    var completed = Set<String>()
    for item in ready {
      if await model.recordReminderActivity(item.input) {
        completed.insert(reminderActivityIdentity(item))
      }
    }
    pendingReminderActivities.removeAll { completed.contains(reminderActivityIdentity($0)) }
    persistPendingReminderActivities()
  }

  private func enqueueReminderActivity(_ input: IOSReminderActivityInput, workspaceId: String?) {
    let item = PendingReminderActivity(workspaceId: workspaceId, input: input)
    let identity = reminderActivityIdentity(item)
    guard !pendingReminderActivities.contains(where: { reminderActivityIdentity($0) == identity }) else { return }
    pendingReminderActivities.append(item)
    if pendingReminderActivities.count > 500 {
      pendingReminderActivities.removeFirst(pendingReminderActivities.count - 500)
    }
    persistPendingReminderActivities()
  }

  private func reminderActivityIdentity(_ item: PendingReminderActivity) -> String {
    "\(item.workspaceId ?? "legacy"):\(item.input.reminderId):\(item.input.scheduledAt):\(item.input.kind)"
  }

  private func persistPendingReminderActivities() {
    guard let data = try? JSONEncoder().encode(pendingReminderActivities) else { return }
    UserDefaults.standard.set(data, forKey: pendingReminderActivityKey)
  }

  private static func loadPendingReminderActivities(key: String) -> [PendingReminderActivity] {
    guard let data = UserDefaults.standard.data(forKey: key),
          let items = try? JSONDecoder().decode([PendingReminderActivity].self, from: data) else { return [] }
    return Array(items.suffix(500))
  }

  func reconcileDeliveredReminderActivity() async {
    let notifications = await UNUserNotificationCenter.current().deliveredNotifications()
    for notification in notifications where notification.request.content.categoryIdentifier == YishanKanbanReminderNotification.category {
      let values = notification.request.content.userInfo
      guard let reminderId = values["reminderId"] as? String,
            let cardId = values["cardId"] as? String,
            let title = values["title"] as? String,
            let anchor = values["anchor"] as? String,
            let scheduledAt = values["scheduledAt"] as? String else { continue }
      let input = IOSReminderActivityInput(reminderId: reminderId, cardId: cardId, title: title,
        anchor: anchor, scheduledAt: scheduledAt,
        occurredAt: ISO8601DateFormatter().string(from: notification.date), kind: "delivered")
      await recordReminderActivity(input, workspaceId: values["workspaceId"] as? String)
    }
  }

  func openReminderCard(_ cardId: String, workspaceId: String?) async {
    if let workspaceId, !workspaceId.isEmpty,
       (try? await currentWorkspaceId()) != workspaceId {
      if let managed = (await listLocalWorkspaces()).first(where: { $0.id == workspaceId }) {
        await openManaged(managed.databaseURL, rememberAsLast: false)
      } else if let bookmark = UserDefaults.standard.data(forKey: reminderBookmarkKey(workspaceId)) {
        var stale = false
        if let url = try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
                              relativeTo: nil, bookmarkDataIsStale: &stale), !stale {
          await open(url, rememberAsLast: false)
        }
      }
      guard (try? await currentWorkspaceId()) == workspaceId else {
        accessError = "提醒所属的工作空间当前不可访问，请重新选择该工作空间。"
        return
      }
    }
    await flushPendingReminderActivities()
    pendingReminderCardId = cardId
  }

  private func rememberReminderWorkspace(url: URL) async {
    guard let workspaceId = try? await currentWorkspaceId(),
          let bookmark = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil,
            relativeTo: nil) else { return }
    UserDefaults.standard.set(bookmark, forKey: reminderBookmarkKey(workspaceId))
  }

  private func reminderBookmarkKey(_ workspaceId: String) -> String {
    "yishankanban.ios.reminder-workspace.\(workspaceId)"
  }

  func disconnectCurrentProvider() async {
    workspaceGeneration &+= 1
    automaticSyncTask?.cancel(); automaticSyncTask = nil
    await syncService.disconnect()
    lastSyncAt = nil; lastSyncError = nil
    syncMessage = "已断开\(syncProvider.title)，本机工作空间和数据没有删除。"
  }

  func forgetLocalWorkspace(_ workspace: YishanKanbanLocalSyncWorkspace) async {
    guard !switchingWorkspace else { return }
    switchingWorkspace = true
    defer { switchingWorkspace = false }
    if workspaceURL == workspace.databaseURL {
      await close()
    }
    clearLastWorkspaceIfManaged(workspace.id)
    let known = UserDefaults.standard.stringArray(forKey: workspaceQuotaKey) ?? []
    UserDefaults.standard.set(known.filter { $0 != "remote:" + workspace.id }, forKey: workspaceQuotaKey)
    await syncService.forgetLocalWorkspace(workspace.id)
    syncMessage = "已移除工作空间引用，原数据库文件仍保留在本机。"
  }

  #if YISHAN_V2_DEPLOY
  // Development-only provisioning for an already registered managed copy.
  // The release build contains no environment-driven workspace replacement.
  private func deployPeer(_ id: String) async throws {
    let env = ProcessInfo.processInfo.environment
    let fm = FileManager.default
    guard let folder = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
          id.range(of: #"^[a-zA-Z0-9_-]{1,128}$"#, options: .regularExpression) != nil,
          let peer = await listLocalWorkspaces().first(where: { $0.id == id }),
          peer.databaseURL.deletingLastPathComponent().lastPathComponent == id else { throw URLError(.badURL) }
    let db = peer.databaseURL
    let report = folder.appendingPathComponent("s5-status.txt")
    func status(_ value: String) throws { try Data(value.utf8).write(to: report, options: .atomic) }
    try status("checking")
    let probe = KernelClient(transport: EmbeddedKernelTransport())
    if let expected = env["YS_PEER_SHA"], let old = env["YS_OLD_SHA"] {
      let next = db.deletingLastPathComponent().appendingPathComponent("incoming-v2.sqlite")
      let original = db.deletingLastPathComponent().appendingPathComponent("original-v1.sqlite")
      guard await restoreCurrentConfiguration() else { throw URLError(.userAuthenticationRequired) }
      try status("verifying")
      try await Task.detached(priority: .userInitiated) {
        func hash(_ url: URL) throws -> String {
          let file = try FileHandle(forReadingFrom: url)
          defer { try? file.close() }
          var hash = SHA256()
          while true {
            let finished = try autoreleasepool {
              guard let bytes = try file.read(upToCount: 2 * 1024 * 1024), !bytes.isEmpty else { return true }
              hash.update(data: bytes)
              return false
            }
            if finished { break }
          }
          return hash.finalize().map { String(format: "%02x", $0) }.joined()
        }
        guard try hash(db) == old else { throw URLError(.cannotDecodeContentData) }
        try Data("original-ok".utf8).write(to: report, options: .atomic)
        guard try hash(next) == expected else { throw URLError(.cannotDecodeContentData) }
        try Data("candidate-ok".utf8).write(to: report, options: .atomic)
      }.value
      for file in [db,next] {
        try await probe.open(workspacePath: file.path, writable: false)
        let identity = try await probe.syncIdentity()
        await probe.close()
        guard identity.workspaceId == id, identity.v2Generation == (file == next ? env["YS_GENERATION"] : nil) else { throw URLError(.badServerResponse) }
      }
      try status("verified")
      for file in [db,next] {
        for suffix in ["-wal","-journal"] where fm.fileExists(atPath: file.path+suffix) {
          guard (try fm.attributesOfItem(atPath: file.path+suffix)[.size] as? NSNumber)?.intValue == 0 else { throw URLError(.cannotWriteToFile) }
        }
      }
      try fm.linkItem(at: db, to: original)
      guard rename(next.path,db.path) == 0 else { throw URLError(.cannotMoveFile) }
      try status("installed")
      let known = UserDefaults.standard.stringArray(forKey: workspaceQuotaKey) ?? []
      let ref = "remote:" + id
      if !known.contains(ref) { UserDefaults.standard.set(known + [ref], forKey: workspaceQuotaKey) }
      await setWorkspaceSyncEnabled(id,enabled:true)
      saveLastWorkspace(LastWorkspace(kind:.managed,managedId:id,bookmark:nil))
      return
    }
    try await probe.open(workspacePath: db.path, writable: false)
    let identity = try await probe.syncIdentity()
    await probe.close()
    guard identity.workspaceId == id, let generation = identity.v2Generation, generation == env["YS_GENERATION"] else { throw URLError(.badURL) }
    await openManaged(db, rememberAsLast:false)
    guard workspaceURL == db, await ensureSyncConfiguration() else { throw URLError(.cannotOpenFile) }
    try status("opened")
    _ = try await synchronizeWithProvider()
    try status("synced-" + generation)
  }
  #endif

  func restoreLastWorkspaceIfNeeded() async {
    guard !attemptedWorkspaceRestore else { return }
    attemptedWorkspaceRestore = true
    defer { restoringWorkspace = false }
    #if YISHAN_V2_DEPLOY
    if let id = ProcessInfo.processInfo.environment["YS_EXISTING_WORKSPACE"] {
      do { try await deployPeer(id) }
      catch { accessError = "未完成工作空间迁移，请检查迁移状态。" }
      return
    }
    #endif
    guard let data = UserDefaults.standard.data(forKey: lastWorkspaceKey),
          let saved = try? JSONDecoder().decode(LastWorkspace.self, from: data) else { return }
    switch saved.kind {
    case .managed:
      guard let id = saved.managedId,
            let workspace = await listLocalWorkspaces().first(where: { $0.id == id }) else {
        UserDefaults.standard.removeObject(forKey: lastWorkspaceKey)
        return
      }
      await openManaged(workspace.databaseURL, rememberAsLast: false)
    case .external:
      guard let bookmark = saved.bookmark else { return }
      var stale = false
      guard let url = try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
        relativeTo: nil, bookmarkDataIsStale: &stale), !stale else {
        UserDefaults.standard.removeObject(forKey: lastWorkspaceKey)
        return
      }
      await open(url, rememberAsLast: false)
    }
  }

  private var syncUpgradeMessage: String { String(localized: "云同步需要专业版。") }

  private func reportSyncFailure(_ message: String, manual: Bool) {
    lastSyncError = message
    if manual { model.showSyncNotice(message) }
  }

  func syncNow(showCompletion: Bool = true, periodic: Bool = false) async {
    guard purchaseIsPro else {
      if showCompletion { reportSyncFailure(syncUpgradeMessage, manual: true) }
      return
    }
    guard let url = workspaceURL else {
      if showCompletion { model.showSyncNotice(String(localized: "请先打开工作空间再同步。")) }
      return
    }
    let generation = workspaceGeneration
    guard !syncing else {
      if showCompletion {
        model.showSyncNotice(String(localized: "正在同步"))
        if !quietSyncPoll {
          manualSyncFeedback = true
          return
        }
      }
      syncRequestedWhileRunning = true
      queuedSyncShowsCompletion = queuedSyncShowsCompletion || showCompletion
      return
    }
    quietSyncPoll = periodic && lastSyncAt != nil && lastSyncError == nil
    manualSyncFeedback = showCompletion
    syncing = true
    if showCompletion { model.showSyncNotice(String(localized: "正在同步")) }
    defer {
      syncing = false
      quietSyncPoll = false
      manualSyncFeedback = false
      if syncRequestedWhileRunning {
        let showsCompletion = queuedSyncShowsCompletion
        syncRequestedWhileRunning = false
        queuedSyncShowsCompletion = false
        Task { [weak self] in
          await self?.syncNow(showCompletion: showsCompletion)
        }
      }
    }
    do {
      let configured = await ensureSyncConfiguration()
      guard generation == workspaceGeneration, workspaceURL == url else { return }
      guard configured else {
        if manualSyncFeedback { reportSyncFailure(String(localized: "请先在同步设置中配置云端连接。"), manual: true) }
        return
      }
      let recovery = await syncService.syncRecovery()
      try await KernelWork.$syncRecovery.withValue(recovery) {
        try await runBoundSync(url: url, generation: generation)
      }
    } catch {
      guard generation == workspaceGeneration, workspaceURL == url else { return }
      if error is CancellationError {
        if manualSyncFeedback { model.showSyncNotice(String(localized: "同步已中断，请重试。")) }
        return
      }
      retryAfter = ProcessInfo.processInfo.systemUptime + failureDelay
      failureDelay = min(failureDelay * 2, 300)
      let message = (error as? YishanKanbanSyncProviderError)?.errorDescription ?? SyncFailureMessage.describe(error)
      reportSyncFailure(message, manual: manualSyncFeedback)
      await syncService.recordRuntimeFailure(message)
    }
  }

  private func runBoundSync(url: URL, generation: UInt64) async throws {
    let enabled = try await currentWorkspaceSyncEnabled()
    guard generation == workspaceGeneration, workspaceURL == url else { return }
    guard enabled else {
      if manualSyncFeedback {
        lastSyncError = nil
        model.showSyncNotice(String(localized: "此工作空间仅保存在本机。请在同步设置中开启同步。"))
      }
      return
    }
    guard generation == workspaceGeneration, workspaceURL == url, !Task.isCancelled else { return }
    #if YISHAN_LIVE_TIMING
    LiveTiming.shared.log("syncStart")
    #endif
    try await validateCurrentWorkspaceProvider(syncProvider)
    guard let changes = try await syncService.synchronizeIfNeeded(periodic: quietSyncPoll) else { return }
    #if YISHAN_LIVE_TIMING
    LiveTiming.shared.log("syncEnd \(changes.count)")
    #endif
    guard generation == workspaceGeneration, workspaceURL == url else { return }
    if !changes.isEmpty { fastUntil = ProcessInfo.processInfo.systemUptime + 30 }
    model.syncDidComplete()
    await model.applyRemoteChanges(changes)
    guard generation == workspaceGeneration, workspaceURL == url else { return }
    try await bindCurrentWorkspace(to: syncProvider)
    guard generation == workspaceGeneration, workspaceURL == url, !Task.isCancelled,
          try await currentWorkspaceSyncEnabled(), generation == workspaceGeneration else { return }
    lastSyncAt = Date()
    model.clearSyncNotice()
    retryAfter = 0
    failureDelay = 15
    lastSyncError = nil
  }

  func scheduleAutomaticSync() async {
    lastActivity = ProcessInfo.processInfo.systemUptime
    automaticSyncTask?.cancel()
    automaticSyncTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: CloudWake.localEdit.delayNanoseconds)
      guard !Task.isCancelled else { return }
      guard let self else { return }
      for delay in [UInt64(0), 2_000_000_000, 8_000_000_000] {
        if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
        guard !Task.isCancelled else { return }
        // Debounce only the wakeup. A subsequent edit must not cancel an active pull.
        await Task { await KernelWork.$maintenance.withValue(true) { await self.syncNow(showCompletion: false) } }.value
        if self.lastSyncError == nil { return }
      }
    }
  }

  func pollForegroundWorkspace(periodic: Bool = false) async {
    await wakeCloud(periodic ? .poll : .foreground)
  }

  func wakeCloud(_ trigger: CloudWake) async {
    let periodic = trigger.checksSignalOnly
    if periodic && ProcessInfo.processInfo.systemUptime < retryAfter { return }
    if !periodic { lastActivity = ProcessInfo.processInfo.systemUptime }
    let generation = workspaceGeneration
    guard workspaceURL != nil, !syncing, !restoringWorkspace,
          let id = model.activeWorkspaceId, await syncService.workspaceSyncEnabled(id),
          generation == workspaceGeneration, !syncing, !Task.isCancelled else { return }
    // Let a started cycle finish even if the scene becomes inactive.
    await Task(priority: .utility) {
      await KernelWork.$maintenance.withValue(true) {
        await self.syncNow(showCompletion: false, periodic: periodic)
      }
    }.value
  }

  func synchronizeAfterForeground() async {
    guard let url = workspaceURL, !restoringWorkspace, !switchingWorkspace else { return }
    async let initialPull: Void = pollForegroundWorkspace()
    await model.recoverFocusClock()
    guard workspaceURL == url else { return }
    await reconcileDeliveredReminderActivity()
    guard workspaceURL == url else { return }
    await KernelWork.$maintenance.withValue(true) { await model.replenishPendingReminders() }
    await initialPull
    guard workspaceURL == url else { return }
    await refreshPurchaseStatus()
  }

  func synchronizeBeforeBackground() async {
    guard workspaceURL != nil else { return }
    automaticSyncTask?.cancel()
    automaticSyncTask = nil
    await syncNow(showCompletion: false)
  }

  func configureS3(_ settings: YishanKanbanS3Settings) async throws -> YishanKanbanS3Settings {
    try await validateCurrentWorkspaceProvider(.s3)
    guard purchaseIsPro else { throw NSError(domain: "Yishan.Sync", code: 1, userInfo: [NSLocalizedDescriptionKey: syncUpgradeMessage]) }
    let resolved = try await syncService.configure(settings)
    selectSyncProvider(.s3)
    return resolved
  }

  func restoreCurrentConfiguration() async -> Bool {
    return await syncService.restoreConfiguration()
  }

  func listRemoteWorkspaces() async throws -> [YishanKanbanRemoteWorkspace] {
    guard purchaseIsPro else { throw NSError(domain: "Yishan.Sync", code: 1, userInfo: [NSLocalizedDescriptionKey: syncUpgradeMessage]) }
    return try await syncService.listWorkspaces()
  }

  func listLocalWorkspaces() async -> [YishanKanbanLocalSyncWorkspace] {
    return await syncService.listLocalWorkspaces()
  }

  func setWorkspaceSyncEnabled(_ id: String, enabled: Bool) async {
    guard !enabled || purchaseIsPro else { lastSyncError = syncUpgradeMessage; return }
    await syncService.setWorkspaceSyncEnabled(id, enabled: enabled)
    guard workspaceURL != nil, model.activeWorkspaceId == id else { return }
    workspaceGeneration &+= 1
    automaticSyncTask?.cancel()
    if enabled { await syncNow(showCompletion: false) }
    else { lastSyncAt = nil; lastSyncError = nil }
  }

  func workspaceSyncEnabled(_ id: String) async -> Bool {
    return await syncService.workspaceSyncEnabled(id)
  }

  func currentWorkspaceId() async throws -> String {
    return try await syncService.currentWorkspaceId()
  }

  private func currentWorkspaceName() async throws -> String? {
    return try await syncService.currentWorkspaceName()
  }
  private func downloadWorkspace(_ workspace: YishanKanbanRemoteWorkspace) async throws -> URL {
    guard purchaseIsPro else { throw NSError(domain: "Yishan.Sync", code: 1, userInfo: [NSLocalizedDescriptionKey: syncUpgradeMessage]) }
    return try await syncService.downloadWorkspace(workspace)
  }
  private func ensureSyncConfiguration() async -> Bool {
    return await syncService.ensureConfiguration()
  }
  private func currentWorkspaceSyncEnabled() async throws -> Bool {
    return try await syncService.currentWorkspaceSyncEnabled()
  }
  private func synchronizeWithProvider() async throws -> [SyncEntityChange] {
    try await validateCurrentWorkspaceProvider(syncProvider)
    guard purchaseIsPro else { throw NSError(domain: "Yishan.Sync", code: 1, userInfo: [NSLocalizedDescriptionKey: syncUpgradeMessage]) }
    return try await syncService.synchronize()
  }


  private func validateCurrentWorkspaceProvider(_ requested: YishanKanbanSyncProvider) async throws {
    guard workspaceURL != nil, let workspaceId = try? await currentWorkspaceId() else { return }
    let key = workspaceProviderKeyPrefix + workspaceId
    guard let raw = UserDefaults.standard.string(forKey: key),
          let existing = YishanKanbanSyncProvider(rawValue: raw), existing != requested else { return }
    throw YishanKanbanSyncProviderError.workspaceBound(existing: existing, requested: requested)
  }

  private func bindCurrentWorkspace(to provider: YishanKanbanSyncProvider) async throws {
    guard workspaceURL != nil else { return }
    let workspaceId = try await currentWorkspaceId()
    UserDefaults.standard.set(provider.rawValue, forKey: workspaceProviderKeyPrefix + workspaceId)
  }

  private func restoreBoundProviderForCurrentWorkspace() async {
    selectSyncProvider(.s3)
  }

  private func processStoreUpdate(_ result: VerificationResult<StoreKit.Transaction>) async {
    guard case .verified(let payment) = result, payment.appBundleID == Bundle.main.bundleIdentifier else { return }
    if IOSStoreProducts.tips.contains(payment.productID), payment.productType == .consumable {
      await payment.finish()
    } else if payment.productID == IOSStoreProducts.pro, payment.productType == .nonConsumable {
      await refreshPurchaseStatus()
      if purchaseIsPro || payment.revocationDate != nil { await payment.finish() }
    }
  }

  func refreshPurchaseStatus() async {
    var entitled = false
    for await result in Transaction.currentEntitlements {
      guard case .verified(let transaction) = result,
            transaction.productID == IOSStoreProducts.pro, transaction.productType == .nonConsumable,
            transaction.appBundleID == Bundle.main.bundleIdentifier,
            transaction.revocationDate == nil else { continue }
      entitled = true
    }
    if !entitled { automaticSyncTask?.cancel(); automaticSyncTask = nil }
    purchaseIsPro = entitled
    model.isPro = entitled
    if let product = try? await Product.products(for: [IOSStoreProducts.pro]).first {
      purchasePrice = product.displayPrice
    }
  }

  func purchasePro() async {
    guard !purchaseBusy else { return }
    purchaseBusy = true; purchaseError = nil
    defer { purchaseBusy = false }
    do {
      guard let product = try await Product.products(for: [IOSStoreProducts.pro]).first else {
        purchaseError = String(localized: "暂时无法加载商品，请稍后重试。")
        return
      }
      switch try await product.purchase() {
      case .success(let verification):
        guard case .verified(let transaction) = verification, transaction.productID == IOSStoreProducts.pro,
              transaction.appBundleID == Bundle.main.bundleIdentifier, transaction.productType == .nonConsumable, transaction.revocationDate == nil else {
          purchaseError = String(localized: "购买凭证未通过 Apple 验证。"); return
        }
        await refreshPurchaseStatus()
        if purchaseIsPro { await transaction.finish() }
      case .pending: purchaseError = String(localized: "购买正在等待 Apple 批准。")
      case .userCancelled: break
      @unknown default: break
      }
    } catch { purchaseError = String(localized: "未能完成购买，请稍后重试。") }
  }

  func restorePurchases() async {
    guard !purchaseBusy else { return }
    purchaseBusy = true; purchaseError = nil
    defer { purchaseBusy = false }
    do {
      try await AppStore.sync()
      await refreshPurchaseStatus()
      if !purchaseIsPro { purchaseError = String(localized: "没有找到可恢复的专业版购买。") }
    } catch { purchaseError = String(localized: "未能恢复购买，请稍后重试。") }
  }

  private func workspaceIdentity(_ url: URL) -> String {
    if let resource = try? url.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier {
      return "file:\(String(describing: resource))"
    }
    return "path:\(url.standardizedFileURL.path)"
  }

  // Return the proposed references. Commit them only after the new database opens.
  private func admittedReferences(_ identity: String, importing: Bool) async -> [String]? {
    let known = UserDefaults.standard.stringArray(forKey: workspaceQuotaKey) ?? []
    switch WorkspaceAdmission.decide(known: known, target: identity, isPro: purchaseIsPro, importing: importing) {
    case .allow:
      return known.contains(identity) ? known : known + [identity]
    case .deny:
      accessError = String(localized: "免费版最多支持 2 个工作空间，已有工作空间仍可打开。")
      return nil
    case .confirmReplacement:
      guard let current = workspaceURL else {
        accessError = String(localized: "免费版最多支持 2 个工作空间。请先打开需要替换的工作空间。")
        return nil
      }
      let replacing = scopedURL == nil ? "remote:" + current.deletingLastPathComponent().lastPathComponent : workspaceIdentity(current)
      guard known.contains(replacing) else {
        accessError = String(localized: "免费版最多支持 2 个工作空间。请先打开需要替换的工作空间。")
        return nil
      }
      let generation = workspaceGeneration
      guard var presenter = UIApplication.shared.connectedScenes
        .compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive })?
        .keyWindow?.rootViewController else { return nil }
      while let next = presenter.presentedViewController { presenter = next }
      guard !(presenter is UIAlertController), !presenter.isBeingDismissed else { return nil }
      let confirmed: Bool = await withCheckedContinuation { continuation in
        let alert = UIAlertController(title: String(localized: "替换当前工作空间？"),
          message: String(localized: "已达到 2 个工作空间的上限。导入成功后将替换当前工作空间的引用，原文件和另一个空间不受影响。"), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in continuation.resume(returning: false) })
        alert.addAction(UIAlertAction(title: "替换", style: .default) { _ in continuation.resume(returning: true) })
        presenter.present(alert, animated: true)
      }
      guard confirmed, !Task.isCancelled, generation == workspaceGeneration else { return nil }
      return known.filter { $0 != replacing } + [identity]
    }
  }

  private func saveExternalWorkspaceBookmark(_ url: URL) {
    guard let bookmark = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil,
      relativeTo: nil) else { return }
    saveLastWorkspace(LastWorkspace(kind: .external, managedId: nil, bookmark: bookmark))
  }

  private func saveLastWorkspace(_ workspace: LastWorkspace) {
    guard let data = try? JSONEncoder().encode(workspace) else { return }
    UserDefaults.standard.set(data, forKey: lastWorkspaceKey)
  }

  private func clearLastWorkspaceIfManaged(_ id: String) {
    guard let data = UserDefaults.standard.data(forKey: lastWorkspaceKey),
          let saved = try? JSONDecoder().decode(LastWorkspace.self, from: data),
          saved.kind == .managed, saved.managedId == id else { return }
    UserDefaults.standard.removeObject(forKey: lastWorkspaceKey)
  }
}

#if YISHAN_SMOKE && targetEnvironment(simulator)
// Only the disposable simulator talks to this test server. No StoreKit transaction
// or entitlement is persisted. The public sync action still checks access.
@MainActor private func verifySyncRetry(_ session: WorkspaceSession, port: UInt16) async throws {
  guard let settings = await session.syncService.currentSettings(),
        settings.endpoint == "http://127.0.0.1:\(port)" else { throw URLError(.badURL) }
  let original = session.purchaseIsPro
  defer { session.purchaseIsPro = original }
  session.purchaseIsPro = false
  await session.syncNow()
  guard session.lastSyncError == String(localized: "云同步需要专业版。"),
        session.model.importantNotice == session.lastSyncError, !session.syncing else {
    throw URLError(.userAuthenticationRequired)
  }
  session.purchaseIsPro = true
  let before = session.lastSyncAt
  await session.syncNow()
  guard let success = session.lastSyncAt, success != before,
        session.lastSyncError == nil, session.model.importantNotice == nil else {
    throw URLError(.cannotConnectToHost)
  }
  func control(_ action: String) async throws {
    let url = URL(string: "http://127.0.0.1:\(port)/qa-\(action)")!
    let (_, response) = try await URLSession.shared.data(for: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    guard (response as? HTTPURLResponse)?.statusCode == 204 else { throw URLError(.badServerResponse) }
  }
  try await control("deny-two")
  for index in 1...2 {
    let attempt = Task { await session.syncNow() }
    defer { attempt.cancel() }
    try await control("received-\(index)")
    let visible = session.syncing && session.model.importantNotice == String(localized: "正在同步")
    let revision = session.model.noticeRevision
    if visible { await session.syncNow() }
    let repeated = session.model.noticeRevision != revision
    try await control("release-\(index)")
    await attempt.value
    guard visible, repeated else {
      throw NSError(domain: visible ? "sync-retry-repeat-notice" : "sync-retry-start-notice", code: index)
    }
    guard !session.syncing, session.lastSyncAt == success,
          session.lastSyncError == YishanKanbanS3SyncError.accessDenied.errorDescription,
          session.model.importantNotice == session.lastSyncError,
          IOSSyncIndicator.resolve(syncing: session.syncing, quietPoll: session.quietSyncPoll,
            completed: true, failed: session.lastSyncError != nil) == .failed else {
      throw URLError(.noPermissionsToReadFile)
    }
  }
  await session.syncNow()
  guard let recovered = session.lastSyncAt, recovered > success,
        session.model.importantNotice == nil, session.lastSyncError == nil, !session.syncing,
        IOSSyncIndicator.resolve(syncing: session.syncing, quietPoll: session.quietSyncPoll,
          completed: true, failed: session.lastSyncError != nil) == .success else {
    throw URLError(.cannotParseResponse)
  }
}

@MainActor private func verifyDenseCalendar(_ model: YishanKanbanWorkspaceModel, board: String) async throws {
  func failure(_ stage: String) -> NSError { NSError(domain: "dense-calendar-" + stage, code: 1) }
  let calendar = Calendar.current
  guard let future = calendar.date(byAdding: .day, value: 3, to: Date()),
        let range = calendar.dateInterval(of: .day, for: future) else { throw failure("range") }
  // Leave the first generated instances outside the preview day.
  guard await model.addRecurrenceRule(title: "每分钟预览", content: "", interval: 1, unit: .minute,
    start: range.start.addingTimeInterval(-3600), kanbanId: board) else { throw failure("create") }
  guard let rule = await model.loadKanbanPage(board)?.cards.first(where: { $0.title == "每分钟预览" }) else {
    throw failure("rule")
  }
  guard let month = await model.forecast([rule], interval: range, mode: .month), month.limited else {
    throw failure("month")
  }
  guard let day = await model.forecast([rule], interval: range, mode: .today), !day.limited else {
    throw failure("day")
  }
  guard day.items.count == Int(range.duration / 60), month.items.count < day.items.count else {
    throw failure("count-\(day.items.count)-month-\(month.items.count)-due-\(rule.repeatDueInterval)")
  }
  guard day.items.allSatisfy({ $0.generatedByRuleId == rule.id && $0.id.hasPrefix("preview:") }),
        Set(day.items.map(\.id)).count == day.items.count else { throw failure("ids") }
  guard let deadline = day.items.first?.dueAt, WorkspaceTime.parse(deadline) == range.start else {
    throw failure("first-\(day.items.first?.dueAt ?? "none")-expected-\(range.start)")
  }
  let events = CalendarPlanning.events(day.items, width: 320)
  guard events.reduce(0, { $0 + 1 + $1.overflow }) == day.items.count else { throw failure("layout") }
  try Data(String(day.items.count).utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("dense-ok"))
}

@MainActor private func verifyManagementPages(_ model: YishanKanbanWorkspaceModel, board: String) async throws {
  let error = CocoaError(.fileReadCorruptFile)
  let entries = (1...65).map { (title: "回收站分页 \($0)", content: "") }
  guard await model.addTasks(entries, kanbanId: board) == entries.count,
        model.batchHistoryCount(board: board, redo: false) == entries.count else { throw error }
  await model.undo()
  guard let first = await model.loadDataManagement(lifecycle: "deleted", limit: 60),
        first.records.count == 60, let anchor = first.records.last,
        let project = anchor.projectId, !anchor.visible(excluding: [project]),
        await model.restoreManagementRecord(anchor),
        let next = await model.loadDataManagement(lifecycle: "deleted", after: anchor) else { throw error }
  let merged = first.appending(next)
  guard Set(merged.records.map(\.title)).isSuperset(of: entries.map(\.title)),
        let last = next.records.last,
        let located = await model.loadDataManagement(lifecycle: "deleted", limit: 1,
          locateType: last.type, locateId: last.id),
        located.located?.managementIdentity == last.managementIdentity else { throw error }
  try Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("management-ok"))
}

@MainActor private func verifyPlanningPages(_ model: YishanKanbanWorkspaceModel, board: String) async throws {
  let directory = FileManager.default.temporaryDirectory
  let error = CocoaError(.fileReadCorruptFile)
  let names = (1...7).map { "同一时刻 \($0)" }
  guard let start = WorkspaceTime.parse("2024-02-29T12:00"),
        let interval = Calendar.current.dateInterval(of: .day, for: start) else { throw error }
  for name in names {
    guard await model.addTask(title: name, availableAt: "2024-02-29T12:00", dueAt: "2024-02-29T12:30",
      kanbanId: board) else { throw error }
  }
  for mode in [PlanningListMode.today, .month, .schedule, .overdue] {
    var pages = PlanningPages()
    var count = 0
    repeat {
      let page: GlobalCardPage?
      switch mode {
      case .schedule:
        page = await model.loadSchedulePage(anchor: start, cursor: pages.cursor, limit: 2)
      case .overdue:
        page = await model.loadOverduePage(dueFrom: start, dueThrough: start, cursor: pages.cursor, limit: 2)
      default:
        page = await model.loadCalendarPage(from: interval.start, to: interval.end, excludeRepeats: true,
          detailDay: mode == .month ? "2024-02-29" : nil, cursor: pages.cursor, limit: 2)
      }
      guard let page, count < 30 else { throw error }
      pages.receive(page.cards, total: page.total, next: page.nextCursor, refresh: count == 0)
      count += 1
    } while pages.cursor != nil
    let matches = pages.cards.filter { names.contains($0.title) }
    guard !pages.failed, count >= 4, matches.count == names.count, Set(matches.map(\.title)) == Set(names),
          (pages.total ?? 0) >= Int64(names.count) else {
      let message = "planning-\(mode.rawValue)-pages-\(count)-found-\(matches.count)-total-\(pages.total ?? -1)"
      try Data(message.utf8).write(to: directory.appendingPathComponent("column-failure"))
      throw error
    }
  }
  try Data().write(to: directory.appendingPathComponent("planning-ok"))
}

@MainActor private func verifyTransferAndHistory(_ model: YishanKanbanWorkspaceModel, board: String) async throws {
  var stage = "tags"
  func failed() -> NSError { NSError(domain: "transfer-" + stage, code: 1) }
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("mock-md", isDirectory: true)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  guard await model.createTag(title: "原标签", parentId: nil, sort: 100),
        let tag = await model.loadTags().first(where: { $0.title == "原标签" }),
        await model.renameTag(tag, title: "修改标签"),
        let renamed = await model.loadTags().first(where: { $0.id == tag.id }),
        await model.deleteTag(renamed) else { throw failed() }
  await model.replayHistory(redo: false, count: 3, revision: model.historyRevision)
  guard model.historyLabels(redo: true).count == 3 else { throw failed() }
  await model.replayHistory(redo: true, count: 2, revision: model.historyRevision)
  guard await model.loadTags().contains(where: { $0.title == "修改标签" }) else { throw failed() }
  stage = "project"
  guard let project = model.projects.first, await model.renameProject(project, title: "回放项目") else { throw failed() }
  await model.undo()
  guard model.projects.first?.title == project.title else { throw failed() }
  stage = "kanban-create"
  guard await model.createKanban(title: "回放看板"),
        let original = model.kanbans.first(where: { $0.title == "回放看板" }),
        await model.renameKanban(original, title: "更名看板"),
        let renamedBoard = model.kanbans.first(where: { $0.id == original.id }),
        await model.setKanbanLifecycle(renamedBoard, deleted: false) else { throw failed() }
  stage = "kanban-undo"
  await model.replayHistory(redo: false, count: 3, revision: model.historyRevision)
  guard model.historyLabels(redo: true).count == 3, !model.kanbans.contains(where: { $0.id == original.id }) else { throw failed() }
  stage = "kanban-redo"
  await model.replayHistory(redo: true, count: 2, revision: model.historyRevision)
  guard let liveBoard = model.kanbans.first(where: { $0.id == original.id && $0.title == "更名看板" }),
        await model.setKanbanLifecycle(liveBoard, deleted: true) else { throw failed() }
  await model.undo()
  guard model.kanbans.contains(where: { $0.id == original.id }) else { throw failed() }
  await model.redo()
  await model.selectKanban(board)
  stage = "notes"
  guard await model.addNotes([("批量笔记一","正文1"),("批量笔记二","正文2")], kanbanId: board, parentId: nil,
    commandId: newKernelCommandID()) == 2 else { throw failed() }
  await model.undo()
  guard model.canRedo else { throw failed() }
  await model.redo()
  guard !model.canRedo else { throw failed() }
  stage = "image"
  let png = UIGraphicsImageRenderer(size: CGSize(width: 6, height: 5)).pngData { context in
    UIColor.orange.setFill(); context.fill(CGRect(x: 0, y: 0, width: 6, height: 5))
  }
  try png.write(to: folder.appendingPathComponent("photo.png"))
  try "# 标题\n\n**文字**\n\n- [ ] 同步待办｜保留绑定\n\n![图片](photo.png)".write(to: folder.appendingPathComponent("移动导入.md"), atomically: true, encoding: .utf8)
  stage = "import"
  guard try await NoteTransfer.importFiles([folder], model: model, board: board, parent: nil) == 1 else { throw failed() }
  stage = "import-undo"
  await model.undo()
  guard model.canRedo else { throw failed() }
  stage = "import-redo"
  await model.redo()
  guard !model.canRedo else { throw failed() }
  stage = "read-note"
  var imported: BoardCard?
  for project in model.projects {
    if let found = await model.loadProjectNotes(projectId: project.id)?.cards.first(where: { $0.title == "移动导入" }) {
      imported = found
      break
    }
  }
  guard let card = imported,
        let doc = await model.loadNoteDocument(noteId: card.id), doc.markdownProjection.contains("标题"), doc.markdownProjection.contains("同步待办"),
        doc.markdownProjection.contains("yishankanban-attachment://image/") else { throw failed() }
  for format in ["md","html","pdf"] {
    stage = format
    let data = try await NoteTransfer.export([card], format: format, model: model)
    guard data.starts(with: [0x50,0x4b]), data.count > 200 else { throw failed() }
    try data.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("export-" + format + ".zip"))
  }
  stage = "project-create"
  guard await model.createProject(title: "待回放项目"),
        let created = model.projects.first(where: { $0.title == "待回放项目" }) else { throw failed() }
  await model.undo()
  guard !model.projects.contains(where: { $0.id == created.id }) else { throw failed() }
  await model.redo()
  guard let live = model.projects.first(where: { $0.id == created.id }),
        await model.setProjectLifecycle(live, archived: true) else { throw failed() }
  await model.undo()
  guard let active = model.projects.first(where: { $0.id == created.id }),
        await model.setProjectLifecycle(active, archived: false) else { throw failed() }
  stage = "restart"
  guard let url = model.editorWorkspace else { throw failed() }
  await model.close()
  await model.open(workspacePath: url.path)
  guard model.canUndo else { throw failed() }
  await model.undo()
  guard model.projects.contains(where: { $0.id == created.id }) else { throw failed() }
  model.clearHistory()
  await model.close()
  await model.open(workspacePath: url.path)
  guard !model.canUndo && !model.canRedo else { throw failed() }
}

@MainActor private func verifyResilience(_ model: YishanKanbanWorkspaceModel) async throws {
  let inbox = "__yishankanban_inbox__"
  var step = "seed"
  func failure() -> NSError { NSError(domain: "resilience-" + step, code: 1) }
  guard let workspace = model.editorWorkspace,
        await model.addTasks([("长列表联调", "")], kanbanId: inbox) == 1,
        let root = await model.loadKanbanPage(inbox)?.cards.first(where: { $0.title == "长列表联调" }) else { throw failure() }
  step = "children"
  let entries = (1...301).map { ("分页子项 " + String($0), "") }
  guard await model.addChildren(to: root, entries: entries) == entries.count else { throw failure() }
  let pages = ChildCardPages()
  for expected in [100, 200, 300, 301] {
    step = "page-" + String(expected)
    await pages.load(model, parent: root.id)
    guard pages.rows.count == expected, pages.hasMore == (expected < 301), !pages.failed else { throw failure() }
  }
  guard Set(pages.rows.map(\.id)).count == 301 else { throw failure() }
  step = "start"
  await model.startFocus(targetId: "", targetType: "global", durationMinutes: 15)
  guard let initial = model.focusState, initial.running, initial.cardId == "__global_focus__" else { throw failure() }
  step = "switch"
  await model.startFocus(targetId: root.id, targetType: "card", countUp: true)
  guard let second = model.focusState, second.cardId == root.id, second.elapsedMs != nil,
        second.pausedSessions?.first?.running == false else { throw failure() }
  await model.toggleFocusPause()
  step = "restart"
  await model.close()
  await model.open(workspacePath: workspace.path)
  guard model.focusState?.running == false, model.focusState?.pausedSessions?.first?.cardId == initial.cardId else { throw failure() }
  step = "resume"
  await model.startFocus(targetId: "", targetType: "global")
  guard model.focusState?.durationMs == initial.durationMs, model.focusState?.running == true else { throw failure() }
  await model.cancelFocus()
  guard model.focusState?.cardId == root.id, model.focusState?.running == false else { throw failure() }
  await model.cancelFocus()
  guard model.focusState == nil else { throw failure() }
  if ProcessInfo.processInfo.arguments.contains("-TestColdFocus") {
    step = "cold-focus"
    await model.startFocus(targetId: "", targetType: "global", durationMinutes: 1)
    guard model.focusState?.running == true else { throw failure() }
  }
  try Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("resilience-ok"))
}

@MainActor private func verifyBatchHistory(_ model: YishanKanbanWorkspaceModel) async throws {
  let inbox = "__yishankanban_inbox__"
  let error = CocoaError(.fileReadCorruptFile)
  let entries = [(title: "批量联调 A", content: "内容 A"), (title: "批量联调 B", content: "内容 B")]
  guard await model.addTasks(entries, kanbanId: inbox) == entries.count,
        model.batchHistoryCount(board: inbox, redo: false) == entries.count,
        let before = await model.loadKanbanPage(inbox)?.cards, before.count == 2 else { throw error }
  await model.undo()
  guard model.batchHistoryCount(board: inbox, redo: true) == entries.count,
        await model.loadKanbanPage(inbox)?.cards.isEmpty == true else { throw error }
  await model.redo()
  guard let after = await model.loadKanbanPage(inbox)?.cards,
        after.map(\.id) == before.map(\.id), after.map(\.sort) == before.map(\.sort),
        after.map(\.content) == entries.map(\.content) else { throw error }
}

@MainActor private func verifyHabitHistory(_ model: YishanKanbanWorkspaceModel) async throws {
  let error = CocoaError(.fileReadCorruptFile)
  guard let habit = await model.loadHabits()?.habits.first(where: { $0.title == "联调阅读" }),
        let leap = WorkspaceTime.parse("2024-02-29T12:00"),
        let march = WorkspaceTime.parse("2024-03-01T12:00") else { throw error }
  let days = [HabitDay(leap), HabitDay(march)]
  let before = try await model.habitHistory(habit, days: days)
  guard before.checkins.count == 1, before.checkins.first?.targetAtCheckin == 10,
        before.checkins.first?.value == 4 else { throw error }
  let plan = HabitInput(title: habit.title, kind: habit.kind, targetValue: 20, unit: habit.unit,
    color: habit.color, weekdays: habit.weekdays, monthDays: habit.monthDays,
    startDate: habit.startDate, endDate: habit.endDate, projectId: habit.projectId)
  guard await model.updateHabit(habit, input: plan),
        let changed = try await model.habitHistory(habit, days: days).habits.first,
        changed.targetValue == 20,
        await model.setHabitCheckin(changed, day: days[0], value: 12, note: "闰日补打", previous: before.checkins.first),
        await model.setHabitCheckin(changed, day: days[1], value: 12, note: "新目标", previous: nil) else { throw error }
  await model.undo()
  await model.undo()
  let undone = try await model.habitHistory(changed, days: days)
  guard undone.checkins.count == 2, undone.checkins[0].value == 4,
        undone.checkins[0].note == "初始记录", undone.checkins[1].value == 0,
        undone.checkins[1].note.isEmpty else { throw error }
  await model.redo()
  await model.redo()
  let after = try await model.habitHistory(habit, days: days)
  guard after.checkins.count == 2, after.checkins[0].completed, !after.checkins[1].completed,
        after.checkins[0].note == "闰日补打", after.checkins[1].note == "新目标",
        after.checkins[0].targetAtCheckin == 10, after.checkins[1].targetAtCheckin == 20 else { throw error }
}

@MainActor private func verifyColumnActions(_ model: YishanKanbanWorkspaceModel, board: String,
                                            parentId: String, childId: String) async throws {
  func check(_ ok: Bool, _ step: String) throws {
    guard ok else {
      try Data(step.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
      throw CocoaError(.fileReadCorruptFile)
    }
  }
  guard let source = model.selectedProjectId, let parent = await model.loadCardEntity(parentId) else {
    return try check(false, "source")
  }
  guard let original = await model.loadCardEntity(childId) else { return try check(false, "schedule source") }
  let targetTime = Calendar.current.startOfDay(for: Date()).addingTimeInterval(36000)
  try check(await model.reschedule(original, to: .time(targetTime)), "schedule move")
  guard let moved = await model.loadCardEntity(childId) else { return try check(false, "schedule moved") }
  try check(moved.availableAt != original.availableAt && moved.title == original.title, "schedule fields")
  await model.undo()
  try check(await model.loadCardEntity(childId)?.availableAt == original.availableAt, "schedule undo")
  await model.redo()
  try check(await model.loadCardEntity(childId)?.availableAt == moved.availableAt, "schedule redo")
  await model.undo()
  model.setChildStatuses(["done"], for: parent)
  try check(await model.loadChildren(of: parentId, statuses: model.childStatuses(for: parent)).isEmpty, "filter")
  model.setChildStatuses(YishanKanbanWorkspaceModel.defaultChildStatuses(parent), for: parent)
  try check(await model.loadChildren(of: parentId, statuses: model.childStatuses(for: parent)).first?.id == childId, "restore filter")
  _ = await model.setChildExecution(parent, mode: parent.childMode == "parallel" ? "serial" : "parallel")
  try check(await model.loadCardEntity(parentId)?.childMode != parent.childMode && model.errorMessage == nil, "child mode")
  await model.undo()
  try check(await model.loadCardEntity(parentId)?.childMode == parent.childMode, "undo mode")
  await model.redo()
  try check(await model.loadCardEntity(parentId)?.childMode != parent.childMode, "redo mode")
  try check(await model.createProject(title: "临时移动目标"), "new project")
  guard let target = model.selectedProjectId else { return try check(false, "target") }
  let origin = model.projectSelection
  try check(await model.beginLocation(project: source, board: board), "preview")
  try check(await model.restoreLocation(origin) && model.selectedProjectId == target, "return")
  await model.selectProject(source)
  await model.selectKanban(board)
  guard let column = model.kanbans.first(where: { $0.id == board }) else { return try check(false, "column") }
  await model.moveColumn(column, to: target)
  try check(!model.kanbans.contains { $0.id == board }, "move")
  await model.selectProject(target)
  try check(model.kanbans.contains { $0.id == board }, "destination")
  await model.undo()
  try check(!model.kanbans.contains { $0.id == board }, "undo column")
  await model.redo()
  try check(model.kanbans.contains { $0.id == board }, "redo column")
  await model.undo()
  await model.selectProject(source)
  await model.selectKanban(board)
  try check(await model.loadChildren(of: parentId).first?.id == childId && model.errorMessage == nil, "restore hierarchy")
  // This branch runs only in the isolated loopback simulator fixture.
  let password = UUID().uuidString
  await model.changePrivacy("setup", password: password, projectId: target, isPrivate: true)
  try check(model.privacy?.privateProjectIds.contains(target) == true, "setup private project")
  await model.changePrivacy("lock")
  try check(await model.searchPage("临时移动目标")?.total == 0, "locked search")
  await model.changePrivacy("unlock", password: password, projectId: source, isPrivate: true)
  try check(model.privacy?.privateProjectIds.contains(source) == true, "unlock private project")
  await model.changePrivacy("set", projectId: target, isPrivate: false)
  await model.changePrivacy("lock")
  let visible = await model.searchPage("临时移动目标")
  try check(visible?.results.first?.id == target && model.errorMessage == nil, "remove project privacy")
  await model.changePrivacy("unlock", password: password)
  await model.changePrivacy("set", projectId: source, isPrivate: false)
  try check(model.privacy?.privateProjectIds.isEmpty == true, "restore privacy")

}
#endif

private struct ArchiveExportPicker: UIViewControllerRepresentable {
  let url: URL
  func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
    UIDocumentPickerViewController(forExporting: [url], asCopy: true)
  }
  func updateUIViewController(_ picker: UIDocumentPickerViewController, context: Context) {}
}

private struct RootView: View {
  @ObservedObject var session: WorkspaceSession
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    Group {
      if session.restoringWorkspace || session.creatingWorkspace {
        VStack(spacing: 12) {
          ProgressView()
          Text(session.creatingWorkspace ? String(localized: "正在创建工作空间") : String(localized: "正在打开上次的工作空间")).font(.footnote).foregroundStyle(.secondary)
        }
      } else if session.workspaceURL == nil || session.choosingWorkspace {
        WelcomeView(session: session)
      } else {
        YishanKanbanWorkspaceView(model: session.model, syncing: session.syncing, quietSyncPoll: session.quietSyncPoll,
          isPro: session.purchaseIsPro, purchasePrice: session.purchasePrice,
          workspaceName: session.workspaceName,
          lastSyncAt: session.lastSyncAt, lastSyncError: session.lastSyncError,
          deviceCode: session.syncService.displayCode,
          workspaceDetails: {
            let url = session.workspaceURL
            let items = await session.listLocalWorkspaces()
            guard let id = try? await session.currentWorkspaceId(), url == session.workspaceURL else {
              return String(localized: "无法读取工作空间信息")
            }
            let item = items.first { $0.id == id }
            return workspaceInformation(id, item?.originDevice, item?.createdAt, among: items.map(\.id))
          },
          chooseWorkspace: { session.choosingWorkspace = true },
          openSyncSettings: { session.s3Presented = true },
          synchronize: { Task { await session.syncNow() } },
          refreshFromCloud: { await session.syncNow(showCompletion: false) },
          purchasePro: { Task { await session.purchasePro() } },
          restorePurchases: { Task { await session.restorePurchases() } },
          notificationCardId: $session.pendingReminderCardId)
      }
    }
    .task {
      await session.restoreLastWorkspaceIfNeeded()
      #if YISHAN_STORE_PREVIEW && targetEnvironment(simulator)
      // Only a dedicated simulator build may seed a new, empty, offline installation.
      if ProcessInfo.processInfo.arguments.contains("-SeedStorePreview"),
         session.workspaceURL == nil, await session.listLocalWorkspaces().isEmpty {
        let en = Bundle.main.preferredLocalizations.first == "en"
        await session.createLocal(name: en ? "Personal" : "个人空间",
          project: en ? "Field Notes" : "山野手记", task: "")
        if session.workspaceURL != nil {
          let model = session.model
          let groups = en ? [
            ["Choose a cover photo", "Interview the trail guide", "Order paper samples"],
            ["Record the morning birds", "Sketch the lakeside trail", "Photograph the ridge"],
            ["Write the opening essay", "Check place names", "Review the route map"]
          ] : [
            ["挑选封面照片", "约访山路向导", "订购纸张小样"],
            ["录下清晨的鸟鸣", "手绘湖边小径", "拍摄山脊日出"],
            ["撰写创刊寄语", "核实沿途地名", "核对徒步路线图"]
          ]
          let first = model.selectedKanbanId
          let columns = UIDevice.current.userInterfaceIdiom == .pad ? [groups.flatMap { $0 }] : groups
          for (index, group) in columns.enumerated() {
            if index > 0 {
              _ = await model.createKanban(title: (en ? ["In the field", "Editorial"] : ["山野采集", "内容编辑"])[index-1])
            }
            for (n, title) in group.enumerated() {
              _ = await model.addTask(title: title, flagged: n == 0)
            }
          }
          if let first { await model.selectKanban(first) }
        }
      }
      #endif
      #if YISHAN_SMOKE && targetEnvironment(simulator)
      func reportSmoke(_ message: String) {
        try? Data(message.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("sync-stage"), options: .atomic)
      }
      reportSmoke("started")
      if ProcessInfo.processInfo.arguments.contains("-CreateTestWorkspace"), session.workspaceURL == nil,
         await session.listLocalWorkspaces().isEmpty {
        let testBanner = ProcessInfo.processInfo.arguments.contains("-TestFocusHeader")
        await session.createLocal(name: "个人空间",
          project: testBanner ? "本周计划与移动端项目标题显示验证" : "本周计划", task: "整理项目资料")
        reportSmoke(session.workspaceURL == nil ? "failed to create workspace" : "local workspace ready")
        if testBanner { await session.model.startFocus(targetId: "", targetType: "global") }
        if let value = ProcessInfo.processInfo.environment["YISHAN_TEST_PORT"], let port = UInt16(value),
           session.workspaceURL != nil {
          do {
            try await session.syncService.useLoopbackStore(port: port)
            reportSmoke("syncing")
            let changes = try await session.syncService.synchronize()
            reportSmoke("applying")
            await session.model.applyRemoteChanges(changes)
            // Launch navigation may select the inbox while the fixture is syncing.
            let fixtureBoards = Set(changes.filter { $0.entityType == "card" }.compactMap { $0.boardId })
            guard fixtureBoards.count == 1,
                  session.model.kanbans.first(where: { fixtureBoards.contains($0.id) })?.cardCount == 9 else {
              reportSmoke("failed: remote boards \(fixtureBoards.count), counts \(session.model.kanbans.map { $0.cardCount })")
              session.accessError = "联调看板计数不一致。"
              return
            }
            if ProcessInfo.processInfo.arguments.contains("-TestSyncRecovery") {
              reportSmoke("recovering")
              // The scope is the freshly created loopback workspace only.
              let pro = session.purchaseIsPro
              defer { session.purchaseIsPro = pro }
              session.purchaseIsPro = true
              let before = session.lastSyncAt
              try await session.syncService.dropLoopbackSessionForTest()
              await session.syncNow(showCompletion: false)
              guard session.lastSyncAt != nil, session.lastSyncAt != before, session.lastSyncError == nil,
                    try await session.currentWorkspaceId() == session.model.activeWorkspaceId else {
                throw URLError(.cannotOpenFile)
              }
              reportSmoke("checking sync feedback")
              try await verifySyncRetry(session, port: port)
              try Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("sync-recovered"))
            }
            if ProcessInfo.processInfo.arguments.contains("-TestHabitHistory") {
              let folder = FileManager.default.temporaryDirectory
              do {
                try await verifyHabitHistory(session.model)
                let updates = try await session.syncService.synchronize()
                await session.model.applyRemoteChanges(updates)
                try Data().write(to: folder.appendingPathComponent("habit-ok"))
              } catch {
                try Data().write(to: folder.appendingPathComponent("habit-failure"))
                throw error
              }
            }
            if ProcessInfo.processInfo.arguments.contains("-TestHierarchy") {
              let model = session.model
              guard let board = model.selectedKanbanId,
                    let roots = await model.loadKanbanPage(board)?.cards, roots.count == 9 else { return }
              let parent = roots[0], child = roots[1]
              guard await model.moveCard(child.id, to: board, parentId: parent.id),
                    await model.loadChildren(of: parent.id).map(\.id) == [child.id] else { return }
              await model.undo()
              guard await model.loadKanbanPage(board)?.cards.count == 9,
                    await model.loadChildren(of: parent.id).isEmpty else { return }
              await model.redo()
              guard await model.loadChildren(of: parent.id).map(\.id) == [child.id],
                    await model.loadKanbanPage(board)?.cards.count == 8 else { return }
              if ProcessInfo.processInfo.arguments.contains("-TestColumns") {
                try await verifyColumnActions(model, board: board, parentId: parent.id, childId: child.id)
              }
              if ProcessInfo.processInfo.arguments.contains("-TestRules") {
                let anchor = Date().addingTimeInterval(-21 * 86400)
                guard await model.addRecurrenceRule(title: "每周复盘", content: "", interval: 1,
                  unit: .week, start: anchor, weekdays: [1, 4],
                  policy: IOSRepeatPolicy(raw: #"{"count":16}"#), kanbanId: board),
                  let rule = await model.loadKanbanPage(board)?.cards.first(where: { $0.repeatEnabled }),
                  rule.repeatWeekdays == [1, 4],
                  IOSRepeatPolicy(raw: rule.repeatPolicy) == IOSRepeatPolicy(raw: #"{"count":16}"#) else { return }
                func saveRule(_ item: BoardCard, paused: Bool) async -> Bool {
                  await model.updateRecurrenceRule(item, title: "每周复盘", content: "", status: item.status,
                    flagged: false, tagIds: [], interval: 1, unit: .week, start: anchor,
                    weekdays: [1, 4], monthDays: [], paused: paused, dueEnabled: true, dueInterval: 2,
                    dueUnit: .hour, autoPause: false, autoPauseAfter: 1,
                    policy: paused ? IOSRepeatPolicy(raw: #"{"count":8,"date":"2099-12-31"}"#) : nil)
                }
                guard await saveRule(rule, paused: true) else { throw NSError(domain: "rule-save", code: 1) }
                await model.undo()
                guard model.canRedo, let prior = await model.loadKanbanPage(board)?.cards.first(where: { $0.id == rule.id }),
                      !prior.repeatPaused, prior.repeatPolicy == rule.repeatPolicy else {
                  try Data("rule-undo".utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
                  return
                }
                await model.redo()
                guard !model.canRedo,
                  let paused = await model.loadKanbanPage(board)?.cards.first(where: { $0.id == rule.id }),
                  paused.repeatPaused, paused.status == .abandoned, paused.repeatPausedAt != nil,
                  await saveRule(paused, paused: false) else { return }
                let range = DateInterval(start: Date(), duration: 15 * 86400)
                guard let page = await model.loadCalendarPage(from: range.start, to: range.end),
                      let forecast = await model.forecast(page.cards, interval: range, mode: .week),
                      let event = forecast.items.first(where: { $0.generatedByRuleId == rule.id }),
                      event.repeatInstance, event.dueAt != nil, !CalendarMove.eligible(event) else {
                  try Data("calendar-forecast".utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
                  return
                }
              }
              if ProcessInfo.processInfo.arguments.contains("-TestBatchHistory") {
                do { try await verifyBatchHistory(session.model) }
                catch {
                  try Data("batch-history".utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
                  throw error
                }
              }
              if ProcessInfo.processInfo.arguments.contains("-TestPlanningPages") {
                do { try await verifyPlanningPages(model, board: board) }
                catch {
                  let file = FileManager.default.temporaryDirectory.appendingPathComponent("column-failure")
                  if !FileManager.default.fileExists(atPath: file.path) { try Data("planning-pages".utf8).write(to: file) }
                  throw error
                }
              }
              if ProcessInfo.processInfo.arguments.contains("-TestManagementPages") {
                do { try await verifyManagementPages(model, board: board) }
                catch {
                  try Data("management-pages".utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
                  throw error
                }
              }
              if ProcessInfo.processInfo.arguments.contains("-TestDenseCalendar") {
                do { try await verifyDenseCalendar(model, board: board) }
                catch {
                  try Data((error as NSError).domain.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
                  throw error
                }
              }
              if ProcessInfo.processInfo.arguments.contains("-TestTransfer") {
                do { try await verifyTransferAndHistory(model, board: board) }
                catch {
                  let reason = (error as NSError).domain + "-" + String((error as NSError).code)
                  try Data(reason.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
                  throw error
                }
              }
              if ProcessInfo.processInfo.arguments.contains("-TestResilience") {
                do { try await verifyResilience(model) }
                catch {
                  try Data((error as NSError).domain.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("column-failure"))
                  throw error
                }
              }
              try Data().write(to: FileManager.default.temporaryDirectory.appendingPathComponent("hierarchy-ok"))
            }
          } catch {
            reportSmoke("failed: " + String(describing: error))
            session.accessError = "本地联调失败，请检查测试服务。"
          }
        }
      }
      #endif
      #if YISHAN_LIVE_TIMING
      if let expected = ProcessInfo.processInfo.environment["YS_TIMING_WORKSPACE"] {
        let t = LiveTiming.shared
        guard session.workspaceURL != nil, (try? await session.currentWorkspaceId()) == expected else {
          t.log("workspaceMismatch"); t.flush(); return
        }
        guard session.syncProvider == .s3, await session.workspaceSyncEnabled(expected),
              let cfg = await session.syncService.currentSettings(),
              let host = URL(string: cfg.endpoint)?.host,
              ["qiniucs.com","qiniu.com","qbox.me"].contains(where: { host.hasSuffix("." + $0) }) else {
          t.log("providerMismatch"); t.flush(); return
        }
        t.log("verifiedQiniu"); t.flush()
        session.model.liveTiming = true
      }
      #endif
      await session.synchronizeAfterForeground()
    }
    .overlay(alignment: .bottom) {
      if let message = session.exportError {
        HStack {
          Text(message).font(.callout)
          Button("好") { session.exportError = nil }
        }.padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14)).padding()
      }
    }
    .sheet(isPresented: $session.s3Presented) { S3WorkspaceSheet(session: session) }
    .sheet(isPresented: $session.exportPresented, onDismiss: {
      if let url = session.archiveURL { try? FileManager.default.removeItem(at: url) }
      session.archiveURL = nil
    }) {
      if let url = session.archiveURL { ArchiveExportPicker(url: url) }
    }
    .fileImporter(isPresented: $session.pickerPresented, allowedContentTypes: [.database, .data, .zip], allowsMultipleSelection: false) { result in
      switch result {
      case .success(let urls):
        guard let url = urls.first else { return }
        if url.pathExtension.lowercased() == "zip" {
          Task { await session.importArchive(url) }
          return
        }
        session.choosingWorkspace = false
        Task { await session.open(url) }
      case .failure(let error):
        if (error as NSError).code != NSUserCancelledError { session.accessError = "没有选中可用的工作空间文件。" }
      }
    }
    .alert("无法打开工作空间", isPresented: Binding(get: { session.accessError != nil }, set: { if !$0 { session.accessError = nil } })) {
      Button("好") { session.accessError = nil }
    } message: {
      Text(session.accessError ?? "")
    }
    .alert("同步", isPresented: Binding(get: { session.syncMessage != nil }, set: { if !$0 { session.syncMessage = nil } })) {
      Button("好") { session.syncMessage = nil }
    } message: { Text(session.syncMessage ?? "") }
    .alert("购买", isPresented: Binding(get: { session.purchaseError != nil }, set: { if !$0 { session.purchaseError = nil } })) {
      Button("好") { session.purchaseError = nil }
    } message: { Text(session.purchaseError ?? "") }
    .simultaneousGesture(DragGesture(minimumDistance: 0).onChanged { _ in session.noteActivity() })
    .task(id: scenePhase) {
      guard scenePhase == .active else { return }
      let monitor = NWPathMonitor()
      monitor.pathUpdateHandler = { [session] path in
        let online = path.status == .satisfied
        Task { @MainActor in await session.networkChanged(online: online) }
      }
      monitor.start(queue: DispatchQueue(label: "yishan.sync.network"))
      defer { monitor.cancel() }
      var previousStart = DispatchTime.now().uptimeNanoseconds
      while !Task.isCancelled {
        // Include request time in the interval, without starting overlapping polls.
        let elapsed = DispatchTime.now().uptimeNanoseconds - previousStart
        let delay = session.pollDelay
        if elapsed < delay {
          do { try await Task.sleep(nanoseconds: delay - elapsed) } catch { return }
        }
        previousStart = DispatchTime.now().uptimeNanoseconds
        guard !Task.isCancelled else { return }
        await session.pollForegroundWorkspace(periodic: true)
      }
    }
    .onChange(of: scenePhase) { phase in
      if phase == .active {
        Task { await session.synchronizeAfterForeground() }
      } else if phase == .background {
        Task { await session.synchronizeBeforeBackground() }
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: .yishankanbanOpenReminderCard)) { notification in
      guard let cardId = notification.userInfo?["cardId"] as? String else { return }
      let workspaceId = notification.userInfo?["workspaceId"] as? String
      Task { await session.openReminderCard(cardId, workspaceId: workspaceId) }
    }
    .onReceive(NotificationCenter.default.publisher(for: .yishankanbanRecordReminderActivity)) { notification in
      guard let values = notification.userInfo,
            let reminderId = values["reminderId"] as? String,
            let cardId = values["cardId"] as? String,
            let title = values["title"] as? String,
            let anchor = values["anchor"] as? String,
            let scheduledAt = values["scheduledAt"] as? String,
            let occurredAt = values["occurredAt"] as? String,
            let kind = values["kind"] as? String else { return }
      let input = IOSReminderActivityInput(reminderId: reminderId, cardId: cardId, title: title,
        anchor: anchor, scheduledAt: scheduledAt, occurredAt: occurredAt, kind: kind)
      Task { await session.recordReminderActivity(input, workspaceId: values["workspaceId"] as? String) }
    }
  }
}

private struct WelcomeView: View {
  @ObservedObject var session: WorkspaceSession
  @State private var local: [YishanKanbanLocalSyncWorkspace] = []
  @State private var creating = false
  @State private var name = String(localized: "个人空间")
  @State private var project = String(localized: "我的项目")
  @State private var task = ""

  private func clean(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  var body: some View {
    NavigationStack {
      List {
        Section {
          Button { creating = true } label: { Label("新建本地工作空间", image: "Nav-PlusOutlined") }
          Button { session.pickerPresented = true } label: { Label("打开文件或导入 ZIP 备份", image: "Nav-FolderOutlined") }
          if session.workspaceURL != nil {
            Button("导出当前工作空间 ZIP 备份") { Task { await session.exportArchive() } }
              .disabled(session.archiving || session.syncing)
          }
          if session.archiving { ProgressView("正在处理备份…") }
          Button { session.s3Presented = true } label: { Label("从云端导入", image: "Nav-synchronize") }
        } footer: {
          Text("已有数据库在原位置打开。ZIP 备份包含隐私数据，请妥善保管。导入后默认离线。")
        }
        NavigationLink("隐私政策") { YishanPrivacyPolicy() }
        if !local.isEmpty {
          Section("本机工作空间") {
            ForEach(local) { item in
              WorkspaceInfoLabel(details: {
                workspaceInformation(item.id, item.originDevice, item.createdAt, among: local.map(\.id))
              }, tap: {
                session.choosingWorkspace = false
                if item.databaseURL != session.workspaceURL { Task { await session.openManaged(item.databaseURL) } }
              }) {
                Label(item.name, image: "Nav-boards").foregroundStyle(.primary)
              }
            }
          }
        }
      }
      .navigationTitle("移山看板")
      .toolbar {
        if session.workspaceURL != nil {
          ToolbarItem(placement: .cancellationAction) {
            Button("返回") { session.choosingWorkspace = false }
          }
        }
      }
      .disabled(session.syncing)
      .onChange(of: session.workspaceURL) { url in
        if url != nil { session.choosingWorkspace = false }
      }
      .task(id: session.s3Presented) { local = await session.listLocalWorkspaces() }
      .sheet(isPresented: $creating) {
        NavigationStack {
          Form {
            Section("工作空间名称") { TextField("例如：个人空间", text: $name) }
            Section("第一个项目") { TextField("项目名称", text: $project) }
            Section {
              TextField("第一条任务（可选）", text: $task, axis: .vertical).lineLimit(1...4)
            } footer: { Text("任务会放入新项目的「待办」看板。") }
          }
          .navigationTitle("新建工作空间")
          .navigationBarTitleDisplayMode(.inline)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("取消") { creating = false } }
            ToolbarItem(placement: .confirmationAction) {
              Button("创建") {
                creating = false
                Task { await session.createLocal(name: clean(name), project: clean(project), task: clean(task)) }
              }.disabled(clean(name).isEmpty || clean(project).isEmpty)
            }
          }
        }
      }
    }
  }
}

private func workspaceInformation(_ id: String, _ origin: String?, _ created: String?, among ids: [String]) -> String {
  let missing = String(localized: "未记录")
  let device = (origin ?? "").components(separatedBy: CharacterSet.controlCharacters).joined()
    .trimmingCharacters(in: .whitespacesAndNewlines)
  let date = created.flatMap { value -> Date? in
    let parser = ISO8601DateFormatter()
    if let date = parser.date(from: value) { return date }
    parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return parser.date(from: value)
  }
  return [
    String(localized: "创建来源") + "  " + (device.isEmpty ? missing : String(device.prefix(64))),
    String(localized: "创建时间") + "  " + (date?.formatted(date: .numeric, time: .standard) ?? missing),
    String(localized: "空间编号") + "  " + WorkspaceOrigin.code(id, among: ids)
  ].joined(separator: "\n")
}

private struct S3WorkspaceSheet: View {
  @ObservedObject var session: WorkspaceSession
  @Environment(\.dismiss) private var dismiss
  @State private var settings = YishanKanbanS3Settings()
  @State private var workspaces: [YishanKanbanRemoteWorkspace] = []
  @State private var localWorkspaces: [YishanKanbanLocalSyncWorkspace] = []
  @State private var loading = false
  @State private var listLoad = WorkspaceListLoad()
  @State private var connectionFailed = false
  @State private var configured = false
  @State private var disconnectConfirmation = false
  private func workspaceLabel(_ id: String, _ name: String, _ device: String?) -> String {
    let local = localWorkspaces.map { ($0.id, $0.name) }
    let ids = Set(localWorkspaces.map(\.id))
    let remote = workspaces.filter { !ids.contains($0.workspaceId) }.map { ($0.workspaceId, $0.name) }
    let origin = device ?? workspaces.first(where: { $0.workspaceId == id })?.originDevice
    return WorkspaceOrigin.label(id, name: name, device: origin, among: local + remote)
  }
  @State private var renameTarget: YishanKanbanLocalSyncWorkspace?
  @State private var renameText = ""
  @State private var renameFailed = false
  @State private var workspaceToForget: YishanKanbanLocalSyncWorkspace?
  @State private var selectedProvider: YishanKanbanSyncProvider = .s3

  var body: some View {
    NavigationStack {
      Group {
        if configured {
          List {
            Section("同步服务") {
              LabeledContent("当前服务", value: session.syncProvider.title)
            }
            Section("同步状态") {
              if session.syncing {
                Label("正在同步", image: "Nav-SyncOutlined")
              } else if let message = session.lastSyncError {
                Label(message, image: "Nav-Warning")
                  .foregroundStyle(.orange)
                Button("重试") { Task { await session.syncNow() } }
              } else if let date = session.lastSyncAt {
                LabeledContent("上次成功同步", value: date.formatted(date: .abbreviated, time: .standard))
              } else {
                Text("尚未在本次启动中完成同步").foregroundStyle(.secondary)
              }
            }
            Section("本地工作空间") {
              ForEach(localWorkspaces) { workspace in
                HStack {
                  WorkspaceInfoLabel(details: {
                    let origin = workspace.originDevice ?? workspaces.first { $0.id == workspace.id }?.originDevice
                    return workspaceInformation(workspace.id, origin, workspace.createdAt,
                      among: localWorkspaces.map(\.id) + workspaces.map(\.id))
                  }, tap: { Task {
                    if session.workspaceURL != workspace.databaseURL { await session.openManaged(workspace.databaseURL) }
                    if session.workspaceURL == workspace.databaseURL { dismiss() }
                  } }) {
                    VStack(alignment: .leading, spacing: 4) {
                      Text(workspaceLabel(workspace.id, workspace.name, workspace.originDevice)).foregroundStyle(.primary)
                      Text(workspace.syncEnabled ? "与云端同步" : "仅保存在本机")
                        .font(.caption).foregroundStyle(.secondary)
                    }
                  }
                  Spacer()
                  Toggle("同步", isOn: Binding(get: { workspace.syncEnabled }, set: { enabled in
                    Task {
                      await session.setWorkspaceSyncEnabled(workspace.id, enabled: enabled)
                      await reloadLists()
                    }
                  })).labelsHidden()
                  AppMenu {
                    if session.workspaceURL == workspace.databaseURL {
                      AppMenuAction("重命名工作空间", glyph: "Nav-FormOutlined") { renameText = workspace.name; renameTarget = workspace }
                    }
                    AppMenuAction("移除本机引用", glyph: "Nav-Delete", role: .destructive) { workspaceToForget = workspace }
                  } label: {
                    Image("Nav-MoreIcon")
                  }
                }
              }
            }
            Section("远端工作空间") {
              ForEach(workspaces.filter { remote in !localWorkspaces.contains(where: { $0.id == remote.workspaceId }) }) { workspace in
                WorkspaceInfoLabel(details: {
                  workspaceInformation(workspace.id, workspace.originDevice, nil,
                    among: localWorkspaces.map(\.id) + workspaces.map(\.id))
                }, tap: { Task { await session.importRemote(workspace) } }) {
                  HStack {
                    VStack(alignment: .leading, spacing: 4) {
                      Text(workspaceLabel(workspace.id, workspace.name, workspace.originDevice)).foregroundStyle(.primary)
                      Text("仅云端 · 可拉取到本机").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image("Nav-ArrowDownOutlined")
                  }
                }.disabled(session.syncing)
              }
            }
          }
          .overlay {
            if !loading && listLoad.phase == .ready && workspaces.isEmpty && localWorkspaces.isEmpty {
              VStack(spacing: 10) {
                Image("Nav-Storage").font(.largeTitle).foregroundStyle(.secondary)
                Text("没有找到工作空间").font(.headline)
                Text("已连接 S3，但当前同步目录中没有工作空间。请先在 Mac 上完成一次同步，并确认两端使用相同的 Bucket。")
                  .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button("重新检查") { Task { await reloadLists() } }
              }.padding()
            }
          }
        } else {
          Form {
            Section("同步服务") {
              LabeledContent("同步服务", value: "S3 兼容对象存储")
            }
            Section("S3 位置") {
                TextField("Endpoint（AWS 可留空）", text: $settings.endpoint)
                  .textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Region", text: $settings.region)
                  .textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Bucket", text: $settings.bucket)
                  .textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Prefix（可留空）", text: $settings.prefix)
                  .textInputAutocapitalization(.never).autocorrectionDisabled()
                Toggle("使用 Path-style 地址", isOn: $settings.pathStyle)
            }
            Section("S3 存储凭证") {
                TextField("Access Key ID", text: $settings.accessKeyId)
                  .textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("Secret Access Key", text: $settings.secretAccessKey)
                SecureField("Session Token（可留空）", text: $settings.sessionToken)
                Text("请使用自己的存储凭证，仅授予同步目录所需权限。")
                  .font(.footnote).foregroundStyle(.secondary)
            }
          }
        }
      }
      .navigationTitle(configured ? "远端工作空间" : "配置同步")
      .navigationBarItems(leading: Button("取消") { dismiss() }, trailing: toolbarAction)
      .overlay { if loading || listLoad.phase == .loading || (session.syncing && !session.quietSyncPoll) { ProgressView() } }
      .overlay(alignment: .bottom) {
        if listLoad.phase == .failed || connectionFailed {
          HStack {
            if connectionFailed {
              Text("连接同步服务失败，请检查配置。")
              Button("好") { connectionFailed = false }
            } else {
              Text("无法读取工作空间列表。")
              Button("重试") { Task { await reloadLists() } }
            }
          }.font(.callout).padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14)).padding()
        }
      }
      .onDisappear { listLoad = WorkspaceListLoad() }
      .task {
        selectedProvider = .s3
        if let saved = await session.syncService.currentSettings() {
          settings = saved
        }
        if await session.restoreCurrentConfiguration() {
          configured = true
          await reloadLists()
        }
      }
      .confirmationDialog("确认断开\(session.syncProvider.title)", isPresented: $disconnectConfirmation,
        titleVisibility: .visible) {
          Button("断开\(session.syncProvider.title)", role: .destructive) { Task {
            listLoad = WorkspaceListLoad()
            await session.disconnectCurrentProvider()
            configured = false
            workspaces = []
            localWorkspaces = []
          } }
          Button("取消", role: .cancel) {}
        } message: {
          Text("只会断开当前同步服务并移除其本机配置，不会删除本机或云端的任何工作空间数据。")
        }
      .alert("重命名工作空间", isPresented: Binding(get: { renameTarget != nil },
        set: { if !$0 { renameTarget = nil } }), presenting: renameTarget) { workspace in
        TextField("工作空间名称", text: $renameText)
        Button("取消", role: .cancel) {}
        Button("保存") {
          let value = renameText.trimmingCharacters(in: .whitespacesAndNewlines)
          Task {
            do {
              try await session.syncService.renameLocalWorkspace(workspace, name: value)
              if session.workspaceURL == workspace.databaseURL { session.workspaceName = value }
              await reloadLists()
            } catch { renameFailed = true }
          }
        }.disabled(renameText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || renameText.count > 64)
      }
      .alert("无法重命名，请刷新工作空间列表后重试。", isPresented: $renameFailed) { Button("好") {} }
      .confirmationDialog("确认移除工作空间引用", isPresented: Binding(
        get: { workspaceToForget != nil }, set: { if !$0 { workspaceToForget = nil } }),
        titleVisibility: .visible) {
          Button("移除引用", role: .destructive) {
            guard let workspace = workspaceToForget else { return }
            workspaceToForget = nil
            Task { await session.forgetLocalWorkspace(workspace); await reloadLists() }
          }
          Button("取消", role: .cancel) { workspaceToForget = nil }
        } message: {
          if let item = workspaceToForget { Text(workspaceLabel(item.id, item.name, item.originDevice)) }
          Text("只从列表中移除，数据库文件和资源不会被删除。若云端仍有此空间，可随时重新拉取并恢复引用。")
        }
    }
  }

  @ViewBuilder private var toolbarAction: some View {
    if configured {
      AppMenu {
        AppMenuAction("切换或修改同步服务", glyph: "Nav-synchronize") { listLoad = WorkspaceListLoad(); configured = false }
        AppMenuAction(String(localized: "断开\(session.syncProvider.title)"), glyph: "Nav-Cancel", role: .destructive) { disconnectConfirmation = true }
      } label: { Image("Nav-MoreIcon") }
    } else {
      Button("连接") { Task { await connect() } }
        .disabled(loading || (selectedProvider == .s3 && (!settings.hasRequiredFields)))
    }
  }

  private func connect() async {
    connectionFailed = false
    loading = true
    defer { loading = false }
    do {
      let firstConnection = await session.syncService.currentSettings() == nil
      settings = try await session.configureS3(settings)
      configured = true
      guard await reloadLists() else { return }
      if firstConnection && localWorkspaces.isEmpty && session.workspaceURL == nil {
        let defaults = workspaces.filter { $0.defaultWorkspace == true }
        if defaults.count == 1,
           await session.syncService.hasImportableBootstrap(defaults[0].workspaceId),
           session.workspaceURL == nil, await session.listLocalWorkspaces().isEmpty {
          await session.importRemote(defaults[0])
        }
      }
    } catch {
      connectionFailed = true
    }
  }

  @discardableResult
  private func reloadLists() async -> Bool {
    let request = listLoad.begin()
    workspaces = []
    var local = await session.listLocalWorkspaces()
    if let currentURL = session.workspaceURL,
       let currentId = try? await session.currentWorkspaceId(),
       !local.contains(where: { $0.id == currentId }) {
      let enabled = await session.workspaceSyncEnabled(currentId)
      local.append(YishanKanbanLocalSyncWorkspace(id: currentId,
        name: currentURL.deletingPathExtension().lastPathComponent,
        databaseURL: currentURL, syncEnabled: enabled))
    }
    do {
      let remote = try await session.listRemoteWorkspaces()
      guard listLoad.finish(request, success: true) else { return false }
      localWorkspaces = local
      workspaces = remote
      return true
    } catch {
      guard listLoad.finish(request, success: false) else { return false }
      localWorkspaces = local
      return false
    }
  }
}
