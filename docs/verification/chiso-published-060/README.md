# Published Chiso 0.60.0 native evidence

Final images from actual published-package verification in disposable macOS CI, not the user's personal Mac.

- Release source: immutable `98c1aae795ea3f0d311bf97f3aaaaecfb02ec464`; packaging recovery tooling: `4b984a8bdc36a1cc763981f18a0e4f560b74ecb1`.
- Actual signed 0.53.0 → 0.60.0: https://github.com/kenotron-ms/chiso/actions/runs/47642385515 (both jobs passed).
- Actual signed 0.52.290 → 0.60.0: https://github.com/kenotron-ms/chiso/actions/runs/47642387559 (both jobs passed).
- Both retained real sessiond workspace w2/pane1; input/output marker `publishedmacpostupgradeok` passed after the legacy daemon safety gate expired.
- Installed icon exactly matches tagged bowl SHA-256 `3d999ac8e628a0473ce129aae7186d126f8b599538eade043cb139e5b620ee9b`.
- Finder's bundle filename `Muxterm` is retained for installed updater compatibility. Native display/menu and version are Chiso 0.60.0.
- Screenshots show Finder, native Settings/Dock/version and the installed icon resource. Terminal continuity is established by actual CLI/sessiond evidence in the linked jobs, not by the screenshot's different selected workspace.
- Published Android certificate matches both baselines; actual package versionCode 60000 exceeds 53000 and 52290.
