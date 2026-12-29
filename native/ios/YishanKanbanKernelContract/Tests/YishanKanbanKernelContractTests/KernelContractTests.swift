import Foundation
import Testing
@testable import YishanKanbanKernelContract

@Test func remoteSyncPreservesRevisionMetadata() throws {
  let change = RemoteSyncChange(changeId: "edit", revision: 180000000000010,
    entityType: "board", entityId: "b", operation: "patch",
    payload: ["filter": .object(["waiting": .bool(false)])], deviceId: "mac",
    changedAt: "2026-12-22T00:00:00Z", baseRevision: 180000000000001, entityVersion: 7)
  let data = try JSONEncoder().encode(change)
  let decoded = try JSONDecoder().decode(RemoteSyncChange.self, from: data)
  #expect(decoded.baseRevision == 180000000000001)
  #expect(decoded.entityVersion == 7)
}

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

private actor SuspendedDueQuery: KernelTransport {
  var response: CheckedContinuation<Data, Never>?
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    await withCheckedContinuation { response = $0 }
  }
  func waitForCall() async {
    while response == nil { await Task.yield() }
  }
  func finish() {
    response?.resume(returning: Data(#"{"ok":true,"data":[{"id":"old","recordVersion":1}]}"#.utf8))
    response = nil
  }
}

@Test func discardDueRulesAfterWorkspaceSwitch() async throws {
  let transport = SuspendedDueQuery()
  let client = KernelClient(transport: transport)
  try await client.open(workspacePath: "first", writable: true)
  let pending = Task { try await client.listDueRecurrence(at: "2030-01-01T00:00:00Z", after: "", limit: 8) }
  await transport.waitForCall()
  try await client.open(workspacePath: "second", writable: true)
  await transport.finish()
  do {
    _ = try await pending.value
    Issue.record("Received rules from the previous workspace")
  } catch is CancellationError {}
}

@Test func editorBindingDiffPreservesManualAndNestedBindings() throws {
  let raw = #"{"blocks":[{"id":"list","type":"task_list","children":[{"type":"task_list_item","id":"one","props":{"boundTaskId":"todo-new","bindingState":"active"}},{"type":"task_list_item","id":"two","props":{"boundTaskId":"todo-manual","bindingState":"manual"}}]}]}"#
  let full = try JSONDecoder().decode([String: JSONValue].self, from: Data(raw.utf8))
  let empty: [String: JSONValue] = ["blocks": .array([])]
  #expect(EditorTodoChanges(base: empty, document: full).newTodos == ["one": "todo-new"])
  #expect(EditorTodoChanges(base: full, document: empty).removed == [["blockId":"one", "taskId":"todo-new"]])
  let detached = raw.replacingOccurrences(of: #""boundTaskId":"todo-new","bindingState":"active""#, with: #""bindingState":"detached""#)
  let kept = try JSONDecoder().decode([String: JSONValue].self, from: Data(detached.utf8))
  #expect(EditorTodoChanges(base: full, document: kept).removed.isEmpty)
  #expect(EditorTodoChanges(base: full, document: full).removed.isEmpty)
  #expect(EditorTodoChanges(base: nil, document: full).newTodos.isEmpty)
}

private actor FocusReportTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    let body = try JSONSerialization.jsonObject(with: request) as? [String: Any]
    #expect(body?["lockedProjectIds"] as? [String] == ["private"])
    if operation == "statistics.focus" {
      #expect(body?["projectIds"] as? [String] == ["p"])
      let range = body?["distribution"] as? [String: String]
      #expect(range == ["start":"2026-01-01T00:00:00.000Z", "end":"2026-01-02T00:00:00.000Z"])
      return Data(#"{"ok":true,"data":{"days":[{"date":"2026-01-01","minutes":4.5,"sessions":1}],"projectTotals":[{"projectId":"p","title":"P","minutes":4.5,"sessions":1}]}}"#.utf8)
    }
    #expect(operation == "focus.history")
    #expect(body?["unassignedOnly"] as? Bool == true)
    #expect(body?["end"] as? String == "2026-01-02T00:00:00.000Z")
    return Data(#"{"ok":true,"data":[]}"#.utf8)
  }
}

@Test func focusReportTransmitsScopeAndRange() async throws {
  let client = KernelClient(transport: FocusReportTransport())
  let start = "2026-01-01T00:00:00.000Z", end = "2026-01-02T00:00:00.000Z"
  let report = try await client.focusBreakdown(projectIds: ["p"], lockedProjectIds: ["private"], start: start, end: end)
  #expect(report.days?.first?.minutes == 4.5)
  #expect(report.projectTotals?.first?.projectId == "p")
  let rows = try await client.focusHistory(projectIds: [], boardId: "", kind: "", start: start, end: end,
    after: nil, lockedProjectIds: ["private"], unassignedOnly: true)
  #expect(rows.isEmpty)
}

private actor TaskReportTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    #expect(operation == "statistics.tasks")
    let body = try JSONSerialization.jsonObject(with: request) as? [String: Any]
    #expect(body?["lockedProjectIds"] as? [String] == ["locked"])
    #expect(body?["projectIds"] as? [String] == ["p"])
    let trend = body?["trend"] as? [String: Any]
    #expect(trend?["taskScope"] as? String == "ordinary")
    #expect(trend?["metric"] as? String == "backlog")
    #expect(trend?["bucket"] as? String == "board")
    #expect(trend?["groupId"] as? String == "b")
    #expect(trend?["bounds"] as? [String] == [])
    let before = trend?["before"] as? [String: String]
    if let before { #expect(before == ["id":"a","at":"2026-03-02T12:00:00"]) }
    return Data(#"{"ok":true,"data":{"started":0,"important":0,"overdue":0,"importantOverdue":0,"totalCompletedCards":0,"todayCompletedCards":0,"weekCompletedCards":0,"monthCompletedCards":0,"yearCompletedCards":0,"trend":{"items":[{"id":"a","at":"2026-03-02T12:00:00","title":"T","project":"P","board":"B","generated":false}],"next":{"id":"a","at":"2026-03-02T12:00:00"}}}}"#.utf8)
  }
}

@Test func taskReportKeepsScopeAndCursor() async throws {
  let client = KernelClient(transport: TaskReportTransport())
  var cursor: IOSTaskReport.Cursor?
  for _ in 0..<2 {
    let result = try await client.taskReport(projectIds: ["p"], lockedProjectIds: ["locked"],
      now: "2026-03-03T10:00:00", windows: Array(repeating: "2026-03-03T00:00:00.000Z", count: 4),
      bounds: [], scope: "ordinary", metric: "backlog", bucket: "board", groupId: "b", before: cursor)
    #expect(result.trend.items?.first?.title == "T")
    cursor = try #require(result.trend.next)
  }
}

@Test func cancellationIsRestrictedToPageReads() {
  for operation in ["project-status.cards.list", "calendar.cards.list", "search.query", "schedule.cards.list",
                    "overdue.cards.list", "important.cards.list"] {
    #expect(KernelAdmission.discardable(operation))
  }
  for operation in ["sync.v2.exchange", "cards.expand-recurrence", "cards.patch", "unknown.list"] {
    #expect(!KernelAdmission.discardable(operation))
  }
}

@Test func interactiveReadsRespectMutationBoundariesAndMaintenanceFairness() {
  var policy = KernelAdmission()
  #expect(policy.next([.maintenance, .barrier, .read]) == 0)
  #expect(policy.next([.barrier, .read]) == 0)
  for _ in 0..<6 {
    #expect(policy.next([.maintenance, .maintenance, .read, .read]) == 2)
  }
  #expect(policy.next([.maintenance, .read]) == 0)
  #expect(policy.next([.read, .maintenance]) == 0)
}

@Test func maintenanceScopeEndsWithBackgroundWork() async {
  let inherited = await KernelWork.$maintenance.withValue(true) {
    await Task { KernelWork.maintenance }.value
  }
  #expect(inherited)
  #expect(!KernelWork.maintenance)
}

@Test func interactionMetricsBounded() {
  let buffer = InteractionMetrics()
  for _ in 0..<300 { buffer.record("ui.test", InteractionMetrics.now) }
  let samples = buffer.snapshot()
  #expect(samples.count == 128)
  #expect(samples.allSatisfy { $0.operation.isEmpty && $0.stage == "ui.test" && $0.milliseconds >= 0 })
}
