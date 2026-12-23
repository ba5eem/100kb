// swift-tools-version: 5.9
import PackageDescription

// Lux for the iPhone app: the reader of still pictures in core/, the same one the scanner page uses as WebAssembly, and what the app
// needs around it that can be tested without a phone.
let package = Package(
    name: "Lux",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "Lux", targets: ["Lux"]),
    ],
    dependencies: [
        .package(path: "../ios/AGQRKit"), // the envelope: name, type, SHA-256 and content
    ],
    targets: [
        .target(
            name: "CLux",
            path: "core",
            exclude: ["build-wasm.sh", "lux.wasm"],
            sources: ["lux.c"],
            publicHeadersPath: "include",
            // In every configuration: without optimisation one photo takes minutes. Flags of this kind are allowed in a package
            // that is used from a folder, as the app does.
            cSettings: [.unsafeFlags(["-O3", "-ffast-math"])]
        ),
        .target(
            name: "Lux",
            dependencies: ["CLux", .product(name: "AGQRKit", package: "AGQRKit")],
            path: "swift/Lux"
        ),
        .testTarget(
            name: "LuxTests",
            dependencies: ["Lux", "CLux", .product(name: "AGQRKit", package: "AGQRKit")],
            path: "swift/LuxTests"
        ),
    ]
)
