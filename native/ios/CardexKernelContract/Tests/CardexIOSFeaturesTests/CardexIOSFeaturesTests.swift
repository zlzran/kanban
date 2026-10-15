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
}
