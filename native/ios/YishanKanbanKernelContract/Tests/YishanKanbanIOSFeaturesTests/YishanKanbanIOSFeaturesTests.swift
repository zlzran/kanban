@testable import YishanKanbanIOSFeatures
import YishanKanbanKernelContract
import XCTest

final class WorkspaceTimeTests: XCTestCase {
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

final class TodaySuggestionsTests: XCTestCase {
  func testPositionsRotationAndDeferredReplacement() {
    var batch = TodaySuggestions()
    let ids = (1...20).map { String($0) }
    batch.update(day: "today", ranked: ids, important: [], rotate: false)
    XCTAssertEqual(batch.ids, Array(ids.prefix(6)))
    batch.update(day: "today", ranked: ids, important: [], rotate: false, skip: "2", distance: 6)
    XCTAssertEqual(batch.ids, ["1", "7", "3", "4", "5", "6"])
    batch.update(day: "today", ranked: ids, important: [], rotate: false)
    XCTAssertEqual(batch.remaining["2"], 5)
    batch.update(day: "today", ranked: ids, important: [], rotate: true)
    XCTAssertEqual(batch.ids, ["8", "9", "10", "11", "2", "12"])
    batch.update(day: "today", ranked: ids, important: ["20"], rotate: false)
    XCTAssertEqual(batch.ids.last, "20")
    batch.update(day: "next", ranked: ids, important: [], rotate: false)
    XCTAssertEqual(batch.ids, Array(ids.prefix(6)))
  }
}

final class NoteSyncImagesTests: XCTestCase {
  func testNestedImageReferencesAndContentValidation() throws {
    let name = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png"
    let url = "yishankanban-attachment://image/" + name
    let inline = JSONValue.object(["props": .object(["src": .string(url)])])
    let names = try NoteSyncImages.names([
      ["block": .object(["content": .array([inline, inline])])],
      ["content": .string("yishankanban-attachment://image/../bad.png")]
    ])
    XCTAssertEqual(names, [name])
    XCTAssertNoThrow(try NoteSyncImages.validate(Data("abc".utf8), name: name))
    XCTAssertThrowsError(try NoteSyncImages.validate(Data("corrupt".utf8), name: name))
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
  private(set) var operations: [String] = []

  init(card: BoardCard) { self.card = card }
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data {
    operations.append(operation)
    if operation == "cards.patch" {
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
      patchCount += 1
      return try success(CardMutationResult(status: "updated",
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

final class YishanKanbanIOSFeaturesTests: XCTestCase {
  func testQuickSidebarMirrorsAvailableMacBottomBarActionsInStableOrder() {
#if os(iOS)
    XCTAssertEqual(IOSQuickSidebarAction.allCases.map(\.title),
      ["足迹", "项目专注", "提醒", "同步", "全局番茄钟"])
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

  func testPlanningSwitcherExposesEveryViewAtOneLevel() {
    XCTAssertEqual(PlanningListMode.allCases.map(\.title), ["今天", "本周", "本月", "日程", "过期"])
    XCTAssertEqual(Set(PlanningListMode.allCases.map(\.symbol)).count, PlanningListMode.allCases.count)
  }

  func testHabitStatisticsRangesMatchKernelContract() {
    XCTAssertEqual(IOSHabitStatisticsRange.allCases.map(\.rawValue), ["all", "7d", "30d", "90d", "1y"])
    XCTAssertEqual(IOSHabitStatisticsRange.all.title, "历史累计")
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

  func testCardActionCapabilitiesRespectCardType() {
    let task = makeCard(id: "task", title: "任务")
    let note = makeCard(id: "note", title: "笔记", cardType: .note)
    let directory = makeCard(id: "directory", title: "目录", cardType: .directory)
    let rule = makeCard(id: "rule", title: "重复规则", cardType: .recurrenceRule)

    XCTAssertTrue(IOSCardActionPolicy.canToggleImportance(task))
    XCTAssertTrue(IOSCardActionPolicy.canToggleImportance(note))
    XCTAssertFalse(IOSCardActionPolicy.canToggleImportance(directory))
    XCTAssertFalse(IOSCardActionPolicy.canToggleImportance(rule))
    XCTAssertTrue(IOSCardActionPolicy.canStartFocus(task))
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
      repeatUnit: .day, repeatStart: nil, repeatWeekdays: [], repeatMonthDays: [],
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

  private func makeKanban(executionMode: String = "parallel") -> KanbanShell {
    KanbanShell(id: "kanban", projectId: "project", status: "active", statusChangedAt: nil,
      title: "看板", titleAutoGenerated: false, color: "#008577", sort: 0, height: nil,
      executionMode: executionMode, focusMinutes: 0, pomodoroCount: 0,
      filter: CardFilter(waiting: true, staged: true, in_progress: true, done: true,
        abandoned: true, deleted: false), cardCount: 0, rootCardCount: 0,
      recordVersion: 1, syncRevision: 0, createdAt: nil, updatedAt: nil, deletedAt: nil)
  }

  private func makeCard(id: String, parentId: String? = nil, title: String,
                        availableAt: String? = nil, childMode: String = "parallel",
                        sort: Double = 0, status: CardStatus = .inProgress,
                        recordVersion: Int64 = 1,
                        cardType: CardType = .task, repeatInstance: Bool = false,
                        generatedByRuleId: String? = nil, triggerAt: String? = nil,
                        repeatCycleUnit: RepeatUnit? = nil) -> BoardCard {
    BoardCard(id: id, boardId: "kanban", parentId: parentId, title: title,
      titleAutoGenerated: false, content: "", kind: cardType == .note ? "note" : "task",
      cardType: cardType,
      contentMode: "standard", executionStatus: status == .done ? .done : .inProgress,
      lifecycleStatus: .normal,
      generatedByRuleId: generatedByRuleId, sourceNoteId: nil, sourceNoteBlockId: nil,
      sourceNoteMissing: nil, noteArchivedAt: nil, status: status, flagged: false,
      dueAt: nil, triggerAt: triggerAt, availableAt: availableAt, startedAt: nil,
      repeatEnabled: false, repeatPaused: false, repeatPausedAt: nil,
      repeatInstance: repeatInstance, isDirectory: cardType == .directory, repeatInterval: 1, repeatUnit: .day,
      repeatStart: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1,
      repeatDueEnabled: false, repeatDueInterval: 1, repeatDueUnit: .day,
      repeatCycleInterval: repeatInstance ? 1 : nil, repeatCycleUnit: repeatCycleUnit,
      tagIds: [], childMode: childMode,
      sort: sort, focusMinutes: 0, pomodoroCount: 0, statusBeforeDelete: nil,
      statusChangedAt: nil, createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z", recordVersion: recordVersion, syncRevision: 0,
      directChildCount: 0, referenceCount: 0, reminderCount: 0)
  }
}
