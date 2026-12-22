// swift-tools-version: 5.9
import PackageDescription

// AGQRKit: the platform-independent half of the AirGap QR scanner. Pure Swift, Foundation only,
// so the exact code that runs on the iPhone is also compiled and unit-tested on Linux and macOS.
let package = Package(
    name: "AGQRKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "AGQRKit", targets: ["AGQRKit"]),
        .executable(name: "agqr", targets: ["agqr"]),
    ],
    targets: [
        .target(name: "AGQRKit"),
        .executableTarget(name: "agqr", dependencies: ["AGQRKit"]),
        .testTarget(name: "AGQRKitTests", dependencies: ["AGQRKit"]),
    ]
)
