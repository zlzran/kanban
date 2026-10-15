# Cardex Kernel on iOS

The iOS implementation is split into these artifacts:

- `build/ios/Mobilebridge.xcframework`: the same Go Kernel workspace/use-case code compiled for iOS device and simulator;
- `CardexKernelContract`: generated Swift `Codable` models plus an async actor client and transport protocol;
- `CardexIOSFeatures`: the first native SwiftUI vertical slice for project, kanban, paged root-card browsing, and task creation.
- `CardexIOS/CardexIOS.xcodeproj`: the runnable iPhone/iPad application. It opens a user-selected workspace in place and keeps security-scoped access for the entire session.

Build and verify:

```sh
npm run setup:kernel:ios       # one-time project-local gomobile tools
npm run generate:kernel-contracts
npm run build:kernel:ios
npm run check:kernel:ios
npm run check:kernel:ios:integration
npm run check:kernel:ios:features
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

Then open `native/ios/CardexIOS/CardexIOS.xcodeproj` in Xcode, select the `CardexIOS` scheme and an iPhone or iPad simulator, and press Run. The welcome screen uses the system Files picker to select an existing `.vistask` or `.sqlite` workspace. The selected database is opened in place; the app does not copy, relocate, or delete it.

The welcome screen also offers **从 S3 拉取工作空间**. Enter the same endpoint, region, bucket, prefix and test credentials configured on macOS. The app discovers published workspaces, downloads the latest verified bootstrap into Application Support, gives the restored database a new replica id, then consumes entity change packs after the bootstrap cursor. S3 credentials are stored in the device Keychain. A Mac must complete at least one S3 synchronization with the current build before an older remote workspace has a bootstrap available.

The SQLite bootstrap is only for provisioning a new device. Normal iOS/macOS synchronization remains entity-level and uses immutable change packs; the clients do not repeatedly replace each other's database files.

## iCloud / CloudKit sync

The Apple-native transport uses the private CloudKit database in
`iCloud.com.seanran.vistask.sync`. Enable iCloud/CloudKit for the iOS App ID
`com.seanran.vistask`, attach that container in Apple Developer, and refresh
the Xcode provisioning profile before running on a device. The CloudKit
transport uses the same immutable Kernel change packs as S3; it does not open
or upload the live SQLite database. Workspace catalog records and payloads are
stored in the user's private database, so different Apple IDs are isolated by
CloudKit.

The iOS sync screen supports both providers. Selecting **iCloud** uses the
current Apple ID and does not ask the user for credentials. A remote workspace
must first have a bootstrap snapshot published by the Mac. After import, iOS
and macOS exchange the same immutable Kernel entity change packs; the snapshot
is not used to replace the live local SQLite database during normal sync.

CloudKit workspace zones install silent subscriptions. The iOS target registers
for remote notifications and enables the `remote-notification` background mode;
only the currently open matching workspace is synchronized when a push arrives.
Debug builds request the development APNs entitlement and Release builds request
production. Enable both **iCloud/CloudKit** and **Push Notifications** for the App
ID, then regenerate the development and distribution provisioning profiles.

The selected transport is bound per local workspace after its first successful
sync. Opening that workspace restores the bound provider automatically. The UI
does not permit changing an already-bound workspace directly between S3 and
iCloud because acknowledged change history cannot be copied safely by merely
changing credentials; that requires a separate, explicit migration workflow.

## StoreKit and release checks

The iOS target uses the same non-consumable product identifier as macOS: `com.seanran.vistask.pro`. Create that product in App Store Connect and attach it to the iOS app before testing against the sandbox. The settings page reads the localized price through StoreKit 2, supports purchase and restore, verifies current entitlements on launch/foreground, and treats revoked transactions as free. Free mode limits a device to two remembered workspaces, three projects per workspace, and 100 non-generated cards per project; existing data is never deleted when entitlement is absent.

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
let model = CardexWorkspaceModel(client: client)
CardexWorkspaceView(model: model)
  .task { await model.open(workspacePath: selectedURL.path) }
```

The SwiftUI shell owns the security-scoped URL for as long as the model is open. The feature module never copies or relocates the workspace and never receives S3 credentials; background synchronization remains a separate platform service using the same Kernel sync operations.

File-picker/security-scoped URL ownership remains in SwiftUI. The Kernel never chooses, copies, or relocates a workspace.
