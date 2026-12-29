import Combine
@testable import YishanKanbanIOSFeatures
import YishanKanbanKernelContract
import XCTest

final class SearchDisplayTests: XCTestCase {
  func testReservedNamesOnly() {
    let label = String(localized: "收件箱")
    for key in ["__YISHANKANBAN_INBOX__", "__yishankanban_inbox__", "__YISHANKANBAN_PROJECT_INBOX__:p"] {
      XCTAssertEqual(SearchDisplay.title(key), label)
      XCTAssertEqual(SearchDisplay.path("A / " + key + " / B"), "A / " + label + " / B")
      XCTAssertEqual(SearchDisplay.path("A > " + key), "A > " + label)
    }
    XCTAssertEqual(SearchDisplay.title("Inbox"), "Inbox")
    XCTAssertEqual(SearchDisplay.path("示例 __YISHANKANBAN_INBOX__"), "示例 __YISHANKANBAN_INBOX__")
  }
  func testBodyMatchesAndPreview() {
    let words = SearchMatches(#"复盘 "a + b""#)
    let body = String(repeating: "👩‍💻\n", count: 100) + "复盘复盘 A + B"
    let snippet = words.preview(body)
    XCTAssertFalse(snippet.contains("\n"))
    XCTAssertEqual(words.ranges(snippet).map { String(snippet[$0]) }, ["复盘","复盘","A + B"])
    XCTAssertEqual(words.preview("其他内容",blocks:["无关","复盘备注"]), "复盘备注")
    XCTAssertEqual(SearchMatches("").ranges(body).count,0)
  }
}

final class MobileSearchOptionsTests: XCTestCase {
  func testQuickFiltersAndSharedConditions() {
    var filters = MobileSearchOptions(projects: ["p"], lifecycle: ["active", "deleted"])
    XCTAssertEqual(filters.quickTools, [.project, .lifecycle, .date])
    filters.selectScope("task")
    XCTAssertEqual(filters.quickTools, [.project, .status, .tag, .date])
    filters.statuses = ["waiting"]
    filters.important = true
    filters.merge = true
    filters.range = 7
    filters.selectScope("note")
    XCTAssertEqual(filters.quickTools, [.project, .board, .folder, .tag])
    XCTAssertEqual(filters.projects, ["p"])
    XCTAssertEqual(filters.lifecycle, ["active", "deleted"])
    XCTAssertEqual(filters.range, 7)
    XCTAssertTrue(filters.statuses.isEmpty)
    XCTAssertFalse(filters.important || filters.merge)
    filters.selectScope("project")
    XCTAssertEqual(filters.quickTools, [.lifecycle, .date])
    filters.selectScope("board")
    XCTAssertEqual(filters.quickTools, [.project, .lifecycle, .date])
  }

  func testClearDependentFiltersAndResetWithinNotes() {
    var filters = MobileSearchOptions(projects: ["p"], notes: true)
    filters.board = "b"
    filters.folder = "d"
    filters.tag = "one"
    var draft = filters
    draft.reset(.board)
    XCTAssertEqual(filters.folder, "d")
    XCTAssertEqual(draft.folder, "")
    XCTAssertEqual(draft.tag, "one")
    draft.reset(.project)
    XCTAssertTrue(draft.projects.isEmpty && draft.tag.isEmpty)
    filters.lifecycle = ["deleted"]
    filters.reset(.more)
    XCTAssertEqual(filters, MobileSearchOptions(notes: true))
  }
}

final class WorkspaceTimeTests: XCTestCase {
  func testLunarLabelUsesLocalCalendarDayAndLeapMonth() throws {
    let zh = Locale(identifier: "zh-Hans")
    let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Shanghai"))
    let newYear = try XCTUnwrap(WorkspaceTime.parse("2026-02-16T16:00:00Z"))
    XCTAssertEqual(LunarLabel.text(newYear, full: true, locale: zh, zone: zone), "正月初一")
    XCTAssertEqual(LunarLabel.text(newYear, full: false, locale: zh, zone: zone), "正月")
    XCTAssertEqual(LunarLabel.text(newYear, full: false, locale: .init(identifier: "en-US"), zone: zone), "")
    XCTAssertEqual(LunarLabel.months([newYear.addingTimeInterval(-86400),newYear,newYear], locale: zh, zone: zone), "农历腊月 · 正月")
    let leap = try XCTUnwrap(WorkspaceTime.parse("2025-07-25T04:00:00Z"))
    XCTAssertEqual(LunarLabel.text(leap, full: true, locale: zh, zone: zone), "闰六月初一")
    XCTAssertEqual(LunarLabel.text(leap.addingTimeInterval(19*86400), full: false, locale: zh, zone: zone), "二十")
  }

  func testFloatingFoldKeepsFirstPassAndEncodesSecondInUTC() throws {
    for (name, local, first, second) in [
      ("America/New_York", "2026-11-01T01:30", "2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"),
      ("Australia/Lord_Howe", "2026-04-05T01:45", "2026-04-04T14:45:00Z", "2026-04-04T15:15:00Z")
    ] {
      let zone = try XCTUnwrap(TimeZone(identifier: name))
      let instant = try XCTUnwrap(WorkspaceTime.parse(second))
      XCTAssertEqual(WorkspaceTime.parse(local, zone: zone), WorkspaceTime.parse(first))
      XCTAssertEqual(WorkspaceTime.encode(instant, original: local, zone: zone), second)
      XCTAssertNotEqual(WorkspaceTime.parse(local, zone: .gmt), WorkspaceTime.parse(first))
      XCTAssertEqual(WorkspaceTime.parse(local, zone: zone), WorkspaceTime.parse(first))
    }
  }

  func testFloatingAndAbsoluteDatesRoundTrip() throws {
    let zone = try XCTUnwrap(TimeZone(secondsFromGMT: 8 * 3600))
    let start = try XCTUnwrap(WorkspaceTime.parse("2026-01-02T08:00", zone: zone))
    XCTAssertEqual(start, WorkspaceTime.parse("2026-01-02T00:00:00Z", zone: zone))
    for value in ["2026-01-02T08:00", "2026-01-02T08:00:00+08:00", "2026-01-02T00:00:00.123Z"] {
      let date = try XCTUnwrap(WorkspaceTime.parse(value, zone: zone))
      XCTAssertEqual(WorkspaceTime.encode(date, original: value, zone: zone), value)
    }
    XCTAssertEqual(WorkspaceTime.encode(start.addingTimeInterval(61), original: "2026-01-02T08:00", zone: zone), "2026-01-02T08:01:01")
    XCTAssertNil(WorkspaceTime.parse("2026-02-30T08:00", zone: zone))
  }
}

final class KernelTagChangeTests: XCTestCase {
  func testUnmappedDropKeepsStatus() throws {
    let change = try JSONDecoder().decode(KernelTagChange.self, from: Data(#"{"add":["x"],"remove":["y"]}"#.utf8))
    XCTAssertNil(change.status)
    XCTAssertEqual(change.add, ["x"])
    XCTAssertEqual(change.remove, ["y"])
  }
}

final class NoteSyncImagesTests: XCTestCase {
  func testNestedImageReferencesAndContentValidation() async throws {
    let name = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png"
    let url = "yishankanban-attachment://image/" + name
    let inline = JSONValue.object(["props": .object(["src": .string(url)])])
    let names = try NoteSyncImages.names([
      ["block": .object(["content": .array([inline, inline])])],
      ["content": .string("yishankanban-attachment://image/../bad.png")]
    ])
    XCTAssertEqual(names, [name])
    let client = KernelClient(transport: ImageValidationTransport())
    try await NoteSyncImages.validate(Data("abc".utf8), name: name, client: client)
    do {
      try await NoteSyncImages.validate(Data("corrupt".utf8), name: name, client: client)
      XCTFail("Invalid bytes must never be published")
    } catch YishanKanbanS3SyncError.invalidResponse {}
  }
}

private actor ImageValidationTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    struct Input: Decodable { let name: String; let data: Data }
    let input = try JSONDecoder().decode(Input.self, from: request)
    XCTAssertEqual(operation, "sync.image.validate")
    XCTAssertTrue(input.name.hasSuffix(".png"))
    return Data("{\"ok\":true,\"data\":\(input.data == Data("abc".utf8))}".utf8)
  }
}

private actor AuthoritativeCardTransport: KernelTransport {
  let card: BoardCard
  private(set) var operations: [String] = []

  init(card: BoardCard) { self.card = card }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    operations.append(operation)
    guard operation == "cards.entities.list" else { throw KernelTransportError.unavailable }
    return try JSONSerialization.data(withJSONObject: [
      "ok": true,
      "data": try JSONSerialization.jsonObject(with: JSONEncoder().encode([card]))
    ])
  }
  func recordedOperations() -> [String] { operations }
}

private actor ConflictingCardMutationTransport: KernelTransport {
  let card: BoardCard
  private(set) var attemptedPatch: Data?
  private(set) var operations: [String] = []

  init(card: BoardCard) { self.card = card }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    operations.append(operation)
    if operation == "cards.patch" {
      attemptedPatch = request
      return Data(#"{"ok":false,"error":{"code":"conflict","messageKey":"kernel.error.conflict","parameters":null,"retryable":true}}"#.utf8)
    }
    guard operation == "cards.entities.list" else { throw KernelTransportError.unavailable }
    return try JSONSerialization.data(withJSONObject: [
      "ok": true,
      "data": try JSONSerialization.jsonObject(with: JSONEncoder().encode([card]))
    ])
  }
  func recordedOperations() -> [String] { operations }
}

private actor CompletionWorkflowTransport: KernelTransport {
  let initial: BoardCard
  let completed: BoardCard
  let edited: BoardCard
  let kanban: KanbanShell
  private var patchCount = 0
  private(set) var patchRequest: Data?
  private(set) var operations: [String] = []

  init(initial: BoardCard, completed: BoardCard, edited: BoardCard, kanban: KanbanShell) {
    self.initial = initial; self.completed = completed; self.edited = edited; self.kanban = kanban
  }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    operations.append(operation)
    switch operation {
    case "cards.entities.list":
      return try success([patchCount == 0 ? initial : completed])
    case "cards.execution-context.get":
      let encodedKanban = try JSONSerialization.jsonObject(with: JSONEncoder().encode(kanban))
      guard var board = encodedKanban as? [String: Any] else {
        throw KernelTransportError.unavailable
      }
      board["cards"] = [try JSONSerialization.jsonObject(
        with: JSONEncoder().encode(patchCount == 0 ? initial : completed))]
      return try successObject(["board": board, "unfinishedDependencies": []])
    case "cards.hierarchy.summary":
      return try success(HierarchySummary(directChildCount: 0, unfinishedDirectChildCount: 0,
        descendantCount: 0, unfinishedDescendantCount: 0))
    case "cards.patch":
      patchRequest = request
      patchCount += 1
      return try success(CardMutationResult(sourceNoteRevision: nil, status: "updated",
        card: patchCount == 1 ? completed : edited, event: nil))
    default:
      throw KernelTransportError.unavailable
    }
  }
  func recordedOperations() -> [String] { operations }

  private func success<T: Encodable>(_ value: T) throws -> Data {
    try successObject(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)))
  }

  private func successObject(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: ["ok": true, "data": value])
  }
}

private actor ParentCompletionTransport: KernelTransport {
  let kanban: KanbanShell
  let active: [BoardCard]
  let done: [BoardCard]
  var completed = Set<String>()
  var batches: [[String]] = []

  init(_ board: KanbanShell, active: [BoardCard], done: [BoardCard]) {
    kanban = board
    self.active = active
    self.done = done
  }

  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    func object<T: Encodable>(_ value: T) throws -> Any {
      try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }
    let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
    let data: Any
    switch operation {
    case "cards.entities.list":
      let ids = try XCTUnwrap(input["cardIds"] as? [String])
      data = try object(ids.compactMap { id in (completed.contains(id) ? done : active).first { $0.id == id } })
    case "cards.execution-context.get":
      var board = try XCTUnwrap(object(kanban) as? [String: Any])
      board["cards"] = try object(active)
      data = ["board": board, "unfinishedDependencies": []]
    case "cards.hierarchy.summary":
      let count: Int64 = input["cardId"] as? String == "parent" ? 1 : 0
      data = try object(HierarchySummary(directChildCount: count, unfinishedDirectChildCount: count,
        descendantCount: count, unfinishedDescendantCount: count))
    case "cards.patch":
      let row = try XCTUnwrap(done.first { $0.id == input["cardId"] as? String })
      completed.insert(row.id)
      data = try object(CardMutationResult(sourceNoteRevision: nil, status: "updated", card: row, event: nil))
    case "cards.mutate", "workspace.mutate":
      let outer = try XCTUnwrap(input["payload"] as? [String: Any])
      let bound = active.contains { $0.sourceNoteBlockId != nil }
      XCTAssertEqual(operation, bound ? "workspace.mutate" : "cards.mutate")
      let payload = bound ? try XCTUnwrap(outer["cards"] as? [String: Any]) : outer
      if bound { XCTAssertEqual(payload["requireLeafTasks"] as? Bool, false) }
      let patches = try XCTUnwrap(payload["patches"] as? [[String: Any]])
      batches.append(patches.compactMap { $0["cardId"] as? String })
      for entry in patches {
        let id = try XCTUnwrap(entry["cardId"] as? String)
        let patch = try XCTUnwrap(entry["patch"] as? [String: Any])
        XCTAssertEqual(entry["expectedVersion"] as? Int, completed.contains(id) ? 2 : 1)
        XCTAssertEqual(patch["lifecycleStatus"] as? String, "normal")
        if patch["status"] as? String == "done" { completed.insert(id) } else { completed.remove(id) }
      }
      let rows = completed.isEmpty ? active : done
      let ordered = patches.compactMap { entry in rows.first { $0.id == entry["cardId"] as? String } }
      data = ["status": "applied", "cards": try object(ordered), "events": []]
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": data])
  }
}

private actor SelectionTransport: KernelTransport {
  private(set) var calls = 0
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    calls += 1
    XCTAssertEqual(operation, "workspace.mutate")
    let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
    XCTAssertEqual(input["commandId"] as? String, "selection-test")
    let payload = try XCTUnwrap(input["payload"] as? [String: Any])
    let change = try XCTUnwrap(payload["cards"] as? [String: Any])
    XCTAssertEqual(change["orderedCreates"] as? Bool, true)
    let cards = try XCTUnwrap(change["creates"] as? [[String: Any]])
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": ["status": "applied", "cards": cards]])
  }
}

final class NoteTaskSelectionTests: XCTestCase {
  @MainActor func testSelectionCreatesOneOrderedBatchWithoutTaskBindings() async throws {
    let transport = SelectionTransport()
    let cards = try await KernelClient(transport: transport).createOrderedTasks(
      commandId: "selection-test", kanbanId: "board", parentId: "directory", after: nil,
      entries: parseBatchCardEntries("第一项｜内容\n第二项 | 描述"))
    let count = await transport.calls
    XCTAssertEqual(count, 1)
    XCTAssertEqual(cards.map(\.title), ["第一项", "第二项"])
    XCTAssertEqual(cards.map(\.content), ["内容", "描述"])
    XCTAssertEqual(Set(cards.map(\.id)).count, 2)
    XCTAssertEqual(cards.map(\.sort), [0, 0], "The kernel assigns sibling ranks inside the transaction")
    XCTAssertTrue(cards.allSatisfy { $0.boardId == "board" && $0.parentId == "directory" &&
      $0.cardType == .task && $0.sourceNoteId == nil && $0.sourceNoteBlockId == nil })
  }

  func testSelectedLinesKeepOrderAndOnlySplitAtFirstSeparator() {
    let entries = parseBatchCardEntries("  计划｜说明 | 保留\n\n项目 | 正文｜详情\n  复盘  \n|无标题")
    XCTAssertEqual(entries.map(\.title), ["计划", "项目", "复盘"])
    XCTAssertEqual(entries.map(\.content), ["说明 | 保留", "正文｜详情", ""])
  }
}

private actor TodayRaceTransport: KernelTransport {
  let card: BoardCard
  let beforeRows: (@MainActor @Sendable () -> Void)?
  private(set) var actions: [String] = []
  init(_ card: BoardCard, beforeRows: (@MainActor @Sendable () -> Void)? = nil) {
    self.card = card
    self.beforeRows = beforeRows
  }

  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    let payload: Any
    switch operation {
    case "app-state.get": payload = [String: String]()
    case "now.cards.list":
      let query = try JSONDecoder().decode(NowCardQuery.self, from: request)
      XCTAssertEqual(query.smartVisible, true)
      actions.append(query.batchAction?.kind ?? (query.rotate == true ? "rotate" : "read"))
      await beforeRows?()
      let candidate = NowCandidate(cardId: card.id, queue: "smart", signals: [], unblocksTaskCount: 0, recentlyFocusedAt: nil)
      let page = NowCardPage(smartIds: [card.id], hasBatchSkips: query.batchAction?.kind == "skip",
        cards: [card], boards: [], candidates: [candidate], recentNoteIds: [], total: 1, nextCursor: nil)
      payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(page))
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": payload])
  }
}

private actor DelayedKanbanTransport: KernelTransport {
  private var pending: CheckedContinuation<Void, Never>?
  private var started: CheckedContinuation<Void, Never>?
  let older: BoardCard
  let current: BoardCard

  init(older: BoardCard, current: BoardCard) {
    self.older = older
    self.current = current
  }

  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func waitForFirstRead() async {
    if pending == nil { await withCheckedContinuation { started = $0 } }
  }
  func finishFirstRead() { pending?.resume(); pending = nil }

  func call(operation: String, request: Data) async throws -> Data {
    XCTAssertEqual(operation, "cards.root.list")
    let id = try JSONDecoder().decode(CardPageRequest.self, from: request).kanbanId
    if id == older.boardId {
      await withCheckedContinuation { pending = $0; started?.resume(); started = nil }
    }
    let card = id == older.boardId ? older : current
    let page = CardPage(kanbanId: id, cards: [card], rootCount: 1, nextCursor: nil)
    let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(page))
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": object])
  }
}

private actor RefreshRaceTransport: KernelTransport {
  var pending: CheckedContinuation<Void, Never>?
  var started: CheckedContinuation<Void, Never>?
  let card: BoardCard
  var reads = 0
  init(_ card: BoardCard) { self.card = card }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func waitForRead() async {
    if pending == nil { await withCheckedContinuation { started = $0 } }
  }
  func release() { pending?.resume(); pending = nil }
  func call(operation: String, request: Data) async throws -> Data {
    let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
    let project = input["projectId"] as? String
    reads += 1
    if project == "older" || (project == nil && reads == 2) {
      await withCheckedContinuation { pending = $0; started?.resume(); started = nil }
      throw KernelTransportError.unavailable
    }
    let data: Any
    switch operation {
    case "kanbans.list": data = ["projectId": "newer", "kanbans": []] as [String:Any]
    case "projects.has-active-notes": data = ["exists": true]
    case "cards.root.list", "cards.children.list":
      let page = CardPage(kanbanId: card.boardId, cards: [card], rootCount: 1, nextCursor: nil)
      data = try JSONSerialization.jsonObject(with: JSONEncoder().encode(page))
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok":true,"data":data])
  }
}

private actor ProjectViewScopeTransport: KernelTransport {
  private var boards: [KanbanShell] = []
  func setBoards(_ shells: [KanbanShell]) { boards = shells }
  private var requests: [[String]] = []
  var pages: [CardPage] = []
  var cursors: [String] = []
  var filters: [[String]] = []
  func enqueue(_ page: CardPage) { pages.append(page) }
  func scopes() -> [[String]] { requests }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
    let query = input["query"] as? [String: Any] ?? input
    if let types = query["cardTypes"] as? [String] { requests.append(types) }
    if let statuses = query["statuses"] as? [String] { filters.append(statuses) }
    if operation == "cards.children.list", !pages.isEmpty {
      cursors.append((input["cursor"] as? [String: Any])?["id"] as? String ?? "-")
      let page = try JSONSerialization.jsonObject(with: JSONEncoder().encode(pages.removeFirst()))
      return try JSONSerialization.data(withJSONObject: ["ok": true, "data": page])
    }
    let response: [String: Any]
    switch operation {
    case "cards.root.list", "cards.children.list":
      response = ["kanbanId": "k", "cards": [], "rootCount": 0]
    case "project-status.cards.list":
      response = ["cards": [], "boards": [], "total": 0]
    case "kanbans.list":
      response = ["projectId": "p", "kanbans": try JSONSerialization.jsonObject(with: JSONEncoder().encode(boards))]
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": response])
  }
}

final class ProjectViewScopeTests: XCTestCase {
  @MainActor func testViewScopesApplyBeforePaginationAndToChildren() async {
    let transport = ProjectViewScopeTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    await model.selectKanban("k")
    _ = await model.loadKanbanPage("k", cursor: CardPageCursor(sort: 1, id: "last"))
    _ = await model.loadChildren(of: "directory")
    _ = await model.loadProjectStatusCards(projectId: "p")
    _ = await model.loadProjectNotes(projectId: "p")
    _ = await model.loadChildren(of: "parentNote", notes: true)
    let task = ["task", "directory", "recurrence_rule"]
    let scopes = await transport.scopes()
    XCTAssertEqual(scopes, [task, task, task, ["task"], ["note", "directory"], ["note"]])
    XCTAssertNil(model.errorMessage)
  }
}

private actor TagViewTransport: KernelTransport {
  let card: BoardCard
  private(set) var calls: [String] = []
  init(card: BoardCard) { self.card = card }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    calls.append(operation)
    let result: Any
    switch operation {
    case "cards.entities.list":
      result = try JSONSerialization.jsonObject(with: JSONEncoder().encode([card]))
    case "tags.list":
      let tags = ["a", "b", "x"].map { id in
        Tag(id: id, title: id, titleAutoGenerated: false, parentId: id == "x" ? "a" : nil,
          sort: 0, createdAt: "", updatedAt: "", deletedAt: nil, recordVersion: 1, syncRevision: 0)
      }
      result = try JSONSerialization.jsonObject(with: JSONEncoder().encode(tags))
    case "tags.move.plan":
      struct TagMove: Decodable {
        struct Node: Decodable { let parentId: String? }
        let categories: [String]
        let targets: [String?]
        let current: [String]
        let tags: [Node]
        let mappings: [String: JSONValue]
      }
      let input = try JSONDecoder().decode(TagMove.self, from: request)
      XCTAssertEqual(input.categories, ["a", "b"])
      XCTAssertEqual(input.targets, ["x", nil])
      XCTAssertEqual(input.current, card.tagIds)
      XCTAssertEqual(input.tags.last?.parentId, "a")
      guard case .string("done")? = input.mappings["x|unassigned"] else {
        throw KernelTransportError.unavailable
      }
      // The planner returned no changes. Swift must not apply the mapping itself.
      result = ["add": [String](), "remove": [String]()]
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": result])
  }
}

private actor LocationTransport: KernelTransport {
  let kanban: KanbanShell
  let beforeCards: (@MainActor @Sendable () -> Void)?

  init(_ kanban: KanbanShell, beforeCards: (@MainActor @Sendable () -> Void)? = nil) {
    self.kanban = kanban
    self.beforeCards = beforeCards
  }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    let payload: Data
    switch operation {
    case "kanbans.statistics":
      let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
      XCTAssertEqual(input["boardIds"] as? [String], [kanban.id])
      payload = try JSONEncoder().encode([kanban.id: KanbanStatistics(cardCount: 80, noteCardCount: 2,
        cardFocusMinutes: 32, cardPomodoroCount: 1)])
    case "kanbans.patch":
      let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
      XCTAssertEqual(input["expectedRecordVersion"] as? Int, 1)
      XCTAssertEqual(input["kanbanId"] as? String, kanban.id)
      let patch = try XCTUnwrap(input["payload"] as? [String: Any])

      var updated = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(kanban)) as? [String: Any])
      var filter = try XCTUnwrap(updated["filter"] as? [String: Bool])
      if let mode = patch["executionMode"] as? String {
        XCTAssertEqual(mode, "serial")
        updated["executionMode"] = mode
      } else {
        XCTAssertEqual(patch["filter"] as? [String: Bool], ["done": false, "deleted": false])
        filter["done"] = false
        updated["filter"] = filter
      }
      updated["recordVersion"] = 2
      payload = try JSONSerialization.data(withJSONObject: ["kanban": updated])
    case "kanbans.list":
      payload = try JSONEncoder().encode(KanbanShells(projectId: kanban.projectId, kanbans: [kanban]))
    case "projects.has-active-notes":
      payload = Data(#"{"exists":false}"#.utf8)
    case "cards.root.list":
      await beforeCards?()
      payload = try JSONEncoder().encode(CardPage(kanbanId: kanban.id, cards: [], rootCount: 0, nextCursor: nil))
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": try JSONSerialization.jsonObject(with: payload)])
  }
}

private actor ProjectPinsTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    let input = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
    let response: [String: Any]
    switch operation {
    case "workspace.mutate":
      let payload = try XCTUnwrap(input["payload"] as? [String: Any])
      let boards = try XCTUnwrap(payload["boardCreates"] as? [[String: Any]])
      let project = try XCTUnwrap((payload["projectCreates"] as? [[String: Any]])?.first)
      let id = try XCTUnwrap(project["id"] as? String)
      let state = try XCTUnwrap((payload["appStates"] as? [[String: Any]])?.first)
      XCTAssertEqual(state["key"] as? String, "tag_view_settings")
      let pins = try XCTUnwrap((state["patch"] as? [String: [String: Any]])?[id])
      XCTAssertEqual(pins["taskViewPinned"] as? Bool, true)
      XCTAssertEqual(pins["notesViewPinned"] as? Bool, false)
      XCTAssertEqual(pins["statusViewPinned"] as? Bool, false)
      response = ["createdProjects": try XCTUnwrap(payload["projectCreates"]), "boardIds": boards.compactMap { $0["id"] }]
    case "kanbans.create": response = ["kanban": try XCTUnwrap(input["payload"])]
    case "app-state.patch":
      XCTAssertTrue(["tag_view_settings", "page_filter_settings"].contains(input["key"] as? String ?? ""))
      response = ["applied": true]
    case "kanbans.list": response = ["projectId": try XCTUnwrap(input["projectId"]), "kanbans": []]
    case "projects.has-active-notes": response = ["exists": false]
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": response])
  }
}

private actor ChildWriteTransport: KernelTransport {
  private(set) var cards: [BoardCard] = []
  private(set) var replaySizes: [Int] = []
  private var failed = false
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    struct Request: Decodable {
      struct Payload: Decodable {
        struct Batch: Decodable {
          let orderedCreates: Bool?
          let creates: [BoardCard]
          let patches: [KernelClient.VersionedCardPatch]
          let requireLeafTasks: Bool?
        }
        let cards: Batch
      }
      let payload: Payload
    }
    XCTAssertEqual(operation, "workspace.mutate")
    let batch = try JSONDecoder().decode(Request.self, from: request).payload.cards
    if batch.requireLeafTasks == true {
      replaySizes.append(batch.patches.count)
      XCTAssertTrue(batch.creates.isEmpty)
      let stored = Dictionary(uniqueKeysWithValues: cards.map { ($0.id, $0) })
      let result = try batch.patches.map { patch -> [String: Any] in
        let row = try XCTUnwrap(stored[patch.cardId])
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(row)) as? [String: Any])
        object["recordVersion"] = patch.expectedVersion + 1
        return object
      }
      return try JSONSerialization.data(withJSONObject: ["ok": true, "data": ["status": "applied", "cards": result]])
    }
    XCTAssertEqual(batch.orderedCreates, cards.count != 500)
    if cards.count == 500 && !failed {
      failed = true
      throw KernelTransportError.unavailable
    }
    cards.append(contentsOf: batch.creates)
    var json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(batch.creates)) as? [[String: Any]])
    for index in json.indices { json[index]["recordVersion"] = 1 }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": ["status": "applied", "cards": json]])
  }
}

final class YishanKanbanIOSFeaturesTests: XCTestCase {
  func testMacDefaultsBoundsAndPresets() {
    XCTAssertEqual(FocusDuration.minutes(nil), 60)
    XCTAssertEqual(FocusDuration.minutes(0), 60)
    XCTAssertEqual(FocusDuration.minutes(1), 10)
    XCTAssertEqual(FocusDuration.minutes(35), 35)
    XCTAssertEqual(FocusDuration.minutes(200), 120)
    XCTAssertEqual(FocusDuration.choices, (2...24).map { $0 * 5 })
    XCTAssertEqual(FocusDuration.presets, [20, 40, 60, 120])
  }

  @MainActor func testSingleTaskCarriesScheduleAndImportanceInCreateCommand() async {
    let transport = ChildWriteTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let start = "2026-10-02T08:00:00Z"
    let due = "2026-10-02T09:00:00Z"
    let saved = await model.addTask(title: "  计划  ", content: "正文", status: .staged, flagged: true,
      availableAt: start, dueAt: due, kanbanId: "board")
    XCTAssertTrue(saved)
    let directory = await model.addDirectory(title: "目录", kanbanId: "board", parentId: "parent")
    XCTAssertEqual(directory?.cardType, .directory)
    XCTAssertEqual(directory?.parentId, "parent")
    XCTAssertEqual(directory?.isDirectory, true)
    let cards = await transport.cards
    XCTAssertEqual(cards.count, 2)
    XCTAssertEqual(cards.first?.title, "计划")
    XCTAssertEqual(cards.first?.content, "正文")
    XCTAssertEqual(cards.first?.status, .staged)
    XCTAssertEqual(cards.first?.executionStatus, .staged)
    XCTAssertEqual(cards.first?.flagged, true)
    XCTAssertEqual(cards.first?.availableAt, start)
    XCTAssertEqual(cards.first?.dueAt, due)
  }

  @MainActor func testChildRetryOnlyResubmitsPendingLinesAndWritesContentAtCreation() async {
    let transport = ChildWriteTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let parent = makeCard(id: "parent", title: "上级")
    let lines = (1...502).map { "第\($0)项｜正文 | 细节" }
    let input = lines.joined(separator: "\n\n")
    var anchor: Double?
    let count = await model.addChildren(to: parent, entries: parseBatchCardEntries(input)) { anchor = $0 }
    XCTAssertEqual(count, 500)
    XCTAssertEqual(model.batchHistoryCount(board: parent.boardId, redo: false), 500)
    let pending = pendingBatchText(input, created: count)
    XCTAssertEqual(pendingBatchText(input, created: 0), input)
    let retried = await model.addChildren(to: parent, entries: parseBatchCardEntries(pending), after: anchor)
    XCTAssertEqual(retried, 2)
    XCTAssertEqual(model.batchHistoryCount(board: parent.boardId, redo: false), 2)
    await model.undo()
    XCTAssertEqual(model.batchHistoryCount(board: parent.boardId, redo: true), 2)
    XCTAssertEqual(model.batchHistoryCount(board: parent.boardId, redo: false), 500)
    await model.undo()
    await model.redo()
    await model.redo()
    let sizes = await transport.replaySizes
    XCTAssertEqual(sizes, [2, 500, 500, 2])
    let child = await model.addChild(to: parent, title: "单项", content: "一\n二")
    XCTAssertEqual(child?.content, "一\n二")
    let cards = await transport.cards
    XCTAssertEqual(cards.dropLast().map(\.title), (1...502).map { "第\($0)项" })
    XCTAssertTrue(cards.dropLast().allSatisfy { $0.content == "正文 | 细节" })
    XCTAssertGreaterThan(cards[500].sort, cards[499].sort)
    XCTAssertGreaterThan(cards[501].sort, cards[500].sort)
    XCTAssertTrue(cards.allSatisfy { $0.parentId == parent.id && $0.boardId == parent.boardId })
  }


  func testHistoryPreviewUsesSavedNameAndVersionKind() throws {
    for (kind, name, expected) in [("manual", "  发布稿 ", "发布稿"), ("manual", "", "手动保存"),
        ("protection", "Before sync", "同步前保护"), ("protection", "Before restore", "恢复前备份"), ("automatic", "", "自动保存"), ("unknown", "", "版本 7")] {
      let data = try JSONSerialization.data(withJSONObject: ["id": "v", "createdAt": "2026-01-01",
        "sourceRevision": 7, "kind": kind, "name": name, "plainText": ""])
      XCTAssertEqual(try JSONDecoder().decode(KernelClient.VersionPreview.self, from: data).displayName, expected)
    }
  }

  @MainActor func testSingleChildCreationRejectsUnavailableParent() async {
    let transport = ChildWriteTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    for parent in [makeCard(id: "a", title: "已完成", status: .done),
                   makeCard(id: "b", title: "笔记", cardType: .note),
                   makeCard(id: "c", title: "重复实例", repeatInstance: true)] {
      let child = await model.addChild(to: parent, title: "新卡片")
      XCTAssertNil(child)
    }
    let writes = await transport.cards
    XCTAssertTrue(writes.isEmpty)
  }

  func testQuickSidebarMirrorsAvailableMacBottomBarActionsInStableOrder() {
#if os(iOS)
    XCTAssertEqual(IOSQuickSidebarAction.allCases.map(\.title),
      ["搜索", "足迹", "聚焦", "提醒", "同步", "快速推进", "隐私空间"])
    XCTAssertEqual(Set(IOSQuickSidebarAction.allCases.map(\.symbol)).count,
      IOSQuickSidebarAction.allCases.count)
#endif
  }

  func testFeatureModuleLoads() {
#if os(iOS)
    XCTAssertNotNil(YishanKanbanWorkspaceView.self)
#else
    XCTAssertNotNil(YishanKanbanWorkspaceModel.self)
#endif
  }

  @MainActor func testCardCompletionPatchIncludesKernelStatusTuple() {
    let patch = YishanKanbanWorkspaceModel.cardStatusPatch(.done, changedAt: "2026-10-14T08:00:00Z")
    guard case .string(let status) = patch["status"],
          case .string(let executionStatus) = patch["executionStatus"],
          case .string(let lifecycleStatus) = patch["lifecycleStatus"],
          case .string(let changedAt) = patch["statusChangedAt"] else {
      XCTFail("Completion patch must contain the complete kernel status tuple")
      return
    }
    XCTAssertEqual(status, "done")
    XCTAssertEqual(executionStatus, "done")
    XCTAssertEqual(lifecycleStatus, "normal")
    XCTAssertEqual(changedAt, "2026-10-14T08:00:00Z")
  }

  @MainActor func testCardReopenPatchIncludesKernelStatusTuple() {
    let patch = YishanKanbanWorkspaceModel.cardStatusPatch(.inProgress, changedAt: "2026-10-14T08:01:00Z")
    guard case .string(let status) = patch["status"],
          case .string(let executionStatus) = patch["executionStatus"],
          case .string(let lifecycleStatus) = patch["lifecycleStatus"] else {
      XCTFail("Reopen patch must contain the complete kernel status tuple")
      return
    }
    XCTAssertEqual(status, "in_progress")
    XCTAssertEqual(executionStatus, "in_progress")
    XCTAssertEqual(lifecycleStatus, "normal")
  }

  @MainActor func testCardCompletionNoticeNamesCompletedCard() {
    XCTAssertEqual(YishanKanbanWorkspaceModel.cardCompletionNotice(title: "发布准备"),
      "“发布准备”卡片已完成")
    XCTAssertEqual(YishanKanbanWorkspaceModel.cardCompletionNotice(title: "  "),
      "“未命名”卡片已完成")
  }

  @MainActor func testEveryNewDoneStatusUsesCompletionWorkflow() {
    XCTAssertTrue(YishanKanbanWorkspaceModel.requiresCompletionWorkflow(
      from: .inProgress, to: .done))
    XCTAssertTrue(YishanKanbanWorkspaceModel.requiresCompletionWorkflow(
      from: .staged, to: .done))
    XCTAssertFalse(YishanKanbanWorkspaceModel.requiresCompletionWorkflow(
      from: .done, to: .done))
    XCTAssertFalse(YishanKanbanWorkspaceModel.requiresCompletionWorkflow(
      from: .inProgress, to: .abandoned))
    XCTAssertFalse(YishanKanbanWorkspaceModel.requiresCompletionWorkflow(
      from: .inProgress, to: .done, bypass: true))
  }

  @MainActor func testHistoryRejectsStaleFieldsAndRetainsUnrelatedChanges() {
    let card = makeCard(id: "x", title: "来自另一设备")
    XCTAssertTrue(YishanKanbanWorkspaceModel.matchesHistory(card, expected: [
      "repeatInterval": .number(Double(card.repeatInterval)), "repeatWeekdays": .array(card.repeatWeekdays.map { .number(Double($0)) })]))
    XCTAssertFalse(YishanKanbanWorkspaceModel.matchesHistory(card, expected: ["repeatMonthDays": .array([.number(99)])]))
    XCTAssertFalse(YishanKanbanWorkspaceModel.matchesHistory(card, expected: ["repeatInterval": .number(Double(card.repeatInterval) + 1)]))
    XCTAssertFalse(YishanKanbanWorkspaceModel.matchesHistory(card, expected: ["title": .string("本机")]))
    XCTAssertTrue(YishanKanbanWorkspaceModel.matchesHistory(card, expected: ["flagged": .bool(card.flagged)]))
    XCTAssertFalse(YishanKanbanWorkspaceModel.matchesHistory(card, expected: ["addTagIds": .array([.string("removed")])]))
  }

  func testMarkdownFolderImportRejectsSymlinksAndInvalidUTF8() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    let file = root.appendingPathComponent("a.md")
    try Data([255]).write(to: file)
    XCTAssertThrowsError(try NoteImportFiles.read([root]))
    try "# 标题".write(to: file, atomically: true, encoding: .utf8)
    let read = try NoteImportFiles.read([root])
    XCTAssertEqual(read.notes.first?.text, "# 标题")
    XCTAssertEqual(read.notes.first?.title, "a")
    try fm.createSymbolicLink(at: root.appendingPathComponent("loop"), withDestinationURL: root)
    XCTAssertThrowsError(try NoteImportFiles.read([root]))
  }

  @MainActor func testEditingStatusToDoneRunsCompletionChecksBeforeSavingOtherEdits() async {
    let initial = makeCard(id: "card", title: "编辑前", status: .inProgress,
      recordVersion: 1)
    let completed = makeCard(id: "card", title: "编辑前", status: .done,
      recordVersion: 2)
    let edited = makeCard(id: "card", title: "编辑后", status: .done,
      recordVersion: 3)
    let transport = CompletionWorkflowTransport(initial: initial, completed: completed,
      edited: edited, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))

    let saved = await model.updateCard(initial.id, title: edited.title,
      content: initial.content, status: .done, flagged: initial.flagged, sourceCard: initial)

    XCTAssertTrue(saved)
    let operations = await transport.recordedOperations()
    XCTAssertEqual(operations, ["cards.entities.list", "cards.execution-context.get",
      "cards.hierarchy.summary", "cards.patch", "cards.entities.list", "cards.patch"])
  }

  @MainActor func testTodayUsesOneKernelCallPerAction() async {
    let card = makeCard(id: "candidate", title: "推荐", recordVersion: 2)
    let transport = TodayRaceTransport(card)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let day = "2027-01-01"
    let result = await model.resolveToday(day: day)
    XCTAssertEqual(result?.suggestions.ids, [card.id])
    XCTAssertEqual(result?.page.cards.first?.recordVersion, 2)
    let skip = await model.resolveToday(day: day, skip: card.id)
    XCTAssertEqual(skip?.suggestions.undo, card.id)
    _ = await model.resolveToday(day: day, undo: card.id)
    _ = await model.resolveToday(day: day, rotate: true)
    _ = await model.resolveToday(day: day, reset: true)
    let actions = await transport.actions
    XCTAssertEqual(actions, ["read","skip","undo","rotate","reset"])
  }

  @MainActor func testTodayDiscardsLateWorkspace() async {
    let card = makeCard(id: "candidate", title: "旧工作库", recordVersion: 2)
    @MainActor final class Holder { weak var value: YishanKanbanWorkspaceModel? }
    let holder = Holder()
    let switching = TodayRaceTransport(card) { holder.value?.resetWorkspaceScopedCaches() }
    let other = YishanKanbanWorkspaceModel(client: KernelClient(transport: switching))
    holder.value = other
    let late = await other.resolveToday(day: "2027-01-01")
    XCTAssertNil(late)
    XCTAssertNil(other.importantNotice)
  }

  @MainActor func testStructuralMutationRefreshesQueryBackedCardBeforeWriting() async {
    let stale = makeCard(id: "card", title: "旧页面快照", recordVersion: 1)
    let fresh = makeCard(id: "card", title: "数据库最新内容", recordVersion: 7)
    let transport = AuthoritativeCardTransport(card: fresh)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))

    let resolved = await model.loadAuthoritativeCard(stale.id, fallback: stale)

    XCTAssertEqual(resolved?.title, fresh.title)
    XCTAssertEqual(resolved?.recordVersion, 7)
    let operations = await transport.recordedOperations()
    XCTAssertEqual(operations, ["cards.entities.list"])
  }

  @MainActor func testCalendarConflictDoesNotOverwriteNewerCardOrChangeOtherFields() async throws {
    let stale = makeCard(id: "c", title: "old", dueAt: "2026-04-02T08:00", recordVersion: 3)
    let latest = makeCard(id: "c", title: "new", dueAt: "2026-04-04T09:00", recordVersion: 8)
    let transport = ConflictingCardMutationTransport(card: latest)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let target = try XCTUnwrap(WorkspaceTime.parse("2026-04-02T12:00"))
    let saved = await model.reschedule(stale, to: .time(target))
    XCTAssertFalse(saved)
    XCTAssertFalse(model.canUndo)
    let data = await transport.attemptedPatch
    let request = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(data)) as? [String: Any])
    XCTAssertEqual(request["expectedRecordVersion"] as? Int, 3)
    XCTAssertEqual(request["payload"] as? [String: String], ["dueAt": "2026-04-02T12:00"])
    let operations = await transport.recordedOperations()
    XCTAssertEqual(operations, ["cards.patch", "cards.entities.list"])
  }

  @MainActor func testCardConflictReloadsOnlyLatestAffectedCard() async {
    let stale = makeCard(id: "card", title: "旧页面快照", recordVersion: 1)
    let latest = makeCard(id: "card", title: "其他设备更新后的内容", recordVersion: 8)
    let transport = ConflictingCardMutationTransport(card: latest)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))

    let updated = await model.updateCard(stale.id, title: "本机修改", content: stale.content,
      status: stale.status, flagged: stale.flagged, sourceCard: stale)

    XCTAssertFalse(updated)
    XCTAssertEqual(model.errorMessage, "这张卡片已在其他位置更新，已重新载入最新内容，请再次操作。")
    let operations = await transport.recordedOperations()
    XCTAssertEqual(operations, ["cards.patch", "cards.entities.list"])
  }

  func testCalendarBottomBarTitlePreservesPlanningDestination() {
    XCTAssertEqual(IOSAppSection.planning.moreTitle, "日历")
    XCTAssertEqual(IOSAppSection.planning.bottomIcon, "Nav-overdue")
  }

  func testHabitLaunchOverrideDoesNotOwnBottomBarSelection() throws {
    // Model argument precedence without changing the process-wide argument domain.
    final class HabitLaunchDefaults: UserDefaults {
      override func string(forKey key: String) -> String? {
        key == IOSAppSection.selectionKey ? "habits" : super.string(forKey: key)
      }
    }
    let suite = "test.navigation." + UUID().uuidString
    let defaults = try XCTUnwrap(HabitLaunchDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let key = IOSAppSection.selectionKey
    let ordinary = try XCTUnwrap(UserDefaults(suiteName: suite))
    XCTAssertEqual(IOSAppSection.initialSelection(in: ordinary), .projects)
    var selection = IOSAppSection.initialSelection(in: defaults)
    XCTAssertEqual(selection, .habits)
    for destination in [IOSAppSection.now, .inbox, .projects, .planning] {
      selection = destination
      selection.remember(in: defaults)
      XCTAssertEqual(defaults.string(forKey: key), "habits")
      XCTAssertEqual(IOSAppSection.initialSelection(in: ordinary), destination)
    }
  }

  func testBottomBarReorderPinsAndRememberedDestination() {
    var layout = IOSBottomLayout()
    XCTAssertEqual(layout.bar(nil), [.now, .inbox, .projects, .planning, .settings])
    XCTAssertEqual(layout.overflow(nil), [.habits, .tags, .statistics])
    XCTAssertEqual(layout.overflow(.tags), [.habits, .statistics, .settings])
    layout.toggle(.tags)
    XCTAssertEqual(layout.remembered(.tags), .settings)
    layout.move(IndexSet(integer: 2), to: 8)
    XCTAssertEqual(layout.bar(.projects), [.now, .inbox, .planning, .habits, .projects])
    XCTAssertEqual(layout.overflow(.projects), [.statistics, .settings])
    XCTAssertEqual(IOSBottomLayout(saved: layout.saved), layout)
    XCTAssertEqual(IOSAppSection.projects.bottomIcon, "Nav-boards")
    XCTAssertEqual(IOSAppSection.planning.bottomIcon, "Nav-overdue")
  }

  func testBottomOnlyEnabledDestinationsAcrossAllSelections() {
    for mask in 0..<256 {
      var layout = IOSBottomLayout()
      for (index, item) in IOSBottomLayout.items.enumerated() where mask & (1 << index) == 0 {
        layout.toggle(item)
      }
      layout.move(IndexSet(integer: mask % 8), to: mask / 8 % 9)
      let restored = IOSBottomLayout(saved: layout.saved)
      XCTAssertEqual(restored, layout)
      XCTAssertFalse(restored.pinned.isEmpty)
      for slot in IOSBottomLayout.items.map(Optional.some) + [nil] {
        let bar = restored.bar(slot)
        let overflow = restored.overflow(slot)
        XCTAssertEqual(bar.count, min(restored.pinned.count, 5))
        XCTAssertEqual(bar.last, restored.remembered(slot))
        XCTAssertEqual(bar + overflow, bar + restored.visible.filter { !bar.contains($0) })
        XCTAssertEqual(Set(bar + overflow), restored.pinned)
        XCTAssertEqual(bar.count + overflow.count, restored.pinned.count)
      }
    }
  }

  func testBottomBarAllOrNoneAndInvalidSettings() {
    var layout = IOSBottomLayout(saved: "invalid")
    XCTAssertEqual(layout, IOSBottomLayout())
    for item in layout.visible { layout.toggle(item) }
    XCTAssertEqual(IOSBottomLayout(saved: layout.saved).visible, [.settings])
    XCTAssertTrue(layout.overflow(nil).isEmpty)
    XCTAssertEqual(IOSBottomLayout(saved: "[[\"now\"],[]]").bar(nil), [.settings])
    let recovered = IOSBottomLayout(saved: #"[["tags","search","tags","x"],["tags","important"]]"#)
    XCTAssertEqual(recovered.visible, [.tags])
    XCTAssertEqual(recovered.order.count, 8)
    XCTAssertEqual(recovered.order.first, .tags)
  }

  func testMoreTabReturnsToPinnedPageAndReopensMenuOnSecondTap() {
    typealias Section = IOSAppSection
    XCTAssertEqual(Section.moreItems.compactMap(\.moreTitle), ["习惯", "Tag", "统计", "设置"])
    XCTAssertNil(Section.projects.moreDestination(pinned: nil))
    for item in Section.moreItems {
      XCTAssertEqual(Section.projects.moreDestination(pinned: item), item)
      XCTAssertNil(item.moreDestination(pinned: item))
    }
    XCTAssertEqual(Section.tags.moreDestination(pinned: .statistics), .statistics)
  }

  func testBatchRetrySkipsOnlyCommittedEntries() {
    let text = "甲 | 正文|保留\n\n| 无标题\n乙｜内容\n丙"
    XCTAssertEqual(parseBatchCardEntries(text).map { $0.content }, ["正文|保留", "内容", ""])
    XCTAssertEqual(parseBatchCardEntries(pendingBatchText(text, created: 2)).map { $0.title }, ["丙"])
    XCTAssertEqual(pendingBatchText(text, created: 0), text)
  }

  @MainActor func testNewProjectPinsAndIndependentSelections() async throws {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: ProjectPinsTransport()))
    let created = await model.createProject(title: "A")
    XCTAssertTrue(created)
    let id = try XCTUnwrap(model.selectedProjectId)
    let initial = try XCTUnwrap(model.projectTagViewSettings[id])
    XCTAssertEqual(initial.taskViewPinned, true)
    XCTAssertEqual(initial.statusViewPinned, false)
    XCTAssertEqual(initial.notesViewPinned, false)
    let invalid = await model.saveProjectViewPins(projectId: id, task: false, status: false, notes: false)
    XCTAssertFalse(invalid)
    _ = await model.saveProjectViewPins(projectId: id, task: false, status: false, notes: true)
    _ = await model.createProject(title: "B")
    XCTAssertNotEqual(model.selectedProjectId, id)
    await model.selectProject(id)
    XCTAssertEqual(model.projectTagViewSettings[id]?.activeViewId, "__notes_view__")
    _ = await model.saveProjectViewPins(projectId: id, task: true, status: false, notes: false)
    XCTAssertEqual(model.projectTagViewSettings[id], initial)
    XCTAssertNil(model.errorMessage)
  }

  @MainActor func testCreateAndSelectTagViewKeepsBuiltInPins() async throws {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: ProjectPinsTransport()))
    _ = await model.createProject(title: "A")
    let id = try XCTUnwrap(model.selectedProjectId)
    let view = IOSProjectTagView(id: "stage", title: "按阶段", titleAutoGenerated: false,
      pinned: true, categoryTagIds: ["stage-tag"], statuses: ["in_progress": true, "deleted": false],
      mergeRepeats: false, statusMappings: [:], boardHeights: [:], boardOrder: [])
    let saved = await model.saveProjectTagViews(projectId: id, views: [view])
    XCTAssertTrue(saved)
    let selected = await model.saveProjectActiveView(projectId: id, activeViewId: view.id)
    XCTAssertTrue(selected)
    let settings = try XCTUnwrap(model.projectTagViewSettings[id])
    XCTAssertEqual(settings.views, [view])
    XCTAssertEqual(settings.taskViewPinned, true)
    XCTAssertEqual(settings.activeViewId, view.id)
  }

  @MainActor func testProjectFocusScopesAndClear() async throws {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: ProjectPinsTransport()))
    _ = await model.createProject(title: "A")
    let a = try XCTUnwrap(model.selectedProjectId)
    _ = await model.createProject(title: "B")
    let b = try XCTUnwrap(model.selectedProjectId)
    XCTAssertNotEqual(a, b)
    let saved = await model.saveProjectFocus([a])
    XCTAssertTrue(saved)
    XCTAssertEqual(model.selectedProjectId, a)
    XCTAssertEqual(model.visibleProjects.map(\.id), [a])
    XCTAssertEqual(model.scopedProjectIds([]), [a])
    XCTAssertEqual(model.scopedProjectIds([b]), [a])
    XCTAssertEqual(model.calendarProjectIds([]), ["__yishankanban_inbox__", a])
    XCTAssertEqual(model.calendarProjectIds([a]), [a])
    let cleared = await model.saveProjectFocus([])
    XCTAssertTrue(cleared)
    XCTAssertEqual(model.visibleProjects.count, 2)
    XCTAssertEqual(model.scopedProjectIds([b]), [b])
    XCTAssertEqual(model.calendarProjectIds([]), [])
  }

  func testVerticalTravelAndCompactPanel() {
    func place(_ saved: Double, _ delta: CGFloat, expanded: Bool = false, height: CGFloat = 800) -> SidebarPlacement {
      SidebarPlacement(height: height, saved: saved, translation: delta, expanded: expanded, actions: 7)
    }
    XCTAssertEqual(place(0, -180).lift, 180)
    XCTAssertEqual(place(180, 0).lift, 180)
    XCTAssertEqual(place(180, 999).lift, 0)
    XCTAssertEqual(place(0, -999).lift, 686)
    XCTAssertEqual(place(686, 0, expanded: true).lift, 376)
    XCTAssertEqual(place(686, 30, expanded: true).lift, 346)
    XCTAssertEqual(place(686, 0, expanded: true, height: 320).panelHeight, 200)
    XCTAssertEqual(place(686, 0, expanded: true, height: 320).lift, 0)
  }

  func testStoredPNGIsDeduplicatedAndNeverOverwritesCorruptAssets() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let workspace = root.appendingPathComponent("test.sqlite")
    let data = Data([137,80,78,71,13,10,26,10,1])
    XCTAssertThrowsError(try NoteSyncImages.storePNG(Data(), workspace: workspace))
    let source = try NoteSyncImages.storePNG(data, workspace: workspace)
    XCTAssertEqual(try NoteSyncImages.storePNG(data, workspace: workspace), source)
    let url = try XCTUnwrap(URL(string: source))
    XCTAssertEqual(try NoteSyncImages.readLocal(url, workspace: workspace).0, data)
    let file = root.appendingPathComponent("assets/images").appendingPathComponent(url.lastPathComponent)
    try Data([1]).write(to: file)
    XCTAssertThrowsError(try NoteSyncImages.storePNG(data, workspace: workspace))
    XCTAssertEqual(try Data(contentsOf: file), Data([1]))
    XCTAssertEqual(try NoteSyncImages.storeVerified(data, extension: "png", workspace: workspace, repair: true), source)
    XCTAssertEqual(try NoteSyncImages.readLocal(url, workspace: workspace).0, data)
    let backups = try FileManager.default.contentsOfDirectory(at: file.deletingLastPathComponent(),
      includingPropertiesForKeys: nil).filter { $0.lastPathComponent.hasPrefix(".damaged-") }
    XCTAssertEqual(backups.count, 1)
    XCTAssertEqual(try Data(contentsOf: XCTUnwrap(backups.first)), Data([1]))
    try FileManager.default.removeItem(at: file)
    try FileManager.default.createSymbolicLink(at: file, withDestinationURL: XCTUnwrap(backups.first))
    XCTAssertThrowsError(try NoteSyncImages.storeVerified(data, extension: "png", workspace: workspace, repair: true))
  }

  func testEditorImageRequiresLocalHashAndRejectsLinks() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let folder = root.appendingPathComponent("assets/images")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let workspace = root.appendingPathComponent("test.sqlite")
    let name = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png"
    let url = try XCTUnwrap(URL(string: "yishankanban-attachment://image/" + name))
    let file = folder.appendingPathComponent(name)
    let bytes = Data("abc".utf8)
    try bytes.write(to: file)
    XCTAssertEqual(try NoteSyncImages.readLocal(url, workspace: workspace).0, bytes)
    XCTAssertThrowsError(try NoteSyncImages.readLocal(file, workspace: workspace))
    try Data("bad".utf8).write(to: file)
    XCTAssertThrowsError(try NoteSyncImages.readLocal(url, workspace: workspace))
    try FileManager.default.removeItem(at: file)
    try bytes.write(to: workspace)
    try FileManager.default.createSymbolicLink(at: file, withDestinationURL: workspace)
    XCTAssertThrowsError(try NoteSyncImages.readLocal(url, workspace: workspace))
  }

  func testStableEditorPayloadPreservesNestedUnknownFields() throws {
    let a: [String: JSONValue] = ["id": .string("p"), "extra": .object(["x": .bool(true), "y": .number(2)])]
    let b: [String: JSONValue] = ["extra": .object(["y": .number(2), "x": .bool(true)]), "id": .string("p")]
    XCTAssertEqual(try XCTUnwrap(IOSNoteEncoding.payload(a)), IOSNoteEncoding.payload(b))
  }

  func testPlanningSwitcherExposesEveryViewAtOneLevel() {
    XCTAssertEqual(PlanningListMode.allCases.map(\.title), ["今天", "本周", "本月", "日程", "过期"])
    XCTAssertEqual(Set(PlanningListMode.allCases.map(\.symbol)).count, PlanningListMode.allCases.count)
  }

  func testHabitStatisticsRangesMatchKernelContract() {
    XCTAssertEqual(IOSHabitStatisticsRange.allCases.map(\.rawValue), ["all", "7d", "30d", "90d", "1y"])
    XCTAssertEqual(IOSHabitStatisticsRange.all.title, "历史累计")
  }

  func testHabitHistoryUsesLocalCivilDatesAndSchedule() throws {
    func habit(_ weekdays: [Int64], _ monthDays: [Int64]) -> HabitWithStats {
      return HabitWithStats(id: "habit", title: "阅读", kind: "count", targetValue: 10,
      unit: "页", color: "#008577", weekdays: weekdays, monthDays: monthDays,
      startDate: "2024-02-01", endDate: "2024-02-29", projectId: nil, archivedAt: nil, deletedAt: nil,
      createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
      recordVersion: 1, syncRevision: 0, currentStreak: 3, longestStreak: 8,
      completionRate30: 0.5, statisticsPlannedDays: 7, statisticsCompletedDays: 5,
      statisticsCompletionRate: 5.0 / 7.0, statisticsTotalValue: 42,
      statisticsAverageValue: 6)
    }
    let zone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
    let anchor = try XCTUnwrap(ISO8601DateFormatter().date(from: "2024-03-01T02:00:00Z"))
    let days = HabitDay.period(anchor, monthly: true, monday: false, zone: zone)
    XCTAssertEqual(days.count, 29)
    XCTAssertEqual(days.first?.id, "2024-02-01")
    XCTAssertEqual(days.last?.id, "2024-02-29")
    XCTAssertEqual(days.filter { $0.scheduled(habit([0], [29])) }.map(\.id), ["2024-02-29"])
    let week = HabitDay.period(anchor, monthly: false, monday: false, zone: zone)
    XCTAssertEqual(week.filter { $0.scheduled(habit([0, 5], [])) }.map(\.id), ["2024-02-25"])
    XCTAssertEqual(HabitDay.period(anchor, monthly: false, monday: true, zone: zone).first?.id, "2024-02-26")
    let dst = try XCTUnwrap(ISO8601DateFormatter().date(from: "2024-03-11T02:00:00Z"))
    let spring = HabitDay.period(dst, monthly: false, monday: false, zone: zone)
    XCTAssertEqual(Set(spring.map(\.id)).count, 7)
    XCTAssertEqual(spring.last?.id, "2024-03-16")
  }

  func testHabitDisplayUsesInclusiveDatesAndOpenDefault() {
    typealias Status = HabitDisplayPreferences.Status
    func filters(_ today: String) -> [Status] {
      Status.allCases.filter { $0.matches(start: "2026-01-02", end: "2026-01-03", today: today) }
    }
    XCTAssertEqual(HabitDisplayPreferences().status, .open)
    XCTAssertEqual(filters("2026-01-01"), [.open, .upcoming, .all])
    XCTAssertEqual(filters("2026-01-02"), [.open, .active, .all])
    XCTAssertEqual(filters("2026-01-03"), [.open, .active, .all])
    XCTAssertEqual(filters("2026-01-04"), [.ended, .all])
    XCTAssertTrue(Status.active.matches(start: "2020-01-01", end: nil, today: "2026-01-02"))
  }

  func testHabitOrderingPreservesHiddenSlotsAndIndependentFocus() throws {
    func make(_ id: String, _ project: String?) -> HabitWithStats {
      return HabitWithStats(id: id, title: "阅读", kind: "count", targetValue: 10,
      unit: "页", color: "#008577", weekdays: [0, 1, 2, 3, 4, 5, 6], monthDays: [],
      startDate: "2026-01-01", endDate: nil, projectId: project, archivedAt: nil, deletedAt: nil,
      createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
      recordVersion: 1, syncRevision: 0, currentStreak: 3, longestStreak: 8,
      completionRate30: 0.5, statisticsPlannedDays: 7, statisticsCompletedDays: 5,
      statisticsCompletionRate: 5.0 / 7.0, statisticsTotalValue: 42,
      statisticsAverageValue: 6)
    }
    let habits = [make("a","p"), make("hidden","locked"), make("b","q"), make("none",nil)]
    var display = HabitDisplayPreferences()
    display.projects = ["p"]
    display.focusedProjects = ["q"]
    func rows(_ focus: Set<String>, all: Bool = false) -> [String] {
      display.visible(habits, today: "2026-02-01", focus: focus, locked: ["locked"], allSelected: all).map(\.id)
    }
    XCTAssertEqual(rows([]), ["a"])
    XCTAssertEqual(rows(["p","q"]), ["b"])
    XCTAssertEqual(rows(["p"]), ["a"])
    display.focusedProjects = []
    XCTAssertEqual(rows(["p","q"]), ["a","b"])
    display.reorder(["b","a"], among: habits.map(\.id))
    XCTAssertEqual(display.order, ["b","hidden","a","none"])
    XCTAssertEqual(rows(["p","q"]), ["b","a"])
    XCTAssertEqual(rows([]), ["a"])
    display.projects = ["p","q"]
    XCTAssertEqual(rows([], all: true), ["b","a","none"])
    let data = try JSONEncoder().encode(display)
    XCTAssertEqual(try JSONDecoder().decode(HabitDisplayPreferences.self, from: data), display)
  }

  func testHabitStatisticsSummaryUsesSingleSelectedRangeMetrics() {
    let habit = HabitWithStats(id: "habit", title: "阅读", kind: "count", targetValue: 10,
      unit: "页", color: "#008577", weekdays: [0, 1, 2, 3, 4, 5, 6], monthDays: [],
      startDate: "2026-01-01", endDate: nil, projectId: nil, archivedAt: nil, deletedAt: nil,
      createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
      recordVersion: 1, syncRevision: 0, currentStreak: 3, longestStreak: 8,
      completionRate30: 0.5, statisticsPlannedDays: 7, statisticsCompletedDays: 5,
      statisticsCompletionRate: 5.0 / 7.0, statisticsTotalValue: 42,
      statisticsAverageValue: 6)
    XCTAssertEqual(IOSHabitStatisticsRange.sevenDays.summary(for: habit),
      "完成 5/7天 · 71% · 总计 42页 · 日均 6页")
  }

  func testActiveNoteNavigationAlwaysUsesProjectNotesView() {
    let note = makeCard(id: "note", title: "设计记录", cardType: .note)

    XCTAssertEqual(IOSCardNavigationDestination.resolve(card: note, projectId: "project"),
      .note(projectId: "project", noteId: "note"))
  }

  func testTaskAndUnownedNoteNavigationUseOrdinaryCardPresentation() {
    let task = makeCard(id: "task", title: "任务")
    let note = makeCard(id: "note", title: "未归属笔记", cardType: .note)

    XCTAssertEqual(IOSCardNavigationDestination.resolve(card: task, projectId: "project"), .card)
    XCTAssertEqual(IOSCardNavigationDestination.resolve(card: note, projectId: nil), .card)
  }

  func testCardReferenceSectionIsReadOnlyAndHiddenWhenEmpty() {
    XCTAssertFalse(IOSCardReferencePolicy.showsReadOnlySection(referenceCount: 0, backlinkCount: 0))
    XCTAssertTrue(IOSCardReferencePolicy.showsReadOnlySection(referenceCount: 1, backlinkCount: 0))
    XCTAssertTrue(IOSCardReferencePolicy.showsReadOnlySection(referenceCount: 0, backlinkCount: 1))
  }

  func testHierarchyInsertionBetweenSiblingsAndPageEdges() {
    let first = makeCard(id: "a", title: "第一张", sort: 10)
    let last = makeCard(id: "b", title: "第二张", sort: 12)
    let tied = makeCard(id: "c", title: "同序", sort: 12)
    let child = makeCard(id: "d", parentId: "a", title: "子卡片", sort: 15)
    func place(_ target: BoardCard, _ after: Bool, _ cards: [BoardCard], more: Bool = false) -> Double? {
      IOSCardActionPolicy.insertionSort(around: target, siblings: cards, after: after, hasMore: more)
    }
    XCTAssertEqual(place(first, false, [first, last]), 9)
    XCTAssertEqual(place(first, true, [first, last]), 11)
    XCTAssertEqual(place(last, false, [first, last]), 11)
    XCTAssertEqual(place(last, true, [first, last]), 13)
    XCTAssertNil(place(last, true, [first, last], more: true))
    XCTAssertNil(place(last, true, [last, tied]))
    XCTAssertNil(place(last, true, [last, child]))
    XCTAssertNil(place(first, false, [last]))
  }

  func testInboxAssignmentRequiresMovableRoot() {
    for board in ["__yishankanban_inbox__", "__yishankanban_project_inbox__:p"] {
      XCTAssertTrue(IOSCardActionPolicy.canAssign(makeCard(id: "a", boardId: board, title: "任务")))
      XCTAssertFalse(IOSCardActionPolicy.canAssign(makeCard(id: "b", boardId: board, parentId: "a", title: "子项")))
      XCTAssertFalse(IOSCardActionPolicy.canAssign(makeCard(id: "c", boardId: board, title: "实例", repeatInstance: true)))
    }
    XCTAssertFalse(IOSCardActionPolicy.canAssign(makeCard(id: "d", title: "普通看板")))
  }

  @MainActor func testTaskPanelEditsUseAcknowledgedRevisionAndOnlyChangedFields() async throws {
    let initial = makeCard(id: "t", title: "A", recordVersion: 11)
    let first = makeCard(id: "t", title: "B", recordVersion: 12)
    let second = makeCard(id: "t", title: "B", dueAt: "2030-02-01T08:30", recordVersion: 13)
    let transport = CompletionWorkflowTransport(initial: initial, completed: first, edited: second, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    var base = initial
    let renamed = await model.updateCard(base.id, title: first.title, content: base.content,
      status: base.status, flagged: base.flagged, sourceCard: base, panelCommit: { base = $0 })
    XCTAssertTrue(renamed)
    XCTAssertEqual(base.recordVersion, 12)
    let scheduled = await model.updateCard(base.id, title: base.title, content: base.content,
      status: base.status, flagged: base.flagged, dueAt: second.dueAt, updateSchedule: true,
      sourceCard: base, panelCommit: { base = $0 })
    XCTAssertTrue(scheduled)
    XCTAssertEqual(base.recordVersion, 13)
    let data = await transport.patchRequest
    let request = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(data)) as? [String: Any])
    XCTAssertEqual(request["expectedRecordVersion"] as? Int, 12)
    let patch = try XCTUnwrap(request["payload"] as? [String: Any])
    XCTAssertEqual(Set(patch.keys), ["dueAt"])
    let unchanged = await model.updateCard(base.id, title: base.title, content: base.content,
      status: base.status, flagged: base.flagged, sourceCard: base, panelCommit: { base = $0 })
    XCTAssertTrue(unchanged)
    let operations = await transport.recordedOperations()
    XCTAssertEqual(operations, ["cards.patch", "cards.patch"])
  }

  @MainActor func testTaskPanelConflictNeverAcknowledgesFailedEdit() async {
    let stale = makeCard(id: "t", title: "original", recordVersion: 3)
    let transport = ConflictingCardMutationTransport(card: makeCard(id: "t", title: "remote", recordVersion: 4))
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    var acknowledged = false
    let ok = await model.updateCard(stale.id, title: "local", content: stale.content,
      status: stale.status, flagged: stale.flagged, sourceCard: stale, panelCommit: { _ in acknowledged = true })
    XCTAssertFalse(ok)
    XCTAssertFalse(acknowledged)
    let operations = await transport.recordedOperations()
    XCTAssertEqual(operations, ["cards.patch", "cards.entities.list"])
  }

  func testCardReturnGestureDistinguishesScrollAndShortDragFromRightSwipe() {
    XCTAssertFalse(IOSCardSwipe.shouldClose(x: 35, y: 0, projected: 420, width: 400))
    XCTAssertFalse(IOSCardSwipe.shouldClose(x: -160, y: 0, projected: -300, width: 400))
    XCTAssertFalse(IOSCardSwipe.shouldClose(x: 150, y: 220, projected: 320, width: 400))
    XCTAssertFalse(IOSCardSwipe.shouldClose(x: 119, y: 4, projected: 130, width: 400))
    XCTAssertTrue(IOSCardSwipe.shouldClose(x: 120, y: 4, projected: 123, width: 400))
    XCTAssertTrue(IOSCardSwipe.shouldClose(x: 60, y: 12, projected: 250, width: 400))
    XCTAssertFalse(IOSCardSwipe.shouldClose(x: 120, y: 4, projected: 180, width: 820))
    XCTAssertFalse(IOSCardSwipe.shouldClose(x: 220, y: 4, projected: 410, width: 0))
  }

  @MainActor func testInlineSelectionTogglesOneRowAndClearsWhenLeavingWorkspace() {
    let selection = IOSInlineSelection()
    XCTAssertNil(selection.expanded)
    selection.toggle("a")
    XCTAssertEqual(selection.expanded, "a")
    selection.toggle("b")
    XCTAssertEqual(selection.expanded, "b")
    selection.toggle("b")
    XCTAssertNil(selection.expanded)
    selection.toggle("a")
    selection.clear()
    XCTAssertNil(selection.expanded)
  }

  func testRuleExpandsInlineWithoutTaskOnlyActions() {
    let rule = makeCard(id: "r", title: "每日复盘", cardType: .recurrenceRule)
    XCTAssertTrue(IOSCardActionPolicy.showsInlineActions(rule))
    XCTAssertFalse(IOSCardActionPolicy.usesTaskPanel(rule))
    XCTAssertFalse(IOSCardActionPolicy.canStartFocus(rule))
    XCTAssertFalse(IOSCardActionPolicy.canAddChild(rule))
    for kind in [CardType.note, .directory] {
      XCTAssertFalse(IOSCardActionPolicy.showsInlineActions(makeCard(id: "n", title: "N", cardType: kind)))
    }
    XCTAssertFalse(IOSCardActionPolicy.showsInlineActions(
      makeCard(id: "deleted", title: "R", status: .deleted, cardType: .recurrenceRule)))
  }

  func testTaskPanelRoutingAndInstanceOwnership() {
    XCTAssertTrue(IOSCardActionPolicy.usesTaskPanel(makeCard(id: "t", title: "Task")))
    for kind in [CardType.note, .directory, .recurrenceRule] {
      XCTAssertFalse(IOSCardActionPolicy.usesTaskPanel(makeCard(id: "a", title: "A", cardType: kind)))
    }
    let instance = makeCard(id: "t", parentId: "folder", title: "Task", repeatInstance: true, generatedByRuleId: "r")
    XCTAssertTrue(IOSCardActionPolicy.usesTaskPanel(instance))
    XCTAssertEqual(IOSCardActionPolicy.ruleID(instance), "r")
    XCTAssertNil(IOSCardActionPolicy.ruleID(makeCard(id: "t", parentId: "folder", title: "Task")))
    XCTAssertNil(IOSCardActionPolicy.ruleID(makeCard(id: "t", parentId: "t", title: "Task", repeatInstance: true)))
    XCTAssertFalse(IOSCardActionPolicy.movable(instance))
  }

  func testConnectedChildWindowTracksFiveRowsByIdentity() {
    let rows = (1...7).map { makeCard(id: String($0), parentId: "p", title: "Child") }
    var heights: [String: CGFloat] = ["1": 52, "2": 90, "3": 61, "4": 54, "5": 73, "6": 102]
    XCTAssertEqual(ChildWindowMetrics.height(rows, measured: heights), 330)
    heights["2"] = 134
    XCTAssertEqual(ChildWindowMetrics.height(rows, measured: heights), 374)
    XCTAssertEqual(ChildWindowMetrics.height(Array(rows.dropFirst()), measured: heights), 424)
    XCTAssertEqual(ChildWindowMetrics.height(Array(rows.prefix(2)), measured: heights), 186)
  }

  func testPanelProgressOnlyUsesCompleteChildSets() {
    let rows = [makeCard(id: "1", title: "A"), makeCard(id: "2", title: "B", status: .done)]
    XCTAssertEqual(IOSCardActionPolicy.completedChildren(rows, total: 2), 1)
    XCTAssertNil(IOSCardActionPolicy.completedChildren(rows, total: 5))
    XCTAssertNil(IOSCardActionPolicy.completedChildren(rows, total: nil))
    XCTAssertNil(IOSCardActionPolicy.completedChildren([], total: 0))
  }

  func testPanelDraftOnlyTracksIntentionalPropertyChanges() {
    let task = makeCard(id: "task", title: "A")
    let clean = IOSTaskPanelDraft(title: " A ", content: task.content, flagged: false, tags: [])
    XCTAssertFalse(clean.differs(from: task))
    XCTAssertTrue(IOSTaskPanelDraft(title: "B", content: task.content, flagged: false, tags: []).differs(from: task))
    XCTAssertTrue(IOSTaskPanelDraft(title: "A", content: task.content + "!", flagged: false, tags: []).differs(from: task))
    XCTAssertTrue(IOSTaskPanelDraft(title: "A", content: task.content, flagged: true, tags: []).differs(from: task))
    XCTAssertTrue(IOSTaskPanelDraft(title: "A", content: task.content, flagged: false, tags: ["x"]).differs(from: task))
  }

  func testCardActionCapabilitiesRespectCardType() {
    let task = makeCard(id: "task", title: "任务")
    let note = makeCard(id: "note", title: "笔记", cardType: .note)
    let directory = makeCard(id: "directory", title: "目录", cardType: .directory)
    let rule = makeCard(id: "rule", title: "重复规则", cardType: .recurrenceRule)

    XCTAssertTrue(IOSCardActionPolicy.movable(task))
    XCTAssertTrue(IOSCardActionPolicy.movable(directory))
    XCTAssertFalse(IOSCardActionPolicy.movable(note))
    XCTAssertFalse(IOSCardActionPolicy.movable(rule))
    XCTAssertFalse(IOSCardActionPolicy.movable(makeCard(id: "generated", title: "实例",
      repeatInstance: true, generatedByRuleId: "rule")))
    XCTAssertTrue(IOSCardActionPolicy.canToggleImportance(task))
    XCTAssertTrue(IOSCardActionPolicy.canToggleImportance(note))
    XCTAssertFalse(IOSCardActionPolicy.canToggleImportance(directory))
    XCTAssertFalse(IOSCardActionPolicy.canToggleImportance(rule))
    XCTAssertTrue(IOSCardActionPolicy.canStartFocus(task))
    XCTAssertTrue(IOSCardActionPolicy.canStartFocus(makeCard(id: "staged", title: "暂存", status: .staged)))
    XCTAssertFalse(IOSCardActionPolicy.canStartFocus(makeCard(id: "done", title: "完成", status: .done)))
    XCTAssertFalse(IOSCardActionPolicy.canStartFocus(makeCard(id: "paused", title: "暂停", status: .abandoned)))
    XCTAssertFalse(IOSCardActionPolicy.canStartFocus(note))
    XCTAssertFalse(IOSCardActionPolicy.canStartFocus(directory))
    XCTAssertFalse(IOSCardActionPolicy.canStartFocus(rule))
  }

  @MainActor func testCompletingParentRequiresConfirmationWhenDescendantsRemain() {
    let summary = HierarchySummary(directChildCount: 2, unfinishedDirectChildCount: 1,
      descendantCount: 4, unfinishedDescendantCount: 3)
    XCTAssertTrue(YishanKanbanWorkspaceModel.requiresDescendantCompletionConfirmation(summary))
  }

  @MainActor func testCompletingLeafDoesNotRequireDescendantConfirmation() {
    let summary = HierarchySummary(directChildCount: 0, unfinishedDirectChildCount: 0,
      descendantCount: 0, unfinishedDescendantCount: 0)
    XCTAssertFalse(YishanKanbanWorkspaceModel.requiresDescendantCompletionConfirmation(summary))
  }

  @MainActor func testLastUnfinishedDescendantOffersParentCompletion() {
    let lastChild = HierarchySummary(directChildCount: 3, unfinishedDirectChildCount: 1,
      descendantCount: 8, unfinishedDescendantCount: 1)
    let otherWorkRemains = HierarchySummary(directChildCount: 3, unfinishedDirectChildCount: 1,
      descendantCount: 8, unfinishedDescendantCount: 2)
    XCTAssertTrue(YishanKanbanWorkspaceModel.shouldOfferParentCompletion(lastChild))
    XCTAssertFalse(YishanKanbanWorkspaceModel.shouldOfferParentCompletion(otherWorkRemains))
  }

  @MainActor func testKernelPathControlsWaitingAndStartNow() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let future = ISO8601DateFormatter().string(from: now.addingTimeInterval(600))
    let card = makeCard(id: "current", title: "当前")
    let head = makeCard(id: "head", title: "先做")
    let other = makeCard(id: "other", title: "其他")
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(), cards: [other, card, head],
      unfinishedDependencies: [], executionPath: [
        KernelExecutionStep(cardId: card.id, availableAt: future, parentBlock: nil,
          previousId: head.id, frontSort: -42)
      ])
    let blockers = YishanKanbanWorkspaceModel.waitingBlockers(cardId: card.id, snapshot: snapshot, now: now)
    XCTAssertEqual(blockers.map(\.targetId), [nil, head.id])
    let plan = YishanKanbanWorkspaceModel.startNowPlan(cardId: card.id, snapshot: snapshot, now: now)
    XCTAssertEqual(plan.timeCardIds, [card.id])
    XCTAssertEqual(plan.positions.first?.sort, -42)
    XCTAssertEqual(YishanKanbanWorkspaceModel.waitingBlockers(cardId: card.id,
      snapshot: snapshot, now: now.addingTimeInterval(601)).map(\.targetId), [head.id])
  }

  @MainActor func testBlockerNavigationUsesKernelIdsForSameNamedDependencies() throws {
    let task = makeCard(id: "task", title: "等待中", availableAt: "2099-01-01T08:00")
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()
    var board = try decoder.decode([String: JSONValue].self, from: encoder.encode(makeKanban()))
    board["cards"] = try decoder.decode(JSONValue.self, from: encoder.encode([task]))
    let dependencies: [JSONValue] = ["first", "second", "first"].map {
      .object(["title": .string("同名"), "id": .string($0)])
    }
    let snapshot = try YishanKanbanWorkspaceModel.executionSnapshot(from: .object([
      "board": .object(board), "unfinishedDependencies": .array(dependencies)
    ]))
    let blockers = YishanKanbanWorkspaceModel.waitingBlockers(cardId: task.id,
      snapshot: snapshot, now: Date(timeIntervalSince1970: 1_800_000_000))
    XCTAssertEqual(blockers.map(\.targetId), [nil, "first", "second"])
  }

  @MainActor func testBlockerNavigationDistinguishesAncestorAndQueueHead() {
    let parent = makeCard(id: "parent", title: "父任务", childMode: "serial", status: .abandoned)
    let first = makeCard(id: "first", parentId: parent.id, title: "前置")
    let child = makeCard(id: "child", parentId: parent.id, title: "当前", sort: 2)
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(), cards: [parent, first, child],
      unfinishedDependencies: [])
    let blockers = YishanKanbanWorkspaceModel.waitingBlockers(cardId: child.id, snapshot: snapshot, now: Date())
    XCTAssertEqual(blockers.map(\.targetId), [first.id, parent.id])
  }

  @MainActor func testWaitingReasonsIncludeFutureCardAncestorAndDependency() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let future = ISO8601DateFormatter().string(from: now.addingTimeInterval(3_600))
    let parent = makeCard(id: "parent", title: "父任务", availableAt: future)
    let child = makeCard(id: "child", parentId: parent.id, title: "子任务", availableAt: future)
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(), cards: [parent, child],
      unfinishedDependencies: [IOSUnfinishedDependency(title: "外部依赖",
        repeatInstance: false, generatedByRuleId: nil, triggerAt: nil, repeatCycleUnit: nil)])

    let reasons = YishanKanbanWorkspaceModel.waitingReasons(cardId: child.id,
      snapshot: snapshot, now: now)

    XCTAssertTrue(reasons.contains { $0.contains("将在") && !$0.contains("上级") })
    XCTAssertTrue(reasons.contains { $0.contains("上级卡片“父任务”将在") })
    XCTAssertTrue(reasons.contains("依赖任务“外部依赖”尚未完成"))
  }

  @MainActor func testWaitingReasonsIdentifyRecurringBlockerInstances() {
    let triggerAt = "2026-10-16T08:00:00Z"
    let previous = makeCard(id: "instance-1", title: "未命名", sort: 0,
      repeatInstance: true, generatedByRuleId: "rule", triggerAt: triggerAt,
      repeatCycleUnit: .day)
    let waiting = makeCard(id: "instance-2", title: "等待任务", sort: 1)
    let dependency = IOSUnfinishedDependency(title: "外部重复任务", repeatInstance: true,
      generatedByRuleId: "rule-2", triggerAt: triggerAt, repeatCycleUnit: .day)
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(executionMode: "serial"),
      cards: [previous, waiting], unfinishedDependencies: [dependency])

    let reasons = YishanKanbanWorkspaceModel.waitingReasons(cardId: waiting.id,
      snapshot: snapshot, now: Date())

    XCTAssertTrue(reasons.contains { $0.contains("重复任务实例“未命名”（20261016）") })
    XCTAssertTrue(reasons.contains("依赖任务重复任务实例“外部重复任务”（20261016）尚未完成"))
  }

  @MainActor func testRecurrenceInstanceIdUsesCycleGranularity() {
    let daily = makeCard(id: "daily", title: "每日", repeatInstance: true,
      generatedByRuleId: "rule", triggerAt: "2026-10-16T08:35:00Z", repeatCycleUnit: .day)
    let hourly = makeCard(id: "hourly", title: "每小时", repeatInstance: true,
      generatedByRuleId: "rule", triggerAt: "2026-10-16T08:35:00Z", repeatCycleUnit: .hour)
    let parsed = ISO8601DateFormatter().date(from: "2026-10-16T08:35:00Z")!
    let components = Calendar.current.dateComponents([.year, .month, .day, .hour], from: parsed)
    let expectedHour = String(format: "%04d%02d%02d%02d", components.year!, components.month!,
      components.day!, components.hour!)

    XCTAssertEqual(YishanKanbanWorkspaceModel.recurrenceInstanceId(card: daily), "20261016")
    XCTAssertEqual(YishanKanbanWorkspaceModel.recurrenceInstanceId(card: hourly), expectedHour)
  }

  @MainActor func testExecutionContextBatchDecodesTypedRows() async throws {
    struct Rows: KernelTransport {
      let data: Data
      func open(workspacePath: String, writable: Bool) async throws {}
      func close() async {}
      func call(operation: String, request: Data) async throws -> Data {
        guard operation == "cards.execution-contexts.list" else { throw KernelTransportError.unavailable }
        return data
      }
    }
    let card = makeCard(id: "item", title: "task", recordVersion: Int64.max)
    var board = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(makeKanban())) as? [String: Any])
    board["cards"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode([card]))
    let row: [String: Any] = ["board": board, "executionPath": [["cardId": card.id]],
      "unfinishedDependencies": [["id": "dep", "title": "blocked", "repeatInstance": false]]]
    let data = try JSONSerialization.data(withJSONObject: ["ok": true, "data": [card.id: row]])
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: Rows(data: data)))
    model.enqueueWaitingReasonLoad(for: card)
    for _ in 0..<100 {
      if model.waitingReasonsByCardId[card.id] != nil || model.errorMessage != nil { break }
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertNil(model.errorMessage)
    XCTAssertTrue(model.waitingReasonsByCardId[card.id]?.contains(where: { $0.contains("blocked") }) == true)
  }

  @MainActor func testExecutionContextBatchIsBoundedAndDeterministic() {
    let ids = (0..<175).reversed().map { String(format: "card-%03d", $0) }

    let batch = YishanKanbanWorkspaceModel.boundedExecutionContextCardIds(ids)

    XCTAssertEqual(batch.count, 120)
    XCTAssertEqual(batch.first, "card-000")
    XCTAssertEqual(batch.last, "card-119")
  }

  @MainActor func testWorkspaceSwitchClearsPendingExecutionContextState() {
    let transport = AuthoritativeCardTransport(card: makeCard(id: "unused", title: "占位"))
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    model.enqueueWaitingReasonLoad(for: makeCard(id: "old-workspace-card", title: "旧空间卡片"))
    let before = model.workspaceScopedCacheCounts()

    model.resetWorkspaceScopedCaches()
    let after = model.workspaceScopedCacheCounts()

    XCTAssertEqual(before.pending, 1)
    XCTAssertEqual(after.waiting, 0)
    XCTAssertEqual(after.recurrence, 0)
    XCTAssertEqual(after.pending, 0)
    XCTAssertEqual(after.generation, before.generation + 1)
  }

  @MainActor func testRecurrenceDetailsContainFullRulePathAndTrigger() {
    let project = Project(id: "project", title: "产品研发", titleAutoGenerated: false,
      color: "#008577", sort: 0, focusMinutes: 0, pomodoroCount: 0,
      createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
      deletedAt: nil, archivedAt: nil, recordVersion: 1, syncRevision: 0)
    let rule = makeCard(id: "rule", title: "每日复盘")
    let instance = makeCard(id: "instance", parentId: rule.id, title: "每日复盘")
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(), cards: [rule, instance],
      unfinishedDependencies: [])
    let recurringInstance = BoardCard(id: instance.id, boardId: instance.boardId,
      parentId: instance.parentId, title: instance.title, titleAutoGenerated: false,
      content: "", kind: "task", cardType: .task, contentMode: "standard",
      executionStatus: .inProgress, lifecycleStatus: .normal, generatedByRuleId: rule.id,
      sourceNoteId: nil, sourceNoteBlockId: nil, sourceNoteMissing: nil, noteArchivedAt: nil,
      status: .inProgress, flagged: false, dueAt: nil, triggerAt: "2026-10-16T08:00:00Z",
      availableAt: nil, startedAt: nil, repeatEnabled: false, repeatPaused: false,
      repeatPausedAt: nil, repeatInstance: true, isDirectory: false, repeatInterval: 1,
      repeatUnit: .day, repeatStart: nil, repeatPolicy: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1,
      repeatDueEnabled: false, repeatDueInterval: 1, repeatDueUnit: .day,
      repeatCycleInterval: nil, repeatCycleUnit: nil, tagIds: [], childMode: "parallel",
      sort: 0, focusMinutes: 0, pomodoroCount: 0, statusBeforeDelete: nil,
      statusChangedAt: nil, createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z", recordVersion: 1, syncRevision: 0,
      directChildCount: 0, referenceCount: 0, reminderCount: 0)

    let details = YishanKanbanWorkspaceModel.recurrenceDetails(card: recurringInstance,
      snapshot: snapshot, projects: [project])

    XCTAssertEqual(details?.rulePath, "产品研发 / 看板 / 每日复盘")
    XCTAssertEqual(details?.triggerAt, "2026-10-16T08:00:00Z")
  }

  @MainActor func testStartNowAdjustsFutureAncestorAndSequentialPosition() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let future = ISO8601DateFormatter().string(from: now.addingTimeInterval(3_600))
    let parent = makeCard(id: "parent", title: "父任务", availableAt: future,
      childMode: "serial")
    let blocker = makeCard(id: "blocker", parentId: parent.id, title: "前置任务", sort: 10)
    let child = makeCard(id: "child", parentId: parent.id, title: "当前任务",
      availableAt: future, sort: 20)
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(),
      cards: [parent, blocker, child], unfinishedDependencies: [])

    let plan = YishanKanbanWorkspaceModel.startNowPlan(cardId: child.id,
      snapshot: snapshot, now: now)

    XCTAssertEqual(Set(plan.timeCardIds), Set([parent.id, child.id]))
    XCTAssertEqual(plan.positions.count, 1)
    XCTAssertEqual(plan.positions.first?.id, child.id)
    XCTAssertEqual(plan.positions.first?.sort, 9)
  }

  @MainActor func testStartNowDoesNotSilentlyRemoveExternalDependencies() {
    let card = makeCard(id: "child", title: "当前任务")
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(), cards: [card],
      unfinishedDependencies: [IOSUnfinishedDependency(title: "必须先完成",
        repeatInstance: false, generatedByRuleId: nil, triggerAt: nil, repeatCycleUnit: nil)])

    let plan = YishanKanbanWorkspaceModel.startNowPlan(cardId: card.id,
      snapshot: snapshot, now: Date())

    XCTAssertFalse(plan.changedTime)
    XCTAssertFalse(plan.changedOrder)
    XCTAssertEqual(snapshot.unfinishedDependencies.map(\.title), ["必须先完成"])
  }

  @MainActor func testStartNowNeverReordersGeneratedRecurrenceInstance() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let future = ISO8601DateFormatter().string(from: now.addingTimeInterval(3_600))
    let blocker = makeCard(id: "blocker", title: "前置任务", sort: 10)
    let instance = makeCard(id: "instance", title: "重复实例", availableAt: future,
      sort: 20, repeatInstance: true, generatedByRuleId: "rule")
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(executionMode: "serial"),
      cards: [blocker, instance], unfinishedDependencies: [])

    let plan = YishanKanbanWorkspaceModel.startNowPlan(cardId: instance.id,
      snapshot: snapshot, now: now)

    XCTAssertEqual(plan.timeCardIds, [instance.id])
    XCTAssertTrue(plan.positions.isEmpty)
  }

  @MainActor func testTagMoveRequiresKernelMembershipChangeBeforeMapping() async {
    let transport = TagViewTransport(card: makeCard(id: "tag-task", title: "任务"))
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let config = IOSProjectTagView(id: "view", title: "标签", titleAutoGenerated: nil, pinned: nil,
      categoryTagIds: ["a", "b"], statuses: [:], mergeRepeats: false,
      statusMappings: ["x|unassigned": "done"], boardHeights: nil, boardOrder: nil)
    let changed = await model.moveInTagView(transport.card, config: config, targets: ["x", nil])
    let calls = await transport.calls
    XCTAssertFalse(changed)
    XCTAssertNil(model.errorMessage)
    XCTAssertEqual(calls, ["cards.entities.list", "tags.list", "tags.move.plan"])
  }

  @MainActor func testAddingCardTagRefreshesSeparateListsAndColumn() async throws {
    let initial = makeCard(id: "tag-task", title: "任务")
    let saved = makeCard(id: initial.id, tags: ["dev"], title: initial.title, recordVersion: 2)
    let transport = CompletionWorkflowTransport(initial: initial, completed: saved, edited: saved, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let revision = model.cardListRevision
    let column = model.columnRevision(initial.boardId)
    let ok = await model.updateCard(initial.id, title: initial.title, content: initial.content,
      status: initial.status, flagged: initial.flagged, tagIds: ["dev"], sourceCard: initial, panelCommit: { _ in })
    XCTAssertTrue(ok)
    let data = await transport.patchRequest
    let request = try JSONSerialization.jsonObject(with: XCTUnwrap(data)) as? [String: Any]
    XCTAssertEqual(request?["payload"] as? [String: [String]], ["addTagIds": ["dev"]])
    XCTAssertGreaterThan(model.cardListRevision, revision)
    XCTAssertGreaterThan(model.columnRevision(initial.boardId), column)
  }

  @MainActor func testTitleSaveUpdatesOnlyAffectedColumnAndLists() async {
    let initial = makeCard(id: "row", title: "原任务")
    let edited = makeCard(id: initial.id, title: "已更新", recordVersion: 2)
    let transport = CompletionWorkflowTransport(initial: initial, completed: edited, edited: edited, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let ok = await model.updateCard(initial.id, title: edited.title, content: initial.content,
      status: initial.status, flagged: initial.flagged, sourceCard: initial)
    XCTAssertTrue(ok)
    XCTAssertEqual(model.cardListRevision, 1)
    XCTAssertEqual(model.columnRevision(initial.boardId), 1)
    XCTAssertEqual(model.columnRevision("other"), 0)
    XCTAssertEqual(model.habitListRevision, 0)
    XCTAssertEqual(model.remoteChangeVersion, 0)
    let unchanged = await model.updateCard(edited.id, title: edited.title, content: edited.content,
      status: edited.status, flagged: edited.flagged, sourceCard: edited)
    XCTAssertTrue(unchanged)
    XCTAssertEqual(model.cardListRevision, 1)
  }

  @MainActor func testTagMutationSendsOnlyMembershipDifferences() throws {
    var patch: [String: JSONValue] = [:]
    YishanKanbanWorkspaceModel.applyTagChanges(from: ["a", "b"], to: ["b", "c", "c"], patch: &patch)
    let encoded = try JSONEncoder().encode(patch)
    let changes = try JSONDecoder().decode([String: [String]].self, from: encoded)
    XCTAssertEqual(changes, ["addTagIds": ["c"], "removeTagIds": ["a"]])
  }

  @MainActor func testCompleteAnywayOnlyPatchesStatus() async throws {
    let future = "2099-01-01T08:00"
    let initial = makeCard(id: "task", title: "等待任务", availableAt: future)
    let completed = makeCard(id: "task", title: "等待任务", availableAt: future,
      status: .done, recordVersion: 2)
    let transport = CompletionWorkflowTransport(initial: initial, completed: completed,
      edited: completed, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let result = await model.toggleCardCompletion(initial.id, sourceCard: initial, bypassWaitingPrompt: true)
    XCTAssertTrue(result)
    let request = await transport.patchRequest
    let object = try JSONSerialization.jsonObject(with: XCTUnwrap(request)) as? [String: Any]
    let patch = try XCTUnwrap(object?["payload"] as? [String: Any])
    XCTAssertEqual(Set(patch.keys), ["status", "executionStatus", "lifecycleStatus", "statusChangedAt"])
    XCTAssertEqual(patch["status"] as? String, "done")
    let operations = await transport.recordedOperations()
    XCTAssertFalse(operations.contains("cards.reorder"))
  }

  @MainActor func testStartInsteadOfCompletionStopsDetailSave() async throws {
    let initial = makeCard(id: "task", title: "原任务", availableAt: "2099-01-01T08:00")
    let started = makeCard(id: "task", title: "原任务", availableAt: "2020-01-01T08:00", recordVersion: 2)
    let transport = CompletionWorkflowTransport(initial: initial, completed: started,
      edited: started, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let save = Task {
      await model.updateCard(initial.id, title: "未保存的修改", content: "", status: .done,
        flagged: false, sourceCard: initial)
    }
    for _ in 0..<200 where model.waitingPrompt == nil {
      try await Task.sleep(for: .milliseconds(5))
    }
    XCTAssertNotNil(model.waitingPrompt)
    model.resolveWaitingPrompt(.startNow)
    let saved = await save.value
    XCTAssertFalse(saved)
    XCTAssertEqual(model.startResult?.card.status, .inProgress)
    XCTAssertEqual(model.waitingReasonsByCardId[initial.id], [])
    let operations = await transport.recordedOperations()
    XCTAssertEqual(operations.filter { $0 == "cards.patch" }.count, 1)
    XCTAssertFalse(operations.contains("cards.hierarchy.summary"))
  }

  @MainActor func testQueueHeadFromKernelWinsOverLexicalIdAndRecurrenceSort() {
    let head = makeCard(id: "z", title: "先到期", sort: 50, repeatInstance: true,
      generatedByRuleId: "rule")
    let current = makeCard(id: "a", title: "后到期", sort: 1, repeatInstance: true,
      generatedByRuleId: "rule")
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(executionMode: "serial"),
      cards: [current, head], unfinishedDependencies: [])
    let reasons = YishanKanbanWorkspaceModel.waitingReasons(cardId: current.id,
      snapshot: snapshot, now: Date())
    XCTAssertTrue(reasons.contains { $0.contains("先到期") })
    XCTAssertTrue(YishanKanbanWorkspaceModel.startNowPlan(cardId: current.id,
      snapshot: snapshot, now: Date()).positions.isEmpty)
  }

  @MainActor func testStartNowMovesCardAheadWhenSequentialSortValuesAreEqual() {
    let blocker = makeCard(id: "a-blocker", title: "前置任务", sort: 10)
    let card = makeCard(id: "z-current", title: "当前任务", sort: 10)
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(executionMode: "serial"),
      cards: [card, blocker], unfinishedDependencies: [])

    let reasons = YishanKanbanWorkspaceModel.waitingReasons(cardId: card.id,
      snapshot: snapshot, now: Date())
    let plan = YishanKanbanWorkspaceModel.startNowPlan(cardId: card.id,
      snapshot: snapshot, now: Date())

    XCTAssertEqual(reasons, ["顺序队列需先完成“前置任务”"])
    XCTAssertEqual(plan.positions.first?.id, card.id)
    XCTAssertEqual(plan.positions.first?.sort, 9)
  }

  private func locationPath(board: String = "kanban") throws -> ProjectCardPath {
    let json = #"{"projectId":"project","projectTitle":"项目","boardId":"\#(board)","boardTitle":"看板","cardId":"target","titles":["任务"]}"#
    return try JSONDecoder().decode(ProjectCardPath.self, from: Data(json.utf8))
  }

  @MainActor func testLocationRestoresEmptyOriginAndDoesNotPersistPreview() async throws {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: LocationTransport(makeKanban())))
    func navigation() -> [String: String] {
      UserDefaults.standard.dictionaryRepresentation().filter { $0.key.hasPrefix("yishankanban.ios.navigation..") }
        .compactMapValues { $0 as? String }
    }
    let saved = navigation()
    let origin = model.projectSelection
    let missing = await model.beginTodayLocation(try locationPath(board: "gone"))
    XCTAssertFalse(missing)
    XCTAssertEqual(model.projectSelection, origin)
    let began = await model.beginTodayLocation(try locationPath())
    XCTAssertTrue(began)
    XCTAssertEqual(model.selectedKanbanId, "kanban")
    XCTAssertEqual(navigation(), saved)
    let returned = await model.returnFromTodayLocation()
    XCTAssertTrue(returned)
    XCTAssertEqual(model.projectSelection, origin)
    XCTAssertEqual(navigation(), saved)
    XCTAssertTrue(model.kanbans.isEmpty)
  }

  @MainActor func testLocationDiscardsPageFromPreviousWorkspace() async throws {
    @MainActor final class Holder { weak var model: YishanKanbanWorkspaceModel? }
    let holder = Holder()
    let transport = LocationTransport(makeKanban()) { holder.model?.resetWorkspaceScopedCaches() }
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    holder.model = model
    let began = await model.beginTodayLocation(try locationPath())
    XCTAssertFalse(began)
    XCTAssertNil(model.selectedProjectId)
    XCTAssertNil(model.selectedKanbanId)
    XCTAssertTrue(model.kanbans.isEmpty)
  }

  @MainActor func testParentAndChildCompletionUndoAndRedoUseOneBatchEach() async {
    await verifyCompletionReplay(bound: false)
  }

  @MainActor func testBoundCompletionReplaysThroughWorkspaceWriter() async {
    await verifyCompletionReplay(bound: true)
  }

  @MainActor private func verifyCompletionReplay(bound: Bool) async {
    let active = [makeCard(id: "parent", title: "父"), makeCard(id: "child", parentId: "parent", title: "子", bound: bound)]
    let done = [makeCard(id: "parent", title: "父", status: .done, recordVersion: 2),
      makeCard(id: "child", parentId: "parent", title: "子", status: .done, recordVersion: 2, bound: bound)]
    let transport = ParentCompletionTransport(makeKanban(), active: active, done: done)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let operation = Task { await model.toggleCardCompletion("child", sourceCard: active[1]) }
    for _ in 0..<200 where model.completionPrompt == nil && model.errorMessage == nil {
      try? await Task.sleep(nanoseconds: 5_000_000)
    }
    guard model.completionPrompt != nil else {
      model.resolveWaitingPrompt(.completeAnyway)
      operation.cancel()
      return XCTFail("Expected parent completion prompt")
    }
    model.resolveCompletionPrompt(confirmed: true)
    let success = await operation.value
    XCTAssertTrue(success)
    await model.undo()
    XCTAssertFalse(model.canUndo)
    XCTAssertTrue(model.canRedo)
    await model.redo()
    let calls = await transport.batches
    XCTAssertEqual(calls, [["parent", "child"], ["child", "parent"]])
    model.resetWorkspaceScopedCaches()
    XCTAssertFalse(model.canUndo)
    XCTAssertFalse(model.canRedo)
  }

  @MainActor func testChildFiltersAreIndependentAndEmptySelectionSurvivesReload() {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: ProjectViewScopeTransport()))
    let id = UUID().uuidString
    let parent = makeCard(id: id, title: "父")
    let rule = makeCard(id: "rule", title: "重复", cardType: .recurrenceRule)
    defer { UserDefaults.standard.removeObject(forKey: "yishankanban.ios.navigation..children." + id) }
    XCTAssertTrue(model.childStatuses(for: parent).contains("waiting"))
    XCTAssertFalse(model.childStatuses(for: rule).contains("waiting"))
    model.setChildStatuses(["done", "deleted"], for: parent)
    XCTAssertEqual(model.childStatuses(for: parent), ["done"])
    model.setChildStatuses([], for: parent)
    let reopened = YishanKanbanWorkspaceModel(client: KernelClient(transport: ProjectViewScopeTransport()))
    XCTAssertEqual(reopened.childStatuses(for: parent), [])
    XCTAssertFalse(reopened.childStatuses(for: rule).isEmpty)
  }

  @MainActor func testColumnTotalsIncludeUnloadedCardsAndResetWhenSwitchingWorkspace() async throws {
    let encoder = JSONEncoder()
    var json = try XCTUnwrap(JSONSerialization.jsonObject(with: encoder.encode(makeKanban())) as? [String: Any])
    json["focusMinutes"] = 12
    let board = try JSONDecoder().decode(KanbanShell.self, from: JSONSerialization.data(withJSONObject: json))
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: LocationTransport(board)))
    _ = await model.beginLocation(project: "project", board: "kanban")
    await model.refreshColumnStatistics()
    XCTAssertEqual(model.columnMinutes(board), 44)
    XCTAssertEqual(YishanKanbanWorkspaceModel.columnDuration(0.25), "<1m")
    XCTAssertEqual(YishanKanbanWorkspaceModel.columnDuration(59.7), "1h")
    XCTAssertEqual(YishanKanbanWorkspaceModel.columnDuration(93), "1h 33m")
    model.resetWorkspaceScopedCaches()
    XCTAssertTrue(model.columnStatistics.isEmpty)
  }

  @MainActor func testSearchProjectPreviewRestoresOriginalSelection() async {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: LocationTransport(makeKanban())))
    let origin = model.projectSelection
    let entered = await model.beginLocation(project: "project", board: nil)
    XCTAssertTrue(entered)
    XCTAssertEqual(model.selectedKanbanId, "kanban")
    let returned = await model.restoreLocation(origin)
    XCTAssertTrue(returned)
    XCTAssertEqual(model.projectSelection, origin)
  }

  @MainActor func testCompletionFeedbackStartsAfterWriteAndClears() async {
    let active = makeCard(id: "item", title: "任务")
    let done = makeCard(id: "item", title: "任务", status: .done, recordVersion: 2)
    let transport = CompletionWorkflowTransport(initial: active, completed: done, edited: done, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let started = InteractionMetrics.now
    let groupsBeforeWrite = model.noteTaskGroupsVersion
    let operation = Task { await model.toggleVisibleCard(active, statuses: ["in_progress"]) }
    for _ in 0..<100 where model.statusFeedback["item"] == nil { try? await Task.sleep(nanoseconds: 5_000_000) }
    XCTAssertEqual(model.statusFeedback["item"], .done)
    XCTAssertGreaterThan(model.noteTaskGroupsVersion, groupsBeforeWrite)
    let calls = await transport.recordedOperations()
    XCTAssertTrue(calls.contains("cards.patch"))
    await operation.value
    let elapsed = Double(InteractionMetrics.now - started) / 1e6
    XCTAssertLessThan(elapsed, 400)
    XCTAssertGreaterThanOrEqual(elapsed, 300)
    XCTAssertNil(model.statusFeedback["item"])
  }

  @MainActor func testChildExecutionSelectionOnlyWritesChanges() async throws {
    let parent = makeCard(id: "parent", title: "父任务")
    let serial = makeCard(id: "parent", title: "父任务", childMode: "serial", recordVersion: 2)
    let parallel = makeCard(id: "parent", title: "父任务", recordVersion: 3)
    let transport = CompletionWorkflowTransport(initial: parent, completed: serial, edited: parallel, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let previous = model.hierarchyVersion
    await model.setChildExecution(parent, mode: "parallel")
    let updated = await model.setChildExecution(parent, mode: "serial")
    XCTAssertEqual(updated?.childMode, "serial")
    XCTAssertGreaterThan(model.hierarchyVersion, previous)
    let restored = await model.setChildExecution(try XCTUnwrap(updated), mode: "parallel")
    XCTAssertEqual(restored?.childMode, "parallel")
    let calls = await transport.recordedOperations()
    XCTAssertEqual(calls, ["cards.patch", "cards.patch"])
  }

  @MainActor func testColumnExecutionChangeRechecksHierarchy() async throws {
    let board = makeKanban()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: LocationTransport(board)))
    _ = await model.beginTodayLocation(try locationPath())
    let previous = model.hierarchyVersion
    await model.toggleColumnExecution(board)
    XCTAssertEqual(model.kanbans.first?.executionMode, "serial")
    XCTAssertGreaterThan(model.hierarchyVersion, previous)
  }

  @MainActor func testColumnSelectionUsesVersionedPatchAndReplacesFilter() async throws {
    let board = makeKanban()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: LocationTransport(board)))
    let loaded = await model.beginTodayLocation(try locationPath())
    XCTAssertTrue(loaded)
    await model.toggleColumnStatus("done", in: board)
    let saved = try XCTUnwrap(model.kanbans.first)
    XCTAssertFalse(saved.filter.done)
    XCTAssertTrue(saved.filter.waiting)
    XCTAssertEqual(saved.recordVersion, 2)
  }

  @MainActor func testScopedRemoteRefresh() async {
    let card = makeCard(id:"c", boardId:"b", parentId:nil, title:"test")
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: RefreshRaceTransport(card)))
    func change(_ kind: String) -> SyncEntityChange {
      SyncEntityChange(entityType: kind, entityId: "test", operation: "patch", boardId: "b", projectId: "p", noteId: nil)
    }
    await model.applyRemoteChanges([change("habit_checkin")])
    XCTAssertEqual(model.cardListRevision, 0)
    XCTAssertEqual(model.habitListRevision, 1)
    await model.applyRemoteChanges([change("card_relation")])
    XCTAssertEqual(model.cardListRevision, 1)
    XCTAssertEqual(model.habitListRevision, 1)
    await model.applyRemoteChanges([change("future_entity"), change("habit")])
    XCTAssertEqual(model.cardListRevision, 2)
    XCTAssertEqual(model.habitListRevision, 2)
  }

  @MainActor func testFailedRefreshKeepsVisibleKanbanAndChildren() async {
    let card = makeCard(id:"visible", boardId:"k", parentId:"p", title:"visible")
    for root in [true,false] {
      let transport = RefreshRaceTransport(card)
      let model = YishanKanbanWorkspaceModel(client: KernelClient(transport:transport))
      let children = ChildCardPages()
      if root { await model.selectKanban("k") }
      else { await children.load(model, parent:"p") }
      let refresh = Task {
        if root { await model.refreshSelectedKanban() }
        else { await children.load(model, parent:"p", restart:true) }
      }
      await transport.waitForRead()
      XCTAssertEqual((root ? model.cards : children.rows).map(\.id), ["visible"])
      await transport.release()
      await refresh.value
      XCTAssertEqual((root ? model.cards : children.rows).map(\.id), ["visible"])
      if !root {
        XCTAssertTrue(children.failed)
        await children.load(model,parent:"p")
        XCTAssertFalse(children.failed)
        XCTAssertEqual(children.rows.map(\.id),["visible"])
      }
    }
  }

  @MainActor func testLateProjectFailureCannotReplaceNewerSelection() async {
    let transport = RefreshRaceTransport(makeCard(id:"a",title:"A"))
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport:transport))
    let first = Task { await model.selectProject("older") }
    await transport.waitForRead()
    await model.selectProject("newer")
    await transport.release()
    await first.value
    XCTAssertEqual(model.selectedProjectId,"newer")
    XCTAssertTrue(model.selectedProjectHasNotes)
    XCTAssertNil(model.errorMessage)
  }

  @MainActor func testSyncFeedbackCanRepeatAndCannotClearNewerNotices() {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: ProjectViewScopeTransport()))
    model.showSyncNotice("Retry")
    let revision = model.noticeRevision
    model.showSyncNotice("Retry")
    XCTAssertNotEqual(model.noticeRevision, revision)
    XCTAssertEqual(model.importantNotice, "Retry")
    model.clearSyncNotice()
    XCTAssertNil(model.importantNotice)
    model.showSyncNotice("Syncing")
    model.notifyTodayLimit()
    let newer = model.importantNotice
    XCTAssertNotNil(newer)
    model.clearSyncNotice()
    XCTAssertEqual(model.importantNotice, newer)
  }

  @MainActor func testLeafResetDoesNotInvalidateVisibleRow() async {
    let window = ChildCardPages()
    var changes = 0
    let observer = window.objectWillChange.sink { changes += 1 }
    defer { observer.cancel() }
    window.reset()
    XCTAssertEqual(changes, 0)
    let transport = ProjectViewScopeTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    await transport.enqueue(CardPage(kanbanId: "k", cards: [makeCard(id: "1", parentId: "p", title: "Child")],
      rootCount: 1, nextCursor: nil))
    await window.load(model, parent: "p")
    XCTAssertEqual(window.rows.count, 1)
    window.reset()
    XCTAssertTrue(window.rows.isEmpty)
    let afterReset = changes
    XCTAssertGreaterThan(afterReset, 0)
    window.reset()
    XCTAssertEqual(changes, afterReset)
  }

  @MainActor func testVisibleBranchIsLazyAndRejectsRepeatedCursors() async {
    let transport = ProjectViewScopeTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let window = ChildCardPages()
    let rows = (0..<301).map { makeCard(id: String($0), parentId: "p", title: "Child") }
    for offset in [0, 100, 200, 300] {
      let end = min(offset + 100, rows.count)
      await transport.enqueue(CardPage(kanbanId: "k", cards: Array(rows[offset..<end]), rootCount: 301,
        nextCursor: end == rows.count ? nil : CardPageCursor(sort: Double(end-1), id: String(end-1))))
    }
    for count in [100, 200, 300, 301] {
      await window.load(model, parent: "p")
      XCTAssertEqual(window.rows.count, count)
      XCTAssertEqual(window.hasMore, count < 301)
    }
    await window.load(model, parent: "p")
    let cursors = await transport.cursors
    XCTAssertEqual(cursors, ["-", "99", "199", "299"])
    let duplicate = CardPage(kanbanId: "k", cards: [rows[0]], rootCount: 2, nextCursor: CardPageCursor(sort: 1, id: "0"))
    await transport.enqueue(duplicate)
    await transport.enqueue(duplicate)
    await window.load(model, parent: "p", restart: true)
    await window.load(model, parent: "p")
    XCTAssertTrue(window.failed)
    XCTAssertEqual(window.rows.count, 1)
    await window.load(model, parent: "p", statuses: [])
    XCTAssertTrue(window.rows.isEmpty)
    XCTAssertFalse(window.failed)
  }

  func testFocusSheetTracksItsCardEvenWhenTheTimerTargetDoesNotChange() throws {
    let timer = IOSFocusState(cardId: "a", targetType: "card", startedAt: 0, endsAt: 60000,
      remainingMs: 60000, durationMs: 60000, running: true)
    XCTAssertTrue(timer.isActiveCardFocus("a"))
    XCTAssertFalse(timer.isActiveCardFocus("b"))
    let queue = try XCTUnwrap(IOSFocusState.addingUntimed("b", to: timer, at: 300))
    XCTAssertEqual(queue.targetKey, timer.targetKey)
    XCTAssertTrue(queue.isActiveCardFocus("b"))
    XCTAssertFalse(queue.toggled(at: 500).isActiveCardFocus("a"))
  }

  func testCompletedCardSelectsOnlyItsOwnUnfinishedSession() throws {
    let head = IOSFocusState(cardId: "a", targetType: "card", startedAt: 0, endsAt: 60000,
      remainingMs: 60000, durationMs: 60000, running: true)
    XCTAssertEqual(head.sessionForCompletedCard("a"), head)
    let paused = head.toggled(at: 500)
    let global = IOSFocusState(cardId: "a", targetType: "global", startedAt: 0, endsAt: 60000,
      remainingMs: 60000, durationMs: 60000, running: true)
    XCTAssertNil(global.sessionForCompletedCard("a"))
    let queue = try XCTUnwrap(IOSFocusState.addingUntimed("b", to: global.attaching([paused]), at: 700))
    XCTAssertEqual(queue.sessionForCompletedCard("a"), paused)
    XCTAssertEqual(queue.sessionForCompletedCard("b")?.isUntimed, true)
    XCTAssertNil(queue.sessionForCompletedCard("c"))
  }

  func testUntimedCardDoesNotInterruptTimer() throws {
    let timer = IOSFocusState(cardId: "__global_focus__", targetType: "global", startedAt: 0, endsAt: 60000,
      remainingMs: 60000, durationMs: 60000, running: true)
    let queue = try XCTUnwrap(IOSFocusState.addingUntimed("a", to: timer, at: 300))
    XCTAssertTrue(queue.running)
    XCTAssertEqual(queue.endsAt, timer.endsAt)
    let item = try XCTUnwrap(queue.nextPaused)
    XCTAssertTrue(item.isUntimed)
    let target = IOSFocusState(cardId: "a", targetType: "card", startedAt: 500, endsAt: 500,
      remainingMs: 0, durationMs: 60000, running: true, elapsedMs: 0, sessionId: item.sessionId)
    XCTAssertNil(queue.switching(to: target, at: 500))
    XCTAssertEqual(item.toggled(at: 500), item)
    XCTAssertEqual(item.creditedElapsed(at: Date()), 0)
    XCTAssertEqual(IOSFocusState.addingUntimed("a", to: queue, at: 500), queue)
    XCTAssertEqual(try JSONDecoder().decode(IOSFocusState.self, from: JSONEncoder().encode(queue)), queue)
  }

  func testFocusQueueLimitRoundTripAndSwitchingClocks() throws {
    func timer(_ id: Int) -> IOSFocusState {
      IOSFocusState(cardId: String(id), targetType: "card", startedAt: 0, endsAt: 60000,
        remainingMs: 60000, durationMs: 60000, running: true, elapsedMs: id == 0 ? 0 : nil)
    }
    var current = timer(0)
    for id in 1...59 { current = try XCTUnwrap(current.switching(to: timer(id), at: Double(id * 1000))) }
    let reopened = try JSONDecoder().decode(IOSFocusState.self, from: JSONEncoder().encode(current))
    XCTAssertEqual(reopened, current)
    XCTAssertNil(reopened.switching(to: timer(60), at: 59500))
    XCTAssertEqual(reopened.pausedSessions?.map(\.cardId), (0...58).reversed().map { String($0) })
    XCTAssertTrue(reopened.pausedSessions?.allSatisfy { !$0.running && $0.pausedSessions == nil } == true)
    let resumed = try XCTUnwrap(reopened.switching(to: timer(0), at: 59500))
    XCTAssertEqual(resumed.elapsedMs, 1000)
    XCTAssertEqual(resumed.nextPaused?.remainingMs, 500)
    XCTAssertEqual(resumed.nextPaused?.running, false)
    XCTAssertEqual(resumed.nextPaused?.pausedSessions?.count, 58)
  }

  func testLocalDeadlineAcrossMidnightAndWorkspaceReminderIdentity() {
    let end = Date(timeIntervalSince1970: 1_735_689_599)
    let later = end.addingTimeInterval(3600)
    func state(_ running: Bool, elapsed: Double? = nil) -> IOSFocusState {
      IOSFocusState(cardId: "card", targetType: "card", startedAt: end.timeIntervalSince1970 * 1000 - 60000,
        endsAt: end.timeIntervalSince1970 * 1000, remainingMs: 1000, durationMs: 60000,
        running: running, elapsedMs: elapsed)
    }
    XCTAssertEqual(LocalDelivery.completionTime(state(true), now: later), end)
    XCTAssertNil(LocalDelivery.deadline(state(false)))
    XCTAssertNil(LocalDelivery.deadline(state(true, elapsed: 0)))
    XCTAssertEqual(LocalDelivery.completionTime(state(true, elapsed: 0), now: later), later)
    XCTAssertNotEqual(LocalDelivery.reminderID(workspace: "a", id: "b.c"), LocalDelivery.reminderID(workspace: "a.b", id: "c"))
  }

  @MainActor func testColumnFilterAndChildPagination() async {
    let transport = ProjectViewScopeTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let selected = YishanKanbanWorkspaceModel.columnStatuses(CardFilter(waiting: true, staged: false,
      in_progress: false, done: true, abandoned: true, deleted: true))
    XCTAssertEqual(selected, ["waiting", "done", "abandoned"])
    let rows = (0...100).map { makeCard(id: String($0), parentId: "parent", title: "child", status: .done) }
    await transport.enqueue(CardPage(kanbanId: "k", cards: Array(rows.prefix(100)), rootCount: 101,
      nextCursor: CardPageCursor(sort: 99, id: "99")))
    await transport.enqueue(CardPage(kanbanId: "k", cards: Array(rows.suffix(2)), rootCount: 101, nextCursor: nil))
    _ = await model.loadKanbanPage("k", statuses: selected)
    let children = await model.loadChildren(of: "parent", statuses: selected)
    XCTAssertEqual(children.map(\.id), rows.map(\.id))
    let cursors = await transport.cursors
    XCTAssertEqual(cursors, ["-", "99"])
    let empty = await model.loadKanbanPage("k", statuses: [])
    XCTAssertEqual(empty?.cards.count, 0)
    let filters = await transport.filters
    XCTAssertEqual(filters, [selected, selected, selected])
    XCTAssertNil(model.errorMessage)
  }

  @MainActor func testRepeatingChildCursorStopsWithNotice() async {
    let transport = ProjectViewScopeTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    for _ in 0..<2 {
      await transport.enqueue(CardPage(kanbanId: "k", cards: [], rootCount: 1,
        nextCursor: CardPageCursor(sort: 1, id: "stuck")))
    }
    _ = await model.loadChildren(of: "parent")
    XCTAssertTrue(model.errorMessage?.contains("刷新") == true)
  }

  private func makeKanban(executionMode: String = "parallel") -> KanbanShell {
    KanbanShell(id: "kanban", projectId: "project", status: "active", statusChangedAt: nil,
      title: "看板", titleAutoGenerated: false, color: "#008577", sort: 0, height: nil,
      executionMode: executionMode, focusMinutes: 0, pomodoroCount: 0,
      filter: CardFilter(waiting: true, staged: true, in_progress: true, done: true,
        abandoned: true, deleted: false), cardCount: 0, rootCardCount: 0,
      recordVersion: 1, syncRevision: 0, createdAt: nil, updatedAt: nil, deletedAt: nil)
  }

  @MainActor func testEmptyNoteKanbanAppearsAfterCreationWithoutMatchingCards() async {
    let transport = ProjectViewScopeTransport()
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let before = await model.loadProjectNotes(projectId: "project")
    XCTAssertEqual(before?.boards.count, 0)
    await transport.setBoards([makeKanban()])
    let refreshed = await model.loadProjectNotes(projectId: "project")
    XCTAssertEqual(refreshed?.cards.count, 0)
    XCTAssertEqual(refreshed?.boards.map(\.id), ["kanban"])
  }

  func testOutlineFoldsPreserveNestedStateAndSearch() throws {
    let root = makeCard(id: "root", title: "目录", cardType: .directory)
    let note = makeCard(id: "note", parentId: root.id, title: "笔记", cardType: .note)
    let child = makeCard(id: "child", parentId: note.id, title: "子笔记", cardType: .note)
    let rows = [child, note, root]
    var folds = NoteOutlineFolds(boards: ["kanban"], entries: ["root", "note"])
    XCTAssertEqual(folds.ordered(rows, searching: false).map(\.id), ["root"])
    XCTAssertEqual(folds.ordered(rows, searching: true).map(\.id), ["root","note","child"])
    folds.entries.remove(root.id)
    XCTAssertEqual(folds.ordered(rows, searching: false).map(\.id), ["root","note"])
    let saved = try JSONEncoder().encode(folds)
    XCTAssertEqual(try JSONDecoder().decode(NoteOutlineFolds.self, from: saved), folds)
    folds.reveal(board: "kanban", parent: "note", cards: rows)
    XCTAssertEqual(folds, NoteOutlineFolds())
    XCTAssertEqual(folds.ordered([child], searching: false).map(\.id), ["child"])
    let cycle = makeCard(id: "root", parentId: "note", title: "循环", cardType: .note)
    XCTAssertEqual(folds.ordered([cycle,note], searching: false).count, 2)
  }

  @MainActor func testSlowKanbanCannotAppendAfterNavigation() async {
    let transport = DelayedKanbanTransport(older: makeCard(id: "old", boardId: "k1", title: "old"),
                                           current: makeCard(id: "new", boardId: "k2", title: "new"))
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let first = Task { await model.selectKanban("k1") }
    await transport.waitForFirstRead()
    await model.selectKanban("k2")
    await transport.finishFirstRead()
    await first.value
    XCTAssertEqual(model.selectedKanbanId, "k2")
    XCTAssertEqual(model.cards.map(\.id), ["new"])
    XCTAssertNil(model.errorMessage)
  }

  func testListPositionsIncludeAllSearchBranchesAndSortKeys() {
    let a = GlobalCardPageCursor(time: "same", id: "a")
    let b = GlobalCardPageCursor(time: "same", id: "b")
    XCTAssertNotEqual(ListPagePosition(a), ListPagePosition(b))
    XCTAssertNotEqual(ListPagePosition(CardPageCursor(sort: 1, id: "a")),
                      ListPagePosition(CardPageCursor(sort: 2, id: "a")))
    let project = SearchPageCursor(project: a, board: nil, card: b)
    let board = SearchPageCursor(project: nil, board: a, card: b)
    XCTAssertNotEqual(ListPagePosition(project), ListPagePosition(board))
  }

  @MainActor func testRapidCompletionPublishesOnceWithoutBlankRefresh() async {
    let active = makeCard(id: "one", title: "first")
    let done = makeCard(id: "one", title: "first", status: .done, recordVersion: 2)
    let neighbor = makeCard(id: "two", title: "neighbor")
    let transport = CompletionWorkflowTransport(initial: active, completed: done, edited: done, kanban: makeKanban())
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let list = GlobalCardListLoader()
    let scope = GlobalCardListLoader.Scope.status("p", "in_progress", true)
    func page(_ rows: [BoardCard]) -> GlobalCardPage {
      GlobalCardPage(cards: rows, boards: [], total: Int64(rows.count), nextCursor: nil, statusCounts: nil,
        tagSetCounts: nil, calendarTriggerRuns: nil, calendarSlotCounts: nil, calendarDayCounts: nil)
    }
    await list.read(model: model, refresh: true, scope: scope) { _ in page([active, neighbor]) }
    var snapshots = [[String]]()
    var spinners = 0
    let rows = list.$page.sink { snapshots.append($0?.cards.map(\.id) ?? []) }
    let busy = list.$refreshing.sink { if $0 { spinners += 1 } }
    defer { rows.cancel(); busy.cancel() }
    let revision = model.cardListRevision
    let start = InteractionMetrics.now
    let tap = Task { await model.toggleVisibleCard(active, statuses: ["in_progress"]) }
    for _ in 0..<100 where model.statusFeedback[active.id] == nil {
      try? await Task.sleep(nanoseconds: 2_000_000)
    }
    let first = (InteractionMetrics.now - start) / 1_000_000
    XCTAssertEqual(model.statusFeedback[active.id], .done)
    await model.toggleVisibleCard(active, statuses: ["in_progress"])
    var queries = 0
    await list.read(model: model, refresh: true, scope: scope) { _ in
      queries += 1
      try? await Task.sleep(nanoseconds: 80_000_000)
      XCTAssertEqual(list.page?.cards.map(\.id), ["one", "two"])
      return page([neighbor])
    }
    await tap.value
    let elapsed = (InteractionMetrics.now - start) / 1_000_000
    let calls = await transport.recordedOperations()
    let writes = calls.filter { $0 == "cards.patch" }.count
    let contexts = calls.filter { $0 == "cards.execution-context.get" }.count
    print("PERF ios.model.stability n=1 feedbackMS=\(first) settledMS=\(elapsed) writes=\(writes) contexts=\(contexts) pageReads=\(queries) spinners=\(spinners) snapshots=\(snapshots.count)")
    XCTAssertEqual(writes, 1)
    XCTAssertEqual(contexts, 1)
    XCTAssertEqual(model.cardListRevision, revision + 1)
    XCTAssertEqual(queries, 1)
    XCTAssertEqual(snapshots, [["one", "two"], ["two"]])
    XCTAssertEqual(spinners, 0)
    XCTAssertNil(model.statusFeedback[active.id])
    XCTAssertLessThanOrEqual(first, 100)
    XCTAssertLessThanOrEqual(elapsed, 400)
  }

  @MainActor func testCompletionRefreshKeepsVisibleStatusRowsUntilReplacement() async {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: ImageValidationTransport()))
    let list = GlobalCardListLoader()
    let a = makeCard(id: "a", title: "complete this")
    let b = makeCard(id: "b", title: "keep this")
    func page(_ cards: [BoardCard]) -> GlobalCardPage {
      GlobalCardPage(cards: cards, boards: [], total: Int64(cards.count), nextCursor: nil,
        statusCounts: nil, tagSetCounts: nil, calendarTriggerRuns: nil, calendarSlotCounts: nil, calendarDayCounts: nil)
    }
    await list.read(model: model, refresh: true, scope: .status("p", "in_progress", true)) { _ in page([a, b]) }
    await list.read(model: model, refresh: true, scope: .status("p", "in_progress", true)) { _ in
      await Task.yield()
      XCTAssertEqual(list.page?.cards.map(\.id), ["a", "b"])
      XCTAssertFalse(list.refreshing)
      return page([b])
    }
    XCTAssertEqual(list.page?.cards.map(\.id), ["b"])
    await list.read(model: model, refresh: true, scope: .status("p", "done", true)) { _ in
      XCTAssertNil(list.page)
      XCTAssertTrue(list.refreshing)
      return page([a])
    }
    await list.read(model: model, refresh: true, scope: .status("other", "done", true)) { _ in
      XCTAssertNil(list.page)
      return nil
    }
    XCTAssertTrue(list.failed)
    XCTAssertNil(list.page)
  }

  @MainActor func testGlobalCardListIgnoresSupersededPageAndPreservesCountOnRetry() async {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: ImageValidationTransport()))
    let list = GlobalCardListLoader()
    let a = makeCard(id: "a", title: "first")
    let b = makeCard(id: "b", title: "second")
    let c = makeCard(id: "c", title: "other project")
    let next = GlobalCardPageCursor(time: "same", id: "a")
    func page(_ cards: [BoardCard], _ total: Int64, _ cursor: GlobalCardPageCursor? = nil) -> GlobalCardPage {
      GlobalCardPage(cards: cards, boards: [], total: total, nextCursor: cursor,
        statusCounts: nil, tagSetCounts: nil, calendarTriggerRuns: nil, calendarSlotCounts: nil, calendarDayCounts: nil)
    }
    await list.read(model: model, refresh: true, scope: .status("p", "in_progress", true)) { _ in page([a], 2, next) }
    await list.read(model: model, refresh: false, scope: .status("p", "in_progress", true)) { _ in nil }
    XCTAssertEqual(list.page?.nextCursor?.id, "a")
    await list.read(model: model, refresh: false, scope: .status("p", "in_progress", true)) { cursor in
      XCTAssertEqual(cursor?.id, "a")
      return page([a, b, b], 0)
    }
    XCTAssertEqual(list.page?.cards.map(\.id), ["a", "b"])
    XCTAssertEqual(list.page?.total, 2)
    await list.read(model: model, refresh: true, scope: .status("p", "in_progress", true)) { cursor in
      XCTAssertEqual(list.page?.cards.map(\.id), ["a", "b"])
      return cursor == nil ? page([a], 2, next) : page([b], 0)
    }
    XCTAssertEqual(list.page?.cards.map(\.id), ["a", "b"])
    await list.read(model: model, refresh: true, scope: .status("p", "in_progress", true)) { _ in page([a], 2, next) }
    await list.read(model: model, refresh: false, scope: .status("p", "in_progress", true)) { _ in
      await list.read(model: model, refresh: true, scope: .status("p", "in_progress", true)) { _ in page([c], 1) }
      return page([b], 0)
    }
    XCTAssertEqual(list.page?.cards.map(\.id), ["c"])
    await list.read(model: model, refresh: true, scope: .status("p", "in_progress", true)) { _ in nil }
    XCTAssertTrue(list.failed)
    XCTAssertEqual(list.page?.cards.map(\.id), ["c"])
    list.clear()
    XCTAssertFalse(list.refreshing)
    XCTAssertFalse(list.failed)
  }

  func testPlanningPagesRetryDeduplicateAndStopOnCycles() {
    var pages = PlanningPages()
    let first = GlobalCardPageCursor(time: "2026-12-25T10:00", id: "a")
    let second = GlobalCardPageCursor(time: first.time, id: "b")
    let a = makeCard(id: "a", title: "a")
    let b = makeCard(id: "b", title: "b")
    pages.receive([a, a], total: 3, next: first, refresh: true)
    let revision = pages.revision
    pages.fail(refresh: false)
    XCTAssertTrue(pages.failed)
    XCTAssertEqual(pages.cursor?.id, "a")
    pages.receive([a, b], total: 0, next: second, refresh: false)
    XCTAssertEqual(pages.total, 3)
    XCTAssertNotEqual(pages.revision, revision)
    XCTAssertFalse(pages.failed)
    XCTAssertEqual(pages.cursor?.id, "b")
    pages.receive([], total: 3, next: first, refresh: false)
    XCTAssertNil(pages.cursor)
    XCTAssertTrue(pages.failed)
    XCTAssertEqual(pages.cards.map(\.id), ["a", "b"])
    pages.receive([b], total: 1, next: first, refresh: true)
    XCTAssertFalse(pages.failed)
    pages.fail(refresh: true)
    XCTAssertNil(pages.cursor)
    XCTAssertEqual(pages.cards.map(\.id), ["b"])
    XCTAssertEqual(pages.total, 1)
    pages.receive([], total: 0, next: nil, refresh: true)
    XCTAssertTrue(pages.cards.isEmpty)
    XCTAssertFalse(pages.failed)
  }

  func testPlanningModeRestoresOnlyInItsOwnWorkspace() throws {
    let suite = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let key = PlanningListMode.today.filterKey(workspace: "first") + ".mode"
    defaults.set("month", forKey: key)
    XCTAssertEqual(PlanningListMode.restored(key: key, defaults: defaults), .month)
    XCTAssertEqual(PlanningListMode.restored(key: PlanningListMode.today.filterKey(workspace: "second") + ".mode", defaults: defaults), .today)
    defaults.set("obsolete", forKey: key)
    XCTAssertEqual(PlanningListMode.restored(key: key, defaults: defaults), .today)
  }

  func testPlanningGroupsRespectEffectiveDateAndOverdueDueOrder() throws {
    let first = makeCard(id: "a", title: "a", availableAt: "2026-04-01T12:00", dueAt: "2026-04-05T18:00")
    let second = makeCard(id: "b", title: "b", availableAt: "2026-04-02T10:00", dueAt: "2026-04-05T08:00")
    let third = makeCard(id: "c", title: "c", dueAt: "2026-04-03T09:00")
    let cards = [third, first, second]
    let overdue = PlanningListMode.overdue.orderedGroups(cards)
    XCTAssertEqual(overdue.map { $0.cards.map { $0.id } }, [["b", "a"], ["c"]])
    XCTAssertEqual(PlanningListMode.schedule.orderedGroups(cards).map { $0.cards.map { $0.id } }, [["a"], ["b"], ["c"]])
  }

  func testPlanningFiltersAndTimeRanges() {
    let calendar = PlanningListMode.today.filterKey(workspace: "a")
    XCTAssertEqual(calendar, PlanningListMode.month.filterKey(workspace: "a"))
    XCTAssertNotEqual(calendar, PlanningListMode.today.filterKey(workspace: "b"))
    XCTAssertNotEqual(calendar, PlanningListMode.schedule.filterKey(workspace: "a"))
    XCTAssertNotEqual(PlanningListMode.schedule.filterKey(workspace: "a"), PlanningListMode.overdue.filterKey(workspace: "a"))
    XCTAssertFalse(PlanningListMode.overdue.statusIDs.contains("done"))
    XCTAssertTrue(PlanningTimeRange(start: "2026-01-01T00:00", end: "2026-01-01T23:59:59.999").allDay)
    XCTAssertFalse(PlanningTimeRange(start: "2026-01-01T00:00", end: "2026-01-01T23:59").allDay)
    let overnight = PlanningTimeRange(start: "2026-01-01T23:00", end: "2026-01-02T01:00")
    XCTAssertTrue(overnight.crossDay)
    XCTAssertNotNil(overnight.start)
    XCTAssertNotNil(overnight.end)
    XCTAssertNil(overnight.calendarStart)
    XCTAssertNotNil(PlanningTimeRange(start: "2026-01-01T09:00", end: "2026-01-01T10:00").calendarStart)
    XCTAssertNotNil(PlanningTimeRange(start: "2026-01-01T09:00", end: nil).calendarStart)
    XCTAssertFalse(PlanningTimeRange(start: nil, end: "2026-01-02T01:00").crossDay)
  }

  func testAllDayUsesFloatingEndpointsAndNeverConsumesTimelineLanes() throws {
    for zoneName in ["Asia/Shanghai", "America/New_York", "Pacific/Auckland"] {
      let zone = try XCTUnwrap(TimeZone(identifier: zoneName))
      let day = try XCTUnwrap(WorkspaceTime.parse("2026-03-08T12:00", zone: zone))
      let range = PlanningTimeRange.fullDay(day, zone: zone)
      XCTAssertEqual(range.start, "2026-03-08T00:00")
      XCTAssertEqual(range.end, "2026-03-08T23:59:59.999")
      XCTAssertTrue(PlanningTimeRange.isAllDay(start: range.start, end: range.end))
      XCTAssertFalse(PlanningTimeRange.isAllDay(start: range.start, end: "2026-03-09T23:59:59.999"))
      let allDay = makeCard(id: "day", title: "day", availableAt: range.start, dueAt: range.end)
      let timed = makeCard(id: "time", title: "time", availableAt: "2026-03-08T11:00")
      let events = CalendarPlanning.events([allDay, timed], width: 180)
      XCTAssertEqual(events.map { $0.card.id }, ["time"])
    }
  }

  func testPlanningMovesAndResize() throws {
    let target = try XCTUnwrap(WorkspaceTime.parse("2026-02-04T08:30"))
    let span = makeCard(id: "a", title: "a", availableAt: "2026-02-01T10:00", dueAt: "2026-02-01T11:30")
    XCTAssertEqual(CalendarMove.plan(span, to: .time(target)),
      CalendarMove(start: "2026-02-04T08:30", due: "2026-02-04T10:00"))
    XCTAssertEqual(CalendarMove.plan(span, to: .day(target)),
      CalendarMove(start: "2026-02-04T10:00", due: "2026-02-04T11:30"))
    let cross = makeCard(id: "b", title: "b", availableAt: "2026-02-01T21:00", dueAt: "2026-02-02T09:00")
    XCTAssertEqual(CalendarMove.plan(cross, to: .time(target)),
      CalendarMove(start: "2026-02-03T20:30", due: "2026-02-04T08:30"))
    let due = makeCard(id: "c", title: "c", dueAt: "2026-02-01T08:00")
    XCTAssertEqual(CalendarMove.plan(due, to: .time(target)), CalendarMove(start: nil, due: "2026-02-04T08:30"))
    let unscheduled = makeCard(id: "d", title: "d")
    XCTAssertEqual(CalendarMove.plan(unscheduled, to: .time(target)),
      CalendarMove(start: "2026-02-04T08:30", due: "2026-02-04T09:00"))
    XCTAssertEqual(CalendarMove.plan(span, to: .allDay(target))?.due, "2026-02-04T23:59:59.999")
    XCTAssertNil(CalendarMove.plan(span, to: .deadline(target)))
    XCTAssertNil(CalendarMove.plan(span, to: .deadline(try XCTUnwrap(WorkspaceTime.parse("2026-02-01T09:30")))))
    let end = try XCTUnwrap(WorkspaceTime.parse("2026-02-01T11:45"))
    XCTAssertEqual(CalendarMove.plan(span, to: .deadline(end))?.due, "2026-02-01T11:45")
    XCTAssertFalse(CalendarMove.eligible(makeCard(id: "x", title: "x", repeatInstance: true)))
    XCTAssertFalse(CalendarMove.eligible(makeCard(id: "n", title: "n", cardType: .note)))
    XCTAssertFalse(CalendarMove.eligible(makeCard(id: "r", title: "r", generatedByRuleId: "rule")))
    let y = CalendarPlanning.hourHeight * 8.78
    XCTAssertEqual(CalendarMove.target(day: target, y: y, resize: false), target)
    XCTAssertEqual(CalendarMove.target(day: target, y: y, resize: true), target.addingTimeInterval(900))
    XCTAssertNil(CalendarMove.target(day: target, y: -1, resize: false))
  }

  func testCalendarCreationStaysInExplicitScope() {
    XCTAssertEqual(CalendarPlanning.destination(projectIds: []), "__yishankanban_inbox__")
    XCTAssertEqual(CalendarPlanning.destination(projectIds: ["p"]), "__yishankanban_project_inbox__:p")
    XCTAssertNil(CalendarPlanning.destination(projectIds: ["a", "b"]))
    XCTAssertNil(CalendarPlanning.destination(projectIds: ["a", "b"], selected: "c"))
    XCTAssertEqual(CalendarPlanning.destination(projectIds: ["a", "b"], selected: "b"), "__yishankanban_project_inbox__:b")
  }

  func testCalendarInitialViewportAndLocalTimeMarker() throws {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-03-08T07:30:00Z"))
    let today = cal.startOfDay(for: now)
    let yesterday = try XCTUnwrap(cal.date(byAdding: .day, value: -1, to: today))
    XCTAssertNil(CalendarTimelinePosition.initial(days: [], now: now, calendar: cal))
    XCTAssertEqual(CalendarTimelinePosition.initial(days: [yesterday, today], now: now, calendar: cal),
                   CalendarTimelinePosition(day: today, hour: 2))
    XCTAssertEqual(CalendarTimelinePosition.initial(days: [yesterday], now: now, calendar: cal),
                   CalendarTimelinePosition(day: yesterday, hour: 7))
    XCTAssertEqual(CalendarTimelinePosition.initial(days: [today], now: today, calendar: cal)?.hour, 0)
    let marker = CalendarTimelinePosition.marker(now, calendar: cal)
    XCTAssertEqual(marker.label, "03:30")
    XCTAssertEqual(marker.y, CalendarPlanning.hourHeight * 3.5)
  }

  func testCalendarSlotAndGridAcrossDST() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let day = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 8)))
    XCTAssertNil(CalendarPlanning.slot(day: day, index: 5, calendar: calendar))
    let late = try XCTUnwrap(CalendarPlanning.slot(day: day, index: 47, calendar: calendar))
    XCTAssertEqual(calendar.component(.hour, from: late), 23)
    XCTAssertEqual(calendar.component(.minute, from: late), 30)
    let grid = try XCTUnwrap(CalendarPlanning.monthGrid(day, calendar: calendar))
    XCTAssertEqual(calendar.component(.weekday, from: grid.start), 1)
    XCTAssertEqual(calendar.dateComponents([.day], from: grid.start, to: grid.end).day, 42)
    XCTAssertTrue(CalendarPlanning.boundary(late, zone: calendar.timeZone).hasSuffix("-04:00"))
  }

  func testMinuteForecastRetainsEverySlotInNarrowAndWideTimelines() {
    let cards = (0..<1440).map { minute in
      makeCard(id: "preview:\(minute)", title: "每分钟", repeatInstance: true, generatedByRuleId: "rule",
        triggerAt: String(format: "2026-01-15T%02d:%02d", minute / 60, minute % 60))
    }
    for width in [CGFloat(142), 390] {
      let events = CalendarPlanning.events(cards, width: width)
      XCTAssertEqual(events.reduce(0) { $0 + 1 + $1.overflow }, cards.count)
      XCTAssertTrue(events.allSatisfy { $0.lane < $0.laneCount })
      XCTAssertEqual(events.first?.card.id, "preview:0")
      XCTAssertTrue(events.contains { $0.overflow > 0 })
    }
  }

  func testCalendarOverlapsAndCrossDayPlacement() throws {
    let cards = ["a","b","c"].map { makeCard(id: $0, title: $0, availableAt: "2026-01-03T08:00") }
    let narrow = CalendarPlanning.events(cards, width: 142)
    XCTAssertEqual(narrow.count, 1)
    XCTAssertEqual(narrow.first?.overflow, 2)
    let wide = CalendarPlanning.events(cards, width: 390)
    XCTAssertEqual(wide.map(\.lane), [0,1,2])
    XCTAssertEqual(wide.first?.laneCount, 3)
    let overnight = makeCard(id: "overnight", title: "跨日", availableAt: "2026-01-03T22:00", dueAt: "2026-01-04T01:30")
    let event = try XCTUnwrap(CalendarPlanning.events([overnight], width: 300).first)
    XCTAssertEqual(event.y, 84)
    XCTAssertEqual(event.height, 42)
    XCTAssertEqual(CalendarPlanning.displayDate(overnight), WorkspaceTime.parse("2026-01-04T01:30"))
  }

  @MainActor func testNoteHomeIdentifiersAreStableAcrossBoardMoves() {
    XCTAssertEqual(YishanKanbanWorkspaceModel.homeId(boardId: "a", directoryId: nil), "ys-home-v1:kanban:a")
    for board in ["a", "b"] {
      XCTAssertEqual(YishanKanbanWorkspaceModel.homeId(boardId: board, directoryId: "d"), "ys-home-v1:directory:d")
    }
  }

  func testTodayReasonsRecalculateDeadlineAtDisplayTime() throws {
    let card = makeCard(id: "task", title: "任务", dueAt: "2027-01-02T12:00:00Z", status: .staged)
    let candidate = NowCandidate(cardId: card.id, queue: "quadrant_3", signals: ["due_3d"],
      unblocksTaskCount: 0, recentlyFocusedAt: nil)
    let due = try XCTUnwrap(WorkspaceTime.parse("2027-01-02T12:00:00Z"))
    let cases: [(Double, TodayReason)] = [
      (-259201, TodayReason("没有阻塞，现在可开始")), (-259200, TodayReason("3 天内截止", .soon)),
      (-86400, TodayReason("24 小时内截止", .soon)), (0, TodayReason("24 小时内截止", .soon)),
      (1, TodayReason("刚刚逾期", .late)), (60, TodayReason("已逾期 1 分钟", .late)),
      (7200, TodayReason("已逾期 2 小时", .late)), (172800, TodayReason("已逾期 2 天", .late))
    ]
    for (delta, expected) in cases {
      XCTAssertEqual(TodayReason.reasons(for: card, candidate: candidate, currentFocus: nil,
        now: due.addingTimeInterval(delta)), [expected])
    }
  }

  func testTodayReasonsExplainDependenciesImportanceAndLiveFocus() throws {
    let card = makeCard(id: "task", title: "任务")
    let now = try XCTUnwrap(WorkspaceTime.parse("2027-01-02T12:00:00Z"))
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
    let stale = NowCandidate(cardId: card.id, queue: "quadrant_2", signals: ["flagged", "stale_important"],
      unblocksTaskCount: 4, recentlyFocusedAt: nil)
    XCTAssertEqual(TodayReason.reasons(for: card, candidate: stale, currentFocus: nil, now: now),
      [TodayReason("有 4 个后续任务依赖它"), TodayReason("重要且至少 7 天未推进"), TodayReason("正在推进", .active)])
    let recent = NowCandidate(cardId: card.id, queue: "focused_unfinished", signals: ["recent_focus"],
      unblocksTaskCount: 0, recentlyFocusedAt: "2027-01-02T09:30:00Z")
    XCTAssertEqual(TodayReason.reasons(for: card, candidate: recent, currentFocus: nil, now: now, calendar: calendar),
      [TodayReason("上次推进 · 09:30"), TodayReason("正在推进", .active)])
    XCTAssertEqual(TodayReason.reasons(for: card, candidate: recent, currentFocus: card.id, now: now),
      [TodayReason("当前正在推进", .active), TodayReason("正在推进", .active)])
  }

  func testSourceBlockRoutingChecksOwnershipAndAvailability() {
    func location(_ active: Bool) -> ReferenceLocation {
      ReferenceLocation(targetType: "note_block", targetId: "block", cardId: "note", noteId: "note",
        blockId: "block", title: "", content: "", projectId: "p", boardId: "k", cardKind: "note",
        lifecycle: active ? "active" : "deleted", navigable: active)
    }
    XCTAssertEqual(NoteHistoryTarget.resolve(location(true), expectedNote: "note")?.blockId, "block")
    XCTAssertNil(NoteHistoryTarget.resolve(location(true), expectedNote: "other"))
    XCTAssertNil(NoteHistoryTarget.resolve(location(false)))
  }

  func testNoteRowDragSeparatesScrollingAndSwitching() {
    let vertical = CGPoint(x: 10, y: -90)
    XCTAssertTrue(NoteDropZone.shouldLift(onIcon: true, elapsed: 0.02, velocity: vertical))
    XCTAssertFalse(NoteDropZone.shouldLift(onIcon: false, elapsed: 0.07, velocity: vertical))
    XCTAssertTrue(NoteDropZone.shouldLift(onIcon: false, elapsed: 0.16, velocity: vertical))
    XCTAssertFalse(NoteDropZone.shouldLift(onIcon: false, elapsed: 0.24, velocity: CGPoint(x: 90, y: 10)))
  }

  func testOutlinePanSpeedIsBoundedAndOnlyActiveAtEdges() {
    XCTAssertEqual(NoteDropZone.edgeSpeed(y: 20, top: 20, bottom: 620), -520)
    XCTAssertEqual(NoteDropZone.edgeSpeed(y: 320, top: 20, bottom: 620), 0)
    XCTAssertEqual(NoteDropZone.edgeSpeed(y: 592, top: 20, bottom: 620), 260)
    XCTAssertEqual(NoteDropZone.edgeSpeed(y: 630, top: 20, bottom: 620), 0)
  }

  func testNoteDropZonesAndRanks() throws {
    XCTAssertEqual(NoteDropZone(y: 4, height: 44), .before)
    XCTAssertEqual(NoteDropZone(y: 22, height: 44), .inside)
    XCTAssertEqual(NoteDropZone(y: 42, height: 44), .after)
    let folder = makeCard(id: "f", title: "目录", sort: 0, cardType: .directory)
    let first = makeCard(id: "a", title: "A", sort: 2, cardType: .note)
    let second = makeCard(id: "b", title: "B", sort: 4, cardType: .note)
    let child = makeCard(id: "c", parentId: "f", title: "C", sort: 6, cardType: .note)
    let other = makeCard(id: "d", boardId: "other", title: "D", cardType: .directory)
    func drop(_ source: BoardCard, _ target: BoardCard, _ zone: NoteDropZone) -> NoteOutlineMove.Destination? {
      NoteOutlineMove.destination(source, board: target.boardId, target: target, zone: zone,
        entries: [folder, first, second, child, other])
    }
    XCTAssertEqual(drop(second, first, .before)?.sort, 1)
    XCTAssertEqual(drop(first, second, .after)?.sort, 5)
    XCTAssertNil(drop(first, second, .before))
    XCTAssertNil(drop(folder, child, .before))
    XCTAssertNil(drop(other, first, .inside))
    XCTAssertEqual(drop(first, folder, .inside)?.parentId, "f")
    XCTAssertEqual(drop(other, child, .after)?.sort, 7)
    XCTAssertEqual(drop(other, child, .after)?.parentId, "f")
    XCTAssertEqual(drop(child, second, .before)?.sort, 3)
    XCTAssertNil(try XCTUnwrap(drop(child, second, .before)).parentId)
  }

  func testOutlineDropTargets() {
    let folder = makeCard(id: "folder", title: "目录", cardType: .directory)
    let note = makeCard(id: "note", parentId: folder.id, title: "笔记", cardType: .note)
    let child = makeCard(id: "child", parentId: note.id, title: "子笔记", cardType: .note)
    let other = makeCard(id: "other", boardId: "b", title: "另一篇", cardType: .note)
    let nested = makeCard(id: "nested", parentId: folder.id, title: "子目录", cardType: .directory)
    let entries = [folder, note, child, other, nested]
    func allowed(_ source: BoardCard, _ parent: BoardCard?, _ board: String = "kanban") -> Bool {
      NoteOutlineMove.allowed(source, into: parent, board: board, entries: entries)
    }
    XCTAssertTrue(allowed(note, other, "b"))
    XCTAssertTrue(allowed(note, nil))
    XCTAssertTrue(allowed(folder, nil, "b"))
    XCTAssertTrue(allowed(other, nested))
    XCTAssertFalse(allowed(note, other))
    XCTAssertFalse(allowed(folder, other, "b"))
    XCTAssertFalse(allowed(folder, nested))
    XCTAssertFalse(allowed(note, note))
    XCTAssertFalse(allowed(note, folder))
    XCTAssertFalse(allowed(note, child))
  }

  @MainActor func testFavoriteHomesBeforeFirstEdit() {
    let directory = makeCard(id: "d:1", title: "Folder", cardType: .directory)
    let ids = ["ys-home-v1:kanban:kanban", "ys-home-v1:directory:d:1"]
    let rows = YishanKanbanWorkspaceModel.visibleLibraryNotes(ids, boards: ["kanban":"Board"], entries: ["d:1":directory])
    XCTAssertEqual(rows.map(\.id), ids)
    XCTAssertEqual(rows.map(\.title), ["Board", "Folder"])
    XCTAssertTrue(rows.allSatisfy { $0.recordVersion == nil })
    XCTAssertEqual(rows.last?.parentId, "d:1")
  }

  @MainActor func testFavoriteHomeChecksOwnerAndAncestors() {
    let id = "ys-home-v1:directory:d"
    let home = makeCard(id: id, parentId: "d", title: "Home", cardType: .note)
    let owner = makeCard(id: "d", parentId: "p", title: "D", cardType: .directory)
    for parent in [makeCard(id: "p", title: "P", status: .done, cardType: .directory),
                   makeCard(id: "p", parentId: "d", title: "P", cardType: .directory),
                   makeCard(id: "p", boardId: "other", title: "P", cardType: .directory)] {
      XCTAssertTrue(YishanKanbanWorkspaceModel.visibleLibraryNotes([id], boards: ["kanban":"B"],
        entries: [id:home, "d":owner, "p":parent]).isEmpty)
    }
    XCTAssertTrue(YishanKanbanWorkspaceModel.visibleLibraryNotes([id], boards: ["kanban":"B"], entries: [id:home]).isEmpty)
    XCTAssertTrue(YishanKanbanWorkspaceModel.visibleLibraryNotes(["ys-home-v1:kanban:other"], boards: ["kanban":"B"], entries: [:]).isEmpty)
    let parent = makeCard(id: "p", title: "P", cardType: .directory)
    let rows = YishanKanbanWorkspaceModel.visibleLibraryNotes([id], boards: ["kanban":"B"], entries: [id:home, "d":owner, "p":parent])
    XCTAssertEqual(rows.first?.recordVersion, 1)
  }

  func testHistoryLocalCalendarAcrossDST() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let now = try XCTUnwrap(WorkspaceTime.parse("2026-03-09T00:15", zone: calendar.timeZone))
    XCTAssertEqual(NoteHistoryPeriod.classify(now, now: now, calendar: calendar), .today)
    XCTAssertEqual(NoteHistoryPeriod.classify(now.addingTimeInterval(-3600), now: now, calendar: calendar), .yesterday)
    XCTAssertEqual(NoteHistoryPeriod.classify(now.addingTimeInterval(-86400), now: now, calendar: calendar), .earlier)
    XCTAssertEqual(NoteHistoryPeriod.classify(nil, now: now, calendar: calendar), .earlier)
  }

  private func makeCard(id: String, tags: [String] = [], boardId: String = "kanban", parentId: String? = nil, title: String,
                        availableAt: String? = nil, dueAt: String? = nil, childMode: String = "parallel",
                        sort: Double = 0, status: CardStatus = .inProgress,
                        recordVersion: Int64 = 1,
                        cardType: CardType = .task, repeatInstance: Bool = false,
                        generatedByRuleId: String? = nil, triggerAt: String? = nil,
                        repeatCycleUnit: RepeatUnit? = nil, bound: Bool = false) -> BoardCard {
    BoardCard(id: id, boardId: boardId, parentId: parentId, title: title,
      titleAutoGenerated: false, content: "", kind: cardType == .note ? "note" : "task",
      cardType: cardType,
      contentMode: "standard", executionStatus: status == .done ? .done : .inProgress,
      lifecycleStatus: .normal,
      generatedByRuleId: generatedByRuleId, sourceNoteId: bound ? "note" : nil, sourceNoteBlockId: bound ? "block" : nil,
      sourceNoteMissing: nil, noteArchivedAt: nil, status: status, flagged: false,
      dueAt: dueAt, triggerAt: triggerAt, availableAt: availableAt, startedAt: nil,
      repeatEnabled: false, repeatPaused: false, repeatPausedAt: nil,
      repeatInstance: repeatInstance, isDirectory: cardType == .directory, repeatInterval: 1, repeatUnit: .day,
      repeatStart: nil, repeatPolicy: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1,
      repeatDueEnabled: false, repeatDueInterval: 1, repeatDueUnit: .day,
      repeatCycleInterval: repeatInstance ? 1 : nil, repeatCycleUnit: repeatCycleUnit,
      tagIds: tags, childMode: childMode,
      sort: sort, focusMinutes: 0, pomodoroCount: 0, statusBeforeDelete: nil,
      statusChangedAt: nil, createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z", recordVersion: recordVersion, syncRevision: 0,
      directChildCount: 0, referenceCount: 0, reminderCount: 0)
  }
}

final class WorkspaceAdmissionTests: XCTestCase {
  func testDeviceCodeAndDisplayName() {
    XCTAssertEqual(LocalDeviceProfile.code("abc"), "BA7816BF")
    XCTAssertNotEqual(LocalDeviceProfile.code("abc"), LocalDeviceProfile.code("def"))
    XCTAssertEqual(LocalDeviceProfile.name("  办公室  ", fallback: "iPhone"), "办公室")
    XCTAssertEqual(LocalDeviceProfile.name("   ", fallback: "iPhone"), "iPhone")
    XCTAssertEqual(LocalDeviceProfile.name(String(repeating: "😀", count: 40), fallback: "iPhone").utf16.count, 48)
  }

  func testFreeWorkspaceAndReplacement() {
    func decide(_ ids: [String], _ importing: Bool = false, pro: Bool = false) -> WorkspaceAdmission {
      WorkspaceAdmission.decide(known: ids, target: "new", isPro: pro, importing: importing)
    }
    XCTAssertEqual(decide([]), .allow)
    XCTAssertEqual(decide(["old"]), .allow)
    XCTAssertEqual(decide(["old"], true), .allow)
    XCTAssertEqual(decide(["old", "old"], true), .allow)
    XCTAssertEqual(decide(["old", "new"]), .allow)
    XCTAssertEqual(decide(["a", "b"]), .deny)
    XCTAssertEqual(decide(["a", "b"], true), .confirmReplacement)
    XCTAssertEqual(decide(["a", "b", "c"], true), .deny)
    XCTAssertEqual(decide(["a", "b", "new"]), .allow)
    XCTAssertEqual(decide(["a", "b"], pro: true), .allow)
  }
}

private actor TodayEditTransport: KernelTransport {
  var ids: [String]
  let reject: Bool
  private(set) var writes = 0
  init(ids: [String], reject: Bool = false) { self.ids = ids; self.reject = reject }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    let result: [String: Any]
    switch operation {
    case "app-state.get":
      result = ["nowTodayDate": "2027-01-01", "nowTodayCardIds": ids,
                "nowSkippedUntil": ["skipped": "2099-01-01T00:00:00Z"]]
    case "app-state.patch":
      writes += 1
      guard let envelope = try JSONSerialization.jsonObject(with: request) as? [String: Any],
            let patch = envelope["patch"] as? [String: Any],
            let expected = envelope["expected"] as? [String: Any],
            Set(patch.keys) == Set(expected.keys) else { throw KernelTransportError.unavailable }
      if reject { return Data(#"{"ok":true,"data":{"applied":false}}"#.utf8) }
      guard patch["nowSkippedUntil"] == nil, let new = patch["nowTodayCardIds"] as? [String],
            expected["nowTodayCardIds"] as? [String] == ids else { throw KernelTransportError.unavailable }
      if writes == 1 { ids.append("remote") } else { ids = new }
      result = ["applied": writes > 1]
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": result])
  }
}

final class TodayConcurrentEditTests: XCTestCase {
  @MainActor func testTodayRebasesEditsWithoutOverwritingRemoteSkipsOrHiddenPositions() async {
    let transport = TodayEditTransport(ids: ["a", "hidden", "b"])
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let edit = YishanKanbanWorkspaceModel.TodayEdit.reorder(before: ["a", "b"], after: ["b", "a"])
    let applied = await model.editToday(edit, day: "2027-01-01")
    XCTAssertTrue(applied)
    let stale = await model.editToday(edit, day: "2027-01-01")
    XCTAssertFalse(stale)
    let rows = await transport.ids
    XCTAssertEqual(rows, ["b", "hidden", "a", "remote"])
    let writes = await transport.writes
    XCTAssertEqual(writes, 2)
  }

  @MainActor func testTodayRejectsRepeatedConflictWithoutClearingLocalHistory() async {
    let transport = TodayEditTransport(ids: [], reject: true)
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: transport))
    let applied = await model.editToday(.resetSkips, day: "2027-01-01")
    XCTAssertFalse(applied)
    let writes = await transport.writes
    XCTAssertEqual(writes, 3)
    XCTAssertNotNil(model.importantNotice)
  }

}

final class RepeatPolicyTests: XCTestCase {
  func testDefaultsAndBoundaries() throws {
    XCTAssertNil(try IOSRepeatPolicy().encoded())
    XCTAssertNil(try IOSRepeatPolicy(raw: #"{"missed":"all"}"#).encoded())
    let raw = #"{"count":10000,"date":"2028-02-29","missed":"latest"}"#
    var policy = IOSRepeatPolicy(raw: raw)
    XCTAssertEqual(try policy.encoded(), #"{"count":10000,"date":"2028-02-29"}"#)
    policy.date = nil
    policy.countText = "1"
    XCTAssertEqual(try policy.encoded(), #"{"count":1}"#)
    policy.countText = ""
    XCTAssertNil(try policy.encoded())
  }

  func testInvalidAndUnknownPoliciesCannotBeReplaced() {
    for raw in [#"{"date":"2027-02-29"}"#, #"{"count":0}"#, #"{"count":10001}"#,
                #"{"count":1.5}"#, #"{"count":null}"#, #"{"missed":"other"}"#, #"{"future":1}"#, "null"] {
      XCTAssertThrowsError(try IOSRepeatPolicy(raw: raw).encoded(), raw)
    }
  }

  func testEndDayUsesLocalCalendar() throws {
    let instant = try XCTUnwrap(WorkspaceTime.parse("2027-01-01T01:00:00Z"))
    XCTAssertEqual(IOSRepeatPolicy.day(instant, zone: try XCTUnwrap(TimeZone(secondsFromGMT: -28800))), "2026-12-31")
    XCTAssertEqual(IOSRepeatPolicy.day(instant, zone: try XCTUnwrap(TimeZone(secondsFromGMT: 28800))), "2027-01-01")
  }
}

final class NoteDocumentHeadingTests: XCTestCase {
  func testNestedHeadingsKeepDocumentOrderAndSeparateIdenticalTitles() {
    let nested: JSONValue = .object(["type": .string("heading"), "id": .string("b"),
      "props": .object(["level": .number(6)]), "content": .array([
        .object(["type": .string("text"), "text": .string("标")]),
        .object(["type": .string("entity_reference"), "label": .string("题")])])])
    let blocks: JSONValue = .array([
      .object(["type": .string("heading"), "id": .string("a"), "content": .array([
        .object(["type": .string("text"), "text": .string(" 标题 ")])])]),
      .object(["type": .string("list_item"), "children": .array([nested])]),
      .object(["type": .string("heading"), "id": .string("c")]), nested])
    XCTAssertEqual(NoteDocumentHeading.collect(blocks), [
      .init(id: "a", level: 1, title: "标题"), .init(id: "b", level: 6, title: "标题"),
      .init(id: "c", level: 1, title: "未命名标题")])
  }

  func testEmptyOutlineSkipsMissingIdsAndOrdinaryBlocks() {
    XCTAssertTrue(NoteDocumentHeading.collect(nil).isEmpty)
    XCTAssertTrue(NoteDocumentHeading.collect(.array([
      .object(["type": .string("heading")]),
      .object(["type": .string("paragraph"), "id": .string("body")])
    ])).isEmpty)
  }
}

#if os(iOS)
import UserNotifications
#endif

final class LocalReminderPolicyTests: XCTestCase {
#if os(iOS)
  func testNativeSnoozeRequest() throws {
    let suite = UUID().uuidString
    let prefs = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { prefs.removePersistentDomain(forName: suite) }
    prefs.set(true, forKey: LocalReminderPolicy.hideKey)
    prefs.set(true, forKey: LocalReminderPolicy.groupKey)
    let content = UNMutableNotificationContent()
    content.userInfo = ["workspaceId": "test", "title": "private"]
    let date = Date().addingTimeInterval(600)
    let request = LocalReminderPolicy(defaults: prefs).request(id: "snooze", content: content, date: date)
    XCTAssertEqual(request.content.title, "任务提醒")
    XCTAssertEqual(request.content.threadIdentifier, "reminders.test.\(Int(date.timeIntervalSince1970))")
    let trigger = try XCTUnwrap(request.trigger as? UNTimeIntervalNotificationTrigger)
    XCTAssertFalse(trigger.repeats)
    XCTAssertEqual(trigger.timeInterval, 600, accuracy: 5)
    prefs.set(false, forKey: LocalReminderPolicy.hideKey)
    XCTAssertEqual(LocalReminderPolicy(defaults: prefs).request(id: "snooze", content: content, date: date).content.title, "private")
  }
#endif
  func testRandomQuietWindowsAndForegroundRecovery() throws {
    let suite = UUID().uuidString
    let prefs = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { prefs.removePersistentDomain(forName: suite) }
    prefs.set(true, forKey: LocalReminderPolicy.quietKey)
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    var seed: UInt64 = 20261225
    func next() -> Int {
      seed = seed &* 6364136223846793005 &+ 1442695040888963407
      return Int((seed >> 32) % 1440)
    }
    let midnight = Date(timeIntervalSince1970: 1767225600)
    for _ in 0..<3000 {
      let start = next(), end = next(), minute = next()
      prefs.set(start, forKey: LocalReminderPolicy.startKey)
      prefs.set(end, forKey: LocalReminderPolicy.endKey)
      let policy = LocalReminderPolicy(defaults: prefs)
      let date = midnight.addingTimeInterval(Double(minute * 60))
      let inside = (minute - start + 1440) % 1440 < (end - start + 1440) % 1440
      let expected = date.addingTimeInterval(inside ? Double((end - minute + 1440) % 1440 * 60) : 0)
      XCTAssertEqual(policy.delivery(date, calendar: calendar), expected)
      XCTAssertEqual(policy.awaitingQuietEnd(date, now: date.addingTimeInterval(1), calendar: calendar), inside)
      XCTAssertFalse(policy.awaitingQuietEnd(date, now: expected, calendar: calendar))
    }
    prefs.set(1320, forKey: LocalReminderPolicy.startKey)
    prefs.set(90, forKey: LocalReminderPolicy.endKey)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let policy = LocalReminderPolicy(defaults: prefs)
    for hour in ["05","06"] {
      let date = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-01T" + hour + ":10:00Z"))
      XCTAssertEqual(policy.delivery(date, calendar: calendar), date.addingTimeInterval(1200))
    }
  }

  func testNotificationPreferences() throws {
    let suite = UUID().uuidString
    let prefs = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { prefs.removePersistentDomain(forName: suite) }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    func date(_ hour: Int, day: Int = 1) -> Date {
      calendar.date(from: DateComponents(year: 2026, month: 1, day: day, hour: hour))!
    }
    let standard = LocalReminderPolicy(defaults: prefs)
    XCTAssertEqual(standard.title("标题"), "标题")
    XCTAssertEqual(standard.delivery(date(23), calendar: calendar), date(23))
    XCTAssertEqual(standard.thread(for: date(23), workspace: "a"), "")
    prefs.set(true, forKey: LocalReminderPolicy.hideKey)
    prefs.set(true, forKey: LocalReminderPolicy.groupKey)
    prefs.set(true, forKey: LocalReminderPolicy.quietKey)
    let quiet = LocalReminderPolicy(defaults: prefs)
    XCTAssertEqual(quiet.title("标题"), "任务提醒")
    XCTAssertEqual(quiet.delivery(date(22), calendar: calendar), date(8, day: 2))
    XCTAssertEqual(quiet.delivery(date(6), calendar: calendar), date(8))
    XCTAssertEqual(quiet.delivery(date(8), calendar: calendar), date(8))
    XCTAssertNotEqual(quiet.thread(for: date(9), workspace: "a"), quiet.thread(for: date(9), workspace: "b"))
    prefs.set(480, forKey: LocalReminderPolicy.startKey)
    XCTAssertEqual(LocalReminderPolicy(defaults: prefs).delivery(date(7), calendar: calendar), date(7))
    prefs.set(720, forKey: LocalReminderPolicy.endKey)
    XCTAssertEqual(LocalReminderPolicy(defaults: prefs).delivery(date(9), calendar: calendar), date(12))
  }
}

final class NoteSiblingOrderTests: XCTestCase {
  func testStableInsertionGaps() {
    let ranks = [1.0, 3, 5, 7]
    XCTAssertEqual(NoteSiblingOrder.rank(ranks, moving: 0, to: 3), 6)
    XCTAssertEqual(NoteSiblingOrder.rank(ranks, moving: 3, to: 1), 2)
    XCTAssertEqual(NoteSiblingOrder.rank(ranks, moving: 2, to: 0), 0)
    XCTAssertEqual(NoteSiblingOrder.rank(ranks, moving: 0, to: 4), 8)
    XCTAssertNil(NoteSiblingOrder.rank(ranks, moving: 1, to: 2))
    XCTAssertNil(NoteSiblingOrder.rank([1,1,2], moving: 2, to: 1))
    XCTAssertNil(NoteSiblingOrder.rank([], moving: 0, to: 0))
  }
}

final class ProjectSwipeTests: XCTestCase {
  func testFingerTrackingAndEdges() {
    XCTAssertEqual(PagePanMotion.offset(dx: -104, width: 320, atEdge: false), -104)
    XCTAssertEqual(PagePanMotion.offset(dx: 430, width: 320, atEdge: false), 320)
    XCTAssertEqual(PagePanMotion.offset(dx: 0, width: 320, atEdge: false), 0)
    XCTAssertLessThan(abs(PagePanMotion.offset(dx: -200, width: 320, atEdge: true)), 32)
  }

  func testFlickCommitAndReversal() {
    XCTAssertEqual(PagePanMotion.release(dx: 8, dy: 1, velocity: 1800), 0)
    XCTAssertEqual(PagePanMotion.release(dx: 55, dy: 60, velocity: 900), 0)
    XCTAssertEqual(PagePanMotion.release(dx: -95, dy: 3, velocity: 440), 0)
    let flick = PagePanMotion.release(dx: -24, dy: 4, velocity: -650)
    XCTAssertEqual(ProjectSwipeRoute.resolve(y: 350, height: 600, dx: flick, dy: 4), .kanban(1))
    XCTAssertEqual(StatisticsTab.overview.adjacent(dx: flick, dy: 4), .tasks)
    XCTAssertNil(StatisticsTab.review.adjacent(dx: flick, dy: 4))
    XCTAssertNil(StatisticsTab.tasks.adjacent(dx: PagePanMotion.release(dx: 24, dy: 0, velocity: 80), dy: 0))
  }

  func testStartPositionAndHorizontalIntent() {
    XCTAssertEqual(ProjectSwipeRoute.resolve(y: 299, height: 600, dx: -90, dy: 40), .project(1))
    XCTAssertEqual(ProjectSwipeRoute.resolve(y: 300, height: 600, dx: 80, dy: -10), .kanban(-1))
    XCTAssertNil(ProjectSwipeRoute.resolve(y: 30, height: 600, dx: 50, dy: 60))
    XCTAssertNil(ProjectSwipeRoute.resolve(y: 500, height: 600, dx: 30, dy: 1))
  }
}

private actor MobileParityTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    let query = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
    let response: Any
    switch operation {
    case "schedule.cards.list", "overdue.cards.list":
      XCTAssertEqual(query["statuses"] as? [String], operation == "schedule.cards.list"
        ? ["waiting", "staged", "in_progress", "done"] : ["waiting", "in_progress"])
      if operation == "schedule.cards.list" {
        XCTAssertEqual(query["anchorDate"] as? String, "2026-02-08")
      } else {
        XCTAssertEqual(query["dueFrom"] as? String, "2026-02-08")
        XCTAssertEqual(query["dueThrough"] as? String, "2026-02-12")
      }
      XCTAssertEqual(query["mergeRepeats"] as? Bool, true)
      XCTAssertEqual((query["cursor"] as? [String: String])?["id"], "next")
      response = ["cards": [], "boards": [], "total": 0] as [String: Any]
    case "calendar.cards.list":
      if query["unscheduled"] as? Bool == true {
        XCTAssertEqual(query["backlogSearch"] as? String, "移动")
      } else { XCTAssertNil(query["backlogSearch"]) }
      if query["slotMode"] as? String == "month" {
        if let detail = query["detailSlot"] as? String {
          XCTAssertEqual(detail, "2026-02-08")
          XCTAssertNil(query["slotLimit"])
        } else {
          XCTAssertEqual(query["slotLimit"] as? Int, 2)
        }
      } else {
        XCTAssertEqual(query["unscheduled"] as? Bool, !(query["excludeRepeats"] as? Bool ?? false))
      }
      XCTAssertEqual(query["flaggedOnly"] as? Bool, true)
      XCTAssertEqual(query["projectIds"] as? [String], ["p"])
      response = ["cards": [], "boards": [], "total": 0] as [String: Any]
    case "statistics.tasks", "statistics.focus":
      XCTAssertEqual(query["projectIds"] as? [String], ["a", "b"])
      if operation == "statistics.tasks" {
        response = ["started": 0, "important": 0, "overdue": 0, "importantOverdue": 0,
          "totalCompletedCards": 0, "todayCompletedCards": 0, "weekCompletedCards": 0,
          "monthCompletedCards": 0, "yearCompletedCards": 0, "trend": ["days": []]] as [String: Any]
      } else {
        response = ["days": []]
      }
    case "focus.history" where query["boardId"] as? String == "":
      XCTAssertEqual(query["projectIds"] as? [String], ["a", "b"])
      response = []
    case "focus.history":
      XCTAssertEqual(query["projectIds"] as? [String], ["p"])
      XCTAssertEqual(query["boardId"] as? String, "b")
      XCTAssertEqual(query["kind"] as? String, "card")
      XCTAssertEqual(query["start"] as? String, "1970-01-01T00:00:00Z")
      response = [["id": "r", "title": "任务", "journal": "记录", "targetType": "card",
                   "minutes": 3.5, "completedAt": "2026-12-25T00:00:00Z"] as [String: Any]]
    case "notes.history":
      XCTAssertEqual(query["action"] as? String, "capture")
      XCTAssertEqual(query["noteId"] as? String, "n")
      XCTAssertEqual(query["name"] as? String, "保留")
      let id = try XCTUnwrap(query["id"] as? String)
      XCTAssertNotNil(UUID(uuidString: id))
      response = ["items": [["id": id, "name": "保留", "plainText": "标题", "markdown": "# 标题",
                   "createdAt": "2026-12-25T00:00:00Z", "sourceRevision": 3, "pinned": true] as [String: Any]],
                  "changed": true] as [String: Any]
    default: throw KernelTransportError.unavailable
    }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "data": response])
  }
}

final class MobileParityTests: XCTestCase {
  func testMacPageFilterDefaultsAndSavedSelections() {
    XCTAssertEqual(IOSPageStatusDefaults.activeSelection, "waiting,in_progress")
    for mode in [PlanningListMode.today, .week, .month] {
      XCTAssertEqual(mode.statusIDs, ["waiting", "staged", "in_progress", "done", "abandoned"])
    }
    XCTAssertEqual(PlanningListMode.schedule.statusIDs, ["waiting", "staged", "in_progress", "done"])
    XCTAssertEqual(PlanningListMode.schedule.selectedStatusIDs("abandoned"), ["abandoned"])
    XCTAssertEqual(PlanningListMode.schedule.selectedStatusIDs(""), [])
    XCTAssertEqual(PlanningListMode.overdue.selectedStatusIDs("staged,done"), ["waiting", "in_progress"])
  }

  @MainActor func testPlanningQueryScopeSurvivesPaging() async throws {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: MobileParityTransport()))
    let start = try XCTUnwrap(WorkspaceTime.parse("2026-02-08T00:00"))
    let end = try XCTUnwrap(WorkspaceTime.parse("2026-02-12T00:00"))
    let cursor = GlobalCardPageCursor(time: "2026-02-08T09:00", id: "next")
    let scheduled = await model.loadSchedulePage(anchor: start, mergeRepeats: true, cursor: cursor)
    let overdue = await model.loadOverduePage(dueFrom: start, dueThrough: end, mergeRepeats: true, cursor: cursor)
    let preview = await model.loadCalendarPage(from: start, to: end, monthPreview: true,
      projectIds: ["p"], flaggedOnly: true, cursor: cursor)
    let detail = await model.loadCalendarPage(from: start, to: end, detailDay: "2026-02-08",
      projectIds: ["p"], flaggedOnly: true, cursor: cursor)
    XCTAssertNotNil(scheduled)
    XCTAssertNotNil(overdue)
    XCTAssertNotNil(preview)
    XCTAssertNotNil(detail)
  }

  @MainActor func testStatisticsProjectsSurviveDrilldown() async throws {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: MobileParityTransport()))
    let range = try XCTUnwrap(FocusReport.range(days: 365, from: Date(), through: Date(), now: Date()))
    let query = try XCTUnwrap(TaskReportQuery(interval: range, projects: ["b", "a", "b"], scope: "ordinary"))
    XCTAssertEqual(query.projects, ["a", "b"])
    XCTAssertEqual(try model.statisticsProjectIDs([]), [])
    _ = try await model.taskReport(query)
    _ = try await model.taskReport(query, metric: "started")
    let focus = try await model.focusBreakdown(projects: query.projects, interval: range)
    let series = FocusReport(focus).series(interval: range, monday: true)
    XCTAssertEqual(series.daily.count, 365)
    XCTAssertEqual(series.weekly.last?.last, series.daily.last?.id)
    XCTAssertEqual(series.monthly.first?.id, series.daily.first?.id)
    _ = try await model.focusRecords(projects: query.projects, board: "", kind: "", start: range.start,
      end: range.end, after: nil)
  }

  @MainActor func testMobileQueriesAndManualNoteVersion() async throws {
    let model = YishanKanbanWorkspaceModel(client: KernelClient(transport: MobileParityTransport()))
    let start = Date(timeIntervalSince1970: 0)
    let page = await model.loadCalendarPage(from: start, to: start.addingTimeInterval(86400),
      unscheduled: true, backlogSearch: "移动", projectIds: ["p"], flaggedOnly: true)
    XCTAssertNotNil(page)
    let filtered = await model.loadCalendarPage(from: start, to: start.addingTimeInterval(86400),
      excludeRepeats: true, projectIds: ["p"], flaggedOnly: true)
    XCTAssertNotNil(filtered)
    let rows = try await model.focusRecords(projects: ["p"], board: "b", kind: "card", start: start, end: nil, after: nil)
    XCTAssertEqual(rows.first?.minutes, 3.5)
    let versions = try await model.noteHistory("n", action: "capture", name: "保留")
    XCTAssertEqual(versions.items.first?.markdown, "# 标题")
    XCTAssertEqual(versions.items.first?.pinned, true)
  }
}

final class PlanningDisplayTests: XCTestCase {
  func testWeekAndMonthShareFirstDayAndKeepTodayOnWeekends() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let sunday = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 8)))
    for monday in [false, true] {
      for mode in [PlanningListMode.week, .month] {
        let full = mode.displayDays(anchor: sunday, monday: monday, weekdays: false, calendar: calendar)
        XCTAssertEqual(full.count, mode == .week ? 7 : 42)
        XCTAssertEqual(calendar.component(.weekday, from: try XCTUnwrap(full.first)), monday ? 2 : 1)
        XCTAssertTrue(full.contains(sunday))
        let days = mode.displayDays(anchor: sunday, monday: monday, weekdays: true, calendar: calendar)
        XCTAssertEqual(days.count, mode == .week ? 5 : 30)
        XCTAssertEqual(days, full.filter { (2...6).contains(calendar.component(.weekday, from: $0)) })
        XCTAssertTrue(days.allSatisfy { calendar.component(.hour, from: $0) == 0 })
      }
      XCTAssertEqual(PlanningListMode.today.displayDays(anchor: sunday, monday: monday,
        weekdays: true, calendar: calendar), [sunday])
    }
  }
}

final class NoteLibraryAndHistoryTests: XCTestCase {
  func testRecentOrderAndLimit() {
    let ids = (1...30).map(String.init)
    XCTAssertEqual(NoteLibraryOrder.visiting("10", in: ids), ["10"] + ids.filter { $0 != "10" })
    XCTAssertEqual(NoteLibraryOrder.visiting("31", in: ids), ["31"] + Array(ids.prefix(29)))
    XCTAssertEqual(NoteLibraryOrder.visiting("ys-home-v1:kanban:a", in: ids), ids)
  }

  func testReorderingPreservesHiddenFavorites() {
    let ids = ["a", "hidden", "b"]
    XCTAssertEqual(NoteLibraryOrder.replacingVisible(in: ids, with: ["b", "a"]), ["b", "hidden", "a"])
    XCTAssertEqual(NoteLibraryOrder.replacingVisible(in: ids, with: ["missing", "a"]), ids)
    XCTAssertEqual(NoteLibraryOrder.replacingVisible(in: ids, with: ["a", "a"]), ids)
  }

  func testChangedGroupsAndNumbers() {
    let diff = NoteTextDiff(before: "a\r\n旧\n\nb\n旧", after: "a\n新\n\nb\n新")
    XCTAssertEqual(diff.changes, [1, 4])
    XCTAssertEqual(diff.rows.map(\.old), [1, 2, nil, 4, 5, nil])
    XCTAssertEqual(diff.rows.map(\.new), [1, nil, 2, 4, nil, 5])
    XCTAssertTrue(NoteTextDiff(before: "a\r\n", after: "a\n").changes.isEmpty)
  }

  // Same fixture as tests/e2e/note-list-save.spec.ts.
  func testMacVersionComparisonFixture() {
    let before = "甲\r\n&nbsp; &nbsp;\r\n\t\u{00a0}\n&#160;\n&#xA0;\n乙"
    let diff = NoteTextDiff(before: before, after: "甲\n\n乙")
    XCTAssertTrue(diff.changes.isEmpty)
    XCTAssertEqual(diff.rows.map(\.old), [1, 6])
    XCTAssertEqual(diff.rows.map(\.new), [1, 3])
    let inserted = NoteTextDiff(before: before, after: "甲\n新内容\n乙")
    XCTAssertEqual(inserted.changes, [1])
    XCTAssertEqual(inserted.rows.map(\.old), [1, nil, 6])
    XCTAssertEqual(inserted.rows.map(\.new), [1, 2, 3])
    let inline = NoteTextDiff(before: "  A&nbsp;B&#160;C&#xA0;D\u{a0}E\n&amp;nbsp;", after: "  A B C D E")
    XCTAssertTrue(inline.changes.isEmpty)
    XCTAssertEqual(inline.rows.first?.text, "  A B C D E")
  }

  func testMarkdownWhitespaceAndOriginalLineNumbers() {
    let before = "a&amp;nbsp;b  \r&#0160;\r\n&#x00A0;\n旧"
    let after = "a\u{a0}b\n新"
    let diff = NoteTextDiff(before: before, after: after)
    XCTAssertEqual(diff.changes, [1])
    XCTAssertEqual(diff.rows.map(\.old), [1, 4, nil])
    XCTAssertEqual(diff.rows.map(\.new), [1, nil, 2])
    XCTAssertFalse(NoteTextDiff(before: "  子项", after: "子项").changes.isEmpty)
  }

  func testInlineGraphemeChanges() {
    let diff = NoteTextDiff(before: "周一👩🏽‍💻安排甲", after: "周二👨‍👩‍👧安排乙")
    XCTAssertEqual(diff.rows.map { row in row.highlights.map { String(row.text[$0]) } },
      [["一👩🏽‍💻", "甲"], ["二👨‍👩‍👧", "乙"]])
    XCTAssertEqual(diff.rows.map(\.group), [0, 0])
  }

  func testBoundedRewritePreservesEdges() {
    let diff = NoteTextDiff(before: "头\n" + String(repeating: "甲\n", count: 1500) + "尾",
                            after: "头\n" + String(repeating: "乙\n", count: 1500) + "尾")
    XCTAssertEqual(diff.changes, [1])
    XCTAssertEqual(diff.rows.count, 3002)
    XCTAssertEqual(diff.rows.last?.new, 1502)
  }

  func testDiffReconstructsBothNormalizedDocuments() {
    func normalized(_ text: String) -> String { text.split(separator: "\n").joined(separator: "\n") }
    let lines = ["", "一", "🌄\n", "abc\nabc\n\nabc", "\n\n", String(repeating: "x\n", count: 600), String(repeating: "y\n", count: 600)]
    for a in lines {
      for b in lines {
        let diff = NoteTextDiff(before: a, after: b)
        XCTAssertEqual(diff.rows.filter { $0.old != nil }.map(\.text).joined(separator: "\n"), normalized(a))
        XCTAssertEqual(diff.rows.filter { $0.new != nil }.map(\.text).joined(separator: "\n"), normalized(b))
        XCTAssertEqual(diff.changes.isEmpty, normalized(a) == normalized(b))
      }
    }
  }
}

final class NoteTaskLinkTests: XCTestCase {
  private func item(_ state: String, id: String = "todo") -> JSONValue {
    .object(["type": .string("task_list_item"), "id": .string(id),
      "props": .object(["boundTaskId": .string("task-" + id), "bindingState": .string(state)])])
  }

  func testNestedTaskUsesStableBlockId() {
    let doc: [String: JSONValue] = ["blocks": .array([
      .object(["children": .array([item("active"), item("active", id: "other")])])])]
    XCTAssertEqual(NoteTaskLink.target(blockId: "todo", document: doc), "task-todo")
    XCTAssertEqual(NoteTaskLink.target(blockId: "other", document: doc), "task-other")
    XCTAssertNil(NoteTaskLink.target(blockId: "unknown", document: doc))
  }

  func testUnavailableBindings() {
    for state in ["deleted", "detached"] {
      XCTAssertNil(NoteTaskLink.target(blockId: "todo", document: ["blocks": .array([item(state)])]))
    }
    XCTAssertNil(NoteTaskLink.target(blockId: "todo", document: [:]))
  }
}

final class TodoMenuTests: XCTestCase {
  func testNestedDetachAndRebind() throws {
    let raw = #"{"blocks":[{"id":"parent","type":"task_list_item","props":{"boundTaskId":"p"},"children":[{"type":"task_list_item","id":"child","props":{"boundTaskId":"old","bindingState":"active","checked":true,"future":"keep"},"children":[{"id":"label","type":"paragraph"}]}]}]}"#
    let doc = try JSONDecoder().decode([String: JSONValue].self, from: Data(raw.utf8))
    XCTAssertEqual(NoteTaskLink.parentTask("child", in: doc), "p")
    XCTAssertNil(NoteTaskLink.parentTask("parent", in: doc))
    XCTAssertNil(NoteTaskLink.change(.create, blockId: "child", in: doc))
    let detached = try XCTUnwrap(NoteTaskLink.change(.detach, blockId: "child", in: doc))
    XCTAssertNil(NoteTaskLink.target(blockId: "child", document: detached))
    XCTAssertEqual(NoteTaskLink.target(blockId: "parent", document: detached), "p")
    XCTAssertNil(NoteTaskLink.change(.detach, blockId: "child", in: detached))
    XCTAssertNotNil(NoteTaskLink.change(.create, blockId: "child", in: detached))
    let linked = try XCTUnwrap(NoteTaskLink.change(.manual(id: "new", title: "Task", status: "in_progress"), blockId: "child", in: detached))
    XCTAssertEqual(NoteTaskLink.target(blockId: "child", document: linked), "new")
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(linked)) as? [String: Any]
    let parent = (json?["blocks"] as? [[String: Any]])?.first
    let child = (parent?["children"] as? [[String: Any]])?.first
    let props = child?["props"] as? [String: Any]
    XCTAssertEqual(props?["bindingState"] as? String, "manual")
    XCTAssertEqual(props?["checked"] as? Bool, false)
    XCTAssertEqual(props?["future"] as? String, "keep")
    XCTAssertEqual((child?["children"] as? [[String: Any]])?.first?["id"] as? String, "label")
  }
}

final class FocusReportTests: XCTestCase {
  func testHeatmapLevelsSharePeakAcrossMonths() {
    XCTAssertEqual([0.0, 0.1, 1, 1.1, 2.2, 3.1, 4].map { FocusReport.intensity($0, peak: 4) }, [0, 1, 1, 2, 3, 4, 4])
    XCTAssertEqual(FocusReport.intensity(0, peak: 0), 0)
  }

  private func fixture() throws -> FocusReport {
    let raw = """
    {"days":[{"date":"2026-03-07","minutes":1.5,"sessions":1},{"date":"2026-03-09","minutes":10,"sessions":2}],
     "projectTotals":[{"projectId":"b","title":"B","minutes":5,"sessions":1},
     {"projectId":"","title":"","minutes":1.5,"sessions":1},{"projectId":"a","title":"A","minutes":5,"sessions":1}]}
    """
    return FocusReport(try JSONDecoder().decode(IOSFocusBreakdown.self, from: Data(raw.utf8)))
  }

  func testDistributionKeepsUnassignedAndBreaksTiesById() throws {
    let report = try fixture()
    XCTAssertEqual(report.projects.map(\.projectId), ["a", "b"])
    XCTAssertEqual(report.unassigned?.minutes, 1.5)
    XCTAssertEqual(report.minutes, 11.5)
    XCTAssertEqual(report.sessions, 3)
    let empty = FocusReport(try JSONDecoder().decode(IOSFocusBreakdown.self, from: Data("{}".utf8)))
    XCTAssertTrue(empty.projects.isEmpty)
    XCTAssertNil(empty.unassigned)
    XCTAssertEqual(empty.minutes, 0)
  }

  func testLocalRangeAndWeekBucketsAcrossDST() throws {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let now = try XCTUnwrap(WorkspaceTime.parse("2026-03-09T12:00", zone: cal.timeZone))
    let period = try XCTUnwrap(FocusReport.range(days: 3, from: now, through: now, now: now, calendar: cal))
    XCTAssertEqual(period.duration, 71 * 3600)
    let report = try fixture()
    let days = report.buckets(interval: period, unit: 0, monday: false, zone: cal.timeZone)
    XCTAssertEqual(days.map(\.minutes), [1.5, 0, 10])
    let weeks = report.buckets(interval: period, unit: 1, monday: true, zone: cal.timeZone)
    XCTAssertEqual(weeks.map(\.sessions), [1, 2])
    XCTAssertEqual(weeks.last?.id, days.last?.id)
    XCTAssertEqual(report.buckets(interval: period, unit: 1, monday: false, zone: cal.timeZone).last?.id, days[1].id)
    XCTAssertEqual(report.buckets(interval: period, unit: 2, monday: false, zone: cal.timeZone).first?.minutes, 11.5)
  }

  func testCustomInclusiveBoundsAndYearLimit() throws {
    let cal = Calendar(identifier: .gregorian)
    let now = Date()
    let first = try XCTUnwrap(cal.date(byAdding: .day, value: -364, to: now))
    let prior = try XCTUnwrap(cal.date(byAdding: .day, value: -365, to: now))
    let tomorrow = try XCTUnwrap(cal.date(byAdding: .day, value: 1, to: now))
    func period(_ start: Date, _ end: Date) -> DateInterval? {
      FocusReport.range(days: 0, from: start, through: end, now: now, calendar: cal)
    }
    XCTAssertEqual(period(first, now)?.end, cal.startOfDay(for: tomorrow))
    XCTAssertNil(period(prior, now))
    XCTAssertNil(period(now, first))
    XCTAssertNil(period(first, tomorrow))
  }
}

final class TaskReportQueryTests: XCTestCase {
  func testReportMarkdownKeepsProjectNamesOnOneLine() {
    let report = PeriodReportDocument(title: "March", scope: "A\n[B](url) | C", lines: [("Top", "*test*\r\n<name>")])
    XCTAssertEqual(report.markdown, "## March\n\nA \\[B\\](url) \\| C\n\n- **Top**  \\*test\\* \\<name\\>")
  }

  func testPeriodReportUsesDeltasAndLimitsRankings() throws {
    func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
      try JSONDecoder().decode(type, from: Data(json.utf8))
    }
    let tasks = try decode(IOSTaskReport.self, #"{"started":0,"important":0,"overdue":2,"importantOverdue":1,"totalCompletedCards":18,"todayCompletedCards":2,"weekCompletedCards":10,"monthCompletedCards":15,"yearCompletedCards":18,"trend":{"days":[{"index":0,"created":12,"completed":8,"generated":4}]}}"#)
    let review = try decode(IOSTaskReport.Review.self, #"{"counts":{},"meanMinutes":0,"medianMinutes":0}"#)
    let days = try decode(IOSFocusBreakdown.self, #"{"days":[{"date":"2026-03-01","minutes":10,"sessions":1},{"date":"2026-03-02","minutes":0,"sessions":0}]}"#)
    let focus = try decode(IOSPeriodFocus.self, #"{"todayMinutes":2,"weekMinutes":12,"monthMinutes":24,"yearMinutes":30,"todaySessions":1,"weekSessions":2,"monthSessions":4,"yearSessions":5}"#)
    let habits = try decode(KernelClient.PeriodHabits.self, #"{"habitCount":0,"today":{"completed":0,"planned":0},"week":{"completed":0,"planned":0}}"#)
    let groups = try [1,4,2,3].map { n in
      try decode(IOSTaskReport.Comparison.self, #"{"id":"\#(n)","title":"Project\#(n)","created":0,"completed":\#(n),"started":0,"important":0,"overdue":0}"#)
    }
    let range = try XCTUnwrap(Calendar.current.dateInterval(of: .day, for: Date()))
    let query = try XCTUnwrap(TaskReportQuery(interval: range, projects: [], scope: "ordinary"))
    let doc = try XCTUnwrap(PeriodReportDocument.make(title: "Report", projects: "Team", previousSpan: "Prior",
      includesToday: false, query: query, tasks: tasks, review: review, groups: groups, focus: focus, breakdown: days, habits: habits))
    XCTAssertEqual(doc.lines.count, 6)
    XCTAssertTrue(doc.lines[0].1.contains("8"))
    XCTAssertTrue(doc.lines[2].1.contains("+3"))
    XCTAssertTrue(doc.lines[2].1.contains("-2"))
    XCTAssertEqual(doc.lines[4].1, "Project4 × 4 · Project3 × 3 · Project2 × 2")
    XCTAssertFalse(doc.markdown.contains("Project1"))
    let partial = PeriodReportDocument.comparison(current: 8, previous: 5, minutes: 10, priorMinutes: 12, includesToday: true)
    XCTAssertTrue(partial.contains("12"))
    XCTAssertFalse(partial.contains("+3"))
  }

  func testCalendarComparisonsUseCompletePriorMonthsAndWeeks() throws {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
    let now = try XCTUnwrap(cal.date(from: DateComponents(year: 2024, month: 3, day: 10, hour: 15)))
    func query(_ period: NaturalReportPeriod, monday: Bool = false) throws -> TaskReportQuery {
      let range = try XCTUnwrap(FocusReport.range(days: period.rawValue, from: now, through: now,
        now: now, calendar: cal, monday: monday))
      return try XCTUnwrap(TaskReportQuery(interval: range, projects: [], scope: "", clock: now,
        calendar: cal, period: period))
    }
    let month = try query(.thisMonth)
    XCTAssertEqual(month.windows, ["2024-03-11T07:00:00.000Z", "2024-03-01T08:00:00.000Z",
      "2024-02-01T08:00:00.000Z", "2024-01-01T08:00:00.000Z"])
    XCTAssertEqual(try query(.lastMonth).bounds.count, 30)
    let sunday = try query(.thisWeek)
    XCTAssertEqual(sunday.bounds.count, 2)
    XCTAssertEqual(sunday.comparisons[0].timeIntervalSince(sunday.comparisons[1]), 23 * 3600)
    XCTAssertEqual(try query(.thisWeek, monday: true).bounds.count, 8)
    XCTAssertEqual(try query(.lastWeek).windows.prefix(3), sunday.windows.suffix(3))
  }

  func testPeriodMetricsSubtractAfterRangeActivity() throws {
    let focus = try JSONDecoder().decode(IOSPeriodFocus.self, from: Data(#"{"todayMinutes":3,"weekMinutes":8.5,"monthMinutes":10,"yearMinutes":12,"todaySessions":1,"weekSessions":3,"monthSessions":4,"yearSessions":5}"#.utf8))
    XCTAssertEqual(focus.period(0)?.minutes, 5.5)
    XCTAssertEqual(focus.period(0)?.sessions, 2)
    XCTAssertEqual(focus.period(2)?.minutes, 2)
    XCTAssertNil(focus.period(3))
    let habits = try JSONDecoder().decode(KernelClient.PeriodHabits.self, from: Data(#"{"habitCount":2,"today":{"completed":2,"planned":3},"week":{"completed":5,"planned":8}}"#.utf8))
    XCTAssertEqual(habits.completed, 3)
    XCTAssertEqual(habits.planned, 5)
  }

  func testReviewRatesDistinguishNoSamplesFromZero() {
    XCTAssertEqual(TaskReportQuery.rate(0, other: 0), "—")
    XCTAssertEqual(TaskReportQuery.rate(0, other: 3), 0.0.formatted(.percent))
    XCTAssertEqual(TaskReportQuery.rate(1, other: 3), 0.25.formatted(.percent))
  }

  func testWindowsAndPartialWeeksAtDaylightSavingChange() throws {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let date = try XCTUnwrap(WorkspaceTime.parse("2026-03-09T13:10:42", zone: cal.timeZone))
    let range = try XCTUnwrap(FocusReport.range(days: 3, from: date, through: date, now: date, calendar: cal))
    let query = try XCTUnwrap(TaskReportQuery(interval: range, projects: ["p"], scope: "ordinary", clock: date, calendar: cal))
    XCTAssertEqual(query.now, "2026-03-09T13:10:42")
    XCTAssertEqual(query.windows, ["2026-03-10T04:00:00.000Z","2026-03-07T05:00:00.000Z",
                                   "2026-03-04T05:00:00.000Z","2026-03-01T05:00:00.000Z"])
    XCTAssertEqual(query.bounds.count, 4)
    let raw = #"[{"index":0,"created":3,"completed":0,"generated":1},{"index":2,"created":2,"completed":4,"generated":2}]"#
    let days = try JSONDecoder().decode([IOSTaskReport.Day].self, from: Data(raw.utf8))
    XCTAssertEqual(query.buckets(days, unit: 0, monday: false).map(\.created), [3, 0, 2])
    XCTAssertEqual(query.buckets(days, unit: 1, monday: true).map(\.end), [2, 3])
    XCTAssertEqual(query.buckets(days, unit: 1, monday: false).map(\.end), [1, 3])
    let month = try XCTUnwrap(query.buckets(days, unit: 2, monday: true).first)
    XCTAssertEqual(month.created, 5)
    XCTAssertEqual(month.completed, 4)
    XCTAssertEqual(month.generated, 3)
  }

  func testAnnualQueryAndEmptyIntervals() throws {
    let now = Date()
    let year = try XCTUnwrap(FocusReport.range(days: 365, from: now, through: now, now: now))
    let query = try XCTUnwrap(TaskReportQuery(interval: year, projects: [], scope: "recurring"))
    XCTAssertEqual(query.bounds.count, 366)
    XCTAssertEqual(query.buckets([], unit: 0, monday: true).count, 365)
    XCTAssertNil(TaskReportQuery(interval: DateInterval(start: now, duration: 0), projects: [], scope: ""))
  }
}

final class TaskComparisonRowTests: XCTestCase {
  func testStatisticsTabSwipes() {
    XCTAssertEqual(StatisticsTab.allCases, [.overview, .tasks, .focus, .projects, .tags, .review])
    XCTAssertEqual(StatisticsTab.tab(for: "backlog").adjacent(dx: -70, dy: 5), .focus)
    XCTAssertEqual(StatisticsTab.tab(for: "board").adjacent(dx: 70, dy: 5), .focus)
    XCTAssertNil(StatisticsTab.overview.adjacent(dx: 90, dy: 0))
    XCTAssertNil(StatisticsTab.review.adjacent(dx: -90, dy: 0))
    XCTAssertNil(StatisticsTab.projects.adjacent(dx: 80, dy: 90))
    XCTAssertNil(StatisticsTab.tasks.adjacent(dx: 22, dy: 1))
  }

  func testStatisticsInboxPathsAndSearch() throws {
    let inbox = String(localized: "收件箱")
    XCTAssertEqual(statisticsBoardTitle("__yishankanban_inbox__"), inbox)
    XCTAssertEqual(statisticsBoardTitle("__yishankanban_project_inbox__:p"), inbox)
    XCTAssertEqual(statisticsBoardTitle("My inbox__"), "My inbox__")
    let groups = try JSONDecoder().decode([IOSTaskReport.Comparison].self, from: Data(#"[{"id":"b","title":"Alpha / __YISHANKANBAN_INBOX__","created":2,"completed":1,"important":1,"overdue":0,"started":1}]"#.utf8))
    let rows = TaskComparisonRow.rows(groups, focus: [], tags: false, boards: true, search: inbox, metric: "started", descending: true)
    XCTAssertEqual(rows.first?.title, "Alpha / " + inbox)
    XCTAssertEqual(rows.first?.id, "b")
  }


  func testMergesFocusOnlyProjectsAndKeepsTagAssignmentsSeparate() throws {
    let groups = try JSONDecoder().decode([IOSTaskReport.Comparison].self, from: Data(#"[{"id":"a","title":"Alpha","created":2,"completed":1,"important":1,"overdue":0,"started":1},{"id":"b","title":"Beta","created":1,"completed":3,"important":0,"overdue":0,"started":0}]"#.utf8))
    let credits = try JSONDecoder().decode([IOSFocusBreakdown.Project].self, from: Data(#"[{"projectId":"a","title":"Old","minutes":1.5,"sessions":1},{"projectId":"c","title":"Gamma","minutes":15,"sessions":2}]"#.utf8))
    let rows = TaskComparisonRow.rows(groups, focus: credits, tags: false, search: "", metric: "minutes", descending: true)
    XCTAssertEqual(rows.map(\.id), ["c","a","b"])
    XCTAssertEqual(rows[1].title, "Alpha")
    XCTAssertEqual(rows[0].value("completed"), 0)
    XCTAssertEqual(rows[1].minutes, 1.5)
    let tags = TaskComparisonRow.rows(groups, focus: credits, tags: true, search: "", metric: "created", descending: false)
    XCTAssertEqual(tags.map(\.id), ["b","a"])
    XCTAssertTrue(tags.allSatisfy { $0.minutes == 0 })
    let filtered = TaskComparisonRow.rows(groups, focus: credits, tags: false, search: " GAM ", metric: "started", descending: true)
    XCTAssertEqual(filtered.map(\.title), ["Gamma"])
  }
}

final class SyncIndicatorTests: XCTestCase {
  func testManualSyncAndSilentPolling() {
    XCTAssertEqual(IOSSyncIndicator.resolve(syncing: false, quietPoll: false, completed: false, failed: false), .idle)
    XCTAssertEqual(IOSSyncIndicator.resolve(syncing: true, quietPoll: false, completed: true, failed: false), .syncing)
    XCTAssertEqual(IOSSyncIndicator.resolve(syncing: false, quietPoll: false, completed: true, failed: false), .success)
    XCTAssertEqual(IOSSyncIndicator.resolve(syncing: true, quietPoll: true, completed: true, failed: false), .success)
    XCTAssertEqual(IOSSyncIndicator.resolve(syncing: true, quietPoll: true, completed: true, failed: true), .failed)
  }
}
