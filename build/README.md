# Build resources

Vistask uses `build/icon.png` as its source application icon. A generated
`build/icon.icns` is also kept for macOS packaging and inspection.

## Mac App Store signing files

The MAS build expects these local provisioning profiles. They are ignored by
Git and must not be committed:

- `build/Vistask_Development.provisionprofile` — Mac App Development profile
  for local `mas-dev` testing.
- `build/Vistask_MAS.provisionprofile` — Mac App Store distribution profile.

Both profiles must use the App ID `com.seanran.vistask`. Install the matching
certificates, including their private keys, in the login keychain:

- Apple Development (or the legacy Mac Developer certificate) for `mas-dev`.
- Apple Distribution (or the legacy 3rd Party Mac Developer Application
  certificate) for the store app.
- The Mac App Store installer certificate shown by electron-builder 26 as
  `3rd Party Mac Developer Installer` for the uploadable `.pkg`.

Run `npm run check:mas -- --development` or
`npm run check:mas -- --distribution` before packaging. Then use
`npm run dist:mas:dev` for the locally installable sandbox test build and
`npm run dist:mas` for the App Store `.pkg`.

After packaging, validate the signature and embedded entitlements with:

`npm run check:mas:artifact -- "/full/path/to/Vistask.app"`

For the distribution installer, pass the generated `.pkg` to the same command.
The remaining interactive sandbox checks are listed in
`build/MAS-TEST-CHECKLIST.md`.

Do not put certificate passwords, `.p12` files, or provisioning profiles in
`package.json` or source control.
