#if canImport(CardexIOSFeatures)
import CardexIOSFeatures
#endif
#if canImport(CardexKernelContract)
import CardexKernelContract
#endif
import SwiftUI
import StoreKit
@preconcurrency import UserNotifications
import UIKit

private extension Notification.Name {
  static let cardexOpenReminderCard = Notification.Name("cardex.open-reminder-card")
}

final class CardexAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  func application(_ application: UIApplication,
                   didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    return true
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                              willPresent notification: UNNotification,
                              withCompletionHandler completionHandler:
                                @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .sound, .badge])
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                              didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    guard let cardId = response.notification.request.content.userInfo["cardId"] as? String else {
      completionHandler(); return
    }
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .cardexOpenReminderCard, object: nil,
        userInfo: ["cardId": cardId])
    }
    completionHandler()
  }
}

@main
struct CardexIOSApp: App {
  @UIApplicationDelegateAdaptor(CardexAppDelegate.self) private var appDelegate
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

  let model: CardexWorkspaceModel
  let syncService: CardexS3SyncService
  @Published var workspaceURL: URL?
  @Published var workspaceName: String?
  @Published var pickerPresented = false
  @Published var s3Presented = false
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
  private let workspaceQuotaKey = "cardex.ios.workspace-identities"
  private let lastWorkspaceKey = "cardex.ios.last-workspace"
  private var attemptedWorkspaceRestore = false
  private var workspaceGeneration: UInt64 = 0

  init() {
    let client = KernelClient(transport: EmbeddedKernelTransport())
    model = CardexWorkspaceModel(client: client)
    syncService = CardexS3SyncService(client: client)
    model.onLocalMutation = { [weak self] in await self?.scheduleAutomaticSync() }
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
      workspaceName = (try? await syncService.currentWorkspaceName()) ?? url.deletingPathExtension().lastPathComponent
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
      workspaceName = (try? await syncService.currentWorkspaceName()) ?? url.deletingLastPathComponent().lastPathComponent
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

  func importRemote(_ workspace: CardexRemoteWorkspace) async {
    syncing = true
    defer { syncing = false }
    do {
      await close()
      let identity = "remote:\(workspace.workspaceId)"
      guard canUseWorkspace(identity) else {
        accessError = "免费版最多使用 2 个工作空间。买断专业版后可解除限制。"
        return
      }
      let url = try await syncService.downloadWorkspace(workspace)
      workspaceURL = url
      accessError = nil
      await model.open(workspacePath: url.path)
      workspaceName = (try? await syncService.currentWorkspaceName()) ?? workspace.name
      _ = try await syncService.synchronize()
      await model.open(workspacePath: url.path)
      if model.errorMessage == nil {
        rememberWorkspace(identity)
        saveLastWorkspace(LastWorkspace(kind: .managed, managedId: workspace.workspaceId, bookmark: nil))
      }
      s3Presented = false
      syncMessage = "工作空间已下载并同步到本机。"
    } catch {
      accessError = (error as? LocalizedError)?.errorDescription ?? "无法从 S3 下载工作空间，请检查配置后重试。"
    }
  }

  func disconnectS3() async {
    automaticSyncTask?.cancel()
    automaticSyncTask = nil
    await syncService.disconnect()
    lastSyncAt = nil
    lastSyncError = nil
    syncMessage = "已断开 S3，本机工作空间和数据没有删除。"
  }

  func forgetLocalWorkspace(_ workspace: CardexLocalSyncWorkspace) async {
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
            let workspace = await syncService.listLocalWorkspaces().first(where: { $0.id == id }) else {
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
      guard await syncService.ensureConfiguration() else {
        if showCompletion { accessError = "请先配置 S3 同步。" }
        return
      }
      guard try await syncService.currentWorkspaceSyncEnabled() else {
        if showCompletion { syncMessage = "这个工作空间已设置为仅保存在本机。" }
        return
      }
      let changes = try await syncService.synchronize()
      guard generation == workspaceGeneration, workspaceURL == url else { return }
      if refreshWorkspace { await model.applyRemoteChanges(changes) }
      lastSyncAt = Date()
      lastSyncError = nil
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
    await refreshPurchaseStatus()
  }

  func synchronizeBeforeBackground() async {
    guard workspaceURL != nil else { return }
    automaticSyncTask?.cancel()
    automaticSyncTask = nil
    await syncNow(showCompletion: false, refreshWorkspace: false)
  }

  func refreshPurchaseStatus() async {
    var entitled = false
    for await result in Transaction.currentEntitlements {
      guard case .verified(let transaction) = result,
            transaction.productID == "com.seanran.vistask.pro",
            transaction.revocationDate == nil else { continue }
      entitled = true
    }
    purchaseIsPro = entitled
    model.isPro = entitled
    if let product = try? await Product.products(for: ["com.seanran.vistask.pro"]).first {
      purchasePrice = product.displayPrice
    }
  }

  func purchasePro() async {
    guard !purchaseBusy else { return }
    purchaseBusy = true; purchaseError = nil
    defer { purchaseBusy = false }
    do {
      guard let product = try await Product.products(for: ["com.seanran.vistask.pro"]).first else {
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
      if session.restoringWorkspace {
        VStack(spacing: 12) {
          ProgressView()
          Text("正在打开上次的工作空间").font(.footnote).foregroundStyle(.secondary)
        }
      } else if session.workspaceURL == nil {
        WelcomeView(choose: { session.pickerPresented = true }, connectS3: { session.s3Presented = true })
      } else {
        CardexWorkspaceView(model: session.model, syncing: session.syncing,
          isPro: session.purchaseIsPro, purchasePrice: session.purchasePrice,
          workspaceName: session.workspaceName,
          lastSyncAt: session.lastSyncAt, lastSyncError: session.lastSyncError,
          chooseWorkspace: { session.pickerPresented = true },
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
      await session.synchronizeAfterForeground()
    }
    .sheet(isPresented: $session.s3Presented) { S3WorkspaceSheet(session: session) }
    .fileImporter(isPresented: $session.pickerPresented, allowedContentTypes: [.database, .data], allowsMultipleSelection: false) { result in
      switch result {
      case .success(let urls):
        guard let url = urls.first else { return }
        Task { await session.open(url) }
      case .failure:
        session.accessError = "没有选中可用的工作空间文件。"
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
    .onReceive(NotificationCenter.default.publisher(for: .cardexOpenReminderCard)) { notification in
      session.pendingReminderCardId = notification.userInfo?["cardId"] as? String
    }
  }
}

private struct WelcomeView: View {
  let choose: () -> Void
  let connectS3: () -> Void

  var body: some View {
    VStack(spacing: 22) {
      Image(systemName: "rectangle.3.group")
        .font(.system(size: 54, weight: .light))
        .foregroundStyle(.tint)
      VStack(spacing: 8) {
        Text("Cardex").font(.largeTitle.bold())
        Text("选择一个 Vistask 工作空间，在 iPhone 或 iPad 上继续处理项目。")
          .multilineTextAlignment(.center)
          .foregroundStyle(.secondary)
      }
      Button(action: choose) {
        Label("选择工作空间", systemImage: "folder.badge.plus")
          .frame(maxWidth: 260)
      }
      .buttonStyle(.borderedProminent)
      Button(action: connectS3) {
        Label("从 S3 拉取工作空间", systemImage: "icloud.and.arrow.down")
          .frame(maxWidth: 260)
      }
      .buttonStyle(.bordered)
      Text("工作空间会在原位置打开，不会复制或移动。")
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
    .padding(32)
  }
}

private struct S3WorkspaceSheet: View {
  @ObservedObject var session: WorkspaceSession
  @Environment(\.dismiss) private var dismiss
  @State private var settings = CardexS3Settings()
  @State private var workspaces: [CardexRemoteWorkspace] = []
  @State private var localWorkspaces: [CardexLocalSyncWorkspace] = []
  @State private var loading = false
  @State private var configured = false
  @State private var disconnectConfirmation = false
  @State private var workspaceToForget: CardexLocalSyncWorkspace?

  var body: some View {
    NavigationStack {
      Group {
        if configured {
          List {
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
                      await session.syncService.setWorkspaceSyncEnabled(workspace.id, enabled: enabled)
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
      .navigationTitle(configured ? "远端工作空间" : "配置 S3")
      .navigationBarItems(leading: Button("取消") { dismiss() }, trailing: toolbarAction)
      .overlay { if loading || session.syncing { ProgressView() } }
      .task {
        if let saved = await session.syncService.currentSettings() {
          settings = saved
          if await session.syncService.restoreConfiguration() {
            configured = true
            await reloadLists()
          }
        }
      }
      .confirmationDialog("确认断开 S3", isPresented: $disconnectConfirmation,
        titleVisibility: .visible) {
          Button("断开 S3", role: .destructive) { Task {
            await session.disconnectS3()
            configured = false
            workspaces = []
            localWorkspaces = []
          } }
          Button("取消", role: .cancel) {}
        } message: {
          Text("只会移除本机保存的同步凭证，不会删除本机或云端的任何工作空间数据。")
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
        Button("修改 S3 配置") { configured = false }
        Button("断开 S3", role: .destructive) { disconnectConfirmation = true }
      } label: { Image(systemName: "ellipsis.circle") }
    } else {
      Button("连接") { Task { await connect() } }
        .disabled(loading || settings.region.isEmpty || settings.bucket.isEmpty
          || settings.accessKeyId.isEmpty || settings.secretAccessKey.isEmpty)
    }
  }

  private func connect() async {
    loading = true
    defer { loading = false }
    do {
      settings = try await session.syncService.configure(settings)
      configured = true
      await reloadLists()
    } catch {
      session.accessError = (error as? LocalizedError)?.errorDescription ?? "连接 S3 失败，请检查配置。"
    }
  }

  private func reloadLists() async {
    localWorkspaces = await session.syncService.listLocalWorkspaces()
    if let currentURL = session.workspaceURL,
       let currentId = try? await session.syncService.currentWorkspaceId(),
       !localWorkspaces.contains(where: { $0.id == currentId }) {
      let enabled = await session.syncService.workspaceSyncEnabled(currentId)
      localWorkspaces.append(CardexLocalSyncWorkspace(id: currentId,
        name: currentURL.deletingPathExtension().lastPathComponent,
        databaseURL: currentURL, syncEnabled: enabled))
    }
    do { workspaces = try await session.syncService.listWorkspaces() }
    catch { session.accessError = (error as? LocalizedError)?.errorDescription ?? "无法读取工作空间列表。" }
  }
}
