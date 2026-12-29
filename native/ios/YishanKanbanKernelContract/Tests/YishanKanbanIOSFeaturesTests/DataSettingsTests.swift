import XCTest
@testable import YishanKanbanIOSFeatures

final class DataSettingsTests: XCTestCase {
  func testNewerListWinsAndDismissalInvalidatesOutstandingReads() {
    var load = WorkspaceListLoad()
    let old = load.begin()
    let latest = load.begin()
    XCTAssertFalse(load.finish(old, success: false))
    XCTAssertEqual(load.phase, .loading)
    XCTAssertTrue(load.finish(latest, success: true))
    XCTAssertFalse(load.finish(old, success: true))
    XCTAssertEqual(load.phase, .ready)
    let dismissed = load.begin()
    load = WorkspaceListLoad()
    XCTAssertFalse(load.finish(dismissed, success: true))
    XCTAssertEqual(load.phase, .idle)
  }

  func testFailedListStopsLoadingAndCanRetry() {
    var load = WorkspaceListLoad()
    let first = load.begin()
    XCTAssertTrue(load.finish(first, success: false))
    XCTAssertEqual(load.phase, .failed)
    let retry = load.begin()
    XCTAssertTrue(load.finish(retry, success: true))
    XCTAssertEqual(load.phase, .ready)
  }

  func testRejectBlankRequiredFieldsWithoutTrimmingCredentialBytes() {
    let settings = YishanKanbanS3Settings(bucket: "demo", accessKeyId: "key", secretAccessKey: " secret ")
    XCTAssertTrue(settings.hasRequiredFields)
    XCTAssertEqual(settings.secretAccessKey, " secret ")
    for field in [\YishanKanbanS3Settings.region, \.bucket, \.accessKeyId, \.secretAccessKey] {
      var invalid = settings
      invalid[keyPath: field] = " \t\n　"
      XCTAssertFalse(invalid.hasRequiredFields)
    }
  }
}

final class SettingsEdgeGestureTests: XCTestCase {
  func testPauseThenMovementSwitchesBeforeReleaseInBothDirections() {
    for direction in [-1, 1] {
      var gesture = SettingsEdgeGesture()
      func drag(_ distance: CGFloat, _ time: Double, edge: Bool = true) -> Bool {
        gesture.move(CGPoint(x: 0, y: -CGFloat(direction) * distance),
                     direction: direction, atEdge: edge, time: time)
      }
      XCTAssertFalse(drag(15, 0, edge: false))
      XCTAssertFalse(drag(50, 0.3))
      XCTAssertFalse(drag(100, 0.4))
      XCTAssertFalse(drag(101, 0.65))
      XCTAssertFalse(drag(115, 0.68))
      XCTAssertTrue(drag(130, 0.71))
      XCTAssertFalse(drag(180, 0.75))
      XCTAssertFalse(drag(220, 0.8))
      XCTAssertTrue(drag(250, 1.05))
    }
  }

  func testContinuousMovementReversalAndHorizontalDragDoNotSwitch() {
    var gesture = SettingsEdgeGesture()
    for i in 1...40 {
      XCTAssertFalse(gesture.move(CGPoint(x: 0, y: -i * 8), direction: 1,
                                  atEdge: true, time: Double(i) / 60))
    }
    XCTAssertFalse(gesture.move(CGPoint(x: 0, y: -280), direction: 1, atEdge: true, time: 1))
    XCTAssertFalse(gesture.move(CGPoint(x: 400, y: -330), direction: 1, atEdge: true, time: 1.5))
    XCTAssertFalse(gesture.move(CGPoint(x: 0, y: -400), direction: 1, atEdge: false, time: 2))
  }

  func testDataChildrenPrecedeSectionChangeInBothDirectionsWithoutWrapping() {
    let counts = [3, 1, 1, 1, 1, 1]
    let order = [(0,0), (0,1), (0,2), (1,0), (2,0), (3,0), (4,0), (5,0)]
      .map { SettingsPagePosition(section: $0.0, child: $0.1) }
    for (first, second) in zip(order, order.dropFirst()) {
      XCTAssertEqual(first.next(1, counts: counts), second)
      XCTAssertEqual(second.next(-1, counts: counts), first)
    }
    XCTAssertNil(order.first?.next(-1, counts: counts))
    XCTAssertNil(order.last?.next(1, counts: counts))
  }
}
