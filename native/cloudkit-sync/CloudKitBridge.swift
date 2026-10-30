import Foundation
import CloudKit

private struct BridgeRequest: Decodable {
  let method: String
  let workspaceId: String?
  let name: String?
  let deviceId: String?
  let sequence: Int64?
  let createdAt: String?
  let payloadBase64: String?
  let sha256: String?
  let tokenBase64: String?
  let limit: Int?
  let checkpointId: String?
  let filePath: String?
  let byteLength: Int64?
  let throughBase64: String?
  let attachmentName: String?
}

private struct BridgeResponse<Value: Encodable>: Encodable {
  let ok: Bool
  let result: Value?
  let error: String?
}

private struct EmptyResult: Codable {}
private struct AccountResult: Codable { let status: String }
private struct DownloadResult: Codable { let found: Bool; let bootstrap: YishanKanbanCloudBootstrap? }
private struct AttachmentResult: Codable { let found: Bool }
private struct ChangeResult: Codable {
  struct Pack: Codable {
    let workspaceId: String
    let deviceId: String
    let sequence: Int64
    let createdAt: String
    let payloadBase64: String
    let sha256: String
  }
  let packs: [Pack]
  let deletedRecordNames: [String]
  let tokenBase64: String
  let moreComing: Bool
}

private final class ResultBox: @unchecked Sendable {
  private let lock = NSLock()
  private var value: String?
  func store(_ next: String) { lock.lock(); value = next; lock.unlock() }
  func load() -> String? { lock.lock(); let result = value; lock.unlock(); return result }
}

private let cloudStore = YishanKanbanCloudKitStore()
private let bridgeEncoder: JSONEncoder = {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
  return encoder
}()

private func encode<Value: Encodable>(_ response: BridgeResponse<Value>) -> String {
  guard let data = try? bridgeEncoder.encode(response), let result = String(data: data, encoding: .utf8) else {
    return "{\"ok\":false,\"error\":\"iCloud 同步响应格式不正确。\"}"
  }
  return result
}

private func perform(_ request: BridgeRequest) async -> String {
  do {
    switch request.method {
    case "account-status":
      return encode(BridgeResponse(ok: true,
        result: AccountResult(status: await cloudStore.accountAvailability().rawValue), error: nil))
    case "list-workspaces":
      return encode(BridgeResponse(ok: true, result: try await cloudStore.listWorkspaces(), error: nil))
    case "prepare-workspace":
      guard let workspaceId = request.workspaceId, let name = request.name else {
        throw YishanKanbanCloudKitError.malformedRecord
      }
      return encode(BridgeResponse(ok: true,
        result: try await cloudStore.prepareWorkspace(id: workspaceId, name: name), error: nil))
    case "put-change-pack", "commit-change-pack":
      guard let workspaceId = request.workspaceId, let deviceId = request.deviceId,
            let sequence = request.sequence, let createdAt = request.createdAt,
            let createdDate = ISO8601DateFormatter().date(from: createdAt),
            let payload = request.payloadBase64.flatMap({ Data(base64Encoded: $0) }),
            let sha256 = request.sha256 else { throw YishanKanbanCloudKitError.malformedRecord }
      let pack = YishanKanbanCloudChangePack(workspaceId: workspaceId, deviceId: deviceId,
        sequence: sequence, createdAt: createdDate, payload: payload, sha256: sha256)
      if request.method == "commit-change-pack" { try await cloudStore.commitChangePack(pack) }
      else { try await cloudStore.saveImmutableChangePack(pack) }
      return encode(BridgeResponse(ok: true, result: EmptyResult(), error: nil))
    case "update-device-head":
      guard let workspaceId = request.workspaceId, let deviceId = request.deviceId,
            let sequence = request.sequence else { throw YishanKanbanCloudKitError.malformedRecord }
      try await cloudStore.updateDeviceHead(workspaceId: workspaceId, deviceId: deviceId,
        latestSequence: sequence)
      return encode(BridgeResponse(ok: true, result: EmptyResult(), error: nil))
    case "list-device-heads":
      guard let workspaceId = request.workspaceId else { throw YishanKanbanCloudKitError.malformedRecord }
      return encode(BridgeResponse(ok: true, result: try await cloudStore.deviceHeads(workspaceId: workspaceId), error: nil))
    case "fetch-changes":
      guard let workspaceId = request.workspaceId else { throw YishanKanbanCloudKitError.malformedRecord }
      let changes = try await cloudStore.fetchWorkspaceChanges(workspaceId: workspaceId,
        since: request.tokenBase64.flatMap({ Data(base64Encoded: $0) }), limit: request.limit ?? 200)
      let formatter = ISO8601DateFormatter()
      let result = ChangeResult(packs: changes.packs.map {
        ChangeResult.Pack(workspaceId: $0.workspaceId, deviceId: $0.deviceId,
          sequence: $0.sequence, createdAt: formatter.string(from: $0.createdAt),
          payloadBase64: $0.payload.base64EncodedString(), sha256: $0.sha256)
      }, deletedRecordNames: changes.deletedRecordNames,
        tokenBase64: changes.tokenData.base64EncodedString(), moreComing: changes.moreComing)
      return encode(BridgeResponse(ok: true, result: result, error: nil))
    case "ensure-subscription":
      guard let workspaceId = request.workspaceId else { throw YishanKanbanCloudKitError.malformedRecord }
      try await cloudStore.ensureWorkspaceSubscription(workspaceId: workspaceId)
      return encode(BridgeResponse(ok: true, result: EmptyResult(), error: nil))
    case "upload-bootstrap":
      guard let workspaceId = request.workspaceId, let checkpointId = request.checkpointId,
            let createdAt = request.createdAt, let createdDate = ISO8601DateFormatter().date(from: createdAt),
            let byteLength = request.byteLength, let sha256 = request.sha256,
            let through = request.throughBase64.flatMap({ Data(base64Encoded: $0) }),
            let filePath = request.filePath else { throw YishanKanbanCloudKitError.malformedRecord }
      try await cloudStore.uploadBootstrap(YishanKanbanCloudBootstrap(workspaceId: workspaceId,
        checkpointId: checkpointId, createdAt: createdDate, byteLength: byteLength,
        sha256: sha256, throughData: through), fileURL: URL(fileURLWithPath: filePath))
      return encode(BridgeResponse(ok: true, result: EmptyResult(), error: nil))
    case "download-bootstrap":
      guard let workspaceId = request.workspaceId, let filePath = request.filePath else {
        throw YishanKanbanCloudKitError.malformedRecord
      }
      let bootstrap = try await cloudStore.downloadLatestBootstrap(workspaceId: workspaceId,
        destinationURL: URL(fileURLWithPath: filePath))
      return encode(BridgeResponse(ok: true,
        result: DownloadResult(found: bootstrap != nil, bootstrap: bootstrap), error: nil))
    case "upload-attachment":
      guard let workspaceId = request.workspaceId, let name = request.attachmentName,
            let sha256 = request.sha256, let byteLength = request.byteLength,
            let filePath = request.filePath else { throw YishanKanbanCloudKitError.malformedRecord }
      try await cloudStore.uploadAttachment(workspaceId: workspaceId, name: name,
        sha256: sha256, byteLength: byteLength, fileURL: URL(fileURLWithPath: filePath))
      return encode(BridgeResponse(ok: true, result: EmptyResult(), error: nil))
    case "download-attachment":
      guard let workspaceId = request.workspaceId, let name = request.attachmentName,
            let filePath = request.filePath else { throw YishanKanbanCloudKitError.malformedRecord }
      let found = try await cloudStore.downloadAttachment(workspaceId: workspaceId,
        name: name, destinationURL: URL(fileURLWithPath: filePath))
      return encode(BridgeResponse(ok: true, result: AttachmentResult(found: found), error: nil))
    case "delete-workspace":
      guard let workspaceId = request.workspaceId else { throw YishanKanbanCloudKitError.malformedRecord }
      try await cloudStore.deleteWorkspace(id: workspaceId)
      return encode(BridgeResponse(ok: true, result: EmptyResult(), error: nil))
    default:
      return encode(BridgeResponse<EmptyResult>(ok: false, result: nil, error: "UNKNOWN_METHOD"))
    }
  } catch {
    let message = safeCloudErrorMessage(error)
    return encode(BridgeResponse<EmptyResult>(ok: false, result: nil, error: message))
  }
}

private func safeCloudErrorMessage(_ error: Error) -> String {
  if let known = error as? YishanKanbanCloudKitError { return known.errorDescription ?? "iCloud 同步操作失败，请稍后重试。" }
  guard let cloudError = error as? CKError else { return "iCloud 同步操作失败，请稍后重试。" }
  switch cloudError.code {
  case .notAuthenticated: return "请先在系统设置中登录 iCloud。"
  case .networkUnavailable, .networkFailure: return "当前无法连接 iCloud，请检查网络后重试。"
  case .permissionFailure: return "移山看板没有访问 iCloud 同步空间的权限，请检查系统设置。"
  case .quotaExceeded: return "iCloud 储存空间不足，请清理空间后重试。"
  case .requestRateLimited, .serviceUnavailable, .zoneBusy: return "iCloud 当前繁忙，请稍后重试。"
  default: return "iCloud 同步操作失败，请稍后重试。"
  }
}

@_cdecl("yishankanban_cloudkit_request")
public func yishankanbanCloudKitRequest(_ rawRequest: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
  guard let rawRequest, let data = String(cString: rawRequest).data(using: .utf8),
        let request = try? JSONDecoder().decode(BridgeRequest.self, from: data) else {
    return strdup("{\"ok\":false,\"error\":\"INVALID_REQUEST\"}")
  }
  let semaphore = DispatchSemaphore(value: 0)
  let box = ResultBox()
  Task.detached(priority: .userInitiated) {
    box.store(await perform(request))
    semaphore.signal()
  }
  if semaphore.wait(timeout: .now() + 60) == .timedOut {
    return strdup("{\"ok\":false,\"error\":\"iCloud 同步响应超时，请稍后重试。\"}")
  }
  return strdup(box.load() ?? "{\"ok\":false,\"error\":\"iCloud 同步没有返回结果。\"}")
}
