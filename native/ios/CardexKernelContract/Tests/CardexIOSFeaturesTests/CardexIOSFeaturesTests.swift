@testable import CardexIOSFeatures
import CardexKernelContract
import XCTest

final class CardexIOSFeaturesTests: XCTestCase {
  func testFeatureModuleLoads() {
#if os(iOS)
    XCTAssertNotNil(CardexWorkspaceView.self)
#else
    XCTAssertNotNil(CardexWorkspaceModel.self)
#endif
  }

  @MainActor func testCardCompletionPatchIncludesKernelStatusTuple() {
    let patch = CardexWorkspaceModel.cardStatusPatch(.done, changedAt: "2026-10-14T08:00:00Z")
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
    let patch = CardexWorkspaceModel.cardStatusPatch(.inProgress, changedAt: "2026-10-14T08:01:00Z")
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

  func testPlanningSwitcherExposesEveryViewAtOneLevel() {
    XCTAssertEqual(PlanningListMode.allCases.map(\.title), ["今天", "本周", "本月", "日程", "过期"])
    XCTAssertEqual(Set(PlanningListMode.allCases.map(\.symbol)).count, PlanningListMode.allCases.count)
  }

  @MainActor func testCompletingParentRequiresConfirmationWhenDescendantsRemain() {
    let summary = HierarchySummary(directChildCount: 2, unfinishedDirectChildCount: 1,
      descendantCount: 4, unfinishedDescendantCount: 3)
    XCTAssertTrue(CardexWorkspaceModel.requiresDescendantCompletionConfirmation(summary))
  }

  @MainActor func testCompletingLeafDoesNotRequireDescendantConfirmation() {
    let summary = HierarchySummary(directChildCount: 0, unfinishedDirectChildCount: 0,
      descendantCount: 0, unfinishedDescendantCount: 0)
    XCTAssertFalse(CardexWorkspaceModel.requiresDescendantCompletionConfirmation(summary))
  }

  @MainActor func testLastUnfinishedDescendantOffersParentCompletion() {
    let lastChild = HierarchySummary(directChildCount: 3, unfinishedDirectChildCount: 1,
      descendantCount: 8, unfinishedDescendantCount: 1)
    let otherWorkRemains = HierarchySummary(directChildCount: 3, unfinishedDirectChildCount: 1,
      descendantCount: 8, unfinishedDescendantCount: 2)
    XCTAssertTrue(CardexWorkspaceModel.shouldOfferParentCompletion(lastChild))
    XCTAssertFalse(CardexWorkspaceModel.shouldOfferParentCompletion(otherWorkRemains))
  }

  @MainActor func testWaitingReasonsIncludeFutureCardAncestorAndDependency() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let future = ISO8601DateFormatter().string(from: now.addingTimeInterval(3_600))
    let parent = makeCard(id: "parent", title: "父任务", availableAt: future)
    let child = makeCard(id: "child", parentId: parent.id, title: "子任务", availableAt: future)
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(), cards: [parent, child],
      unfinishedDependencyTitles: ["外部依赖"])

    let reasons = CardexWorkspaceModel.waitingReasons(cardId: child.id,
      snapshot: snapshot, now: now)

    XCTAssertTrue(reasons.contains { $0.contains("将在") && !$0.contains("上级") })
    XCTAssertTrue(reasons.contains { $0.contains("上级卡片“父任务”将在") })
    XCTAssertTrue(reasons.contains("依赖任务“外部依赖”尚未完成"))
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
      cards: [parent, blocker, child], unfinishedDependencyTitles: [])

    let plan = CardexWorkspaceModel.startNowPlan(cardId: child.id,
      snapshot: snapshot, now: now)

    XCTAssertEqual(Set(plan.timeCardIds), Set([parent.id, child.id]))
    XCTAssertEqual(plan.positions.count, 1)
    XCTAssertEqual(plan.positions.first?.id, child.id)
    XCTAssertEqual(plan.positions.first?.sort, 9)
  }

  @MainActor func testStartNowDoesNotSilentlyRemoveExternalDependencies() {
    let card = makeCard(id: "child", title: "当前任务")
    let snapshot = IOSCardExecutionSnapshot(kanban: makeKanban(), cards: [card],
      unfinishedDependencyTitles: ["必须先完成"])

    let plan = CardexWorkspaceModel.startNowPlan(cardId: card.id,
      snapshot: snapshot, now: Date())

    XCTAssertFalse(plan.changedTime)
    XCTAssertFalse(plan.changedOrder)
    XCTAssertEqual(snapshot.unfinishedDependencyTitles, ["必须先完成"])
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
                        sort: Double = 0) -> BoardCard {
    BoardCard(id: id, boardId: "kanban", parentId: parentId, title: title,
      titleAutoGenerated: false, content: "", kind: "task", cardType: .task,
      contentMode: "standard", executionStatus: .inProgress, lifecycleStatus: .normal,
      generatedByRuleId: nil, sourceNoteId: nil, sourceNoteBlockId: nil,
      sourceNoteMissing: nil, noteArchivedAt: nil, status: .inProgress, flagged: false,
      dueAt: nil, triggerAt: nil, availableAt: availableAt, startedAt: nil,
      repeatEnabled: false, repeatPaused: false, repeatPausedAt: nil,
      repeatInstance: false, isDirectory: false, repeatInterval: 1, repeatUnit: .day,
      repeatStart: nil, repeatWeekdays: [], repeatMonthDays: [],
      repeatAutoAbandonEnabled: false, repeatAutoAbandonAfter: 1,
      repeatDueEnabled: false, repeatDueInterval: 1, repeatDueUnit: .day,
      repeatCycleInterval: nil, repeatCycleUnit: nil, tagIds: [], childMode: childMode,
      sort: sort, focusMinutes: 0, pomodoroCount: 0, statusBeforeDelete: nil,
      statusChangedAt: nil, createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z", recordVersion: 1, syncRevision: 0,
      directChildCount: 0, referenceCount: 0, reminderCount: 0)
  }
}
