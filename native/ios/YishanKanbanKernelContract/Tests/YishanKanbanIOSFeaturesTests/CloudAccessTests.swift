@testable import YishanKanbanIOSFeatures
import YishanKanbanKernelContract
import XCTest

private actor OfflineTransport: KernelTransport {
  func open(workspacePath: String, writable: Bool) async throws {}
  func close() async {}
  func call(operation: String, request: Data) async throws -> Data { throw CancellationError() }
}

private actor TestCloud: CloudObjectStore {
  let destination: CloudDestination
  let subscription: CloudSubscription
  init(_ destination: CloudDestination, _ subscription: CloudSubscription) {
    self.destination = destination
    self.subscription = subscription
  }
  func list(prefix: String, cursor: String?, limit: Int) async throws -> CloudObjectPage {
    CloudObjectPage(keys: [], nextCursor: nil)
  }
  func get(_ key: String) async throws -> Data? { nil }
  func put(_ key: String, data: Data, ifNoneMatch: Bool) async throws {}
  func remove(_ key: String) async throws {}
}

final class CloudAccessTests: XCTestCase {
  func testIdentityAndEntitlements() {
    let s3 = CloudDestination.s3(endpoint: "", bucket: "a", prefix: "b")
    let account = CloudDestination.official(accountID: "A")
    XCTAssertTrue(s3.permitsSync(.expired))
    XCTAssertFalse(account.permitsSync(.none))
    XCTAssertFalse(account.permitsSync(.expired))
    XCTAssertTrue(account.permitsSync(.grace))
    XCTAssertTrue(account.permitsSync(.trial))
    XCTAssertFalse(CloudDestination.official(accountID: "").permitsSync(.active))
    func scope(_ destination: CloudDestination, _ epoch: UInt64) -> CloudBinding {
      CloudBinding(destination: destination, workspaceID: "w", generation: "g", epoch: epoch)
    }
    XCTAssertNotEqual(scope(s3, 0), scope(account, 0))
    XCTAssertNotEqual(scope(account, 0), scope(.official(accountID: "B"), 0))
    XCTAssertNotEqual(scope(account, 0), scope(account, 2))
    XCTAssertTrue(CloudWake.poll.checksSignalOnly)
    XCTAssertFalse(CloudWake.remoteNotification.checksSignalOnly)
    XCTAssertEqual(CloudWake.localEdit.delayNanoseconds, 300_000_000)
  }

  @MainActor func testFailedSwitchKeepsWorkingSession() async throws {
    let service = WorkspaceCloudSyncService(client: KernelClient(transport: OfflineTransport()))
    let first = TestCloud(.s3(endpoint: "", bucket: "a", prefix: ""), .none)
    try await service.activate(first) { @Sendable in }
    do {
      try await service.activate(TestCloud(.official(accountID: "A"), .expired)) { @Sendable in XCTFail() }
      XCTFail()
    } catch {}
    do {
      try await service.activate(TestCloud(.official(accountID: "B"), .active)) { @Sendable in throw CancellationError() }
      XCTFail()
    } catch is CancellationError {}
    let rows = try await service.listWorkspaces()
    XCTAssertTrue(rows.isEmpty)
  }
}

private actor ExpiringConnection {
  var calls = 0
  func current() -> Bool {
    calls += 1
    return calls == 1
  }
}
extension CloudAccessTests {
  @MainActor func testDiscardResponseAfterAccountSwitch() async throws {
    let epoch = ExpiringConnection()
    let session = CloudStoreSession(TestCloud(.official(accountID: "A"), .active)) {
      await epoch.current()
    }
    do {
      _ = try await session.get("stale")
      XCTFail("An old read must not reach the active workspace")
    } catch is CancellationError {}
    do {
      try await session.remove("other")
      XCTFail("A closed session must reject further operations")
    } catch is CancellationError {}
  }
}
