// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "YishanKanbanKernelContract",
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [
    .library(name: "YishanKanbanKernelContract", targets: ["YishanKanbanKernelContract"]),
    .library(name: "YishanKanbanIOSFeatures", targets: ["YishanKanbanIOSFeatures"])
  ],
  targets: [
    .target(name: "YishanKanbanKernelContract"),
    .target(name: "YishanKanbanIOSFeatures", dependencies: ["YishanKanbanKernelContract"]),
    .testTarget(name: "YishanKanbanKernelContractTests", dependencies: ["YishanKanbanKernelContract"]),
    .testTarget(name: "YishanKanbanIOSFeaturesTests", dependencies: ["YishanKanbanIOSFeatures"])
  ]
)
