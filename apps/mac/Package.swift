// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Clicksy",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "ClicksyKit"),
        .executableTarget(name: "Clicksy", dependencies: ["ClicksyKit"]),
        .testTarget(name: "ClicksyKitTests", dependencies: ["ClicksyKit"]),
    ]
)
