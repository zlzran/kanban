@testable import YishanKanbanIOSFeatures
import XCTest

final class SyncPollingTests: XCTestCase {
  func testSyncFeedbackDistinguishesFailuresWithoutExposingRawErrors() {
    let offline = SyncFailureMessage.describe(URLError(.notConnectedToInternet))
    let timeout = SyncFailureMessage.describe(URLError(.timedOut))
    XCTAssertNotEqual(offline, timeout)
    XCTAssertEqual(SyncFailureMessage.describe(YishanKanbanS3SyncError.accessDenied),
      YishanKanbanS3SyncError.accessDenied.errorDescription)
    let raw = NSError(domain: "storage", code: 1, userInfo: [NSLocalizedDescriptionKey: "secret-path"])
    XCTAssertFalse(SyncFailureMessage.describe(raw).contains("secret-path"))
  }

  func testRemoteBurstTakesPriorityOverIdle() {
    XCTAssertEqual(SyncPollInterval.seconds(now: 119, lastActivity: 0, fastUntil: 0), 3)
    XCTAssertEqual(SyncPollInterval.seconds(now: 120, lastActivity: 0, fastUntil: 0), 5)
    XCTAssertEqual(SyncPollInterval.seconds(now: 149, lastActivity: 0, fastUntil: 150), 2)
    XCTAssertEqual(SyncPollInterval.seconds(now: 150, lastActivity: 0, fastUntil: 150), 5)
  }

  func testSignalIsScopedToStoreAndWorkspaceAndExpires() {
    let first = NSObject(), other = NSObject()
    typealias Sample = YishanKanbanS3SyncService.SignalSample
    let old = Sample(store: ObjectIdentifier(first), key: "a", bytes: nil, time: 1)
    func same(_ store: NSObject, _ key: String, _ time: TimeInterval, _ bytes: Data? = nil) -> Bool {
      Sample(store: ObjectIdentifier(store), key: key, bytes: bytes, time: time).unchanged(since: old)
    }
    XCTAssertTrue(same(first, "a", 300))
    XCTAssertFalse(same(first, "a", 301))
    XCTAssertFalse(same(first, "b", 2))
    XCTAssertFalse(same(other, "a", 2))
    XCTAssertFalse(same(first, "a", 2, Data("new".utf8)))
  }
}
