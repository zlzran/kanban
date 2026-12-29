import Foundation
import Testing
@testable import YishanKanbanKernelContract

private actor DroppedSession: KernelTransport {
  private(set) var opens = 0
  private(set) var statusCalls = 0
  var failures = 1
  var failure = "workspace_not_open"
  var changed = false

  func configure(failures: Int = 1, failure: String = "workspace_not_open", changed: Bool = false) {
    self.failures = failures
    self.failure = failure
    self.changed = changed
  }
  func open(workspacePath: String, writable: Bool) { opens += 1 }
  func close() {}
  func call(operation: String, request: Data) throws -> Data {
    if operation == "sync.identity" {
      let id = changed && opens > 1 ? "other" : "same"
      return Data(#"{"ok":true,"data":{"workspaceId":"\#(id)","replicaId":"phone","v2Generation":"g"}}"#.utf8)
    }
    guard operation == "sync.status" else { throw KernelTransportError.unavailable }
    statusCalls += 1
    if statusCalls <= failures {
      return Data(#"{"ok":false,"error":{"code":"\#(failure)","retryable":false,"messageKey":"fixture"}}"#.utf8)
    }
    return Data(#"{"ok":true,"data":{"pendingUploadCount":0}}"#.utf8)
  }
}

@Test(arguments: ["heal", "disabled", "conflict", "twice", "closed", "replaced", "other", "aba", "unscoped"])
func syncRecoveryOnlyReopensTheOriginalWorkspace(_ scenario: String) async throws {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try Data().write(to: url)
  defer { try? FileManager.default.removeItem(at: url) }
  let transport = DroppedSession()
  let client = KernelClient(transport: transport)
  try await client.open(workspacePath: url.path, writable: true)
  _ = try await client.syncIdentity()
  let scope = await client.syncRecovery { id in scenario != "disabled" && id == "same" }
  await transport.configure(failures: scenario == "twice" ? 2 : 1,
    failure: scenario == "conflict" ? "conflict" : "workspace_not_open", changed: scenario == "other")
  if scenario == "closed" || scenario == "aba" { await client.close() }
  if scenario == "aba" { try await client.open(workspacePath: url.path, writable: true) }
  if scenario == "replaced" { try Data("replacement".utf8).write(to: url, options: .atomic) }
  do {
    _ = try await KernelWork.$syncRecovery.withValue(scenario == "unscoped" ? nil : scope) {
      try await client.syncStatus()
    }
    #expect(scenario == "heal")
  } catch {
    #expect(scenario != "heal")
  }
  #expect(await transport.opens == (["heal", "twice", "other", "aba"].contains(scenario) ? 2 : 1))
  #expect(await transport.statusCalls == (["heal", "twice"].contains(scenario) ? 2 : 1))
}
