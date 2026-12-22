#if canImport(YishanKanbanIOSFeatures)
import YishanKanbanIOSFeatures
#endif
#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import Mobilebridge
import SwiftUI
import StoreKit
@preconcurrency import UserNotifications
import UIKit

enum YishanKanbanSyncProvider: String, CaseIterable, Identifiable {
  case iCloud = "icloud"
  case s3
  var id: String { rawValue }
  var title: String { self == .iCloud ? "iCloud" : "S3" }
}

enum YishanKanbanSyncProviderError: LocalizedError {
  case unavailable(YishanKanbanSyncProvider)
  case workspaceBound(existing: YishanKanbanSyncProvider, requested: YishanKanbanSyncProvider)

  var errorDescription: String? {
    switch self {
    case .unavailable(.iCloud):
      return "当前版本暂未开放 iCloud 同步，请使用 S3 对象存储。"
    case .unavailable(let provider):
      return "当前版本暂时无法使用 \(provider.title) 同步。"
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
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    let request = response.notification.request
    guard let cardId = request.content.userInfo["cardId"] as? String else {
      completionHandler(); return
    }
    Self.postReminderActivity(content: request.content, kind: "delivered")
    if response.actionIdentifier == YishanKanbanReminderNotification.snooze10 {
      guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
        completionHandler(); return
      }
      let nextDate = Date().addingTimeInterval(10 * 60)
      var info = content.userInfo
      info["scheduledAt"] = ISO8601DateFormatter().string(from: nextDate)
      info["reminderId"] = "\(request.identifier).snooze.\(Int(nextDate.timeIntervalSince1970))"
      content.userInfo = info
      center.add(UNNotificationRequest(identifier: request.identifier, content: content,
        trigger: UNTimeIntervalNotificationTrigger(timeInterval: 10 * 60, repeats: false)))
      Self.postReminderActivity(content: content, kind: "snoozed")
      completionHandler()
      return
    }
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .yishankanbanOpenReminderCard, object: nil,
        userInfo: ["cardId": cardId,
          "workspaceId": request.content.userInfo["workspaceId"] as? String ?? ""])
    }
    completionHandler()
  }

  nonisolated private static func postReminderActivity(content: UNNotificationContent, kind: String) {
    var info = content.userInfo
    info["kind"] = kind
    info["occurredAt"] = ISO8601DateFormatter().string(from: Date())
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .yishankanbanRecordReminderActivity, object: nil, userInfo: info)
    }
  }
}

@main
struct YishanKanbanIOSApp: App {
  @UIApplicationDelegateAdaptor(YishanKanbanAppDelegate.self) private var appDelegate
  @StateObject private var session = WorkspaceSession()

  var body: some Scene {
    WindowGroup {
      RootView(session: session)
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
  let syncService: YishanKanbanS3SyncService
  @Published var workspaceURL: URL?
  @Published var workspaceName: String?
  @Published var pickerPresented = false
  @Published var choosingWorkspace = false
  @Published var s3Presented = false
  @Published var syncProvider: YishanKanbanSyncProvider
  @Published var syncing = false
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
  private var automaticSyncTask: Task<Void, Never>?
  private var syncRequestedWhileRunning = false
  private var queuedSyncNeedsRefresh = false
  private var queuedSyncShowsCompletion = false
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
    syncService = YishanKanbanS3SyncService(client: client)
    // iCloud remains implemented for a future release, but is intentionally
    // dormant in the current product. Never restore a stale iCloud selection.
    syncProvider = .s3
    UserDefaults.standard.set(YishanKanbanSyncProvider.s3.rawValue, forKey: "yishankanban.sync.provider")
    model.onLocalMutation = { [weak self] in await self?.scheduleAutomaticSync() }
    pendingReminderActivities = Self.loadPendingReminderActivities(key: pendingReminderActivityKey)
    Task { await refreshPurchaseStatus() }
  }

  func open(_ url: URL, rememberAsLast: Bool = true) async {
    await close()
    let identity = workspaceIdentity(url)
    guard canUseWorkspace(identity) else {
      accessError = "免费版最多使用 2 个工作空间。买断专业版后可解除限制。"
      return
    }
    guard url.startAccessingSecurityScopedResource() else {
      accessError = "无法访问这个工作空间。请在“文件”中重新选择它。"
      return
    }
    scopedURL = url
    workspaceURL = url
    accessError = nil
    await model.open(workspacePath: url.path)
    if model.errorMessage == nil {
      await rememberReminderWorkspace(url: url)
      await flushPendingReminderActivities()
      await restoreBoundProviderForCurrentWorkspace()
      workspaceName = (try? await currentWorkspaceName()) ?? url.deletingPathExtension().lastPathComponent
      rememberWorkspace(identity)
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
    guard !creatingWorkspace, !syncing else { return }
    let id = UUID().uuidString.lowercased()
    guard canUseWorkspace("remote:" + id) else {
      accessError = "免费版最多使用 2 个工作空间。买断专业版后可解除限制。"
      return
    }
    creatingWorkspace = true
    defer { creatingWorkspace = false }
    do {
      let url = try await syncService.createLocalWorkspace(id: id, name: name) {
        MobilebridgeCreateLocalWorkspace($0, $1, $2)
      }
      choosingWorkspace = false
      await openManaged(url)
      guard workspaceURL == url else {
        accessError = "工作空间已保存在本机，请从本地列表重新打开。"
        return
      }
      guard await model.createProject(title: project), await model.createKanban(title: "待办") else { return }
      if !task.isEmpty { _ = await model.addTask(title: task) }
    } catch {
      accessError = "创建失败，请检查本机剩余空间后重试。"
    }
  }

  func openManaged(_ url: URL, rememberAsLast: Bool = true) async {
    await close()
    let identity = "remote:\(url.deletingLastPathComponent().lastPathComponent)"
    guard canUseWorkspace(identity) else {
      accessError = "免费版最多使用 2 个工作空间。买断专业版后可解除限制。"
      return
    }
    workspaceURL = url
    accessError = nil
    await model.open(workspacePath: url.path)
    if model.errorMessage == nil {
      await flushPendingReminderActivities()
      await restoreBoundProviderForCurrentWorkspace()
      workspaceName = (try? await currentWorkspaceName()) ?? url.deletingLastPathComponent().lastPathComponent
      rememberWorkspace(identity)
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
    syncing = true
    defer { syncing = false }
    do {
      await close()
      let identity = "remote:\(workspace.workspaceId)"
      guard canUseWorkspace(identity) else {
        accessError = "免费版最多使用 2 个工作空间。买断专业版后可解除限制。"
        return
      }
      let url = try await downloadWorkspace(workspace)
      workspaceURL = url
      accessError = nil
      await model.open(workspacePath: url.path)
      workspaceName = (try? await currentWorkspaceName()) ?? workspace.name
      _ = try await synchronizeWithProvider()
      try await bindCurrentWorkspace(to: syncProvider)
      await model.open(workspacePath: url.path)
      if model.errorMessage == nil {
        await flushPendingReminderActivities()
        rememberWorkspace(identity)
        saveLastWorkspace(LastWorkspace(kind: .managed, managedId: workspace.workspaceId, bookmark: nil))
      }
      s3Presented = false
      syncMessage = "工作空间已下载并同步到本机。"
    } catch {
      accessError = (error as? LocalizedError)?.errorDescription ?? "无法从云端下载工作空间，请检查同步配置后重试。"
    }
  }

  func selectSyncProvider(_ provider: YishanKanbanSyncProvider) {
    syncProvider = provider
    UserDefaults.standard.set(provider.rawValue, forKey: "yishankanban.sync.provider")
  }

  func recordReminderActivity(_ input: IOSReminderActivityInput, workspaceId: String?) async {
    let targetId = workspaceId?.isEmpty == false ? workspaceId : nil
    let currentId = workspaceURL == nil ? nil : try? await currentWorkspaceId()
    guard workspaceURL != nil, model.errorMessage == nil,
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
    "\(item.workspaceId ?? "legacy"):\(item.input.reminderId):\(item.input.kind)"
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
        await openManaged(managed.databaseURL)
      } else if let bookmark = UserDefaults.standard.data(forKey: reminderBookmarkKey(workspaceId)) {
        var stale = false
        if let url = try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
                              relativeTo: nil, bookmarkDataIsStale: &stale), !stale {
          await open(url)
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
    automaticSyncTask?.cancel(); automaticSyncTask = nil
    await syncService.disconnect()
    lastSyncAt = nil; lastSyncError = nil
    syncMessage = "已断开\(syncProvider.title)，本机工作空间和数据没有删除。"
  }

  func forgetLocalWorkspace(_ workspace: YishanKanbanLocalSyncWorkspace) async {
    if workspaceURL == workspace.databaseURL {
      await close()
      clearLastWorkspaceIfManaged(workspace.id)
    }
    await syncService.forgetLocalWorkspace(workspace.id)
    syncMessage = "已移除工作空间引用，原数据库文件仍保留在本机。"
  }

  func restoreLastWorkspaceIfNeeded() async {
    guard !attemptedWorkspaceRestore else { return }
    attemptedWorkspaceRestore = true
    defer { restoringWorkspace = false }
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

  func syncNow(showCompletion: Bool = true, refreshWorkspace: Bool = true) async {
    guard let url = workspaceURL else { return }
    let generation = workspaceGeneration
    guard !syncing else {
      syncRequestedWhileRunning = true
      queuedSyncNeedsRefresh = queuedSyncNeedsRefresh || refreshWorkspace
      queuedSyncShowsCompletion = queuedSyncShowsCompletion || showCompletion
      return
    }
    syncing = true
    defer {
      syncing = false
      if syncRequestedWhileRunning {
        let needsRefresh = queuedSyncNeedsRefresh
        let showsCompletion = queuedSyncShowsCompletion
        syncRequestedWhileRunning = false
        queuedSyncNeedsRefresh = false
        queuedSyncShowsCompletion = false
        Task { [weak self] in
          await self?.syncNow(showCompletion: showsCompletion, refreshWorkspace: needsRefresh)
        }
      }
    }
    do {
      guard await ensureSyncConfiguration() else {
        if showCompletion { accessError = "请先配置\(syncProvider.title) 同步。" }
        return
      }
      guard try await currentWorkspaceSyncEnabled() else {
        if showCompletion { syncMessage = "这个工作空间已设置为仅保存在本机。" }
        return
      }
      let changes = try await synchronizeWithProvider()
      guard generation == workspaceGeneration, workspaceURL == url else { return }
      if refreshWorkspace { await model.applyRemoteChanges(changes) }
      lastSyncAt = Date()
      lastSyncError = nil
      try await bindCurrentWorkspace(to: syncProvider)
      if showCompletion { syncMessage = "同步完成。" }
    } catch {
      if error is CancellationError || generation != workspaceGeneration { return }
      lastSyncError = (error as? LocalizedError)?.errorDescription ?? "同步失败，请稍后重试。"
      await syncService.recordRuntimeFailure(lastSyncError ?? "同步失败")
      if showCompletion {
        accessError = lastSyncError
      }
    }
  }

  func scheduleAutomaticSync() async {
    automaticSyncTask?.cancel()
    automaticSyncTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 800_000_000)
      guard !Task.isCancelled else { return }
      guard let self else { return }
      for delay in [UInt64(0), 2_000_000_000, 8_000_000_000] {
        if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
        guard !Task.isCancelled else { return }
        await self.syncNow(showCompletion: false, refreshWorkspace: false)
        if self.lastSyncError == nil { return }
      }
    }
  }

  func synchronizeAfterForeground() async {
    guard workspaceURL != nil, !syncing else { return }
    await syncNow(showCompletion: false, refreshWorkspace: true)
    await model.replenishPendingReminders()
    await reconcileDeliveredReminderActivity()
    await refreshPurchaseStatus()
  }

  func synchronizeBeforeBackground() async {
    guard workspaceURL != nil else { return }
    automaticSyncTask?.cancel()
    automaticSyncTask = nil
    await syncNow(showCompletion: false, refreshWorkspace: false)
  }

  func configureICloud() async throws {
    throw YishanKanbanSyncProviderError.unavailable(.iCloud)
  }

  func configureS3(_ settings: YishanKanbanS3Settings) async throws -> YishanKanbanS3Settings {
    try await validateCurrentWorkspaceProvider(.s3)
    let resolved = try await syncService.configure(settings)
    selectSyncProvider(.s3)
    return resolved
  }

  func restoreCurrentConfiguration() async -> Bool {
    return await syncService.restoreConfiguration()
  }

  func listRemoteWorkspaces() async throws -> [YishanKanbanRemoteWorkspace] {
    return try await syncService.listWorkspaces()
  }

  func listLocalWorkspaces() async -> [YishanKanbanLocalSyncWorkspace] {
    return await syncService.listLocalWorkspaces()
  }

  func setWorkspaceSyncEnabled(_ id: String, enabled: Bool) async {
    await syncService.setWorkspaceSyncEnabled(id, enabled: enabled)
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
    return try await syncService.synchronize()
  }


  private func validateCurrentWorkspaceProvider(_ requested: YishanKanbanSyncProvider) async throws {
    guard workspaceURL != nil, let workspaceId = try? await currentWorkspaceId() else { return }
    let key = workspaceProviderKeyPrefix + workspaceId
    guard let raw = UserDefaults.standard.string(forKey: key),
          let existing = YishanKanbanSyncProvider(rawValue: raw), existing != requested else { return }
    // Existing iCloud bindings came from prerelease builds. Allow S3 to replace
    // them after the first successful sync instead of trapping the workspace.
    if existing == .iCloud && requested == .s3 { return }
    throw YishanKanbanSyncProviderError.workspaceBound(existing: existing, requested: requested)
  }

  private func bindCurrentWorkspace(to provider: YishanKanbanSyncProvider) async throws {
    guard workspaceURL != nil else { return }
    let workspaceId = try await currentWorkspaceId()
    UserDefaults.standard.set(provider.rawValue, forKey: workspaceProviderKeyPrefix + workspaceId)
  }

  private func restoreBoundProviderForCurrentWorkspace() async {
    // Do not restore dormant iCloud bindings. The value is kept intact until a
    // successful S3 sync replaces it, so a future migration can still inspect it.
    selectSyncProvider(.s3)
  }

  func refreshPurchaseStatus() async {
    var entitled = false
    for await result in Transaction.currentEntitlements {
      guard case .verified(let transaction) = result,
            transaction.productID == "com.seanran.yishankanban.pro",
            transaction.revocationDate == nil else { continue }
      entitled = true
    }
    purchaseIsPro = entitled
    model.isPro = entitled
    if let product = try? await Product.products(for: ["com.seanran.yishankanban.pro"]).first {
      purchasePrice = product.displayPrice
    }
  }

  func purchasePro() async {
    guard !purchaseBusy else { return }
    purchaseBusy = true; purchaseError = nil
    defer { purchaseBusy = false }
    do {
      guard let product = try await Product.products(for: ["com.seanran.yishankanban.pro"]).first else {
        purchaseError = "暂时无法读取专业版商品，请检查 App Store Connect 配置。"
        return
      }
      switch try await product.purchase() {
      case .success(let verification):
        guard case .verified(let transaction) = verification else {
          purchaseError = "购买凭证未通过 Apple 验证。"; return
        }
        await transaction.finish()
        await refreshPurchaseStatus()
      case .pending: purchaseError = "购买正在等待 Apple 批准。"
      case .userCancelled: break
      @unknown default: break
      }
    } catch { purchaseError = error.localizedDescription }
  }

  func restorePurchases() async {
    guard !purchaseBusy else { return }
    purchaseBusy = true; purchaseError = nil
    defer { purchaseBusy = false }
    do {
      try await AppStore.sync()
      await refreshPurchaseStatus()
      if !purchaseIsPro { purchaseError = "没有找到可恢复的专业版购买。" }
    } catch { purchaseError = error.localizedDescription }
  }

  private func workspaceIdentity(_ url: URL) -> String {
    if let resource = try? url.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier {
      return "file:\(String(describing: resource))"
    }
    return "path:\(url.standardizedFileURL.path)"
  }

  private func canUseWorkspace(_ identity: String) -> Bool {
    if purchaseIsPro { return true }
    let identities = UserDefaults.standard.stringArray(forKey: workspaceQuotaKey) ?? []
    return identities.contains(identity) || identities.count < 2
  }

  private func rememberWorkspace(_ identity: String) {
    var identities = UserDefaults.standard.stringArray(forKey: workspaceQuotaKey) ?? []
    guard !identities.contains(identity) else { return }
    identities.append(identity)
    UserDefaults.standard.set(identities, forKey: workspaceQuotaKey)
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

private struct RootView: View {
  @ObservedObject var session: WorkspaceSession
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    Group {
      if session.restoringWorkspace || session.creatingWorkspace {
        VStack(spacing: 12) {
          ProgressView()
          Text(session.creatingWorkspace ? "正在创建工作空间" : "正在打开上次的工作空间").font(.footnote).foregroundStyle(.secondary)
        }
      } else if session.workspaceURL == nil || session.choosingWorkspace {
        WelcomeView(session: session)
      } else {
        YishanKanbanWorkspaceView(model: session.model, syncing: session.syncing,
          isPro: session.purchaseIsPro, purchasePrice: session.purchasePrice,
          workspaceName: session.workspaceName,
          lastSyncAt: session.lastSyncAt, lastSyncError: session.lastSyncError,
          chooseWorkspace: { session.choosingWorkspace = true },
          openSyncSettings: { session.s3Presented = true },
          synchronize: { Task { await session.syncNow() } },
          refreshFromCloud: { await session.syncNow(showCompletion: false, refreshWorkspace: true) },
          purchasePro: { Task { await session.purchasePro() } },
          restorePurchases: { Task { await session.restorePurchases() } },
          notificationCardId: $session.pendingReminderCardId)
      }
    }
    .task {
      await session.restoreLastWorkspaceIfNeeded()
      #if YISHAN_SMOKE && targetEnvironment(simulator)
      if ProcessInfo.processInfo.arguments.contains("-CreateTestWorkspace"), session.workspaceURL == nil,
         await session.listLocalWorkspaces().isEmpty {
        await session.createLocal(name: "个人空间", project: "本周计划", task: "整理项目资料")
        if let value = ProcessInfo.processInfo.environment["YISHAN_TEST_PORT"], let port = UInt16(value),
           session.workspaceURL != nil {
          do {
            try await session.syncService.useLoopbackStore(port: port)
            let changes = try await session.syncService.synchronize()
            await session.model.applyRemoteChanges(changes)
            guard session.model.kanbans.first(where: { $0.id == session.model.selectedKanbanId })?.cardCount == 9 else {
              session.accessError = "联调看板计数不一致。"
              return
            }
          } catch { session.accessError = "本地联调失败，请检查测试服务。" }
        }
      }
      #endif
      await session.synchronizeAfterForeground()
    }
    .sheet(isPresented: $session.s3Presented) { S3WorkspaceSheet(session: session) }
    .fileImporter(isPresented: $session.pickerPresented, allowedContentTypes: [.database, .data], allowsMultipleSelection: false) { result in
      switch result {
      case .success(let urls):
        guard let url = urls.first else { return }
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
  @State private var name = "个人空间"
  @State private var project = "我的项目"
  @State private var task = ""

  private func clean(_ text: String) -> String {
    text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  var body: some View {
    NavigationStack {
      List {
        Section {
          Button { creating = true } label: { Label("新建本地工作空间", systemImage: "plus.circle.fill") }
          Button { session.pickerPresented = true } label: { Label("打开已有文件", systemImage: "folder") }
          Button { session.s3Presented = true } label: { Label("从云端导入", systemImage: "icloud.and.arrow.down") }
        } footer: {
          Text("新建的工作空间仅保存在本机。已有文件会在原位置打开。")
        }
        if !local.isEmpty {
          Section("本机工作空间") {
            ForEach(local) { item in
              Button {
                session.choosingWorkspace = false
                if item.databaseURL != session.workspaceURL { Task { await session.openManaged(item.databaseURL) } }
              } label: {
                Label(item.name, systemImage: "rectangle.3.group").foregroundStyle(.primary)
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

private struct S3WorkspaceSheet: View {
  @ObservedObject var session: WorkspaceSession
  @Environment(\.dismiss) private var dismiss
  @State private var settings = YishanKanbanS3Settings()
  @State private var workspaces: [YishanKanbanRemoteWorkspace] = []
  @State private var localWorkspaces: [YishanKanbanLocalSyncWorkspace] = []
  @State private var loading = false
  @State private var configured = false
  @State private var disconnectConfirmation = false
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
                Label("正在同步", systemImage: "arrow.triangle.2.circlepath")
              } else if let message = session.lastSyncError {
                Label(message, systemImage: "exclamationmark.triangle")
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
                  Button { Task {
                    if session.workspaceURL != workspace.databaseURL { await session.openManaged(workspace.databaseURL) }
                    dismiss()
                  } } label: {
                    VStack(alignment: .leading, spacing: 4) {
                      Text(workspace.name).foregroundStyle(.primary)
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
                  Menu {
                    Button("移除本机引用", role: .destructive) { workspaceToForget = workspace }
                  } label: {
                    Image(systemName: "ellipsis.circle")
                  }
                }
              }
            }
            Section("远端工作空间") {
              ForEach(workspaces.filter { remote in !localWorkspaces.contains(where: { $0.id == remote.workspaceId }) }) { workspace in
                Button { Task { await session.importRemote(workspace) } } label: {
                  HStack {
                    VStack(alignment: .leading, spacing: 4) {
                      Text(workspace.name).foregroundStyle(.primary)
                      Text("仅云端 · 可拉取到本机").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "arrow.down.circle")
                  }
                }.disabled(session.syncing)
              }
            }
          }
          .overlay {
            if !loading && workspaces.isEmpty && localWorkspaces.isEmpty {
              VStack(spacing: 10) {
                Image(systemName: "externaldrive").font(.largeTitle).foregroundStyle(.secondary)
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
            Section("测试凭证") {
                TextField("Access Key ID", text: $settings.accessKeyId)
                  .textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("Secret Access Key", text: $settings.secretAccessKey)
                SecureField("Session Token（可留空）", text: $settings.sessionToken)
                Text("正式商业版本将由鉴权服务签发短期凭证，不会要求用户填写永久密钥。")
                  .font(.footnote).foregroundStyle(.secondary)
            }
          }
        }
      }
      .navigationTitle(configured ? "远端工作空间" : "配置同步")
      .navigationBarItems(leading: Button("取消") { dismiss() }, trailing: toolbarAction)
      .overlay { if loading || session.syncing { ProgressView() } }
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
            await session.disconnectCurrentProvider()
            configured = false
            workspaces = []
            localWorkspaces = []
          } }
          Button("取消", role: .cancel) {}
        } message: {
          Text("只会断开当前同步服务并移除其本机配置，不会删除本机或云端的任何工作空间数据。")
        }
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
          Text("只从列表中移除，数据库文件和资源不会被删除。若云端仍有此空间，可随时重新拉取并恢复引用。")
        }
    }
  }

  @ViewBuilder private var toolbarAction: some View {
    if configured {
      Menu {
        Button("切换或修改同步服务") { configured = false }
        Button("断开\(session.syncProvider.title)", role: .destructive) { disconnectConfirmation = true }
      } label: { Image(systemName: "ellipsis.circle") }
    } else {
      Button("连接") { Task { await connect() } }
        .disabled(loading || (selectedProvider == .s3 && (settings.region.isEmpty || settings.bucket.isEmpty
          || settings.accessKeyId.isEmpty || settings.secretAccessKey.isEmpty)))
    }
  }

  private func connect() async {
    loading = true
    defer { loading = false }
    do {
      settings = try await session.configureS3(settings)
      configured = true
      await reloadLists()
    } catch {
      session.accessError = (error as? LocalizedError)?.errorDescription ?? "连接同步服务失败，请检查配置。"
    }
  }

  private func reloadLists() async {
    localWorkspaces = await session.listLocalWorkspaces()
    if let currentURL = session.workspaceURL,
       let currentId = try? await session.currentWorkspaceId(),
       !localWorkspaces.contains(where: { $0.id == currentId }) {
      let enabled = await session.workspaceSyncEnabled(currentId)
      localWorkspaces.append(YishanKanbanLocalSyncWorkspace(id: currentId,
        name: currentURL.deletingPathExtension().lastPathComponent,
        databaseURL: currentURL, syncEnabled: enabled))
    }
    do { workspaces = try await session.listRemoteWorkspaces() }
    catch { session.accessError = (error as? LocalizedError)?.errorDescription ?? "无法读取工作空间列表。" }
  }
}
