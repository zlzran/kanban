import CloudKit
import Foundation

public enum YishanKanbanCloudAccountAvailability: String, Codable, Sendable {
  case available
  case noAccount
  case restricted
  case temporarilyUnavailable
  case couldNotDetermine
}

public struct YishanKanbanCloudWorkspace: Codable, Equatable, Identifiable, Sendable {
  public let id: String
  public let name: String
  public let zoneName: String
  public let updatedAt: Date

  public init(id: String, name: String, zoneName: String, updatedAt: Date) {
    self.id = id
    self.name = name
    self.zoneName = zoneName
    self.updatedAt = updatedAt
  }
}

public struct YishanKanbanCloudChangePack: Equatable, Sendable {
  public let workspaceId: String
  public let deviceId: String
  public let sequence: Int64
  public let createdAt: Date
  public let payload: Data
  public let sha256: String

  public init(workspaceId: String, deviceId: String, sequence: Int64, createdAt: Date,
              payload: Data, sha256: String) {
    self.workspaceId = workspaceId
    self.deviceId = deviceId
    self.sequence = sequence
    self.createdAt = createdAt
    self.payload = payload
    self.sha256 = sha256
  }
}

public struct YishanKanbanCloudZoneChanges: Sendable {
  public let packs: [YishanKanbanCloudChangePack]
  public let deletedRecordNames: [String]
  public let tokenData: Data
  public let moreComing: Bool

  public init(packs: [YishanKanbanCloudChangePack], deletedRecordNames: [String],
              tokenData: Data, moreComing: Bool) {
    self.packs = packs
    self.deletedRecordNames = deletedRecordNames
    self.tokenData = tokenData
    self.moreComing = moreComing
  }
}

public struct YishanKanbanCloudDeviceHead: Codable, Equatable, Sendable {
  public let workspaceId: String
  public let deviceId: String
  public let latestSequence: Int64
  public let updatedAt: Date

  public init(workspaceId: String, deviceId: String, latestSequence: Int64, updatedAt: Date) {
    self.workspaceId = workspaceId
    self.deviceId = deviceId
    self.latestSequence = latestSequence
    self.updatedAt = updatedAt
  }
}

public struct YishanKanbanCloudBootstrap: Codable, Equatable, Sendable {
  public let workspaceId: String
  public let checkpointId: String
  public let createdAt: Date
  public let byteLength: Int64
  public let sha256: String
  public let throughData: Data
  public let chunkCount: Int64
  public let chunkBytes: Int64

  public init(workspaceId: String, checkpointId: String, createdAt: Date,
              byteLength: Int64, sha256: String, throughData: Data,
              chunkCount: Int64 = 0, chunkBytes: Int64 = 20 * 1024 * 1024) {
    self.workspaceId = workspaceId
    self.checkpointId = checkpointId
    self.createdAt = createdAt
    self.byteLength = byteLength
    self.sha256 = sha256
    self.throughData = throughData
    self.chunkCount = chunkCount
    self.chunkBytes = chunkBytes
  }
}

public enum YishanKanbanCloudKitError: LocalizedError, Sendable {
  case invalidIdentifier
  case iCloudUnavailable(YishanKanbanCloudAccountAvailability)
  case malformedRecord
  case immutableRecordConflict
  case unsupportedSchema

  public var errorDescription: String? {
    switch self {
    case .invalidIdentifier: return "工作空间标识无效，无法使用 iCloud 同步。"
    case .iCloudUnavailable(.noAccount): return "请先在系统设置中登录 iCloud。"
    case .iCloudUnavailable(.restricted): return "当前账户受到限制，无法使用 iCloud 同步。"
    case .iCloudUnavailable: return "iCloud 暂时不可用，请稍后重试。"
    case .malformedRecord: return "iCloud 中的同步数据格式不正确，请更新应用后重试。"
    case .immutableRecordConflict: return "iCloud 中存在冲突的同步批次，请在同步设置中处理。"
    case .unsupportedSchema: return "这个远程工作空间使用了当前版本不支持的同步格式。"
    }
  }
}

/// Apple-native remote storage. It never opens the workspace SQLite file;
/// callers pass immutable Kernel change packs and apply downloaded packs only
/// after their own local transaction succeeds.
public actor YishanKanbanCloudKitStore {
  public static let defaultContainerIdentifier = "iCloud.com.seanran.yishankanban.sync"
  public static let protocolVersion: Int64 = 1

  private static let catalogZoneName = "YishanKanbanCatalog"
  private static let workspaceRecordType = "YishanKanbanWorkspace"
  private static let changePackRecordType = "YishanKanbanChangePack"
  private static let deviceHeadRecordType = "YishanKanbanDeviceHead"
  private static let bootstrapRecordType = "YishanKanbanBootstrap"
  private static let bootstrapChunkRecordType = "YishanKanbanBootstrapChunk"
  private static let attachmentRecordType = "YishanKanbanAttachment"
  private static let safeIdentifier = try! NSRegularExpression(pattern: "^[a-zA-Z0-9_-]{1,128}$")

  private let container: CKContainer
  private let database: CKDatabase

  public init(containerIdentifier: String = YishanKanbanCloudKitStore.defaultContainerIdentifier) {
    container = CKContainer(identifier: containerIdentifier)
    database = container.privateCloudDatabase
  }

  public func accountAvailability() async -> YishanKanbanCloudAccountAvailability {
    do {
      switch try await container.accountStatus() {
      case .available: return .available
      case .noAccount: return .noAccount
      case .restricted: return .restricted
      case .temporarilyUnavailable: return .temporarilyUnavailable
      case .couldNotDetermine: return .couldNotDetermine
      @unknown default: return .couldNotDetermine
      }
    } catch {
      return .couldNotDetermine
    }
  }

  public func prepareWorkspace(id: String, name: String) async throws -> YishanKanbanCloudWorkspace {
    try validateIdentifier(id)
    try await requireAvailableAccount()
    try await ensureZone(Self.catalogZoneName)
    let zoneName = Self.workspaceZoneName(id)
    try await ensureZone(zoneName)

    let zoneID = CKRecordZone.ID(zoneName: Self.catalogZoneName, ownerName: CKCurrentUserDefaultName)
    let recordID = CKRecord.ID(recordName: "workspace_\(id)", zoneID: zoneID)
    let record = (try? await database.record(for: recordID))
      ?? CKRecord(recordType: Self.workspaceRecordType, recordID: recordID)
    let now = Date()
    record["workspaceId"] = id as CKRecordValue
    record["zoneName"] = zoneName as CKRecordValue
    record["protocolVersion"] = Self.protocolVersion as CKRecordValue
    record["updatedAt"] = now as CKRecordValue
    record.encryptedValues["displayName"] = normalizedWorkspaceName(name, fallback: id) as CKRecordValue
    _ = try await save(record, policy: .changedKeys)
    return YishanKanbanCloudWorkspace(id: id, name: normalizedWorkspaceName(name, fallback: id),
      zoneName: zoneName, updatedAt: now)
  }

  public func listWorkspaces() async throws -> [YishanKanbanCloudWorkspace] {
    try await requireAvailableAccount()
    try await ensureZone(Self.catalogZoneName)
    let zoneID = CKRecordZone.ID(zoneName: Self.catalogZoneName, ownerName: CKCurrentUserDefaultName)
    let query = CKQuery(recordType: Self.workspaceRecordType, predicate: NSPredicate(value: true))
    var page = try await database.records(matching: query, inZoneWith: zoneID, resultsLimit: 200)
    var records = page.matchResults.compactMap { try? $0.1.get() }
    while let cursor = page.queryCursor {
      page = try await database.records(continuingMatchFrom: cursor, resultsLimit: 200)
      records.append(contentsOf: page.matchResults.compactMap { try? $0.1.get() })
    }
    return try records.map(Self.decodeWorkspace).sorted { $0.updatedAt > $1.updatedAt }
  }

  public func saveImmutableChangePack(_ pack: YishanKanbanCloudChangePack) async throws {
    try validateIdentifier(pack.workspaceId)
    try validateIdentifier(pack.deviceId)
    guard pack.sequence > 0, !pack.payload.isEmpty else { throw YishanKanbanCloudKitError.malformedRecord }
    try await requireAvailableAccount()
    let zoneName = Self.workspaceZoneName(pack.workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let recordName = "pack_\(pack.deviceId)_\(String(format: "%016lld", pack.sequence))"
    let recordID = CKRecord.ID(recordName: recordName, zoneID: zoneID)
    let record = CKRecord(recordType: Self.changePackRecordType, recordID: recordID)
    record["workspaceId"] = pack.workspaceId as CKRecordValue
    record["deviceId"] = pack.deviceId as CKRecordValue
    record["sequence"] = pack.sequence as CKRecordValue
    record["createdAt"] = pack.createdAt as CKRecordValue
    record["sha256"] = pack.sha256 as CKRecordValue
    record.encryptedValues["payload"] = pack.payload as CKRecordValue
    do {
      _ = try await save(record, policy: .ifServerRecordUnchanged)
    } catch let error as CKError where error.code == .serverRecordChanged {
      guard let existing = try? await database.record(for: recordID),
            let decoded = try? Self.decodeChangePack(existing), decoded.sha256 == pack.sha256,
            decoded.payload == pack.payload else {
        throw YishanKanbanCloudKitError.immutableRecordConflict
      }
    }
  }

  /// Appends one immutable pack and advances its device head in the same
  /// CloudKit zone transaction. A crash can therefore never leave an uploaded
  /// pack hidden behind a stale head.
  public func commitChangePack(_ pack: YishanKanbanCloudChangePack) async throws {
    try await commitChangePack(pack, retryingConcurrentWrite: false)
  }

  private func commitChangePack(_ pack: YishanKanbanCloudChangePack,
                                retryingConcurrentWrite: Bool) async throws {
    try validateIdentifier(pack.workspaceId)
    try validateIdentifier(pack.deviceId)
    guard pack.sequence > 0, !pack.payload.isEmpty else { throw YishanKanbanCloudKitError.malformedRecord }
    try await requireAvailableAccount()
    let zoneName = Self.workspaceZoneName(pack.workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let packID = CKRecord.ID(recordName: "pack_\(pack.deviceId)_\(String(format: "%016lld", pack.sequence))",
      zoneID: zoneID)
    let headID = CKRecord.ID(recordName: "head_\(pack.deviceId)", zoneID: zoneID)
    let existingHead = try? await database.record(for: headID)
    let latest = existingHead?["latestSequence"] as? Int64 ?? 0
    if latest >= pack.sequence {
      guard let existing = try? await database.record(for: packID),
            let decoded = try? Self.decodeChangePack(existing), decoded.sha256 == pack.sha256,
            decoded.payload == pack.payload else { throw YishanKanbanCloudKitError.immutableRecordConflict }
      return
    }
    guard pack.sequence == latest + 1 else { throw YishanKanbanCloudKitError.immutableRecordConflict }
    let packRecord = CKRecord(recordType: Self.changePackRecordType, recordID: packID)
    packRecord["workspaceId"] = pack.workspaceId as CKRecordValue
    packRecord["deviceId"] = pack.deviceId as CKRecordValue
    packRecord["sequence"] = pack.sequence as CKRecordValue
    packRecord["createdAt"] = pack.createdAt as CKRecordValue
    packRecord["sha256"] = pack.sha256 as CKRecordValue
    packRecord.encryptedValues["payload"] = pack.payload as CKRecordValue
    let headRecord = existingHead ?? CKRecord(recordType: Self.deviceHeadRecordType, recordID: headID)
    headRecord["workspaceId"] = pack.workspaceId as CKRecordValue
    headRecord["deviceId"] = pack.deviceId as CKRecordValue
    headRecord["latestSequence"] = pack.sequence as CKRecordValue
    headRecord["updatedAt"] = pack.createdAt as CKRecordValue
    do {
      let result = try await database.modifyRecords(saving: [packRecord, headRecord], deleting: [],
        savePolicy: .ifServerRecordUnchanged, atomically: true)
      _ = try result.saveResults[packID]?.get()
      _ = try result.saveResults[headID]?.get()
    } catch let error as CKError where error.code == .serverRecordChanged && !retryingConcurrentWrite {
      try await commitChangePack(pack, retryingConcurrentWrite: true)
    }
  }

  public func updateDeviceHead(workspaceId: String, deviceId: String,
                               latestSequence: Int64) async throws {
    try validateIdentifier(workspaceId)
    try validateIdentifier(deviceId)
    guard latestSequence >= 0 else { throw YishanKanbanCloudKitError.malformedRecord }
    let zoneName = Self.workspaceZoneName(workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let recordID = CKRecord.ID(recordName: "head_\(deviceId)", zoneID: zoneID)
    let record = (try? await database.record(for: recordID))
      ?? CKRecord(recordType: Self.deviceHeadRecordType, recordID: recordID)
    record["workspaceId"] = workspaceId as CKRecordValue
    record["deviceId"] = deviceId as CKRecordValue
    record["latestSequence"] = latestSequence as CKRecordValue
    record["updatedAt"] = Date() as CKRecordValue
    _ = try await save(record, policy: .ifServerRecordUnchanged)
  }

  public func deviceHeads(workspaceId: String) async throws -> [YishanKanbanCloudDeviceHead] {
    try validateIdentifier(workspaceId)
    try await requireAvailableAccount()
    let zoneName = Self.workspaceZoneName(workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let query = CKQuery(recordType: Self.deviceHeadRecordType, predicate: NSPredicate(value: true))
    var page = try await database.records(matching: query, inZoneWith: zoneID, resultsLimit: 200)
    var records = page.matchResults.compactMap { try? $0.1.get() }
    while let cursor = page.queryCursor {
      page = try await database.records(continuingMatchFrom: cursor, resultsLimit: 200)
      records.append(contentsOf: page.matchResults.compactMap { try? $0.1.get() })
    }
    return try records.map(Self.decodeDeviceHead)
  }

  public func fetchWorkspaceChanges(workspaceId: String, since tokenData: Data?,
                                    limit: Int = 200) async throws -> YishanKanbanCloudZoneChanges {
    try validateIdentifier(workspaceId)
    try await requireAvailableAccount()
    let zoneName = Self.workspaceZoneName(workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let previousToken = try tokenData.map(Self.decodeToken)
    let result = try await database.recordZoneChanges(inZoneWith: zoneID, since: previousToken,
      desiredKeys: nil, resultsLimit: min(max(limit, 1), 500))
    let records = result.modificationResultsByID.values.compactMap { value -> CKRecord? in
      guard let modification = try? value.get() else { return nil }
      return modification.record
    }
    let packRecords = records.filter { $0.recordType == Self.changePackRecordType }
    var packs: [YishanKanbanCloudChangePack] = []
    packs.reserveCapacity(packRecords.count)
    for record in packRecords { packs.append(try Self.decodeChangePack(record)) }
    packs.sort {
      if $0.deviceId == $1.deviceId { return $0.sequence < $1.sequence }
      return $0.deviceId < $1.deviceId
    }
    return YishanKanbanCloudZoneChanges(packs: packs,
      deletedRecordNames: result.deletions.map { $0.recordID.recordName },
      tokenData: try Self.encodeToken(result.changeToken), moreComing: result.moreComing)
  }

  public func uploadBootstrap(_ bootstrap: YishanKanbanCloudBootstrap, fileURL: URL) async throws {
    try validateIdentifier(bootstrap.workspaceId)
    try validateIdentifier(bootstrap.checkpointId)
    guard bootstrap.byteLength > 0, bootstrap.sha256.range(of: "^[a-f0-9]{64}$",
      options: .regularExpression) != nil else { throw YishanKanbanCloudKitError.malformedRecord }
    try await requireAvailableAccount()
    let zoneName = Self.workspaceZoneName(bootstrap.workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let chunkBytes: Int64 = 20 * 1024 * 1024
    let chunkCount = Int64((bootstrap.byteLength + chunkBytes - 1) / chunkBytes)
    guard chunkCount > 0, chunkCount <= 400 else { throw YishanKanbanCloudKitError.malformedRecord }
    let temporary = FileManager.default.temporaryDirectory
      .appendingPathComponent("yishankanban-cloudkit-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: temporary) }
    let source = try FileHandle(forReadingFrom: fileURL)
    defer { try? source.close() }
    for index in 0..<chunkCount {
      guard let bytes = try source.read(upToCount: Int(chunkBytes)), !bytes.isEmpty else {
        throw YishanKanbanCloudKitError.malformedRecord
      }
      let chunkURL = temporary.appendingPathComponent("\(index).bin")
      try bytes.write(to: chunkURL, options: .atomic)
      let chunkID = CKRecord.ID(recordName: "bootstrap_\(bootstrap.checkpointId)_\(String(format: "%04lld", index))",
        zoneID: zoneID)
      if let existing = try? await database.record(for: chunkID) {
        guard existing["byteLength"] as? Int64 == Int64(bytes.count) else {
          throw YishanKanbanCloudKitError.immutableRecordConflict
        }
        continue
      }
      let chunk = CKRecord(recordType: Self.bootstrapChunkRecordType, recordID: chunkID)
      chunk["workspaceId"] = bootstrap.workspaceId as CKRecordValue
      chunk["checkpointId"] = bootstrap.checkpointId as CKRecordValue
      chunk["index"] = index as CKRecordValue
      chunk["byteLength"] = Int64(bytes.count) as CKRecordValue
      chunk.encryptedValues["file"] = CKAsset(fileURL: chunkURL)
      _ = try await save(chunk, policy: .ifServerRecordUnchanged)
    }
    let recordID = CKRecord.ID(recordName: "bootstrap_latest", zoneID: zoneID)
    let record = (try? await database.record(for: recordID))
      ?? CKRecord(recordType: Self.bootstrapRecordType, recordID: recordID)
    let expiredCheckpointId = record["previousCheckpointId"] as? String
    let expiredChunkCount = record["previousChunkCount"] as? Int64 ?? 0
    let previousCheckpointId = record["checkpointId"] as? String
    let previousChunkCount = record["chunkCount"] as? Int64 ?? 0
    record["workspaceId"] = bootstrap.workspaceId as CKRecordValue
    record["checkpointId"] = bootstrap.checkpointId as CKRecordValue
    record["createdAt"] = bootstrap.createdAt as CKRecordValue
    record["byteLength"] = bootstrap.byteLength as CKRecordValue
    record["sha256"] = bootstrap.sha256 as CKRecordValue
    record["chunkCount"] = chunkCount as CKRecordValue
    record["chunkBytes"] = chunkBytes as CKRecordValue
    if let previousCheckpointId, previousCheckpointId != bootstrap.checkpointId {
      record["previousCheckpointId"] = previousCheckpointId as CKRecordValue
      record["previousChunkCount"] = previousChunkCount as CKRecordValue
    }
    record.encryptedValues["through"] = bootstrap.throughData as CKRecordValue
    _ = try await save(record, policy: .changedKeys)
    if let expiredCheckpointId, expiredCheckpointId != bootstrap.checkpointId,
       expiredCheckpointId != previousCheckpointId, expiredChunkCount > 0, expiredChunkCount <= 400 {
      let ids = (0..<expiredChunkCount).map { index in
        CKRecord.ID(recordName: "bootstrap_\(expiredCheckpointId)_\(String(format: "%04lld", index))",
          zoneID: zoneID)
      }
      for start in stride(from: 0, to: ids.count, by: 200) {
        let batch = Array(ids[start..<min(start + 200, ids.count)])
        _ = try? await database.modifyRecords(saving: [], deleting: batch, atomically: false)
      }
    }
  }

  public func downloadLatestBootstrap(workspaceId: String, destinationURL: URL) async throws -> YishanKanbanCloudBootstrap? {
    try validateIdentifier(workspaceId)
    try await requireAvailableAccount()
    let zoneName = Self.workspaceZoneName(workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let recordID = CKRecord.ID(recordName: "bootstrap_latest", zoneID: zoneID)
    guard let record = try? await database.record(for: recordID) else { return nil }
    let descriptor = try Self.decodeBootstrap(record)
    let fileManager = FileManager.default
    try fileManager.createDirectory(at: destinationURL.deletingLastPathComponent(),
      withIntermediateDirectories: true)
    try? fileManager.removeItem(at: destinationURL)
    fileManager.createFile(atPath: destinationURL.path, contents: nil)
    let destination = try FileHandle(forWritingTo: destinationURL)
    defer { try? destination.close() }
    for index in 0..<descriptor.chunkCount {
      let chunkID = CKRecord.ID(recordName: "bootstrap_\(descriptor.checkpointId)_\(String(format: "%04lld", index))",
        zoneID: zoneID)
      let chunk = try await database.record(for: chunkID)
      guard chunk["workspaceId"] as? String == workspaceId,
            chunk["checkpointId"] as? String == descriptor.checkpointId,
            chunk["index"] as? Int64 == index,
            let asset = chunk.encryptedValues["file"] as? CKAsset,
            let sourceURL = asset.fileURL else { throw YishanKanbanCloudKitError.malformedRecord }
      let bytes = try Data(contentsOf: sourceURL)
      let expected = min(descriptor.chunkBytes, descriptor.byteLength - index * descriptor.chunkBytes)
      guard bytes.count == Int(expected) else { throw YishanKanbanCloudKitError.malformedRecord }
      try destination.write(contentsOf: bytes)
    }
    try destination.synchronize()
    return descriptor
  }

  public func uploadAttachment(workspaceId: String, name: String, sha256: String,
                               byteLength: Int64, fileURL: URL) async throws {
    try validateIdentifier(workspaceId)
    guard Self.validAttachmentName(name), sha256 == String(name.prefix(64)),
          byteLength > 0, byteLength <= 20 * 1024 * 1024 else { throw YishanKanbanCloudKitError.malformedRecord }
    try await requireAvailableAccount()
    let zoneName = Self.workspaceZoneName(workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let recordID = CKRecord.ID(recordName: "attachment_\(name)", zoneID: zoneID)
    if let existing = try? await database.record(for: recordID),
       existing["sha256"] as? String == sha256, existing["byteLength"] as? Int64 == byteLength { return }
    let record = CKRecord(recordType: Self.attachmentRecordType, recordID: recordID)
    record["workspaceId"] = workspaceId as CKRecordValue
    record["name"] = name as CKRecordValue
    record["sha256"] = sha256 as CKRecordValue
    record["byteLength"] = byteLength as CKRecordValue
    record.encryptedValues["file"] = CKAsset(fileURL: fileURL)
    _ = try await save(record, policy: .ifServerRecordUnchanged)
  }

  public func downloadAttachment(workspaceId: String, name: String,
                                 destinationURL: URL) async throws -> Bool {
    try validateIdentifier(workspaceId)
    guard Self.validAttachmentName(name) else { throw YishanKanbanCloudKitError.malformedRecord }
    try await requireAvailableAccount()
    let zoneID = CKRecordZone.ID(zoneName: Self.workspaceZoneName(workspaceId), ownerName: CKCurrentUserDefaultName)
    let recordID = CKRecord.ID(recordName: "attachment_\(name)", zoneID: zoneID)
    guard let record = try? await database.record(for: recordID) else { return false }
    guard record["name"] as? String == name,
          let asset = record.encryptedValues["file"] as? CKAsset,
          let sourceURL = asset.fileURL else { throw YishanKanbanCloudKitError.malformedRecord }
    let fileManager = FileManager.default
    try fileManager.createDirectory(at: destinationURL.deletingLastPathComponent(),
      withIntermediateDirectories: true)
    if !fileManager.fileExists(atPath: destinationURL.path) {
      try fileManager.copyItem(at: sourceURL, to: destinationURL)
    }
    return true
  }

  public func listAttachmentNames(workspaceId: String) async throws -> [String] {
    try validateIdentifier(workspaceId)
    try await requireAvailableAccount()
    let zoneID = CKRecordZone.ID(zoneName: Self.workspaceZoneName(workspaceId),
      ownerName: CKCurrentUserDefaultName)
    let query = CKQuery(recordType: Self.attachmentRecordType, predicate: NSPredicate(value: true))
    var page = try await database.records(matching: query, inZoneWith: zoneID,
      desiredKeys: ["name"], resultsLimit: 200)
    var records = page.matchResults.compactMap { try? $0.1.get() }
    while let cursor = page.queryCursor {
      page = try await database.records(continuingMatchFrom: cursor, desiredKeys: ["name"], resultsLimit: 200)
      records.append(contentsOf: page.matchResults.compactMap { try? $0.1.get() })
      if records.count > 100_000 { throw YishanKanbanCloudKitError.malformedRecord }
    }
    return records.compactMap { $0["name"] as? String }.filter(Self.validAttachmentName).sorted()
  }

  public func ensureWorkspaceSubscription(workspaceId: String) async throws {
    try validateIdentifier(workspaceId)
    let zoneName = Self.workspaceZoneName(workspaceId)
    try await ensureZone(zoneName)
    let zoneID = CKRecordZone.ID(zoneName: zoneName, ownerName: CKCurrentUserDefaultName)
    let subscriptionID = "workspace_\(workspaceId)"
    if (try? await database.subscription(for: subscriptionID)) != nil { return }
    let subscription = CKRecordZoneSubscription(zoneID: zoneID, subscriptionID: subscriptionID)
    let notification = CKSubscription.NotificationInfo()
    notification.shouldSendContentAvailable = true
    subscription.notificationInfo = notification
    let result = try await database.modifySubscriptions(saving: [subscription], deleting: [])
    _ = try result.saveResults[subscriptionID]?.get()
  }

  public func deleteWorkspace(id: String) async throws {
    try validateIdentifier(id)
    try await requireAvailableAccount()
    let catalogZone = CKRecordZone.ID(zoneName: Self.catalogZoneName, ownerName: CKCurrentUserDefaultName)
    let workspaceRecord = CKRecord.ID(recordName: "workspace_\(id)", zoneID: catalogZone)
    let workspaceZone = CKRecordZone.ID(zoneName: Self.workspaceZoneName(id), ownerName: CKCurrentUserDefaultName)
    let records = try await database.modifyRecords(saving: [], deleting: [workspaceRecord], atomically: true)
    _ = try records.deleteResults[workspaceRecord]?.get()
    let zones = try await database.modifyRecordZones(saving: [], deleting: [workspaceZone])
    _ = try zones.deleteResults[workspaceZone]?.get()
  }

  private func requireAvailableAccount() async throws {
    let availability = await accountAvailability()
    guard availability == .available else { throw YishanKanbanCloudKitError.iCloudUnavailable(availability) }
  }

  private func ensureZone(_ name: String) async throws {
    let zoneID = CKRecordZone.ID(zoneName: name, ownerName: CKCurrentUserDefaultName)
    if (try? await database.recordZone(for: zoneID)) != nil { return }
    let result = try await database.modifyRecordZones(saving: [CKRecordZone(zoneID: zoneID)], deleting: [])
    _ = try result.saveResults[zoneID]?.get()
  }

  private func save(_ record: CKRecord, policy: CKModifyRecordsOperation.RecordSavePolicy) async throws -> CKRecord {
    let result = try await database.modifyRecords(saving: [record], deleting: [], savePolicy: policy, atomically: true)
    guard let saved = result.saveResults[record.recordID] else { throw YishanKanbanCloudKitError.malformedRecord }
    return try saved.get()
  }

  private func validateIdentifier(_ value: String) throws {
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    guard Self.safeIdentifier.firstMatch(in: value, range: range)?.range == range else {
      throw YishanKanbanCloudKitError.invalidIdentifier
    }
  }

  private static func workspaceZoneName(_ id: String) -> String { "YishanKanbanWorkspace_\(id)" }

  private func normalizedWorkspaceName(_ value: String, fallback: String) -> String {
    let result = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return String((result.isEmpty ? fallback : result).prefix(100))
  }

  private static func decodeWorkspace(_ record: CKRecord) throws -> YishanKanbanCloudWorkspace {
    guard let id = record["workspaceId"] as? String,
          let zoneName = record["zoneName"] as? String,
          let version = record["protocolVersion"] as? Int64,
          let updatedAt = record["updatedAt"] as? Date,
          let name = record.encryptedValues["displayName"] as? String else {
      throw YishanKanbanCloudKitError.malformedRecord
    }
    guard version == protocolVersion else { throw YishanKanbanCloudKitError.unsupportedSchema }
    return YishanKanbanCloudWorkspace(id: id, name: name, zoneName: zoneName, updatedAt: updatedAt)
  }

  private static func decodeChangePack(_ record: CKRecord) throws -> YishanKanbanCloudChangePack {
    guard let workspaceId = record["workspaceId"] as? String,
          let deviceId = record["deviceId"] as? String,
          let sequence = record["sequence"] as? Int64,
          let createdAt = record["createdAt"] as? Date,
          let sha256 = record["sha256"] as? String,
          let payload = record.encryptedValues["payload"] as? Data else {
      throw YishanKanbanCloudKitError.malformedRecord
    }
    return YishanKanbanCloudChangePack(workspaceId: workspaceId, deviceId: deviceId,
      sequence: sequence, createdAt: createdAt, payload: payload, sha256: sha256)
  }

  private static func decodeDeviceHead(_ record: CKRecord) throws -> YishanKanbanCloudDeviceHead {
    guard let workspaceId = record["workspaceId"] as? String,
          let deviceId = record["deviceId"] as? String,
          let latestSequence = record["latestSequence"] as? Int64,
          let updatedAt = record["updatedAt"] as? Date else {
      throw YishanKanbanCloudKitError.malformedRecord
    }
    return YishanKanbanCloudDeviceHead(workspaceId: workspaceId, deviceId: deviceId,
      latestSequence: latestSequence, updatedAt: updatedAt)
  }

  private static func decodeBootstrap(_ record: CKRecord) throws -> YishanKanbanCloudBootstrap {
    guard let workspaceId = record["workspaceId"] as? String,
          let checkpointId = record["checkpointId"] as? String,
          let createdAt = record["createdAt"] as? Date,
          let byteLength = record["byteLength"] as? Int64,
          let sha256 = record["sha256"] as? String,
          let chunkCount = record["chunkCount"] as? Int64,
          let chunkBytes = record["chunkBytes"] as? Int64,
          let throughData = record.encryptedValues["through"] as? Data else {
      throw YishanKanbanCloudKitError.malformedRecord
    }
    return YishanKanbanCloudBootstrap(workspaceId: workspaceId, checkpointId: checkpointId,
      createdAt: createdAt, byteLength: byteLength, sha256: sha256, throughData: throughData,
      chunkCount: chunkCount, chunkBytes: chunkBytes)
  }

  private static func validAttachmentName(_ value: String) -> Bool {
    value.range(of: "^[a-f0-9]{64}\\.(png|jpg|gif|webp|avif)$",
      options: .regularExpression) != nil
  }

  private static func encodeToken(_ token: CKServerChangeToken) throws -> Data {
    try NSKeyedArchiver.archivedData(withRootObject: token, requiringSecureCoding: true)
  }

  private static func decodeToken(_ data: Data) throws -> CKServerChangeToken {
    guard let token = try NSKeyedUnarchiver.unarchivedObject(ofClass: CKServerChangeToken.self, from: data) else {
      throw YishanKanbanCloudKitError.malformedRecord
    }
    return token
  }
}
