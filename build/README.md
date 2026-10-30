# Build resources

YishanKanban uses `build/icon.png` as its source application icon. A generated
`build/icon.icns` is also kept for macOS packaging and inspection.

## Mac App Store signing files

The MAS build expects these local provisioning profiles. They are ignored by
Git and must not be committed:

- `build/YishanKanban_Development.provisionprofile` — Mac App Development profile
  for local `mas-dev` testing.
- `build/YishanKanban_MAS.provisionprofile` — Mac App Store distribution profile.

Both profiles must use the App ID `com.seanran.yishankanban`. Install the matching
certificates, including their private keys, in the login keychain:

- Apple Development (or the legacy Mac Developer certificate) for `mas-dev`.
- Apple Distribution (or the legacy 3rd Party Mac Developer Application
  certificate) for the store app.
- The Mac App Store installer certificate shown by electron-builder 26 as
  `3rd Party Mac Developer Installer` for the uploadable `.pkg`.

The App ID must also enable **iCloud / CloudKit** and include the container
`iCloud.com.seanran.yishankanban.sync`. After enabling it, regenerate both profiles;
an older profile without this container cannot sign the current app. The Mac
build loads CloudKit through `build/native/cloudkit-sync.node`, so the request
runs inside the entitled app process rather than an independently signed child
executable.

The readiness check decodes the selected provisioning profile and verifies its
App ID and CloudKit entitlements. Merely renaming an older profile is not
enough; regenerate and download it after changing App ID capabilities.

The main MAS entitlement also enables outgoing network connections. This is
required for user-configured S3 synchronization and other client-side network
requests while App Sandbox is active.

`build/PrivacyInfo.xcprivacy` is copied to
`YishanKanban.app/Contents/Resources/PrivacyInfo.xcprivacy`. It declares that the
app does not track users or collect data for the developer. Revisit this
declaration before release if analytics, crash reporting, a developer-operated
sync service, or another data-collecting SDK is added.

`build.buildVersion` in `package.json` is the Mac `CFBundleVersion`. Keep the
marketing `version` and this upload build number separate, and increment the
integer build number before every App Store Connect upload.

Run `npm run bump:mas:build` to increment it, or
`npm run bump:mas:build -- 25` to set a specific larger build number. The
distribution command builds a Universal (`arm64` + `x64`) Mac App Store app;
the local `mas-dev` command continues to build only the current architecture
for faster sandbox testing.

Electron 44 requires macOS 13 or later. The package metadata declares
`minimumSystemVersion: 13.0`, matching the native StoreKit and CloudKit module
deployment target, and both N-API bridges compile as C++20.

Run `npm run check:mas -- --development` or
`npm run check:mas -- --distribution` before packaging. Then use
`npm run dist:mas:dev` for the locally installable sandbox test build and
`npm run dist:mas` for the App Store `.pkg`.

After packaging, validate the signature and embedded entitlements with:

`npm run check:mas:artifact -- "/full/path/to/YishanKanban.app"`

For the distribution installer, pass the generated `.pkg` to the same command.
The remaining interactive sandbox checks are listed in
`build/MAS-TEST-CHECKLIST.md`.

## Mac App Store in-app purchase

Create one **Non-Consumable** in-app purchase in App Store Connect with the
exact product ID `com.seanran.yishankanban.pro`. This is the lifetime Pro unlock.
The first in-app purchase must be submitted together with an app version.

The free edition allows two workspaces, three non-deleted projects in each
workspace, and 100 non-deleted user-created cards in each project. Generated
recurring instances and Inbox cards do not consume a project card allowance.
Existing imported data is never deleted when it exceeds an allowance.
Workspace allowances use a separate registry of workspace IDs. Moving a
workspace folder outside the application directory does not release its slot,
and moving the same folder back does not consume a second slot. Existing
workspaces discovered during an upgrade are added to the registry without
deleting or hiding them. On macOS the registry is encrypted with the system
safe-storage service. A slot is released only through the confirmed “Delete
workspace” action in Settings; deleting a workspace permanently removes its
projects, boards, cards, and attachments, and at least one workspace must
always remain.

The MAS build includes a universal (Apple silicon + Intel) StoreKit 2 native
module. It verifies `Transaction.currentEntitlements` at launch, after a
purchase or restore, and when the application returns to the foreground. A
verified entitlement unlocks Pro. If Apple stops returning a previously
verified entitlement, YishanKanban keeps the last state for a 24-hour grace period
and then returns to the free limits. An explicit “Restore purchases” check does
not use this grace period. A refund or revocation never deletes existing data;
it only prevents creating items beyond the free limits.

`npm run build` creates `build/native/storekit-entitlement.node` automatically.
The artifact checker verifies that this module is present, signed, and contains
both `arm64` and `x86_64` architectures.

The same checks are applied to the universal CloudKit native module, and to the
CloudKit container/service entitlements embedded in the signed application.

Do not put certificate passwords, `.p12` files, or provisioning profiles in
`package.json` or source control.
