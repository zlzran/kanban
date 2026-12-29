#if canImport(YishanKanbanKernelContract)
import YishanKanbanKernelContract
#endif
import CryptoKit
import Foundation
import Security
import SQLite3
#if canImport(FoundationXML)
import FoundationXML
#endif

enum NoteSyncImages {
  static func storePNG(_ data: Data, workspace: URL) throws -> String {
    guard data.count <= 20 * 1024 * 1024, data.starts(with: [137,80,78,71,13,10,26,10]) else {
      throw URLError(.cannotDecodeContentData)
    }
    return try storeVerified(data, extension: "png", workspace: workspace)
  }

  static func storeVerified(_ data: Data, extension ext: String, workspace: URL, repair: Bool = false) throws -> String {
    guard ["png","jpg","gif","webp","avif"].contains(ext) else { throw URLError(.cannotDecodeContentData) }
    let name = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() + "." + ext
    let fm = FileManager.default
    var directory = workspace.deletingLastPathComponent().resolvingSymlinksInPath()
    for component in ["assets", "images"] {
      directory.appendPathComponent(component)
      try fm.createDirectory(at: directory, withIntermediateDirectories: true)
      guard directory.resolvingSymlinksInPath().path == directory.path else {
        throw URLError(.noPermissionsToReadFile)
      }
    }
    let file = directory.appendingPathComponent(name)
    let source = "yishankanban-attachment://image/" + name
    if !fm.fileExists(atPath: file.path) {
      try data.write(to: file, options: .withoutOverwriting)
    } else if repair, (try? readLocal(URL(string: source)!, workspace: workspace)) == nil {
      // Only validated imports and downloads may replace corrupted bytes.
      let attrs = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
      guard attrs.isRegularFile == true, attrs.isSymbolicLink == false else { throw URLError(.noPermissionsToReadFile) }
      let backup = directory.appendingPathComponent(".damaged-" + UUID().uuidString + "-" + name)
      try fm.copyItem(at: file, to: backup)
      try data.write(to: file, options: .atomic)
    }
    _ = try readLocal(URL(string: source)!, workspace: workspace)
    return source
  }

  static func readLocal(_ url: URL, workspace: URL) throws -> (Data, String) {
    let prefix = "yishankanban-attachment://image/"
    let name = url.lastPathComponent
    guard url.absoluteString == prefix + name,
          name.range(of: #"^[a-f0-9]{64}\.(png|jpg|gif|webp|avif)\z"#, options: .regularExpression) != nil
      else { throw URLError(.badURL) }
    let root = workspace.deletingLastPathComponent().resolvingSymlinksInPath()
    let file = root.appendingPathComponent("assets/images").appendingPathComponent(name)
    guard file.resolvingSymlinksInPath().path == file.path else { throw URLError(.noPermissionsToReadFile) }
    let attrs = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
    guard attrs.isRegularFile == true, let size = attrs.fileSize, size > 0, size <= 20 * 1024 * 1024
      else { throw URLError(.cannotDecodeContentData) }
    let data = try Data(contentsOf: file)
    guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == String(name.prefix(64)) else { throw URLError(.cannotDecodeContentData) }
    return (data, "image/" + (url.pathExtension == "jpg" ? "jpeg" : url.pathExtension))
  }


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

  static func validate(_ bytes: Data, name: String, client: KernelClient) async throws {
    guard try await client.validateSyncImage(bytes, name: name) else {
      throw YishanKanbanS3SyncError.invalidResponse
    }
  }
}

// The final database path is the commit marker. Everything needed to open it
// must be durable before publication; a failed attempt remains retryable.
enum IOSBootstrapPublication {
  static let cursorFilename = "bootstrap-cursor.json"

  static func publish(temporary: URL, destination: URL, metadata: Data, cursor: Data?,
                      prepareAttachments: @Sendable () async throws -> Void) async throws {
    guard !FileManager.default.fileExists(atPath: destination.path) else {
      throw CocoaError(.fileWriteFileExists)
    }
    let folder = destination.deletingLastPathComponent()
    try metadata.write(to: folder.appendingPathComponent("workspace.json"), options: .atomic)
    try cursor?.write(to: folder.appendingPathComponent(cursorFilename), options: .atomic)
    try await prepareAttachments()
    try Task.checkCancellation()
    try FileManager.default.moveItem(at: temporary, to: destination)
  }
}

// A late response must never replace a newer catalog or revive a dismissed sheet.
public struct WorkspaceListLoad {
  public enum Phase { case idle, loading, ready, failed }
  public private(set) var phase: Phase = .idle
  private var active: UUID?
  public init() {}
  public mutating func begin() -> UUID {
    let id = UUID()
    active = id
    phase = .loading
    return id
  }
  public mutating func finish(_ id: UUID, success: Bool) -> Bool {
    guard active == id else { return false }
    active = nil
    phase = success ? .ready : .failed
    return true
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

  public var hasRequiredFields: Bool {
    [region, bucket, accessKeyId, secretAccessKey].allSatisfy {
      !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
  }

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
  public var originDevice: String?
  public var defaultWorkspace: Bool?
}

public struct YishanKanbanLocalSyncWorkspace: Identifiable, Hashable, Sendable {
  public let id: String
  public let name: String
  public var originDevice: String?
  public let createdAt: String?
  public let databaseURL: URL
  public let syncEnabled: Bool

  public init(id: String, name: String, databaseURL: URL, syncEnabled: Bool, originDevice: String? = nil, createdAt: String? = nil) {
    self.createdAt = createdAt
    self.originDevice = originDevice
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
    case .invalidConfiguration: return String(localized: "S3 配置不完整，请检查地址、区域、存储桶和密钥。")
    case .invalidResponse: return String(localized: "S3 返回了无法识别的数据。")
    case .accessDenied: return String(localized: "无法访问这个 S3 存储位置，请检查密钥和存储桶权限。")
    case .noBootstrap: return String(localized: "这个工作空间还没有可供新设备下载的初始数据。请先在 Mac 上完成一次同步。")
    case .corruptBootstrap: return String(localized: "下载的工作空间数据校验失败，请重新同步后再试。")
    case .remoteChanged: return String(localized: "远端同步数据暂时不完整，请稍后重试。")
    }
  }
}

public enum SyncFailureMessage {
  public static func describe(_ error: Error) -> String {
    if let error = error as? YishanKanbanS3SyncError, let message = error.errorDescription { return message }
    if let error = error as? URLError {
      switch error.code {
      case .notConnectedToInternet, .networkConnectionLost:
        return String(localized: "网络已断开，请连接网络后重试。")
      case .timedOut:
        return String(localized: "连接云端超时，请稍后重试。")
      default:
        return String(localized: "无法连接云端，请检查网络和同步地址。")
      }
    }
    return String(localized: "同步失败，请检查云端同步设置后重试。")
  }
}

public enum SyncPollInterval {
  public static func seconds(now: TimeInterval, lastActivity: TimeInterval, fastUntil: TimeInterval) -> UInt64 {
    if now < fastUntil { return 2 }
    return now - lastActivity >= 120 ? 5 : 3
  }
}

// Session-only scope. Never serialize credentials or account state into a workspace.
enum CloudSubscription: Sendable { case none, trial, active, grace, expired }
enum CloudDestination: Equatable, Sendable {
  case s3(endpoint: String, bucket: String, prefix: String)
  case official(accountID: String)
  func permitsSync(_ status: CloudSubscription) -> Bool {
    switch self {
    case .s3: return true
    case .official(let account):
      return !account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        (status == .trial || status == .active || status == .grace)
    }
  }
}

struct CloudBinding: Equatable, Sendable {
  let destination: CloudDestination
  let workspaceID: String
  let generation: String?
  let epoch: UInt64
}

public enum CloudWake: Sendable {
  case localEdit, foreground, networkRestored, poll, manual, remoteNotification
  public var delayNanoseconds: UInt64 { self == .localEdit ? 300_000_000 : 0 }
  public var checksSignalOnly: Bool { self == .poll }
}

protocol CloudObjectStore: AnyObject, Sendable {
  var destination: CloudDestination { get }
  var subscription: CloudSubscription { get }
  func list(prefix: String, cursor: String?, limit: Int) async throws -> CloudObjectPage
  func get(_ key: String) async throws -> Data?
  func remove(_ key: String) async throws
  func put(_ key: String, data: Data, ifNoneMatch: Bool) async throws
}

extension CloudObjectStore {
  func put(_ key: String, data: Data) async throws {
    try await put(key, data: data, ifNoneMatch: false)
  }
  func publishSignal(_ workspaceId: String) async {
    let bytes = Data(#"{"token":"\#(UUID().uuidString.lowercased())"}"#.utf8)
    try? await put("yishankanban-sync/workspaces/\(workspaceId)/signal.json", data: bytes)
  }

}

// Check both sides of an await. A superseded read must never feed the
// active kernel, and an ambiguous write must not be retried on another account.
final class CloudStoreSession: CloudObjectStore {
  let source: any CloudObjectStore
  private let current: @Sendable () async -> Bool
  var destination: CloudDestination { source.destination }
  var subscription: CloudSubscription { source.subscription }

  init(_ source: any CloudObjectStore, current: @escaping @Sendable () async -> Bool) {
    self.source = source
    self.current = current
  }

  private func validate() async throws {
    guard await current(), destination.permitsSync(subscription) else { throw CancellationError() }
  }

  private func checked<T: Sendable>(_ operation: () async throws -> T) async throws -> T {
    try await validate()
    let result = try await operation()
    try await validate()
    return result
  }

  func list(prefix: String, cursor: String?, limit: Int) async throws -> CloudObjectPage {
    try await checked { try await source.list(prefix: prefix, cursor: cursor, limit: limit) }
  }
  func get(_ key: String) async throws -> Data? {
    try await checked { try await source.get(key) }
  }
  func put(_ key: String, data: Data, ifNoneMatch: Bool) async throws {
    try await checked { try await source.put(key, data: data, ifNoneMatch: ifNoneMatch) }
  }
  func remove(_ key: String) async throws {
    try await checked { try await source.remove(key) }
  }
}

protocol CloudProvider: Sendable {
  associatedtype Configuration: Sendable
  func open(_ configuration: Configuration) throws -> any CloudObjectStore
}

struct S3CloudProvider: CloudProvider {
  var credentials: CredentialSource<S3SigningCredentials>? = nil
  func open(_ configuration: YishanKanbanS3Settings) throws -> any CloudObjectStore {
    try YishanKanbanS3ObjectStore(settings: configuration, credentials: credentials)
  }
}

protocol CloudCredentialVault: Sendable {
  associatedtype Configuration: Sendable
  func saveSettings(_ value: Configuration) throws
  func loadSettings() throws -> Configuration?
  func clear()
}

private struct S3Keychain: CloudCredentialVault {
  func clear() {
    SecItemDelete([kSecClass: kSecClassGenericPassword,
      kSecAttrService: "com.seanran.yishankanban.s3",
      kSecAttrAccount: "sync-settings"] as CFDictionary)
  }

  func saveSettings(_ value: YishanKanbanS3Settings) throws {
    let data = try JSONEncoder().encode(value)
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

  func loadSettings() throws -> YishanKanbanS3Settings? {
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
    return try JSONDecoder().decode(YishanKanbanS3Settings.self, from: data)
  }

}

public enum LocalDeviceProfile {
  static let key = "yishankanban.device.displayName"

  static func name(_ raw: String, fallback: String) -> String {
    let value = raw.components(separatedBy: CharacterSet.controlCharacters).joined()
      .trimmingCharacters(in: .whitespacesAndNewlines)
    var result = ""
    for character in value {
      guard result.utf16.count + String(character).utf16.count <= 48 else { break }
      result.append(character)
    }
    return result.isEmpty ? fallback : result
  }

  static func code(_ id: String) -> String {
    SHA256.hash(data: Data(id.utf8)).prefix(4).map { String(format: "%02X", $0) }.joined()
  }

  public static func origin(type: String, code: String) -> String {
    let label = name(UserDefaults.standard.string(forKey: key) ?? "", fallback: type)
    return label + " · " + code
  }
}

public typealias YishanKanbanS3SyncService = WorkspaceCloudSyncService
public actor WorkspaceCloudSyncService {
  private let provider = S3CloudProvider()
  private let vault = S3Keychain()
  private let client: KernelClient
  private let fileManager = FileManager.default
  private let decoder = JSONDecoder()
  private let encoder = JSONEncoder()
  private var configurationEpoch: UInt64 = 0
  private var store: CloudStoreSession?
  private func bindStore(_ source: (any CloudObjectStore)?) {
    configurationEpoch &+= 1
    consumedSignal = nil
    let epoch = configurationEpoch
    store = source.map { candidate in
      CloudStoreSession(candidate) { [weak self] in
        await self?.configurationEpoch == epoch
      }
    }
  }

  public func syncRecovery() async -> SyncRecovery? {
    let epoch = configurationEpoch
    return await client.syncRecovery { [weak self] id in
      await self?.canRecover(id, epoch: epoch) == true
    }
  }

  private func canRecover(_ id: String, epoch: UInt64) -> Bool {
    epoch == configurationEpoch && store != nil && workspaceSyncEnabled(id)
  }
  private var settings: YishanKanbanS3Settings?
  private var inspectedAttachments: Set<String> = []
  private var downloadingWorkspaceIds: Set<String> = []
  public nonisolated let deviceId: String
  public nonisolated var displayCode: String { LocalDeviceProfile.code(deviceId) }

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
    let epoch = configurationEpoch
    var resolved = value
    var candidate = try provider.open(resolved)
    let catalog = try await candidate.list(prefix: "yishankanban-sync/catalog", cursor: nil, limit: 1)
    var discoveredPrefix: String?
    if catalog.keys.isEmpty { discoveredPrefix = try? await discoverSyncPrefix(using: value) }
    if let discoveredPrefix,
       discoveredPrefix != Self.normalizedPrefix(value.prefix) {
      resolved.prefix = discoveredPrefix
      candidate = try provider.open(resolved)
    }
    guard epoch == configurationEpoch else { throw CancellationError() }
    try activate(candidate) { try vault.saveSettings(resolved) }
    settings = resolved
    return resolved
  }

  // A failed verification or credential write leaves the previous session attached.
  func activate(_ candidate: any CloudObjectStore, commit: () throws -> Void) throws {
    guard candidate.destination.permitsSync(candidate.subscription) else {
      throw YishanKanbanS3SyncError.invalidConfiguration
    }
    try commit()
    nextCheck.removeAll()
    publishedOrigins.removeAll()
    bindStore(candidate)
  }

  public func restoreConfiguration() async -> Bool {
    guard let value = try? vault.loadSettings() else { return false }
    do { _ = try await configure(value); return true } catch { return false }
  }

  public func ensureConfiguration() async -> Bool {
    if let store { return store.destination.permitsSync(store.subscription) }
    return await restoreConfiguration()
  }

  public func recordRuntimeFailure(_ message: String) async {
    try? await client.recordSyncRuntimeStatus(message: message)
  }

  public func currentSettings() -> YishanKanbanS3Settings? { settings ?? (try? vault.loadSettings()) }

  public func disconnect() {
    nextCheck.removeAll()
    publishedOrigins.removeAll()
    bindStore(nil)
    settings = nil
    vault.clear()
  }

  private var publishedOrigins = Set<String>()

  private func publishOrigin(_ id: String, store: any CloudObjectStore) async throws {
    guard !publishedOrigins.contains(id) else { return }
    let path = try managedWorkspaceRoot().appendingPathComponent(id).appendingPathComponent("workspace.json")
    guard let bytes = try? Data(contentsOf: path),
          let meta = try? decoder.decode(WorkspaceMetadata.self, from: bytes),
          meta.id == id, meta.createdHere == true else { return }
    let entry = YishanKanbanRemoteWorkspace(workspaceId: id, name: meta.name,
      updatedAt: meta.createdAt, originDevice: meta.originDevice, defaultWorkspace: false)
    let catalog = DeviceCatalog(version: 1, deviceId: deviceId, workspaces: [entry])
    let key = "yishankanban-sync/catalog/ios-\(deviceId)-\(id).json"
    try await store.put(key, data: encoder.encode(catalog))
    if self.store === store { publishedOrigins.insert(id) }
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
          let current = result[workspace.workspaceId]
          var latest = workspace
          if let current, current.updatedAt >= workspace.updatedAt { latest = current }
          latest.originDevice = latest.originDevice ?? current?.originDevice ?? workspace.originDevice
          result[workspace.workspaceId] = latest
        }
      }
      cursor = page.nextCursor
    } while cursor != nil
    cursor = nil
    repeat {
      let page = try await store.list(prefix: "yishankanban-sync/deleted-workspaces/", cursor: cursor, limit: 200)
      for key in page.keys where key.hasSuffix(".json") {
        result.removeValue(forKey: String(key.split(separator: "/").last?.dropLast(5) ?? ""))
      }
      cursor = page.nextCursor
    } while cursor != nil
    guard self.store === store else { throw CancellationError() }
    return result.values.sorted { $0.updatedAt > $1.updatedAt }
  }

  /** Finds a YishanKanban catalog when a valid S3 connection was configured with
   * a missing or stale prefix. The scan is bounded and never guesses when the
   * bucket contains more than one independent YishanKanban sync root. */
  private func discoverSyncPrefix(using value: YishanKanbanS3Settings) async throws -> String? {
    var rootSettings = value
    rootSettings.prefix = ""
    let rootStore = try provider.open(rootSettings)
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

  private func requireV1(_ id: String, store: any CloudObjectStore) async throws {
    guard Self.isSafeId(id), try await store.get("yishankanban-sync/protocols/\(id).json") == nil else {
      throw YishanKanbanS3SyncError.remoteChanged
    }
  }

  private func bootstrapRoot(_ id: String, store: any CloudObjectStore) async throws -> String {
    guard Self.isSafeId(id) else { throw YishanKanbanS3SyncError.invalidResponse }
    guard let data = try await store.get("yishankanban-sync/protocols/\(id).json") else {
      return "yishankanban-sync/workspaces/\(id)"
    }
    struct Marker: Decodable { let version: Int; let workspaceId: String; let generation: String }
    let m = try decoder.decode(Marker.self, from: data)
    guard m.version == (m.generation.hasPrefix("slots2-") ? 3 : 2), m.workspaceId == id, Self.isSafeId(m.generation) else {
      throw YishanKanbanS3SyncError.remoteChanged
    }
    return "yishankanban-sync/v2/\(id)/\(m.generation)"
  }

  private static func checkSeed(_ file: URL, id: String, root: String) throws {
    var db: OpaquePointer?
    defer { sqlite3_close(db) }
    guard sqlite3_open_v2(file.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
      throw YishanKanbanS3SyncError.corruptBootstrap
    }
    var query: OpaquePointer?
    defer { sqlite3_finalize(query) }
    let sql = """
      SELECT workspace, g.value FROM v2_identity, metadata g WHERE singleton=1
      AND g.key='sync_v2_generation' AND (SELECT value FROM metadata WHERE key='sync_protocol')=CASE WHEN g.value GLOB 'slots2-?*' THEN '2.1' ELSE '2' END
      AND workspace=(SELECT value FROM metadata WHERE key='workspace_sync_id')
      AND replica=(SELECT value FROM metadata WHERE key='replica_id')
      """
    guard sqlite3_prepare_v2(db, sql, -1, &query, nil) == SQLITE_OK, sqlite3_step(query) == SQLITE_ROW,
          let workspace = sqlite3_column_text(query, 0), let generation = sqlite3_column_text(query, 1),
          String(cString: workspace) == id, root == "yishankanban-sync/v2/\(id)/" + String(cString: generation)
    else { throw YishanKanbanS3SyncError.corruptBootstrap }
  }

  public func hasImportableBootstrap(_ id: String) async -> Bool {
    do {
      let store = try configuredStore()
      let prefix = try await bootstrapRoot(id, store: store)
      return try await store.get(prefix + "/bootstrap/latest.json") != nil
    } catch { return false }
  }

  public func downloadWorkspace(_ remote: YishanKanbanRemoteWorkspace) async throws -> URL {
    guard Self.isSafeId(remote.workspaceId) else { throw YishanKanbanS3SyncError.invalidResponse }
    guard downloadingWorkspaceIds.insert(remote.workspaceId).inserted else { throw YishanKanbanS3SyncError.remoteChanged }
    defer { downloadingWorkspaceIds.remove(remote.workspaceId) }
    let store = try configuredStore()
    let prefix = try await bootstrapRoot(remote.workspaceId, store: store)
    let v2 = prefix.hasPrefix("yishankanban-sync/v2/")
    let root = try managedWorkspaceRoot()
    let folder = root.appendingPathComponent(remote.workspaceId, isDirectory: true)
    let destination = folder.appendingPathComponent("data.sqlite")
    if fileManager.fileExists(atPath: destination.path) {
      if v2 { try Self.checkSeed(destination, id: remote.workspaceId, root: prefix) }
      // Also retry attachments for databases published by older app versions.
      guard let data = try? Data(contentsOf: folder.appendingPathComponent("workspace.json")),
            let metadata = try? decoder.decode(WorkspaceMetadata.self, from: data),
            metadata.id == remote.workspaceId else { throw YishanKanbanS3SyncError.remoteChanged }
      try await downloadMissingAttachments(workspaceId: remote.workspaceId, workspaceFolder: folder, database: destination, store: store)
      restoreLocalWorkspaceReference(remote.workspaceId)
      setWorkspaceSyncEnabled(remote.workspaceId, enabled: true)
      return destination
    }
    guard let latestBytes = try await store.get(prefix + "/bootstrap/latest.json") else {
      throw YishanKanbanS3SyncError.noBootstrap
    }
    let latest = try decoder.decode(BootstrapLatest.self, from: latestBytes)
    guard latest.version == 1, latest.workspaceId == remote.workspaceId,
          Self.isSafeId(latest.checkpointId), latest.manifestKey == "\(prefix)/checkpoints/\(latest.checkpointId)/bootstrap.json",
          let manifestBytes = try await store.get(latest.manifestKey) else {
      throw YishanKanbanS3SyncError.invalidResponse
    }
    let manifest = try decoder.decode(BootstrapManifest.self, from: manifestBytes)
    guard manifest.version == 1, manifest.workspaceId == remote.workspaceId,
          manifest.checkpointId == latest.checkpointId, manifest.chunkCount > 0,
          manifest.chunkCount <= 2048, manifest.chunkBytes > 0, manifest.chunkBytes <= 4194304,
          manifest.byteLength > 0, manifest.byteLength <= 8589934592,
          (manifest.byteLength - 1) / manifest.chunkBytes + 1 == manifest.chunkCount,
          !v2 || manifest.through.isEmpty, manifest.through.values.allSatisfy({ $0 >= 0 && $0 < Int64.max }) else {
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
        let key = "\(prefix)/checkpoints/\(manifest.checkpointId)/bootstrap/\(String(format: "%08d", index)).bin"
        guard let chunk = try await store.get(key), chunk.count == min(manifest.chunkBytes, manifest.byteLength - received) else { throw YishanKanbanS3SyncError.corruptBootstrap }
        try handle.write(contentsOf: chunk)
        digest.update(data: chunk)
        received += chunk.count
      }
      try handle.close()
      let hash = digest.finalize().map { String(format: "%02x", $0) }.joined()
      guard received == manifest.byteLength, hash == manifest.sha256.lowercased() else {
        throw YishanKanbanS3SyncError.corruptBootstrap
      }
      // Each installation needs an independent V2 stream, even on repeated downloads.
      let candidate = v2 ? folder.appendingPathComponent(UUID().uuidString + ".peer") : temporary
      defer {
        try? fileManager.removeItem(at: temporary)
        if v2 { try? fileManager.removeItem(at: candidate) }
      }
      if v2 {
        try Self.checkSeed(temporary, id: remote.workspaceId, root: prefix)
        try await client.exportCheckpoint(path: temporary.path, workspaceId: remote.workspaceId, destination: candidate.path)
        try Self.checkSeed(candidate, id: remote.workspaceId, root: prefix)
      }
      let metadata = WorkspaceMetadata(version: 1, id: remote.workspaceId, name: remote.name,
        createdAt: latest.createdAt, lastOpenedAt: ISO8601DateFormatter().string(from: Date()), originDevice: remote.originDevice, createdHere: false)
      let positions = manifest.through.mapValues { DeviceCursor(sequence: $0 + 1, offset: 0) }
      try await IOSBootstrapPublication.publish(temporary: candidate, destination: destination,
        metadata: encoder.encode(metadata), cursor: v2 ? nil : encoder.encode(positions)) {
          try await downloadMissingAttachments(workspaceId: remote.workspaceId, workspaceFolder: folder, database: candidate, store: store)
          guard try await self.bootstrapRoot(remote.workspaceId, store: store) == prefix,
                await self.isCurrentStore(store) else { throw YishanKanbanS3SyncError.remoteChanged }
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
    let local = YishanKanbanS3Settings(
      endpoint: "http://127.0.0.1:\(port)", bucket: "test", pathStyle: true,
      accessKeyId: "simulator", secretAccessKey: "local-only")
    bindStore(try provider.open(local))
    settings = local
  }

  func dropLoopbackSessionForTest() async throws {
    guard settings?.endpoint.hasPrefix("http://127.0.0.1:") == true else { throw CancellationError() }
    let id = try await currentWorkspaceId()
    setWorkspaceSyncEnabled(id, enabled: true)
    await client.dropEmbeddedSessionForTest()
  }
  #endif

  public func createLocalWorkspace(id: String, name: String, originDevice: String = "iOS",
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
    let metadata = WorkspaceMetadata(version: 1, id: id, name: name, createdAt: now, lastOpenedAt: now, originDevice: originDevice, createdHere: true)
    try encoder.encode(metadata).write(to: draft.appendingPathComponent("workspace.json"), options: .atomic)
    setWorkspaceSyncEnabled(id, enabled: false)
    try fileManager.moveItem(at: draft, to: folder)
    return folder.appendingPathComponent("data.sqlite")
  }

  // Only a managed workspace may be renamed. Keep the database and its adjacent
  // workspace.json in agreement, including fields written by newer clients.
  public func renameLocalWorkspace(_ item: YishanKanbanLocalSyncWorkspace, name: String) throws {
    let value = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, value.count <= 64, Self.isSafeId(item.id),
          listLocalWorkspaces().contains(where: { $0.id == item.id && $0.databaseURL == item.databaseURL })
    else { throw YishanKanbanS3SyncError.remoteChanged }
    let file = item.databaseURL.deletingLastPathComponent().appendingPathComponent("workspace.json")
    let original = try Data(contentsOf: file)
    guard var fields = try JSONSerialization.jsonObject(with: original) as? [String:Any],
          fields["id"] as? String == item.id, fields["name"] as? String == item.name
    else { throw YishanKanbanS3SyncError.remoteChanged }
    fields["name"] = value
    fields["nameAutoGenerated"] = false
    let replacement = try JSONSerialization.data(withJSONObject: fields)
    var db: OpaquePointer?
    defer { sqlite3_close(db) }
    guard sqlite3_open_v2(item.databaseURL.path, &db, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK,
          sqlite3_exec(db, "BEGIN IMMEDIATE", nil,nil,nil) == SQLITE_OK else { throw YishanKanbanS3SyncError.remoteChanged }
    var committed = false
    defer { if !committed { sqlite3_exec(db,"ROLLBACK",nil,nil,nil) } }
    var query: OpaquePointer?
    defer { sqlite3_finalize(query) }
    let sql = "INSERT INTO metadata(key,value) SELECT 'workspace_name',? WHERE EXISTS(SELECT 1 FROM metadata WHERE key='workspace_sync_id' AND value=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    guard sqlite3_prepare_v2(db,sql,-1,&query,nil) == SQLITE_OK,
          sqlite3_bind_text(query,1,value,-1,transient) == SQLITE_OK,
          sqlite3_bind_text(query,2,item.id,-1,transient) == SQLITE_OK,
          sqlite3_step(query) == SQLITE_DONE, sqlite3_changes(db) == 1
    else { throw YishanKanbanS3SyncError.remoteChanged }
    try replacement.write(to: file, options: .atomic)
    guard sqlite3_exec(db,"COMMIT",nil,nil,nil) == SQLITE_OK else {
      try original.write(to: file, options: .atomic)
      throw YishanKanbanS3SyncError.remoteChanged
    }
    committed = true
    publishedOrigins.remove(item.id)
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
        syncEnabled: workspaceSyncEnabled(metadata.id), originDevice: metadata.originDevice,
        createdAt: metadata.createdHere == false ? nil : metadata.createdAt)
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
    bindStore(store?.source)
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

  struct SignalSample {
    let store: ObjectIdentifier
    let key: String
    let bytes: Data?
    let time: TimeInterval

    func unchanged(since old: SignalSample) -> Bool {
      store == old.store && key == old.key && bytes == old.bytes && (0..<300).contains(time - old.time)
    }
  }
  private var consumedSignal: SignalSample?

  public func synchronize(maxTurns: Int = 100) async throws -> [SyncEntityChange] {
    try await synchronizeIfNeeded(periodic: false, maxTurns: maxTurns) ?? []
  }

  // Only acknowledge the token observed BEFORE a successful pull. A newer
  // publication during the pull must still wake the following poll.
  public func synchronizeIfNeeded(periodic: Bool, maxTurns: Int = 100) async throws -> [SyncEntityChange]? {
    try Task.checkCancellation()
    var appliedChanges: [SyncEntityChange] = []
    let store = try configuredStore()
    let epoch = configurationEpoch
    let initialIdentity = try await client.syncIdentity()
    let binding = CloudBinding(destination: store.destination, workspaceID: initialIdentity.workspaceId,
      generation: initialIdentity.v2Generation, epoch: epoch)
    guard Self.isSafeId(initialIdentity.workspaceId) else { throw YishanKanbanS3SyncError.invalidResponse }
    let key = "yishankanban-sync/workspaces/\(initialIdentity.workspaceId)/signal.json"
    var sample: SignalSample?
    do {
      let bytes = try await store.get(key)
      sample = SignalSample(store: ObjectIdentifier(store), key: key, bytes: bytes, time: ProcessInfo.processInfo.systemUptime)
    } catch { try Task.checkCancellation() } // Missing signal permissions must not block sync.
    guard epoch == configurationEpoch else { throw CancellationError() }
    if periodic, let old = consumedSignal, let sample, sample.unchanged(since: old),
       case .object(let status) = try await client.syncStatus(),
       case .number(0) = status["pendingUploadCount"],
       case .number(0) = status["downloadedPendingCount"] { return nil }
    let current = try await client.syncIdentity()
    guard let active = self.store, binding == CloudBinding(destination: active.destination,
      workspaceID: current.workspaceId, generation: current.v2Generation, epoch: configurationEpoch)
      else { throw CancellationError() }
    consumedSignal = nil
    if let generation = initialIdentity.v2Generation {
      struct Marker: Decodable { let version: Int; let workspaceId: String; let generation: String }
      struct Turn: Decodable { let more: Bool; let blocked: Int; let changes: [SyncEntityChange] }
      let id = initialIdentity.workspaceId
      for _ in 0..<maxTurns {
        try Task.checkCancellation()
        guard let bytes = try await store.get("yishankanban-sync/protocols/\(id).json"),
              let marker = try? decoder.decode(Marker.self, from: bytes),
              marker.version == (generation.hasPrefix("slots2-") ? 3 : 2), marker.workspaceId == id, marker.generation == generation else {
          throw YishanKanbanS3SyncError.remoteChanged
        }
        let output = try await exchangeV2Objects(generation: generation, workspaceId: id, store: store)
        let turn = try decoder.decode(Turn.self, from: Data(output.utf8))
        appliedChanges.append(contentsOf: turn.changes)
        guard turn.blocked == 0 else { throw YishanKanbanS3SyncError.remoteChanged }
        if !turn.more {
          consumedSignal = sample
          Task(priority: .utility) { try? await self.publishV2Seed(id, generation: generation, store: store) }
          break
        }
        await Task.yield()
      }
      try await publishOrigin(id, store: store)
      return appliedChanges
    }
    try await requireV1(initialIdentity.workspaceId, store: store)
    try await publishOrigin(initialIdentity.workspaceId, store: store)
    let cursorKey = "yishankanban.s3.bootstrap-cursor.\(initialIdentity.workspaceId)"
    let cursorFile = try managedWorkspaceRoot().appendingPathComponent(initialIdentity.workspaceId)
      .appendingPathComponent(IOSBootstrapPublication.cursorFilename)
    let hasCursorFile = fileManager.fileExists(atPath: cursorFile.path)
    let cursorData = hasCursorFile ? try Data(contentsOf: cursorFile) : UserDefaults.standard.data(forKey: cursorKey)
    let bootstrapCursor = cursorData
      .flatMap { String(data: $0, encoding: .utf8) }
    if let cursorData { _ = try decoder.decode([String: DeviceCursor].self, from: cursorData) }
    // A stream identifies the installation. Each local workspace keeps its
    // own replica across reconnects. Only a downloaded copy needs a new one.
    if let bootstrapCursor {
      let replica = UUID().uuidString.lowercased()
      try await client.adoptSyncReplica(replica, pullCursor: bootstrapCursor)
    }
    // Do not advance the remote cursor until the bootstrap marker is consumed.
    // If removal fails, retrying adoption is safe and no packs have been applied.
    if hasCursorFile { try fileManager.removeItem(at: cursorFile) }
    if bootstrapCursor != nil { UserDefaults.standard.removeObject(forKey: cursorKey) }
    for _ in 0..<maxTurns {
      try Task.checkCancellation()
      try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
      let identity = try await client.syncIdentity()
      var moreBaseline = false
      for _ in 0..<8 {
        try Task.checkCancellation()
        try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
        moreBaseline = try await client.seedSyncBaseline(limit: 100)
        if !moreBaseline { break }
        await Task.yield()
      }
      try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
      let pending = try await client.pendingSyncOperations(limit: 100)
      let pushed = pending.isEmpty ? 0 : try await push(pending, identity: identity, store: store)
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
      if !pulled.hasMore && pushed == pending.count && pending.count < 100 && !moreBaseline {
        let root = try managedWorkspaceRoot().appendingPathComponent(identity.workspaceId, isDirectory: true)
        if !inspectedAttachments.contains(identity.workspaceId) {
          try await downloadMissingAttachments(workspaceId: identity.workspaceId, workspaceFolder: root,
            database: root.appendingPathComponent("data.sqlite"), store: store)
          inspectedAttachments.insert(identity.workspaceId)
        }
        try Task.checkCancellation()
        try await ensureWorkspaceIdentity(initialIdentity.workspaceId)
        try await client.recordSyncRuntimeStatus(message: nil)
        Task(priority: .background) {
          do { try await self.publishCheckpoint(identity.workspaceId, root: root, store: store) }
          catch is CancellationError { }
          catch { /* An unacknowledged page is retried on the next sync. */ }
        }
        consumedSignal = sample
        return appliedChanges
      }
    }
    throw YishanKanbanS3SyncError.remoteChanged
  }

  private struct Progress: Codable {
    var publication: KernelClient.Publication
    var cursor: KernelClient.PublicationPage.Cursor?
  }
  private var publishing = false
  private var nextCheck = [String: Date]()

  // Bootstrap publication is separate from the foreground sync turn. Never
  // reuse a working directory or clean up a potentially committed pointer.
  private func publishV2Seed(_ id: String, generation: String, store: any CloudObjectStore) async throws {
    let prefix = "yishankanban-sync/v2/\(id)/\(generation)"
    guard self.store === store, !publishing, (nextCheck[prefix] ?? .distantPast) <= Date() else { return }
    publishing = true
    defer { publishing = false }
    nextCheck[prefix] = Date().addingTimeInterval(60)
    let pointer = prefix + "/bootstrap/latest.json"
    if try await store.get(pointer) != nil {
      nextCheck[prefix] = .distantFuture
      return
    }
    let folder = try managedWorkspaceRoot().appendingPathComponent(id)
    let database = folder.appendingPathComponent("data.sqlite")
    let temp = fileManager.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".seed")
    defer { try? fileManager.removeItem(at: temp) }
    try await ensureWorkspaceIdentity(id)
    try await client.exportCheckpoint(path: database.path, workspaceId: id, destination: temp.path)
    try Self.checkSeed(temp, id: id, root: prefix)
    let images = try await client.bootstrapImageNames(path: temp.path, workspaceId: id)
    try await transferImageNames(Set(images), workspaceId: id, store: store, upload: true)
    let checkpoint = UUID().uuidString.lowercased()
    let base = prefix + "/checkpoints/" + checkpoint
    var pending = [String]()
    var committing = false
    do {
      let handle = try FileHandle(forReadingFrom: temp)
      defer { try? handle.close() }
      var hash = SHA256(), count = 0, total = 0
      let size = 4194304
      while let chunk = try handle.read(upToCount: size), !chunk.isEmpty {
        try Task.checkCancellation()
        guard self.store === store, count < 2048 else { throw YishanKanbanS3SyncError.remoteChanged }
        let key = base + "/bootstrap/" + String(format: "%08d", count) + ".bin"
        pending.append(key)
        try await store.put(key, data: chunk, ifNoneMatch: true)
        guard try await store.get(key) == chunk else { throw YishanKanbanS3SyncError.corruptBootstrap }
        hash.update(data: chunk)
        count += 1
        total += chunk.count
      }
      guard total > 0, (total - 1) / size + 1 == count else { throw YishanKanbanS3SyncError.corruptBootstrap }
      let created = ISO8601DateFormatter().string(from: Date())
      let meta = BootstrapManifest(version: 1, workspaceId: id, checkpointId: checkpoint, createdAt: created,
        byteLength: total, sha256: hash.finalize().map { String(format: "%02x", $0) }.joined(),
        chunkCount: count, chunkBytes: size, through: [:])
      let key = base + "/bootstrap.json"
      let data = try encoder.encode(meta)
      pending.append(key)
      try await store.put(key, data: data, ifNoneMatch: true)
      try await ensureWorkspaceIdentity(id)
      guard self.store === store, try await store.get(key) == data,
            try await bootstrapRoot(id, store: store) == prefix,
            try await store.get("yishankanban-sync/deleted-workspaces/\(id).json") == nil,
            try await store.get(pointer) == nil else { throw YishanKanbanS3SyncError.remoteChanged }
      let latest = BootstrapLatest(version: 1, workspaceId: id, checkpointId: checkpoint, manifestKey: key, createdAt: created)
      committing = true
      try await store.put(pointer, data: encoder.encode(latest), ifNoneMatch: true)
      guard try await store.get(pointer) != nil else { throw YishanKanbanS3SyncError.remoteChanged }
      nextCheck[prefix] = .distantFuture
    } catch {
      if committing, let saved = try? await store.get(pointer),
         let winner = try? decoder.decode(BootstrapLatest.self, from: saved),
         winner.workspaceId == id, winner.checkpointId != checkpoint { committing = false }
      if !committing { for key in pending { try? await store.remove(key) } }
      throw error
    }
  }

  private func publishCheckpoint(_ id: String, root: URL, store: any CloudObjectStore) async throws {
    guard !publishing, self.store === store else { return }
    let target: String
    switch store.destination {
    case .s3(let endpoint, let bucket, let prefix):
      target = [endpoint, bucket, prefix, deviceId, id].joined(separator: "\n")
    case .official(let account):
      target = "official:" + (try encoder.encode([account, deviceId, id])).base64EncodedString()
    }
    let scope = SHA256.hash(data: Data(target.utf8)).map { String(format: "%02x", $0) }.joined()
    guard (nextCheck[scope] ?? .distantPast) <= Date() else { return }
    publishing = true
    defer { publishing = false }
    let state = root.appendingPathComponent(".checkpoint-\(scope).json")
    let prefix = "yishankanban-sync/workspaces/\(id)"
    func validate() async throws {
      try Task.checkCancellation()
      try await ensureWorkspaceIdentity(id)
      guard self.store === store else { throw CancellationError() }
    }
    func immutable(_ key: String, _ bytes: Data) async throws {
      try await validate()
      do { try await store.put(key, data: bytes, ifNoneMatch: true) }
      catch {
        guard try await store.get(key) == bytes else {
          // Never overwrite a chunk after a crash and an intervening edit.
          try? fileManager.removeItem(at: state)
          throw error
        }
      }
    }
    var work: Progress
    if fileManager.fileExists(atPath: state.path) {
      work = try decoder.decode(Progress.self, from: Data(contentsOf: state))
      guard work.publication.deviceId == deviceId, Self.isSafeId(work.publication.checkpointId) else {
        throw YishanKanbanS3SyncError.invalidResponse
      }
    } else {
      if let raw = try await store.get("\(prefix)/bootstrap/latest.json"),
         let latest = try? decoder.decode(BootstrapLatest.self, from: raw), latest.workspaceId == id,
         let date = Self.checkpointDate(latest.createdAt), date <= Date(), Date().timeIntervalSince(date) < 604800 {
        nextCheck[scope] = Date().addingTimeInterval(3600)
        return
      }
      var through: [String: Int64] = [:]
      for key in try await listAll(store: store, prefix: "\(prefix)/manifests") where key.hasSuffix(".json") {
        guard let raw = try await store.get(key) else { throw YishanKanbanS3SyncError.remoteChanged }
        let m = try decoder.decode(DeviceManifest.self, from: raw)
        guard m.workspaceId == id, m.version == 1, Self.isSafeId(m.deviceId),
              key == "\(prefix)/manifests/\(m.deviceId).json", m.latestSequence >= 0 else {
          throw YishanKanbanS3SyncError.invalidResponse
        }
        through[m.deviceId] = m.latestSequence
      }
      work = Progress(publication: .init(deviceId: deviceId, through: through))
    }
    let checkpoint = work.publication.checkpointId
    let folder = "\(prefix)/checkpoints/\(checkpoint)"
    // Yield between bounded pages. A persisted cursor only follows a verified PUT.
    for _ in 0..<12 {
      try await validate()
      let page = try await client.checkpointPage(workspaceId: id, cursor: work.cursor, publication: work.publication)
      if page.deferred == true { return }
      guard let objects = page.objects else { throw YishanKanbanS3SyncError.invalidResponse }
      if let chunk = objects.chunk {
        try await immutable("\(folder)/chunks/\(String(format: "%08d", work.publication.chunkCount)).json", Data(chunk.utf8))
        work.publication.chunkCount += 1
        work.publication.entityCount += page.rows.count
      }
      work.cursor = page.nextCursor
      try await validate()
      if work.cursor != nil {
        try encoder.encode(work).write(to: state, options: .atomic)
        await Task.yield()
        continue
      }
      guard let manifest = objects.manifest, let latest = objects.latest else { throw YishanKanbanS3SyncError.invalidResponse }
      if fileManager.fileExists(atPath: state.path) { try fileManager.removeItem(at: state) }
      try await immutable("\(folder)/manifest.json", Data(manifest.utf8))
      try await validate()
      try await requireV1(id, store: store)
      try await store.put("\(prefix)/checkpoints/latest.json", data: Data(latest.utf8))
      let temp = fileManager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      try await client.exportCheckpoint(path: root.appendingPathComponent("data.sqlite").path, workspaceId: id, destination: temp.path)
      defer { try? fileManager.removeItem(at: temp) }
      let handle = try FileHandle(forReadingFrom: temp)
      defer { try? handle.close() }
      let size = 4 * 1024 * 1024
      var hash = SHA256(), count = 0, total = 0
      while let data = try handle.read(upToCount: size), !data.isEmpty {
        guard count < 2048 else { throw YishanKanbanS3SyncError.invalidResponse }
        try await immutable("\(folder)/bootstrap/\(String(format: "%08d", count)).bin", data)
        hash.update(data: data)
        count += 1
        total += data.count
      }
      guard total > 0 else { throw YishanKanbanS3SyncError.invalidResponse }
      let created = ISO8601DateFormatter().string(from: Date())
      let meta = BootstrapManifest(version: 1, workspaceId: id, checkpointId: checkpoint, createdAt: created,
        byteLength: total, sha256: hash.finalize().map { String(format: "%02x", $0) }.joined(),
        chunkCount: count, chunkBytes: size, through: work.publication.through)
      let key = "\(folder)/bootstrap.json"
      try await immutable(key, encoder.encode(meta))
      try await validate()
      let pointer = BootstrapLatest(version: 1, workspaceId: id, checkpointId: checkpoint, manifestKey: key, createdAt: created)
      try await requireV1(id, store: store)
      try await store.put("\(prefix)/bootstrap/latest.json", data: encoder.encode(pointer))
      nextCheck[scope] = Date().addingTimeInterval(604800)
      return
    }
  }

  private static func checkpointDate(_ value: String) -> Date? {
    let iso = ISO8601DateFormatter()
    if let date = iso.date(from: value) { return date }
    iso.formatOptions.insert(.withFractionalSeconds)
    return iso.date(from: value)
  }

  private func transferImages(_ payloads: [[String: JSONValue]], workspaceId: String,
                              store: any CloudObjectStore, upload: Bool) async throws {
    try await transferImageNames(NoteSyncImages.names(payloads), workspaceId: workspaceId, store: store, upload: upload)
  }

  private func transferImageNames(_ names: Set<String>, workspaceId: String,
                                  store: any CloudObjectStore, upload: Bool) async throws {
    if names.isEmpty { return }
    let folder = try managedWorkspaceRoot().appendingPathComponent(workspaceId).appendingPathComponent("assets/images")
    let workspace = folder.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("data.sqlite")
    for name in names {
      try Task.checkCancellation()
      let url = folder.appendingPathComponent(name)
      let key = "yishankanban-sync/workspaces/\(workspaceId)/assets/images/\(name)"
      if upload {
        if let existing = try await store.get(key) {
          try await NoteSyncImages.validate(existing, name: name, client: client)
          _ = try NoteSyncImages.storeVerified(existing, extension: url.pathExtension, workspace: workspace, repair: true)
          continue
        }
        let bytes = try Data(contentsOf: url)
        try await NoteSyncImages.validate(bytes, name: name, client: client)
        try await store.put(key, data: bytes, ifNoneMatch: true)
      } else {
        if let local = try? Data(contentsOf: url), (try? await NoteSyncImages.validate(local, name: name, client: client)) != nil { continue }
        guard let bytes = try await store.get(key) else { throw YishanKanbanS3SyncError.invalidResponse }
        try await NoteSyncImages.validate(bytes, name: name, client: client)
        _ = try NoteSyncImages.storeVerified(bytes, extension: url.pathExtension, workspace: workspace, repair: true)
      }
    }
  }

  private func push(_ operations: [SyncOperation], identity: SyncIdentity,
                    store: any CloudObjectStore) async throws -> Int {
    let prefix = "yishankanban-sync/workspaces/\(identity.workspaceId)"
    try await requireV1(identity.workspaceId, store: store)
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
    var pack = ChangePack(version: 1, workspaceId: identity.workspaceId, deviceId: deviceId,
      sequence: sequence, createdAt: createdAt, operations: packed)
    let key = "\(prefix)/changes/\(deviceId)/\(Self.packName(sequence))"
    do {
      try await store.put(key, data: encoder.encode(pack), ifNoneMatch: true)
    } catch {
      try Task.checkCancellation()
      guard let bytes = try await store.get(key),
            let saved = try? decoder.decode(ChangePack.self, from: bytes),
            saved.version == 1, saved.workspaceId == identity.workspaceId, saved.deviceId == deviceId,
            saved.sequence == sequence, !saved.operations.isEmpty, saved.operations.count <= packed.count,
            ISO8601DateFormatter().date(from: saved.createdAt) != nil else { throw error }
      let canonical = JSONEncoder()
      canonical.outputFormatting = [.sortedKeys]
      for (original, candidate) in zip(saved.operations, packed) {
        var expected = candidate
        expected.retryCount = original.retryCount
        expected.syncRevision = original.syncRevision
        guard original.syncRevision > candidate.baseRevision,
              try canonical.encode(original) == canonical.encode(expected) else { throw error }
      }
      try await ensureWorkspaceIdentity(identity.workspaceId)
      pack = saved
    }
    try await requireV1(identity.workspaceId, store: store)
    try await store.put(manifestKey, data: try encoder.encode(DeviceManifest(version: 1,
      workspaceId: identity.workspaceId, deviceId: deviceId, latestSequence: sequence, updatedAt: pack.createdAt)))
    await store.publishSignal(identity.workspaceId)
    try Task.checkCancellation()
    try await ensureWorkspaceIdentity(identity.workspaceId)
    for operation in pack.operations {
      try await client.acknowledgeSyncOperation(id: operation.operationId, revision: operation.syncRevision)
    }
    return pack.operations.count
  }

  private func pull(identity: SyncIdentity, cursor: String?, store: any CloudObjectStore,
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
                           store: any CloudObjectStore) async throws {
    try await requireV1(identity.workspaceId, store: store)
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

  private func isCurrentStore(_ candidate: any CloudObjectStore) -> Bool { store === candidate }

  private func configuredStore() throws -> any CloudObjectStore {
    guard let store, store.destination.permitsSync(store.subscription) else { throw YishanKanbanS3SyncError.invalidConfiguration }
    return store
  }

  private func ensureWorkspaceIdentity(_ expectedId: String) async throws {
    let current = try await client.syncIdentity()
    guard current.workspaceId == expectedId else { throw CancellationError() }
  }

  public func restoreLocalArchive(_ file: URL, extract: @Sendable (String, String) -> String,
      admit: @Sendable (String) async -> Bool) async throws -> URL? {
    let root = try managedWorkspaceRoot()
    let draft = root.appendingPathComponent(".import-" + UUID().uuidString, isDirectory: true)
    defer { try? fileManager.removeItem(at: draft) }
    let id = extract(file.path, draft.path)
    guard Self.isSafeId(id) else { throw CocoaError(.fileReadCorruptFile) }
    let folder = root.appendingPathComponent(id, isDirectory: true)
    guard !fileManager.fileExists(atPath: folder.path) else { throw CocoaError(.fileWriteFileExists) }
    guard await admit(id) else { return nil }
    try fileManager.moveItem(at: draft, to: folder)
    setWorkspaceSyncEnabled(id, enabled: false)
    restoreLocalWorkspaceReference(id)
    return folder.appendingPathComponent("data.sqlite")
  }

  public func isManagedDatabase(_ file: URL) throws -> Bool {
    let root = try managedWorkspaceRoot()
    return file.lastPathComponent == "data.sqlite" &&
      file.deletingLastPathComponent().deletingLastPathComponent().resolvingSymlinksInPath().path == root.resolvingSymlinksInPath().path
  }

  private func managedWorkspaceRoot() throws -> URL {
    guard let root = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
      throw YishanKanbanS3SyncError.invalidConfiguration
    }
    let value = root.appendingPathComponent("YishanKanban/Workspaces", isDirectory: true)
    try fileManager.createDirectory(at: value, withIntermediateDirectories: true)
    return value
  }

  private func decodeOptional<T: Decodable>(_ data: Data?) async throws -> T? {
    guard let data else { return nil }
    return try decoder.decode(T.self, from: data)
  }

  private func transferV2Images(_ bytes: Data, key: String, workspaceId: String, store: any CloudObjectStore, upload: Bool) async throws {
    struct Segment: Decodable { let version: Int; let operations: [[String: JSONValue]]; let history: [[String: JSONValue]]? }
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    guard key.hasSuffix("-" + digest + ".json") else { throw YishanKanbanS3SyncError.invalidResponse }
    let segment = try decoder.decode(Segment.self, from: bytes)
    guard segment.version == 2 else { throw YishanKanbanS3SyncError.invalidResponse }
    try await transferImages(segment.operations + (segment.history ?? []), workspaceId: workspaceId, store: store, upload: upload)
  }

  private func exchangeV2Objects(generation: String, workspaceId: String, store: any CloudObjectStore) async throws -> String {
    var results: [SyncV2Object] = []
    for _ in 0..<8 {
      try Task.checkCancellation()
      guard self.store === store else { throw CancellationError() }
      let step = try await client.exchangeSyncV2(generation: generation, workspaceId: workspaceId, results: results)
      if let reply = step.completion { return reply }
      guard var action = step.action else { throw YishanKanbanS3SyncError.invalidResponse }
      switch action.kind {
      case "list":
        var keys: [String] = []
        var cursor: String?
        var seen = Set<String>()
        repeat {
          let page = try await store.list(prefix: action.key, cursor: cursor, limit: 500)
          keys.append(contentsOf: page.keys)
          cursor = page.nextCursor
          guard keys.count <= 50_000 else { throw YishanKanbanS3SyncError.invalidResponse }
          if let cursor, !seen.insert(cursor).inserted { throw YishanKanbanS3SyncError.invalidResponse }
        } while cursor != nil
        action.keys = keys
      case "get":
        guard let bytes = try await store.get(action.key), bytes.count <= 8 * 1024 * 1024 else {
          throw YishanKanbanS3SyncError.invalidResponse
        }
        try await transferV2Images(bytes, key: action.key, workspaceId: workspaceId, store: store, upload: false)
        action.body = bytes
      case "delete":
        let root = "yishankanban-sync/v2/\(workspaceId)/\(generation)/streams/"
        guard let slash = action.key.lastIndex(of: "/") else { throw YishanKanbanS3SyncError.invalidResponse }
        let directory = String(action.key.prefix(through: slash))
        guard action.key.hasPrefix(root),
              String(action.key.dropFirst(root.count)).range(of: #"^[a-zA-Z0-9_-]{1,128}/[0-9]{20}(~[0-9]{20})?-[a-f0-9]{64}\.json$"#, options: .regularExpression) != nil,
              results.first?.keys?.contains(action.key) == true,
              results.contains(where: { $0.kind == "get" && $0.key != action.key && $0.key.hasPrefix(directory) && $0.key.contains("~") && $0.body != nil })
        else { throw YishanKanbanS3SyncError.invalidResponse }
        try await store.remove(action.key)
      case "put":
        guard let bytes = action.body, bytes.count <= 8 * 1024 * 1024 else {
          throw YishanKanbanS3SyncError.invalidResponse
        }
        try await transferV2Images(bytes, key: action.key, workspaceId: workspaceId, store: store, upload: true)
        try await store.put(action.key, data: bytes)
        await store.publishSignal(workspaceId)
        action.body = nil
      default: throw YishanKanbanS3SyncError.invalidResponse
      }
      results.append(action)
    }
    throw YishanKanbanS3SyncError.invalidResponse
  }

  private func listAll(store: any CloudObjectStore, prefix: String) async throws -> [String] {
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

  private func downloadMissingAttachments(workspaceId: String, workspaceFolder: URL, database: URL,
                                          store: any CloudObjectStore) async throws {
    let names = try await client.bootstrapImageNames(path: database.path, workspaceId: workspaceId)
    guard names.count <= 100_000 else { throw YishanKanbanS3SyncError.invalidResponse }
    let remotePrefix = "yishankanban-sync/workspaces/\(workspaceId)/assets/images/"
    let destination = workspaceFolder.appendingPathComponent("assets/images", isDirectory: true)
    try fileManager.createDirectory(at: destination, withIntermediateDirectories: true)
    for name in names {
      try Task.checkCancellation()
      let target = destination.appendingPathComponent(name)
      if let local = try? Data(contentsOf: target), try await client.validateSyncImage(local, name: name) { continue }
      guard let bytes = try await store.get(remotePrefix + name) else { throw YishanKanbanS3SyncError.invalidResponse }
      try await NoteSyncImages.validate(bytes, name: name, client: client)
      try bytes.write(to: target, options: .atomic)
    }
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
private struct WorkspaceMetadata: Codable {
  let version: Int
  let id: String
  let name: String
  let createdAt: String
  let lastOpenedAt: String
  var originDevice: String?
  var createdHere: Bool?
}
private struct DeviceManifest: Codable { let version: Int; let workspaceId: String; let deviceId: String; let latestSequence: Int64; let updatedAt: String }
private struct DeviceCursor: Codable { var sequence: Int64; var offset: Int }
private struct DeviceAcknowledgement: Codable { let version: Int; let workspaceId: String; let deviceId: String; let consumedThrough: [String: Int64]; let updatedAt: String }
private struct ChangePack: Codable { let version: Int; let workspaceId: String; let deviceId: String; let sequence: Int64; let createdAt: String; let operations: [PackedOperation] }
private struct PackedOperation: Codable {
  let operationId: String; let entityType: String; let entityId: String; let operation: String
  let payload: [String: JSONValue]; let baseRevision: Int64; let entityVersion: Int64
  let deviceId: String; var retryCount: Int64; var syncRevision: Int64
  init(operation: SyncOperation, syncRevision: Int64) {
    operationId = operation.operationId; entityType = operation.entityType; entityId = operation.entityId
    self.operation = operation.operation; payload = operation.payload; baseRevision = operation.baseRevision
    entityVersion = operation.entityVersion; deviceId = operation.deviceId; retryCount = operation.retryCount
    self.syncRevision = syncRevision
  }
}

struct CloudObjectPage { let keys: [String]; let nextCursor: String? }

struct S3SigningCredentials: Sendable {
  let accessKeyId: String
  let secretAccessKey: String
  let sessionToken: String
}

struct CredentialSource<Value: Sendable>: Sendable {
  let resolve: @Sendable () async throws -> Value
}

private actor YishanKanbanS3ObjectStore: CloudObjectStore {
  private let credentials: CredentialSource<S3SigningCredentials>
  nonisolated let subscription = CloudSubscription.none
  nonisolated let destination: CloudDestination
  private let settings: YishanKanbanS3Settings
  private let endpoint: URL
  private let prefix: String
  private let session: URLSession

  init(settings: YishanKanbanS3Settings, credentials: CredentialSource<S3SigningCredentials>? = nil) throws {
    let region = settings.region.trimmingCharacters(in: .whitespacesAndNewlines)
    guard settings.hasRequiredFields else {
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
    destination = .s3(endpoint: settings.endpoint, bucket: settings.bucket, prefix: settings.prefix)
    let fixed = S3SigningCredentials(accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey, sessionToken: settings.sessionToken)
    self.credentials = credentials ?? CredentialSource { fixed }
    self.settings = settings
    prefix = settings.prefix.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
    session = URLSession(configuration: .ephemeral)
  }

  func list(prefix value: String, cursor: String?, limit: Int) async throws -> CloudObjectPage {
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

  func remove(_ value: String) async throws {
    do {
      _ = try await request(method: "DELETE", key: key(value), query: [], body: Data(), ifNoneMatch: false)
    } catch let error as S3HTTPError where error.status == 404 { return }
  }

  func put(_ value: String, data: Data, ifNoneMatch: Bool = false) async throws {
    _ = try await request(method: "PUT", key: key(value), query: [], body: data, ifNoneMatch: ifNoneMatch)
  }

  private func key(_ value: String) -> String { prefix.isEmpty ? value : "\(prefix)/\(value)" }

  private func request(method: String, key: String?, query: [(String, String)], body: Data,
                       ifNoneMatch: Bool) async throws -> Data {
    let signing = try await credentials.resolve()
    let now = Date()
    let timestamp = Self.timestamp.string(from: now)
    let date = Self.dateStamp.string(from: now)
    let payloadHash = Self.sha256(body)
    let components = try urlComponents(key: key, query: query)
    guard let url = components.url, let host = components.host else { throw YishanKanbanS3SyncError.invalidConfiguration }
    var headers = ["host": host, "x-amz-content-sha256": payloadHash, "x-amz-date": timestamp]
    if !signing.sessionToken.isEmpty { headers["x-amz-security-token"] = signing.sessionToken }
    if ifNoneMatch { headers["if-none-match"] = "*" }
    let names = headers.keys.sorted()
    let canonicalHeaders = names.map { "\($0):\(headers[$0]!.trimmingCharacters(in: .whitespaces))\n" }.joined()
    let signedHeaders = names.joined(separator: ";")
    let canonicalQuery = query.sorted { $0.0 == $1.0 ? $0.1 < $1.1 : $0.0 < $1.0 }
      .map { "\(Self.encode($0.0))=\(Self.encode($0.1))" }.joined(separator: "&")
    let canonicalRequest = "\(method)\n\(components.percentEncodedPath)\n\(canonicalQuery)\n\(canonicalHeaders)\n\(signedHeaders)\n\(payloadHash)"
    let scope = "\(date)/\(settings.region)/s3/aws4_request"
    let stringToSign = "AWS4-HMAC-SHA256\n\(timestamp)\n\(scope)\n\(Self.sha256(Data(canonicalRequest.utf8)))"
    let dateKey = Self.hmac(Data(("AWS4" + signing.secretAccessKey).utf8), Data(date.utf8))
    let regionKey = Self.hmac(dateKey, Data(settings.region.utf8))
    let serviceKey = Self.hmac(regionKey, Data("s3".utf8))
    let signingKey = Self.hmac(serviceKey, Data("aws4_request".utf8))
    let signature = Self.hmac(signingKey, Data(stringToSign.utf8)).map { String(format: "%02x", $0) }.joined()
    var request = URLRequest(url: url)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    request.httpMethod = method
    request.httpBody = body.isEmpty ? nil : body
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    request.setValue("AWS4-HMAC-SHA256 Credential=\(signing.accessKeyId)/\(scope), SignedHeaders=\(signedHeaders), Signature=\(signature)", forHTTPHeaderField: "Authorization")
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
  func parse(_ data: Data) throws -> CloudObjectPage {
    let parser = XMLParser(data: data); parser.delegate = self
    guard parser.parse() else { throw YishanKanbanS3SyncError.invalidResponse }
    return CloudObjectPage(keys: keys, nextCursor: cursor)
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
