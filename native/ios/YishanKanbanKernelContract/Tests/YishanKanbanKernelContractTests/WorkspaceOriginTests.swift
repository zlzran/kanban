import XCTest
import YishanKanbanKernelContract

final class WorkspaceOriginTests: XCTestCase {
  func testLabelOnlyDisambiguatesDistinctSpaces() {
    let row = ("abcdef01", "Work")
    XCTAssertEqual(WorkspaceOrigin.label(row.0, name: row.1, device: "Mac", among: [row, row]), "Work")
    let rows = [row, ("abcdef02", " ＷORK ")]
    XCTAssertEqual(WorkspaceOrigin.label(row.0, name: row.1, device: "Mac", among: rows), "Work — Mac · abcdef01")
    XCTAssertEqual(WorkspaceOrigin.label(row.0, name: row.1, device: nil, among: rows), "Work — abcdef01")
  }

  func testCollision() {
    let ids = ["abcdef01", "abcdef02", "abcdef01"]
    XCTAssertEqual(ids.map { WorkspaceOrigin.code($0, among: ids) }, ids)
    XCTAssertEqual(WorkspaceOrigin.code(ids[0], among: [ids[0], ids[0]]), "abcdef")
  }
}
