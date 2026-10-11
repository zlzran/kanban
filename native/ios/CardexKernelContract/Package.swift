// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "CardexKernelContract",
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [
    .library(name: "CardexKernelContract", targets: ["CardexKernelContract"]),
    .library(name: "CardexIOSFeatures", targets: ["CardexIOSFeatures"])
  ],
  targets: [
    .target(name: "CardexKernelContract"),
    .target(name: "CardexIOSFeatures", dependencies: ["CardexKernelContract"]),
    .testTarget(name: "CardexKernelContractTests", dependencies: ["CardexKernelContract"]),
    .testTarget(name: "CardexIOSFeaturesTests", dependencies: ["CardexIOSFeatures"])
  ]
)
