import Foundation
import Testing
@testable import YishanKanbanKernelContract

private actor FixtureTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    #expect(operation == "health")
    return Data(#"{"ok":true,"data":{"protocolVersion":1,"kernelVersion":"fixture","schemaVersion":0,"capabilities":["workspace.read"],"workspaceOpen":true}}"#.utf8)
  }
}

@Test func generatedClientDecodesKernelHealth() async throws {
  let health = try await KernelClient(transport: FixtureTransport()).health()
  #expect(health.protocolVersion == 1)
  #expect(health.capabilities == [.workspaceRead])
}

private actor AppStateTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    #expect(operation == "app-state.get")
    let payload = try JSONSerialization.jsonObject(with: request) as? [String: Any]
    #expect(payload?["key"] as? String == "schedule_settings")
    return Data(#"{"ok":true,"data":{"defaultStartTime":"09:15","repeatEarlyCompletionLimit":0}}"#.utf8)
  }
}

@Test func sharedScheduleSettingsDecodeWithoutLosingZeroValues() async throws {
  let settings = try await KernelClient(transport: AppStateTransport())
    .loadAppState(key: "schedule_settings")
  guard case .string(let startTime) = settings["defaultStartTime"] else {
    Issue.record("defaultStartTime should be a string")
    return
  }
  guard case .number(let limit) = settings["repeatEarlyCompletionLimit"] else {
    Issue.record("repeatEarlyCompletionLimit should be a number")
    return
  }
  #expect(startTime == "09:15")
  #expect(limit == 0)
}

private actor ConflictTransport: KernelTransport {
  let useRemote: Bool
  init(useRemote: Bool) { self.useRemote = useRemote }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    #expect(operation == "sync.conflicts.resolve")
    if useRemote {
      return Data(#"{"ok":true,"data":{"entityType":"reminder_settings","entityId":"card-1","operation":"patch","boardId":"kanban-1","projectId":"project-1"}}"#.utf8)
    }
    return Data(#"{"ok":true,"data":null}"#.utf8)
  }
}

@Test func conflictResolutionDecodesMinimumScopeChangeOrNoChange() async throws {
  let remote = try await KernelClient(transport: ConflictTransport(useRemote: true))
    .resolveSyncConflict(id: "conflict-1", resolution: "use_remote")
  #expect(remote?.entityType == "reminder_settings")
  #expect(remote?.entityId == "card-1")
  #expect(remote?.boardId == "kanban-1")
  let local = try await KernelClient(transport: ConflictTransport(useRemote: false))
    .resolveSyncConflict(id: "conflict-1", resolution: "keep_local")
  #expect(local == nil)
}
