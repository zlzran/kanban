import CryptoKit
import Foundation

public enum YishanKanbanICloudSyncError: LocalizedError {
  case unavailable
  case noBootstrap
  case corruptBootstrap
  case malformedRemoteData
  case remoteChanged

  public var errorDescription: String? {
    switch self {
    case .unavailable: return "iCloud 暂时不可用，请检查系统设置中的 iCloud 账户。"
    case .noBootstrap: return "这个远程工作空间还没有可供新设备下载的快照。请先在 Mac 上完成一次同步。"
    case .corruptBootstrap: return "iCloud 工作空间快照校验失败，请重新同步后再试。"
    case .malformedRemoteData: return "iCloud 中的同步数据格式不正确，请更新应用后重试。"
    case .remoteChanged: return "iCloud 同步数据正在变化，请稍后重试。"
    }
  }
}

/// iOS CloudKit transport for the same immutable Kernel change-pack protocol
/// used by macOS and S3. The live SQLite database remains local authority.
public actor YishanKanbanICloudSyncService {
  private let client: KernelClient
  private let store: YishanKanbanCloudKitStore
  private let fileManager = FileManager.default
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()
  private var activeWorkspaceURL: URL?
  public let deviceId: String

  public init(client: KernelClient, store: YishanKanbanCloudKitStore = YishanKanbanCloudKitStore()) {
    self.client = client
    self.store = store
    let key = "yishankanban.icloud.device-id"
    if let saved = UserDefaults.standard.string(forKey: key), Self.isSafeId(saved) {
      deviceId = saved
    } else {
      let created = UUID().uuidString.lowercased()
      UserDefaults.standard.set(created, forKey: key)
      deviceId = created
    }
  }

  public func configure() async throws {
    guard await store.accountAvailability() == .available else { throw YishanKanbanICloudSyncError.unavailable }
    UserDefaults.standard.set(true, forKey: "yishankanban.icloud.configured")
  }

  public func restoreConfiguration() async -> Bool {
    guard UserDefaults.standard.bool(forKey: "yishankanban.icloud.configured"),
          await store.accountAvailability() == .available else { return false }
    return true
  }

  public func ensureConfiguration() async -> Bool {
    await restoreConfiguration()
  }

  public func disconnect() {
    UserDefaults.standard.removeObject(forKey: "yishankanban.icloud.configured")
  }

  public func recordRuntimeFailure(_ message: String) async {
    try? await client.recordSyncRuntimeStatus(message: message)
  }

  public func setActiveWorkspace(_ databaseURL: URL?) {
    activeWorkspaceURL = databaseURL
  }

  public func listWorkspaces() async throws -> [YishanKanbanRemoteWorkspace] {
    try await store.listWorkspaces().map {
      YishanKanbanRemoteWorkspace(workspaceId: $0.id, name: $0.name,
        updatedAt: ISO8601DateFormatter().string(from: $0.updatedAt))
    }
  }

  public func downloadWorkspace(_ remote: YishanKanbanRemoteWorkspace) async throws -> URL {
    guard Self.isSafeId(remote.workspaceId) else { throw YishanKanbanICloudSyncError.malformedRemoteData }
    let folder = try managedWorkspaceRoot().appendingPathComponent(remote.workspaceId, isDirectory: true)
    let destination = folder.appendingPathComponent("data.sqlite")
    if fileManager.fileExists(atPath: destination.path) {
      restoreLocalWorkspaceReference(remote.workspaceId)
      setWorkspaceSyncEnabled(remote.workspaceId, enabled: true)
      return destination
    }
    try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
    let temporary = folder.appendingPathComponent("data.sqlite.download")
    defer { try? fileManager.removeItem(at: temporary) }
    guard let bootstrap = try await store.downloadLatestBootstrap(workspaceId: remote.workspaceId,
      destinationURL: temporary) else { throw YishanKanbanICloudSyncError.noBootstrap }
    let bytes = try Data(contentsOf: temporary, options: .mappedIfSafe)
    guard bytes.count == Int(bootstrap.byteLength), Self.sha256(bytes) == bootstrap.sha256.lowercased() else {
      throw YishanKanbanICloudSyncError.corruptBootstrap
    }
    let through = try decoder.decode([String: Int64].self, from: bootstrap.throughData)
    guard through.allSatisfy({ Self.isSafeId($0.key) && $0.value >= 0 }) else {
      throw YishanKanbanICloudSyncError.malformedRemoteData
    }
    try fileManager.moveItem(at: temporary, to: destination)
    let metadata = WorkspaceMetadata(version: 1, id: remote.workspaceId, name: remote.name,
      createdAt: ISO8601DateFormatter().string(from: bootstrap.createdAt),
      lastOpenedAt: ISO8601DateFormatter().string(from: Date()))
    try encoder.encode(metadata).write(to: folder.appendingPathComponent("workspace.json"), options: .atomic)
    let cursor = CloudCursor(version: 1, token: nil, sequences: through)
    UserDefaults.standard.set(try encoder.encode(cursor), forKey: bootstrapCursorKey(remote.workspaceId))
    restoreLocalWorkspaceReference(remote.workspaceId)
    setWorkspaceSyncEnabled(remote.workspaceId, enabled: true)
    try await downloadMissingAttachments(workspaceId: remote.workspaceId, workspaceFolder: folder)
    return destination
  }

  public func listLocalWorkspaces() -> [YishanKanbanLocalSyncWorkspace] {
    guard let root = try? managedWorkspaceRoot(),
          let folders = try? fileManager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]) else { return [] }
    let ignored = ignoredWorkspaceIds()
    return folders.compactMap { folder in
      let database = folder.appendingPathComponent("data.sqlite")
      let metadataURL = folder.appendingPathComponent("workspace.json")
      guard fileManager.fileExists(atPath: database.path),
            let data = try? Data(contentsOf: metadataURL),
            let metadata = try? decoder.decode(WorkspaceMetadata.self, from: data),
            Self.isSafeId(metadata.id), !ignored.contains(metadata.id) else { return nil }
      return YishanKanbanLocalSyncWorkspace(id: metadata.id, name: metadata.name, databaseURL: database,
        syncEnabled: workspaceSyncEnabled(metadata.id))
    }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  public func forgetLocalWorkspace(_ workspaceId: String) {
    guard Self.isSafeId(workspaceId) else { return }
    var ignored = ignoredWorkspaceIds(); ignored.insert(workspaceId)
    UserDefaults.standard.set(Array(ignored).sorted(), forKey: "yishankanban.icloud.ignored-workspaces")
  }

  public func setWorkspaceSyncEnabled(_ workspaceId: String, enabled: Bool) {
    guard Self.isSafeId(workspaceId) else { return }
    UserDefaults.standard.set(enabled, forKey: "yishankanban.icloud.workspace-enabled.\(workspaceId)")
  }

  public func workspaceSyncEnabled(_ workspaceId: String) -> Bool {
    guard Self.isSafeId(workspaceId) else { return false }
    let key = "yishankanban.icloud.workspace-enabled.\(workspaceId)"
    return UserDefaults.standard.object(forKey: key) == nil ? true : UserDefaults.standard.bool(forKey: key)
  }

  public func currentWorkspaceSyncEnabled() async throws -> Bool {
    workspaceSyncEnabled(try await client.syncIdentity().workspaceId)
  }
  public func currentWorkspaceId() async throws -> String { try await client.syncIdentity().workspaceId }
  public func currentWorkspaceName() async throws -> String? { try await client.syncIdentity().workspaceName }

  public func synchronize(maxTurns: Int = 100) async throws -> [SyncEntityChange] {
    try Task.checkCancellation()
    var appliedChanges: [SyncEntityChange] = []
    let initialIdentity = try await client.syncIdentity()
    let bootstrapData = UserDefaults.standard.data(forKey: bootstrapCursorKey(initialIdentity.workspaceId))
    let bootstrapCursor = bootstrapData.flatMap { String(data: $0, encoding: .utf8) }
    try await client.adoptSyncReplica(deviceId, pullCursor: bootstrapCursor)
    if bootstrapData != nil { UserDefaults.standard.removeObject(forKey: bootstrapCursorKey(initialIdentity.workspaceId)) }
    _ = try await store.prepareWorkspace(id: initialIdentity.workspaceId,
      name: initialIdentity.workspaceName ?? initialIdentity.workspaceId)
    try await store.ensureWorkspaceSubscription(workspaceId: initialIdentity.workspaceId)
    for _ in 0..<maxTurns {
      try Task.checkCancellation()
      try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
      let identity = try await client.syncIdentity()
      let pending = try await client.pendingSyncOperations(limit: 100)
      if !pending.isEmpty { try await push(pending, identity: identity) }
      let pulled = try await pull(identity: identity, cursor: try await client.syncCursor())
      try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
      if !pulled.changes.isEmpty || pulled.nextCursor != nil { try await client.stageRemoteSyncBatch(pulled) }
      var remaining = false
      repeat {
        let applied = try await client.applyStagedCoreSync(limit: 100)
        appliedChanges.append(contentsOf: applied.changes)
        remaining = applied.remaining
      } while remaining
      if !pulled.hasMore && pending.count < 100 {
        let root: URL
        if let activeWorkspaceURL { root = activeWorkspaceURL.deletingLastPathComponent() }
        else { root = try managedWorkspaceRoot().appendingPathComponent(identity.workspaceId, isDirectory: true) }
        try await downloadMissingAttachments(workspaceId: identity.workspaceId, workspaceFolder: root)
        try await client.recordSyncRuntimeStatus(message: nil)
        return appliedChanges
      }
    }
    throw YishanKanbanICloudSyncError.remoteChanged
  }

  private func push(_ operations: [SyncOperation], identity: SyncIdentity) async throws {
    let heads = try await store.deviceHeads(workspaceId: identity.workspaceId)
    let sequence = (heads.first(where: { $0.deviceId == deviceId })?.latestSequence ?? 0) + 1
    let createdAt = Date()
    let milliseconds = Int64(createdAt.timeIntervalSince1970 * 1_000)
    let packed = operations.enumerated().map { index, operation in
      PackedOperation(operation: operation,
        syncRevision: max(operation.baseRevision + 1, milliseconds * 100 + Int64(index)))
    }
    let pack = ChangePack(version: 1, workspaceId: identity.workspaceId, deviceId: deviceId,
      sequence: sequence, createdAt: ISO8601DateFormatter().string(from: createdAt), operations: packed)
    let payload = try encoder.encode(pack)
    try await uploadReferencedAttachments(workspaceId: identity.workspaceId, operations: operations)
    try await store.commitChangePack(YishanKanbanCloudChangePack(workspaceId: identity.workspaceId,
      deviceId: deviceId, sequence: sequence, createdAt: createdAt, payload: payload, sha256: Self.sha256(payload)))
    try await ensureWorkspaceIdentity(identity.workspaceId)
    for operation in packed {
      try await client.acknowledgeSyncOperation(id: operation.operationId, revision: operation.syncRevision)
    }
  }

  private func pull(identity: SyncIdentity, cursor: String?) async throws -> SyncPullBatch {
    var position = Self.parseCursor(cursor)
    for _ in 0..<100 {
      let token = position.token.flatMap { Data(base64Encoded: $0) }
      let page = try await store.fetchWorkspaceChanges(workspaceId: identity.workspaceId, since: token, limit: 1)
      position.token = page.tokenData.base64EncodedString()
      if let remote = page.packs.first(where: { $0.deviceId != deviceId &&
        $0.sequence > (position.sequences[$0.deviceId] ?? 0) }) {
        guard Self.sha256(remote.payload) == remote.sha256.lowercased(),
              let pack = try? decoder.decode(ChangePack.self, from: remote.payload),
              pack.version == 1, pack.workspaceId == identity.workspaceId,
              pack.deviceId == remote.deviceId, pack.sequence == remote.sequence,
              pack.operations.count <= 500 else { throw YishanKanbanICloudSyncError.malformedRemoteData }
        position.sequences[pack.deviceId] = max(position.sequences[pack.deviceId] ?? 0, pack.sequence)
        let changes = pack.operations.map { operation in
          RemoteSyncChange(changeId: operation.operationId, revision: operation.syncRevision,
            entityType: operation.entityType, entityId: operation.entityId, operation: operation.operation,
            payload: operation.payload, deviceId: pack.deviceId, changedAt: pack.createdAt)
        }
        return SyncPullBatch(changes: changes, nextCursor: try Self.encodeCursor(position), hasMore: page.moreComing)
      }
      if !page.moreComing {
        return SyncPullBatch(changes: [], nextCursor: try Self.encodeCursor(position), hasMore: false)
      }
    }
    return SyncPullBatch(changes: [], nextCursor: try Self.encodeCursor(position), hasMore: true)
  }

  private func uploadReferencedAttachments(workspaceId: String, operations: [SyncOperation]) async throws {
    let workspaceFolder: URL
    if let activeWorkspaceURL { workspaceFolder = activeWorkspaceURL.deletingLastPathComponent() }
    else { workspaceFolder = try managedWorkspaceRoot().appendingPathComponent(workspaceId, isDirectory: true) }
    let folder = workspaceFolder.appendingPathComponent("assets/images", isDirectory: true)
    for name in Self.attachmentNames(operations.map(\.payload)) {
      let url = folder.appendingPathComponent(name)
      guard let bytes = try? Data(contentsOf: url), !bytes.isEmpty,
            bytes.count <= 20 * 1024 * 1024, Self.sha256(bytes) == String(name.prefix(64)) else { continue }
      try await store.uploadAttachment(workspaceId: workspaceId, name: name,
        sha256: String(name.prefix(64)), byteLength: Int64(bytes.count), fileURL: url)
    }
  }

  private func downloadMissingAttachments(workspaceId: String, workspaceFolder: URL) async throws {
    let destination = workspaceFolder.appendingPathComponent("assets/images", isDirectory: true)
    try fileManager.createDirectory(at: destination, withIntermediateDirectories: true)
    for name in try await store.listAttachmentNames(workspaceId: workspaceId) {
      let target = destination.appendingPathComponent(name)
      guard !fileManager.fileExists(atPath: target.path) else { continue }
      _ = try await store.downloadAttachment(workspaceId: workspaceId, name: name, destinationURL: target)
      let bytes = try Data(contentsOf: target)
      guard Self.sha256(bytes) == String(name.prefix(64)) else {
        try? fileManager.removeItem(at: target); throw YishanKanbanICloudSyncError.malformedRemoteData
      }
    }
  }

  private func ensureWorkspaceIdentity(_ expectedId: String) async throws {
    guard try await client.syncIdentity().workspaceId == expectedId else { throw CancellationError() }
  }
  private func managedWorkspaceRoot() throws -> URL {
    guard let root = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
      throw YishanKanbanICloudSyncError.unavailable
    }
    let value = root.appendingPathComponent("YishanKanban/Workspaces", isDirectory: true)
    try fileManager.createDirectory(at: value, withIntermediateDirectories: true)
    return value
  }
  private func ignoredWorkspaceIds() -> Set<String> {
    Set(UserDefaults.standard.stringArray(forKey: "yishankanban.icloud.ignored-workspaces") ?? [])
  }
  private func restoreLocalWorkspaceReference(_ workspaceId: String) {
    var ignored = ignoredWorkspaceIds()
    guard ignored.remove(workspaceId) != nil else { return }
    UserDefaults.standard.set(Array(ignored).sorted(), forKey: "yishankanban.icloud.ignored-workspaces")
  }
  private func bootstrapCursorKey(_ workspaceId: String) -> String { "yishankanban.icloud.bootstrap-cursor.\(workspaceId)" }
  private static func encodeCursor(_ value: CloudCursor) throws -> String {
    String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
  }
  private static func parseCursor(_ value: String?) -> CloudCursor {
    guard let value, let data = value.data(using: .utf8),
          let decoded = try? JSONDecoder().decode(CloudCursor.self, from: data), decoded.version == 1 else {
      return CloudCursor(version: 1, token: value, sequences: [:])
    }
    return CloudCursor(version: 1, token: decoded.token,
      sequences: decoded.sequences.filter { isSafeId($0.key) && $0.value >= 0 })
  }
  private static func isSafeId(_ value: String) -> Bool {
    value.range(of: #"^[a-zA-Z0-9_-]{1,128}$"#, options: .regularExpression) != nil
  }
  private static func sha256(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
  private static func attachmentNames(_ values: [[String: JSONValue]]) -> Set<String> {
    var names = Set<String>()
    let regex = try! NSRegularExpression(pattern: #"yishankanban-attachment://image/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))"#)
    for value in values {
      guard let data = try? JSONEncoder().encode(value), let text = String(data: data, encoding: .utf8) else { continue }
      let range = NSRange(text.startIndex..., in: text)
      for match in regex.matches(in: text, range: range) where match.numberOfRanges > 1 {
        if let valueRange = Range(match.range(at: 1), in: text) { names.insert(String(text[valueRange])) }
      }
    }
    return names
  }
}

private struct WorkspaceMetadata: Codable {
  let version: Int; let id: String; let name: String; let createdAt: String; let lastOpenedAt: String
}
private struct CloudCursor: Codable { let version: Int; var token: String?; var sequences: [String: Int64] }
private struct ChangePack: Codable {
  let version: Int; let workspaceId: String; let deviceId: String; let sequence: Int64
  let createdAt: String; let operations: [PackedOperation]
}
private struct PackedOperation: Codable {
  let operationId: String; let entityType: String; let entityId: String; let operation: String
  let payload: [String: JSONValue]; let baseRevision: Int64; let entityVersion: Int64
  let deviceId: String; let retryCount: Int64; let syncRevision: Int64
  init(operation: SyncOperation, syncRevision: Int64) {
    operationId = operation.operationId; entityType = operation.entityType; entityId = operation.entityId
    self.operation = operation.operation; payload = operation.payload; baseRevision = operation.baseRevision
    entityVersion = operation.entityVersion; deviceId = operation.deviceId; retryCount = operation.retryCount
    self.syncRevision = syncRevision
  }
}
