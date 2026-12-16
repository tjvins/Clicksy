// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Clicksy",
    platforms: [.macOS(.v14)],
    targets: [
        // FoundationModels (Full Jarvis) exists from macOS 26 only, so it is weak-linked and the app still opens on 14
        .target(name: "ClicksyKit", linkerSettings: [.unsafeFlags(["-Xlinker", "-weak_framework", "-Xlinker", "FoundationModels"])]),
        .executableTarget(name: "Clicksy", dependencies: ["ClicksyKit"], linkerSettings: [.unsafeFlags(["-Xlinker", "-weak_framework", "-Xlinker", "FoundationModels"])]),
        .testTarget(name: "ClicksyKitTests", dependencies: ["ClicksyKit"]),
    ]
)
