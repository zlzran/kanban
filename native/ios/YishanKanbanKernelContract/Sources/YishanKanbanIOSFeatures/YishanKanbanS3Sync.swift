#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import CryptoKit
import Foundation
import Security
#if canImport(FoundationXML)
import FoundationXML
#endif

enum NoteSyncImages {
  static func names(_ payloads: [[String: JSONValue]]) throws -> Set<String> {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    let regex = try NSRegularExpression(pattern: #"yishankanban-attachment://image/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))"#)
    var names = Set<String>()
    for payload in payloads {
      let text = String(decoding: try encoder.encode(payload), as: UTF8.self)
      for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
        if let range = Range(match.range(at: 1), in: text) { names.insert(String(text[range])) }
      }
    }
    return names
  }

  static func validate(_ bytes: Data, name: String) throws {
    guard !bytes.isEmpty, bytes.count <= 20 * 1024 * 1024,
          SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == String(name.prefix(64))
      else { throw YishanKanbanS3SyncError.invalidResponse }
  }
}

// The final database path is the commit marker. Everything needed to open it
// must be durable before publication; a failed attempt remains retryable.
enum IOSBootstrapPublication {
  static let cursorFilename = "bootstrap-cursor.json"

  static func publish(temporary: URL, destination: URL, metadata: Data, cursor: Data,
                      prepareAttachments: @Sendable () async throws -> Void) async throws {
    guard !FileManager.default.fileExists(atPath: destination.path) else {
      throw CocoaError(.fileWriteFileExists)
    }
    let folder = destination.deletingLastPathComponent()
    try metadata.write(to: folder.appendingPathComponent("workspace.json"), options: .atomic)
    try cursor.write(to: folder.appendingPathComponent(cursorFilename), options: .atomic)
    try await prepareAttachments()
    try Task.checkCancellation()
    try FileManager.default.moveItem(at: temporary, to: destination)
  }
}

public struct YishanKanbanS3Settings: Codable, Equatable, Sendable {
  public var endpoint: String
  public var region: String
  public var bucket: String
  public var prefix: String
  public var pathStyle: Bool
  public var accessKeyId: String
  public var secretAccessKey: String
  public var sessionToken: String

  public init(endpoint: String = "", region: String = "us-east-1", bucket: String = "",
              prefix: String = "", pathStyle: Bool = false, accessKeyId: String = "",
              secretAccessKey: String = "", sessionToken: String = "") {
    self.endpoint = endpoint
    self.region = region
    self.bucket = bucket
    self.prefix = prefix
    self.pathStyle = pathStyle
    self.accessKeyId = accessKeyId
    self.secretAccessKey = secretAccessKey
    self.sessionToken = sessionToken
  }
}

public struct YishanKanbanRemoteWorkspace: Codable, Identifiable, Hashable, Sendable {
  public var id: String { workspaceId }
  public let workspaceId: String
  public let name: String
  public let updatedAt: String
}

public struct YishanKanbanLocalSyncWorkspace: Identifiable, Hashable, Sendable {
  public let id: String
  public let name: String
  public let databaseURL: URL
  public let syncEnabled: Bool

  public init(id: String, name: String, databaseURL: URL, syncEnabled: Bool) {
    self.id = id
    self.name = name
    self.databaseURL = databaseURL
    self.syncEnabled = syncEnabled
  }
}

public enum YishanKanbanS3SyncError: LocalizedError {
  case invalidConfiguration
  case invalidResponse
  case accessDenied
  case noBootstrap
  case corruptBootstrap
  case remoteChanged

  public var errorDescription: String? {
    switch self {
    case .invalidConfiguration: return "S3 配置不完整，请检查地址、区域、存储桶和密钥。"
    case .invalidResponse: return "S3 返回了无法识别的数据。"
    case .accessDenied: return "无法访问这个 S3 存储位置，请检查密钥和存储桶权限。"
    case .noBootstrap: return "这个工作空间还没有可供新设备下载的初始数据。请先在 Mac 上完成一次同步。"
    case .corruptBootstrap: return "下载的工作空间数据校验失败，请重新同步后再试。"
    case .remoteChanged: return "远端同步数据暂时不完整，请稍后重试。"
    }
  }
}

public actor YishanKanbanS3SyncService {
  private let client: KernelClient
  private let fileManager = FileManager.default
  private let decoder = JSONDecoder()
  private let encoder = JSONEncoder()
  private var store: YishanKanbanS3ObjectStore?
  private var settings: YishanKanbanS3Settings?
  private var downloadingWorkspaceIds: Set<String> = []
  public let deviceId: String

  public init(client: KernelClient) {
    self.client = client
    let key = "yishankanban.s3.device-id"
    if let saved = UserDefaults.standard.string(forKey: key), Self.isSafeId(saved) {
      deviceId = saved
    } else {
      let created = UUID().uuidString.lowercased()
      UserDefaults.standard.set(created, forKey: key)
      deviceId = created
    }
  }

  @discardableResult
  public func configure(_ value: YishanKanbanS3Settings) async throws -> YishanKanbanS3Settings {
    var resolved = value
    var candidate = try YishanKanbanS3ObjectStore(settings: resolved)
    let catalog = try await candidate.list(prefix: "yishankanban-sync/catalog", cursor: nil, limit: 1)
    var discoveredPrefix: String?
    if catalog.keys.isEmpty { discoveredPrefix = try? await discoverSyncPrefix(using: value) }
    if let discoveredPrefix,
       discoveredPrefix != Self.normalizedPrefix(value.prefix) {
      resolved.prefix = discoveredPrefix
      candidate = try YishanKanbanS3ObjectStore(settings: resolved)
    }
    store = candidate
    settings = resolved
    try saveSettings(resolved)
    return resolved
  }

  public func restoreConfiguration() async -> Bool {
    guard let value = try? loadSettings() else { return false }
    do { _ = try await configure(value); return true } catch { return false }
  }

  public func ensureConfiguration() async -> Bool {
    if store != nil, settings != nil { return true }
    return await restoreConfiguration()
  }

  public func recordRuntimeFailure(_ message: String) async {
    try? await client.recordSyncRuntimeStatus(message: message)
  }

  public func currentSettings() -> YishanKanbanS3Settings? { settings ?? (try? loadSettings()) }

  public func disconnect() {
    store = nil
    settings = nil
    SecItemDelete([kSecClass: kSecClassGenericPassword,
      kSecAttrService: "com.seanran.yishankanban.s3",
      kSecAttrAccount: "sync-settings"] as CFDictionary)
  }

  public func listWorkspaces() async throws -> [YishanKanbanRemoteWorkspace] {
    let store = try configuredStore()
    var cursor: String?
    var result: [String: YishanKanbanRemoteWorkspace] = [:]
    repeat {
      let page = try await store.list(prefix: "yishankanban-sync/catalog", cursor: cursor, limit: 200)
      for key in page.keys where key.hasSuffix(".json") {
        guard let bytes = try await store.get(key) else { continue }
        let catalog = try decoder.decode(DeviceCatalog.self, from: bytes)
        guard catalog.version == 1 else { continue }
        for workspace in catalog.workspaces where Self.isSafeId(workspace.workspaceId) {
          if let current = result[workspace.workspaceId], current.updatedAt >= workspace.updatedAt { continue }
          result[workspace.workspaceId] = workspace
        }
      }
      cursor = page.nextCursor
    } while cursor != nil
    return result.values.sorted { $0.updatedAt > $1.updatedAt }
  }

  /** Finds a YishanKanban catalog when a valid S3 connection was configured with
   * a missing or stale prefix. The scan is bounded and never guesses when the
   * bucket contains more than one independent YishanKanban sync root. */
  private func discoverSyncPrefix(using value: YishanKanbanS3Settings) async throws -> String? {
    var rootSettings = value
    rootSettings.prefix = ""
    let rootStore = try YishanKanbanS3ObjectStore(settings: rootSettings)
    var cursor: String?
    var prefixes = Set<String>()
    var pageCount = 0
    repeat {
      let page = try await rootStore.list(prefix: "", cursor: cursor, limit: 1_000)
      for key in page.keys {
        guard let range = key.range(of: "yishankanban-sync/catalog/"), key.hasSuffix(".json") else { continue }
        let prefix = String(key[..<range.lowerBound]).trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        prefixes.insert(prefix)
      }
      cursor = page.nextCursor
      pageCount += 1
    } while cursor != nil && pageCount < 20 && prefixes.count < 2
    return prefixes.count == 1 ? prefixes.first : nil
  }

  public func downloadWorkspace(_ remote: YishanKanbanRemoteWorkspace) async throws -> URL {
    guard Self.isSafeId(remote.workspaceId) else { throw YishanKanbanS3SyncError.invalidResponse }
    guard downloadingWorkspaceIds.insert(remote.workspaceId).inserted else { throw YishanKanbanS3SyncError.remoteChanged }
    defer { downloadingWorkspaceIds.remove(remote.workspaceId) }
    let store = try configuredStore()
    let root = try managedWorkspaceRoot()
    let folder = root.appendingPathComponent(remote.workspaceId, isDirectory: true)
    let destination = folder.appendingPathComponent("data.sqlite")
    if fileManager.fileExists(atPath: destination.path) {
      // Also retry attachments for databases published by older app versions.
      guard let data = try? Data(contentsOf: folder.appendingPathComponent("workspace.json")),
            let metadata = try? decoder.decode(WorkspaceMetadata.self, from: data),
            metadata.id == remote.workspaceId else { throw YishanKanbanS3SyncError.remoteChanged }
      try await downloadMissingAttachments(workspaceId: remote.workspaceId, workspaceFolder: folder, store: store)
      restoreLocalWorkspaceReference(remote.workspaceId)
      setWorkspaceSyncEnabled(remote.workspaceId, enabled: true)
      return destination
    }
    guard let latestBytes = try await store.get("yishankanban-sync/workspaces/\(remote.workspaceId)/bootstrap/latest.json") else {
      throw YishanKanbanS3SyncError.noBootstrap
    }
    let latest = try decoder.decode(BootstrapLatest.self, from: latestBytes)
    guard latest.version == 1, latest.workspaceId == remote.workspaceId,
          Self.isSafeId(latest.checkpointId), Self.isSafeObjectKey(latest.manifestKey),
          let manifestBytes = try await store.get(latest.manifestKey) else {
      throw YishanKanbanS3SyncError.invalidResponse
    }
    let manifest = try decoder.decode(BootstrapManifest.self, from: manifestBytes)
    guard manifest.version == 1, manifest.workspaceId == remote.workspaceId,
          manifest.checkpointId == latest.checkpointId, manifest.chunkCount > 0,
          manifest.chunkCount <= 100_000, manifest.byteLength > 0 else {
      throw YishanKanbanS3SyncError.invalidResponse
    }
    try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
    let temporary = folder.appendingPathComponent("data.sqlite.\(UUID().uuidString).download")
    fileManager.createFile(atPath: temporary.path, contents: nil)
    let handle = try FileHandle(forWritingTo: temporary)
    var digest = SHA256()
    var received = 0
    do {
      for index in 0..<manifest.chunkCount {
        let key = "yishankanban-sync/workspaces/\(remote.workspaceId)/checkpoints/\(manifest.checkpointId)/bootstrap/\(String(format: "%08d", index)).bin"
        guard let chunk = try await store.get(key) else { throw YishanKanbanS3SyncError.corruptBootstrap }
        try handle.write(contentsOf: chunk)
        digest.update(data: chunk)
        received += chunk.count
      }
      try handle.close()
      let hash = digest.finalize().map { String(format: "%02x", $0) }.joined()
      guard received == manifest.byteLength, hash == manifest.sha256.lowercased() else {
        throw YishanKanbanS3SyncError.corruptBootstrap
      }
      let metadata = WorkspaceMetadata(version: 1, id: remote.workspaceId, name: remote.name,
        createdAt: latest.createdAt, lastOpenedAt: ISO8601DateFormatter().string(from: Date()))
      let positions = manifest.through.mapValues { DeviceCursor(sequence: $0 + 1, offset: 0) }
      try await IOSBootstrapPublication.publish(temporary: temporary, destination: destination,
        metadata: encoder.encode(metadata), cursor: encoder.encode(positions)) {
          try await downloadMissingAttachments(workspaceId: remote.workspaceId, workspaceFolder: folder, store: store)
        }
      restoreLocalWorkspaceReference(remote.workspaceId)
      setWorkspaceSyncEnabled(remote.workspaceId, enabled: true)
      return destination
    } catch {
      try? handle.close()
      try? fileManager.removeItem(at: temporary)
      throw error
    }
  }

  #if YISHAN_SMOKE && targetEnvironment(simulator)
  func useLoopbackStore(port: UInt16) throws {
    store = try YishanKanbanS3ObjectStore(settings: YishanKanbanS3Settings(
      endpoint: "http://127.0.0.1:\(port)", bucket: "test", pathStyle: true,
      accessKeyId: "simulator", secretAccessKey: "local-only"))
  }
  #endif

  public func createLocalWorkspace(id: String, name: String,
      initialize: @Sendable (String, String, String) -> Bool) throws -> URL {
    guard UUID(uuidString: id) != nil, !name.isEmpty else { throw CocoaError(.fileWriteInvalidFileName) }
    let root = try managedWorkspaceRoot()
    let folder = root.appendingPathComponent(id, isDirectory: true)
    let draft = root.appendingPathComponent(".creating-" + UUID().uuidString, isDirectory: true)
    try fileManager.createDirectory(at: draft, withIntermediateDirectories: false)
    defer { try? fileManager.removeItem(at: draft) }
    guard initialize(draft.appendingPathComponent("data.sqlite").path, id, name) else {
      throw CocoaError(.fileWriteUnknown)
    }
    let now = ISO8601DateFormatter().string(from: Date())
    let metadata = WorkspaceMetadata(version: 1, id: id, name: name, createdAt: now, lastOpenedAt: now)
    try encoder.encode(metadata).write(to: draft.appendingPathComponent("workspace.json"), options: .atomic)
    setWorkspaceSyncEnabled(id, enabled: false)
    try fileManager.moveItem(at: draft, to: folder)
    return folder.appendingPathComponent("data.sqlite")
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

  /// Removes only the app's local reference. The SQLite file and all of its assets remain untouched.
  public func forgetLocalWorkspace(_ workspaceId: String) {
    guard Self.isSafeId(workspaceId) else { return }
    var ignored = ignoredWorkspaceIds()
    ignored.insert(workspaceId)
    UserDefaults.standard.set(Array(ignored).sorted(), forKey: "yishankanban.s3.ignored-workspaces")
  }

  private func restoreLocalWorkspaceReference(_ workspaceId: String) {
    var ignored = ignoredWorkspaceIds()
    guard ignored.remove(workspaceId) != nil else { return }
    UserDefaults.standard.set(Array(ignored).sorted(), forKey: "yishankanban.s3.ignored-workspaces")
  }

  private func ignoredWorkspaceIds() -> Set<String> {
    Set(UserDefaults.standard.stringArray(forKey: "yishankanban.s3.ignored-workspaces") ?? [])
  }

  public func setWorkspaceSyncEnabled(_ workspaceId: String, enabled: Bool) {
    guard Self.isSafeId(workspaceId) else { return }
    UserDefaults.standard.set(enabled, forKey: "yishankanban.s3.workspace-enabled.\(workspaceId)")
  }

  public func workspaceSyncEnabled(_ workspaceId: String) -> Bool {
    guard Self.isSafeId(workspaceId) else { return false }
    let key = "yishankanban.s3.workspace-enabled.\(workspaceId)"
    return UserDefaults.standard.object(forKey: key) == nil ? true : UserDefaults.standard.bool(forKey: key)
  }

  public func currentWorkspaceSyncEnabled() async throws -> Bool {
    workspaceSyncEnabled(try await client.syncIdentity().workspaceId)
  }

  public func currentWorkspaceId() async throws -> String { try await client.syncIdentity().workspaceId }

  public func currentWorkspaceName() async throws -> String? { try await client.syncIdentity().workspaceName }

  /** Runs bounded turns until the current object-store frontier is consumed. */
  public func synchronize(maxTurns: Int = 100) async throws -> [SyncEntityChange] {
    try Task.checkCancellation()
    var appliedChanges: [SyncEntityChange] = []
    let store = try configuredStore()
    let initialIdentity = try await client.syncIdentity()
    guard Self.isSafeId(initialIdentity.workspaceId) else { throw YishanKanbanS3SyncError.invalidResponse }
    let cursorKey = "yishankanban.s3.bootstrap-cursor.\(initialIdentity.workspaceId)"
    let cursorFile = try managedWorkspaceRoot().appendingPathComponent(initialIdentity.workspaceId)
      .appendingPathComponent(IOSBootstrapPublication.cursorFilename)
    let hasCursorFile = fileManager.fileExists(atPath: cursorFile.path)
    let cursorData = hasCursorFile ? try Data(contentsOf: cursorFile) : UserDefaults.standard.data(forKey: cursorKey)
    let bootstrapCursor = cursorData
      .flatMap { String(data: $0, encoding: .utf8) }
    if let cursorData { _ = try decoder.decode([String: DeviceCursor].self, from: cursorData) }
    try await client.adoptSyncReplica(deviceId, pullCursor: bootstrapCursor)
    // Do not advance the remote cursor until the bootstrap marker is consumed.
    // If removal fails, retrying adoption is safe and no packs have been applied.
    if hasCursorFile { try fileManager.removeItem(at: cursorFile) }
    if bootstrapCursor != nil { UserDefaults.standard.removeObject(forKey: cursorKey) }
    for _ in 0..<maxTurns {
      try Task.checkCancellation()
      try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
      let identity = try await client.syncIdentity()
      let pending = try await client.pendingSyncOperations(limit: 100)
      if !pending.isEmpty { try await push(pending, identity: identity, store: store) }
      let pulled = try await pull(identity: identity, cursor: try await client.syncCursor(), store: store, limit: 100)
      try Task.checkCancellation()
      try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
      if !pulled.changes.isEmpty || pulled.nextCursor != nil {
        try await transferImages(pulled.changes.map(\.payload), workspaceId: identity.workspaceId, store: store, upload: false)
        try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
        try await client.stageRemoteSyncBatch(pulled)
      }
      var remaining = false
      repeat {
        try Task.checkCancellation()
        try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
        let applied = try await client.applyStagedCoreSync(limit: 100)
        appliedChanges.append(contentsOf: applied.changes)
        remaining = applied.remaining
      } while remaining
      if let cursor = pulled.nextCursor { try await acknowledge(identity: identity, cursor: cursor, store: store) }
      if !pulled.hasMore && pending.count < 100 {
        let root = try managedWorkspaceRoot().appendingPathComponent(identity.workspaceId, isDirectory: true)
        try await downloadMissingAttachments(workspaceId: identity.workspaceId, workspaceFolder: root, store: store)
        try Task.checkCancellation()
        try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
        try await client.recordSyncRuntimeStatus(message: nil)
        return appliedChanges
      }
    }
    throw YishanKanbanS3SyncError.remoteChanged
  }

  private func transferImages(_ payloads: [[String: JSONValue]], workspaceId: String,
                              store: YishanKanbanS3ObjectStore, upload: Bool) async throws {
    let names = try NoteSyncImages.names(payloads)
    if names.isEmpty { return }
    let folder = try managedWorkspaceRoot().appendingPathComponent(workspaceId).appendingPathComponent("assets/images")
    if !upload { try fileManager.createDirectory(at: folder, withIntermediateDirectories: true) }
    for name in names {
      try Task.checkCancellation()
      let url = folder.appendingPathComponent(name)
      let key = "yishankanban-sync/workspaces/\(workspaceId)/assets/images/\(name)"
      if upload {
        if let existing = try await store.get(key) {
          try NoteSyncImages.validate(existing, name: name)
          continue
        }
        let bytes = try Data(contentsOf: url)
        try NoteSyncImages.validate(bytes, name: name)
        try await store.put(key, data: bytes, ifNoneMatch: true)
      } else {
        if let local = try? Data(contentsOf: url), (try? NoteSyncImages.validate(local, name: name)) != nil { continue }
        guard let bytes = try await store.get(key) else { throw YishanKanbanS3SyncError.invalidResponse }
        try NoteSyncImages.validate(bytes, name: name)
        try bytes.write(to: url, options: .atomic)
      }
    }
  }

  private func push(_ operations: [SyncOperation], identity: SyncIdentity,
                    store: YishanKanbanS3ObjectStore) async throws {
    let prefix = "yishankanban-sync/workspaces/\(identity.workspaceId)"
    try await transferImages(operations.map(\.payload), workspaceId: identity.workspaceId, store: store, upload: true)
    try await ensureWorkspaceIdentity(identity.workspaceId)
    let manifestKey = "\(prefix)/manifests/\(deviceId).json"
    let existing: DeviceManifest? = try await decodeOptional(await store.get(manifestKey))
    let sequence = (existing?.latestSequence ?? 0) + 1
    let createdAt = ISO8601DateFormatter().string(from: Date())
    let milliseconds = Int64(Date().timeIntervalSince1970 * 1_000)
    let packed = operations.enumerated().map { index, operation in
      PackedOperation(operation: operation,
        syncRevision: max(operation.baseRevision + 1, milliseconds * 100 + Int64(index)))
    }
    let pack = ChangePack(version: 1, workspaceId: identity.workspaceId, deviceId: deviceId,
      sequence: sequence, createdAt: createdAt, operations: packed)
    try await store.put("\(prefix)/changes/\(deviceId)/\(Self.packName(sequence))",
      data: try encoder.encode(pack), ifNoneMatch: true)
    try await store.put(manifestKey, data: try encoder.encode(DeviceManifest(version: 1,
      workspaceId: identity.workspaceId, deviceId: deviceId, latestSequence: sequence, updatedAt: createdAt)))
    try Task.checkCancellation()
    try await ensureWorkspaceIdentity(identity.workspaceId)
    for operation in packed {
      try await client.acknowledgeSyncOperation(id: operation.operationId, revision: operation.syncRevision)
    }
  }

  private func pull(identity: SyncIdentity, cursor: String?, store: YishanKanbanS3ObjectStore,
                    limit: Int) async throws -> SyncPullBatch {
    let prefix = "yishankanban-sync/workspaces/\(identity.workspaceId)"
    let keys = try await listAll(store: store, prefix: "\(prefix)/manifests")
    var manifests: [DeviceManifest] = []
    for key in keys.sorted() where key.hasSuffix(".json") {
      guard let bytes = try await store.get(key), let manifest: DeviceManifest = try? decoder.decode(DeviceManifest.self, from: bytes),
            manifest.workspaceId == identity.workspaceId, manifest.deviceId != deviceId else { continue }
      manifests.append(manifest)
    }
    var positions = Self.parseCursor(cursor)
    var changes: [RemoteSyncChange] = []
    var progressed = false
    outer: for manifest in manifests {
      var position = positions[manifest.deviceId] ?? DeviceCursor(sequence: 1, offset: 0)
      while position.sequence <= manifest.latestSequence {
        let key = "\(prefix)/changes/\(manifest.deviceId)/\(Self.packName(position.sequence))"
        guard let bytes = try await store.get(key), let pack = try? decoder.decode(ChangePack.self, from: bytes),
              pack.workspaceId == identity.workspaceId, pack.deviceId == manifest.deviceId,
              pack.sequence == position.sequence else { throw YishanKanbanS3SyncError.remoteChanged }
        while position.offset < pack.operations.count && changes.count < limit {
          let operation = pack.operations[position.offset]
          changes.append(RemoteSyncChange(changeId: operation.operationId, revision: operation.syncRevision,
            entityType: operation.entityType, entityId: operation.entityId, operation: operation.operation,
            payload: operation.payload, deviceId: pack.deviceId, changedAt: pack.createdAt,
            baseRevision: operation.baseRevision, entityVersion: operation.entityVersion))
          position.offset += 1
          progressed = true
        }
        if position.offset >= pack.operations.count {
          position.sequence += 1
          position.offset = 0
          progressed = true
        }
        positions[manifest.deviceId] = position
        if changes.count >= limit { break outer }
      }
    }
    let hasMore = manifests.contains { (positions[$0.deviceId]?.sequence ?? 1) <= $0.latestSequence }
    let next = progressed ? String(data: try encoder.encode(positions), encoding: .utf8) : cursor
    return SyncPullBatch(changes: changes, nextCursor: next, hasMore: hasMore)
  }

  private func acknowledge(identity: SyncIdentity, cursor: String,
                           store: YishanKanbanS3ObjectStore) async throws {
    let positions = Self.parseCursor(cursor)
    let key = "yishankanban-sync/workspaces/\(identity.workspaceId)/acknowledgements/\(deviceId).json"
    let previous: DeviceAcknowledgement? = try await decodeOptional(await store.get(key))
    var consumed = previous?.workspaceId == identity.workspaceId ? previous?.consumedThrough ?? [:] : [:]
    for (source, position) in positions where source != deviceId {
      consumed[source] = max(consumed[source] ?? 0, position.sequence - 1)
    }
    let value = DeviceAcknowledgement(version: 1, workspaceId: identity.workspaceId,
      deviceId: deviceId, consumedThrough: consumed, updatedAt: ISO8601DateFormatter().string(from: Date()))
    try await store.put(key, data: try encoder.encode(value))
  }

  private func configuredStore() throws -> YishanKanbanS3ObjectStore {
    guard let store else { throw YishanKanbanS3SyncError.invalidConfiguration }
    return store
  }

  private func ensureWorkspaceIdentity(_ expectedId: String) async throws {
    let current = try await client.syncIdentity()
    guard current.workspaceId == expectedId else { throw CancellationError() }
  }

  private func managedWorkspaceRoot() throws -> URL {
    guard let root = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
      throw YishanKanbanS3SyncError.invalidConfiguration
    }
    let value = root.appendingPathComponent("YishanKanban/Workspaces", isDirectory: true)
    try fileManager.createDirectory(at: value, withIntermediateDirectories: true)
    return value
  }

  private func saveSettings(_ value: YishanKanbanS3Settings) throws {
    let data = try encoder.encode(value)
    let query = [kSecClass: kSecClassGenericPassword,
      kSecAttrService: "com.seanran.yishankanban.s3",
      kSecAttrAccount: "sync-settings"] as CFDictionary
    let status = SecItemUpdate(query, [kSecValueData: data] as CFDictionary)
    if status == errSecItemNotFound {
      let create = [kSecClass: kSecClassGenericPassword,
        kSecAttrService: "com.seanran.yishankanban.s3",
        kSecAttrAccount: "sync-settings",
        kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        kSecValueData: data] as CFDictionary
      guard SecItemAdd(create, nil) == errSecSuccess else { throw YishanKanbanS3SyncError.invalidConfiguration }
    } else if status != errSecSuccess {
      throw YishanKanbanS3SyncError.invalidConfiguration
    }
  }

  private func loadSettings() throws -> YishanKanbanS3Settings? {
    let query = [kSecClass: kSecClassGenericPassword,
      kSecAttrService: "com.seanran.yishankanban.s3",
      kSecAttrAccount: "sync-settings",
      kSecReturnData: true,
      kSecMatchLimit: kSecMatchLimitOne] as CFDictionary
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else {
      throw YishanKanbanS3SyncError.invalidConfiguration
    }
    return try decoder.decode(YishanKanbanS3Settings.self, from: data)
  }

  private func decodeOptional<T: Decodable>(_ data: Data?) async throws -> T? {
    guard let data else { return nil }
    return try decoder.decode(T.self, from: data)
  }

  private func listAll(store: YishanKanbanS3ObjectStore, prefix: String) async throws -> [String] {
    var keys: [String] = []
    var cursor: String?
    repeat {
      let page = try await store.list(prefix: prefix, cursor: cursor, limit: 200)
      keys.append(contentsOf: page.keys)
      cursor = page.nextCursor
      if keys.count > 2_000 { throw YishanKanbanS3SyncError.invalidResponse }
    } while cursor != nil
    return keys
  }

  private func downloadMissingAttachments(workspaceId: String, workspaceFolder: URL,
                                          store: YishanKanbanS3ObjectStore) async throws {
    let remotePrefix = "yishankanban-sync/workspaces/\(workspaceId)/assets/images"
    let destination = workspaceFolder.appendingPathComponent("assets/images", isDirectory: true)
    try fileManager.createDirectory(at: destination, withIntermediateDirectories: true)
    var cursor: String?
    var count = 0
    repeat {
      let page = try await store.list(prefix: remotePrefix, cursor: cursor, limit: 500)
      for key in page.keys {
        let name = String(key.split(separator: "/").last ?? "")
        guard name.range(of: #"^[a-f0-9]{64}\.(png|jpg|gif|webp|avif)$"#,
          options: .regularExpression) != nil else { continue }
        let target = destination.appendingPathComponent(name)
        if !fileManager.fileExists(atPath: target.path), let bytes = try await store.get(key) {
          try NoteSyncImages.validate(bytes, name: name)
          try bytes.write(to: target, options: .atomic)
        }
        count += 1
        if count > 100_000 { throw YishanKanbanS3SyncError.invalidResponse }
      }
      cursor = page.nextCursor
    } while cursor != nil
  }

  private static func packName(_ sequence: Int64) -> String { String(format: "%016lld.json", sequence) }
  private static func isSafeId(_ value: String) -> Bool {
    value.range(of: #"^[a-zA-Z0-9_-]{1,128}$"#, options: .regularExpression) != nil
  }
  private static func isSafeObjectKey(_ value: String) -> Bool {
    !value.isEmpty && !value.hasPrefix("/") && !value.split(separator: "/").contains("..")
  }
  private static func normalizedPrefix(_ value: String) -> String {
    value.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
  }
  private static func parseCursor(_ value: String?) -> [String: DeviceCursor] {
    guard let value, let data = value.data(using: .utf8),
          let decoded = try? JSONDecoder().decode([String: DeviceCursor].self, from: data) else { return [:] }
    return decoded.filter { isSafeId($0.key) && $0.value.sequence >= 1 && $0.value.offset >= 0 }
  }
}

private struct DeviceCatalog: Codable { let version: Int; let deviceId: String; let workspaces: [YishanKanbanRemoteWorkspace] }
private struct BootstrapLatest: Codable { let version: Int; let workspaceId: String; let checkpointId: String; let manifestKey: String; let createdAt: String }
private struct BootstrapManifest: Codable { let version: Int; let workspaceId: String; let checkpointId: String; let createdAt: String; let byteLength: Int; let sha256: String; let chunkCount: Int; let chunkBytes: Int; let through: [String: Int64] }
private struct WorkspaceMetadata: Codable { let version: Int; let id: String; let name: String; let createdAt: String; let lastOpenedAt: String }
private struct DeviceManifest: Codable { let version: Int; let workspaceId: String; let deviceId: String; let latestSequence: Int64; let updatedAt: String }
private struct DeviceCursor: Codable { var sequence: Int64; var offset: Int }
private struct DeviceAcknowledgement: Codable { let version: Int; let workspaceId: String; let deviceId: String; let consumedThrough: [String: Int64]; let updatedAt: String }
private struct ChangePack: Codable { let version: Int; let workspaceId: String; let deviceId: String; let sequence: Int64; let createdAt: String; let operations: [PackedOperation] }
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

private struct S3ObjectPage { let keys: [String]; let nextCursor: String? }

private actor YishanKanbanS3ObjectStore {
  private let settings: YishanKanbanS3Settings
  private let endpoint: URL
  private let prefix: String
  private let session: URLSession

  init(settings: YishanKanbanS3Settings) throws {
    let region = settings.region.trimmingCharacters(in: .whitespacesAndNewlines)
    let bucket = settings.bucket.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !region.isEmpty, !bucket.isEmpty, !settings.accessKeyId.isEmpty, !settings.secretAccessKey.isEmpty else {
      throw YishanKanbanS3SyncError.invalidConfiguration
    }
    if settings.endpoint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      guard let url = URL(string: region == "us-east-1" ? "https://s3.amazonaws.com" : "https://s3.\(region).amazonaws.com") else {
        throw YishanKanbanS3SyncError.invalidConfiguration
      }
      endpoint = url
    } else {
      guard let url = URL(string: settings.endpoint), url.scheme == "https" || url.host == "localhost" || url.host == "127.0.0.1" else {
        throw YishanKanbanS3SyncError.invalidConfiguration
      }
      endpoint = url
    }
    self.settings = settings
    prefix = settings.prefix.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
    session = URLSession(configuration: .ephemeral)
  }

  func list(prefix value: String, cursor: String?, limit: Int) async throws -> S3ObjectPage {
    var query = [("list-type", "2"), ("prefix", key(value)), ("max-keys", String(min(1_000, max(1, limit))))]
    if let cursor { query.append(("continuation-token", cursor)) }
    let data = try await request(method: "GET", key: nil, query: query, body: Data(), ifNoneMatch: false)
    let parser = S3ListParser(prefix: prefix.isEmpty ? "" : "\(prefix)/")
    return try parser.parse(data)
  }

  func get(_ value: String) async throws -> Data? {
    do { return try await request(method: "GET", key: key(value), query: [], body: Data(), ifNoneMatch: false) }
    catch let error as S3HTTPError where error.status == 404 { return nil }
  }

  func put(_ value: String, data: Data, ifNoneMatch: Bool = false) async throws {
    _ = try await request(method: "PUT", key: key(value), query: [], body: data, ifNoneMatch: ifNoneMatch)
  }

  private func key(_ value: String) -> String { prefix.isEmpty ? value : "\(prefix)/\(value)" }

  private func request(method: String, key: String?, query: [(String, String)], body: Data,
                       ifNoneMatch: Bool) async throws -> Data {
    let now = Date()
    let timestamp = Self.timestamp.string(from: now)
    let date = Self.dateStamp.string(from: now)
    let payloadHash = Self.sha256(body)
    let components = try urlComponents(key: key, query: query)
    guard let url = components.url, let host = components.host else { throw YishanKanbanS3SyncError.invalidConfiguration }
    var headers = ["host": host, "x-amz-content-sha256": payloadHash, "x-amz-date": timestamp]
    if !settings.sessionToken.isEmpty { headers["x-amz-security-token"] = settings.sessionToken }
    if ifNoneMatch { headers["if-none-match"] = "*" }
    let names = headers.keys.sorted()
    let canonicalHeaders = names.map { "\($0):\(headers[$0]!.trimmingCharacters(in: .whitespaces))\n" }.joined()
    let signedHeaders = names.joined(separator: ";")
    let canonicalQuery = query.sorted { $0.0 == $1.0 ? $0.1 < $1.1 : $0.0 < $1.0 }
      .map { "\(Self.encode($0.0))=\(Self.encode($0.1))" }.joined(separator: "&")
    let canonicalRequest = "\(method)\n\(components.percentEncodedPath)\n\(canonicalQuery)\n\(canonicalHeaders)\n\(signedHeaders)\n\(payloadHash)"
    let scope = "\(date)/\(settings.region)/s3/aws4_request"
    let stringToSign = "AWS4-HMAC-SHA256\n\(timestamp)\n\(scope)\n\(Self.sha256(Data(canonicalRequest.utf8)))"
    let dateKey = Self.hmac(Data(("AWS4" + settings.secretAccessKey).utf8), Data(date.utf8))
    let regionKey = Self.hmac(dateKey, Data(settings.region.utf8))
    let serviceKey = Self.hmac(regionKey, Data("s3".utf8))
    let signingKey = Self.hmac(serviceKey, Data("aws4_request".utf8))
    let signature = Self.hmac(signingKey, Data(stringToSign.utf8)).map { String(format: "%02x", $0) }.joined()
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.httpBody = body.isEmpty ? nil : body
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    request.setValue("AWS4-HMAC-SHA256 Credential=\(settings.accessKeyId)/\(scope), SignedHeaders=\(signedHeaders), Signature=\(signature)", forHTTPHeaderField: "Authorization")
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw YishanKanbanS3SyncError.invalidResponse }
    guard (200..<300).contains(http.statusCode) else {
      if http.statusCode == 401 || http.statusCode == 403 { throw YishanKanbanS3SyncError.accessDenied }
      throw S3HTTPError(status: http.statusCode)
    }
    return data
  }

  private func urlComponents(key: String?, query: [(String, String)]) throws -> URLComponents {
    var base = endpoint
    let usePathStyle = settings.pathStyle || !settings.endpoint.isEmpty
    if !usePathStyle, let host = endpoint.host {
      var parts = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
      parts.host = "\(settings.bucket).\(host)"
      base = parts.url!
    }
    var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)!
    let endpointPath = parts.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    var path: [String] = []
    if !endpointPath.isEmpty { path.append(endpointPath) }
    if usePathStyle { path.append(Self.encodePathPart(settings.bucket)) }
    if let key { path.append(key.split(separator: "/").map { Self.encodePathPart(String($0)) }.joined(separator: "/")) }
    parts.percentEncodedPath = "/" + path.joined(separator: "/")
    parts.percentEncodedQuery = query.sorted { $0.0 == $1.0 ? $0.1 < $1.1 : $0.0 < $1.0 }
      .map { "\(Self.encode($0.0))=\(Self.encode($0.1))" }.joined(separator: "&")
    return parts
  }

  private static let timestamp: DateFormatter = {
    let value = DateFormatter(); value.locale = Locale(identifier: "en_US_POSIX")
    value.timeZone = TimeZone(secondsFromGMT: 0); value.dateFormat = "yyyyMMdd'T'HHmmss'Z'"; return value
  }()
  private static let dateStamp: DateFormatter = {
    let value = DateFormatter(); value.locale = Locale(identifier: "en_US_POSIX")
    value.timeZone = TimeZone(secondsFromGMT: 0); value.dateFormat = "yyyyMMdd"; return value
  }()
  private static func sha256(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
  private static func hmac(_ key: Data, _ data: Data) -> Data {
    Data(HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: key)))
  }
  private static func encode(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")) ?? ""
  }
  private static func encodePathPart(_ value: String) -> String { encode(value) }
}

private struct S3HTTPError: Error { let status: Int }

private final class S3ListParser: NSObject, XMLParserDelegate, @unchecked Sendable {
  private let removePrefix: String
  private var keys: [String] = []
  private var cursor: String?
  private var element = ""
  private var text = ""

  init(prefix: String) { removePrefix = prefix }
  func parse(_ data: Data) throws -> S3ObjectPage {
    let parser = XMLParser(data: data); parser.delegate = self
    guard parser.parse() else { throw YishanKanbanS3SyncError.invalidResponse }
    return S3ObjectPage(keys: keys, nextCursor: cursor)
  }
  func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?,
              qualifiedName qName: String?, attributes attributeDict: [String: String] = [:]) {
    element = elementName; text = ""
  }
  func parser(_ parser: XMLParser, foundCharacters string: String) { text += string }
  func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
    if elementName == "Key" { keys.append(removePrefix.isEmpty ? text : String(text.dropFirst(text.hasPrefix(removePrefix) ? removePrefix.count : 0))) }
    if elementName == "NextContinuationToken" { cursor = text }
    element = ""; text = ""
  }
}
