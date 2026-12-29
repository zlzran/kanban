# YishanKanban Kernel on iOS

## Shared development workflow

Build both targets from the same checkout. The Mac HTTP server and the embedded iOS service route operations through `kernel/internal/dispatch`. The workspace implementation and migrations live in the mainline tree. The iOS framework is a build product.

1. Declare each operation in `contracts/kernel/v1/schema.json`. Use `x-operations` for HTTP operations and `x-embedded-operations` for embedded-only calls.
2. Run `npm run generate:kernel-contracts`. Swift calls use the generated `KernelOperation` enum. Only the transport sends its raw wire value.
3. Run `npm run check:kernel-contracts` to verify registrations and business parity. Add representative read or write comparisons in `kernel/mobilebridge` for shared behavior.
4. Run `npm run check:cross-platform` and rebuild with `npm run build:kernel:ios` before testing native integration. Use the disposable simulator procedure below.

The framework records a digest of the Go sources, module files, SQL and contract. A build with changing inputs leaves the previous framework in place. The app and release checks verify this digest before invoking Xcode. Rebuild after changing any of these inputs.

The iOS implementation is split into these artifacts:

- `build/ios/Mobilebridge.xcframework`: the same Go Kernel workspace/use-case code compiled for iOS device and simulator;
- `YishanKanbanKernelContract`: generated Swift `Codable` models plus an async actor client and transport protocol;
- `YishanKanbanIOSFeatures`: the first native SwiftUI vertical slice for project, kanban, paged root-card browsing, and task creation.
- `YishanKanbanIOS/YishanKanbanIOS.xcodeproj`: the runnable iPhone/iPad application. It opens a user-selected workspace in place and keeps security-scoped access for the entire session.

Build and verify:

```sh
npm run setup:kernel:ios       # one-time project-local gomobile tools
npm run generate:kernel-contracts
npm run build:kernel:ios
npm run check:kernel:ios
npm run check:kernel:ios:integration
npm run check:kernel:ios:features
npm run check:ios:note-recovery # generated editor JavaScript, save-before-close, interrupted bootstrap publication
npm run test:kernel:swift
npm run check:ios:app
npm run check:ios:release     # metadata, privacy, contracts and full app build
```

## Run the iOS app

First prepare and build the Go Kernel framework:

```sh
npm run setup:kernel:ios       # once per development machine
npm run build:kernel:ios
```

Then open `native/ios/YishanKanbanIOS/YishanKanbanIOS.xcodeproj` in Xcode, select the `YishanKanbanIOS` scheme and an iPhone or iPad simulator, and press Run. The welcome screen uses the system Files picker to select an existing `.yishankanban` or `.sqlite` workspace. The selected database is opened in place; the app does not copy, relocate, or delete it.

Choose **新建本地工作空间** to create an offline workspace, a first project, its inbox, a 待办 kanban and an optional task. A hidden staging folder is published only after the kernel can open its SQLite database. Use **切换工作空间** to return to the local list. New local workspaces have sync disabled.

The initial database schema comes from a fresh in-memory Mac workspace. After schema changes run `npm run test:contracts`, then `node scripts/generate-ios-workspace.cjs` and rebuild the mobile bridge. The cross-platform suite checks the generated SQL for drift.

### Simulator round trip

From the repository root, build the mobile framework first. The following commands use a simulator-only compilation flag, a temporary simulator and a temporary Mac workspace opened by the desktop Go Kernel. The test launches the app, creates a workspace, receives the task through a local HTTP S3 fixture, renames it on the Mac side and sends eight more tasks back. It validates the simulator database and saves two screenshots. The fixture binds only to loopback. It does not verify a hosted provider's authentication or run the Electron UI.

```sh
npm run build:kernel
npm run test:contracts
xcodebuild -project native/ios/YishanKanbanIOS/YishanKanbanIOS.xcodeproj \
  -scheme YishanKanbanIOS -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/yk-device-dev \
  SWIFT_ACTIVE_COMPILATION_CONDITIONS=YISHAN_SMOKE CODE_SIGNING_ALLOWED=NO build
node scripts/test-ios-loopback.cjs \
  /tmp/yk-device-dev/Build/Products/Debug-iphonesimulator/YishanKanbanIOS.app \
  com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro \
  com.apple.CoreSimulator.SimRuntime.iOS-18-3 /tmp/yk-loop.png
```

Append `--columns` after the screenshot path to run the hierarchy and kanban regression flow in that disposable simulator. It checks child filters, sequential/parallel execution, temporary search navigation, moving the entire kanban to a second project, undo, redo and returning to the source hierarchy. The extra code is compiled only with `YISHAN_SMOKE` for the simulator. The flow exercises model operations through the embedded Kernel. Touch interactions still require UI tests.

For the tablet layout use `com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M4-8GB` and a separate screenshot path.

### Cloud import

The welcome screen also offers **从云端导入**. Enter the same endpoint, region, bucket, prefix and test credentials configured on macOS. The app discovers published workspaces, downloads the latest verified bootstrap into Application Support, gives the restored database a new replica id, then consumes entity change packs after the bootstrap cursor. S3 credentials are stored in the device Keychain. A Mac must complete at least one S3 synchronization with the current build before an older remote workspace has a bootstrap available.

The SQLite bootstrap is only for provisioning a new device. Normal iOS/macOS synchronization remains entity-level and uses immutable change packs; the clients do not repeatedly replace each other's database files.

Bootstrap recovery publishes the database only after metadata, a durable bootstrap cursor, and attachments are ready. Failed attempts do not expose a partially provisioned database. The cursor file is consumed only after Kernel adoption succeeds; existing databases are never overwritten by a download retry.

The iOS block editor uses the shared `props` fields for headings and task checks. Failure to capture the latest WebView draft blocks normal dismissal; the user must retry or explicitly choose to discard unsaved edits.

## StoreKit and release checks

The iOS target uses its own non-consumable product identifier `com.seanran.yishankanban.ios.pro`. Create that product in App Store Connect and attach it to the iOS app before testing against the sandbox. The settings page reads the localized price through StoreKit 2, supports purchase and restore, verifies current entitlements on launch/foreground, and treats revoked transactions as free. Free mode limits a device to two remembered workspaces, three projects and three active habits per workspace, and five non-deleted user kanbans per project. Cards and notes are unlimited. Sync and new private projects require iPhone Pro; existing data is never deleted when entitlement is absent.

Run `npm run check:ios:release` before archiving. It verifies bundle/version metadata, the privacy manifest, StoreKit identifier consistency, generated Kernel contracts, SwiftUI type checking, and the unsigned simulator build. Archive/signing, App Store privacy answers, screenshots, export-compliance answers, and TestFlight review still require the matching App Store Connect account.

For a command-line compile check without code signing:

```sh
npm run check:ios:app
```

The framework exposes an explicit one-workspace `Service`. `Open` uses the selected SQLite file in place, `Close` releases it, and `Call` accepts versioned operation names with JSON generated from the shared schema. Bound operations include health, project/kanban/card reads and writes, paged Calendar/Schedule/Overdue/Important/Tag/Project Status/Search queries, Tag writes, recurrence expansion, habits, synchronization, and block-note document load/save. Platform errors are converted to stable Kernel error responses; raw SQLite errors do not cross the bridge.

`Mobilebridge.xcframework` is a static framework and is linked, not embedded. When the framework is linked, `EmbeddedKernelTransport` becomes available automatically:

```swift
let client = KernelClient(transport: EmbeddedKernelTransport())
try await client.open(workspacePath: selectedURL.path, writable: true)
let projects = try await client.listProjects()
```

The application target can construct the initial native workspace surface with:

```swift
let client = KernelClient(transport: EmbeddedKernelTransport())
let model = YishanKanbanWorkspaceModel(client: client)
YishanKanbanWorkspaceView(model: model)
  .task { await model.open(workspacePath: selectedURL.path) }
```

The SwiftUI shell owns the security-scoped URL for as long as the model is open. The feature module never copies or relocates the workspace and never receives S3 credentials; background synchronization remains a separate platform service using the same Kernel sync operations.

File-picker/security-scoped URL ownership remains in SwiftUI. The Kernel never chooses, copies, or relocates a workspace.
