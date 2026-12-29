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

The readiness check decodes the selected provisioning profile and verifies its
App ID. Merely renaming an unrelated profile is not enough; regenerate and
download it after changing App ID capabilities.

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
`minimumSystemVersion: 13.0`, matching the native StoreKit module deployment
target, and the N-API bridge compiles as C++20.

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

Use `package.json#macAppStorePricing` as the local release plan. Keep the
Mac download free. Set the mainland China price of the Mac-only
non-consumable to CNY 168 with a 30-day CNY 128 launch price in App Store Connect.
See `build/storefronts.json` for target storefront prices in [regular, launch] order. This file does not configure the store. Display the localized price
returned by StoreKit. No subscription is required.

Free users can keep two workspaces with three non-deleted projects each,
five non-deleted user kanbans per project and three active habits per workspace.
Cards and notes are unlimited. Cloud sync and new private projects require Pro.
Keep access to existing over-limit data. When full, a confirmed import can
replace the current reference after success. Preserve all original files.

The MAS build includes a universal (Apple silicon + Intel) StoreKit 2 native
module. It verifies `Transaction.currentEntitlements` at launch, after a
purchase or restore, and when the application returns to the foreground. A
verified Mac non-consumable unlocks Pro after the encrypted cache is saved.
Purchase and restore events only request verification. Offline checks, timeouts
and unverified results preserve prior access. When online, missing entitlements
have a 24-hour grace period except for explicit restore. A verified revocation
immediately returns to free limits while keeping existing data.

Check the signed .app as well as the .pkg. The .app check verifies the ASAR
header against Info.plist and reads Electron fuses for each architecture.

`npm run build` creates `build/native/storekit-entitlement.node` automatically.
The artifact checker verifies that this module is present, signed, and contains
both `arm64` and `x86_64` architectures.

Do not put certificate passwords, `.p12` files, or provisioning profiles in
`package.json` or source control.
