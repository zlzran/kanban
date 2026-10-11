import CardexIOSFeatures
import XCTest

final class CardexIOSFeaturesTests: XCTestCase {
  func testFeatureModuleLoads() {
#if os(iOS)
    XCTAssertNotNil(CardexWorkspaceView.self)
#else
    XCTAssertNotNil(CardexWorkspaceModel.self)
#endif
  }
}
