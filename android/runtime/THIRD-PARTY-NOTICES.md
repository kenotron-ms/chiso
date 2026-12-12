# Android Linux runtime inputs

The preparation script downloads fixed releases and checks SHA-256 digests.
It does not copy Podroid application code into Chiso.

- **Linux/ARM64 UML kernel and executable stub**: GPL-2.0, built by Podroid
  v1.3.0 from the ARM64 User-Mode Linux port by zalexdev. The unmodified binaries
  come from https://github.com/ExTV/Podroid/releases/tag/v1.3.0. The corresponding
  kernel source, configuration, patches, and build scripts are available at
  https://github.com/ExTV/Podroid/releases/download/v1.3.0/uml-source-32e5e10b8.tar.zst.
  Preserve this source alongside any distributed prototype binary.
- **Linux/ARM64 AVF kernel**: GPL-2.0, the unmodified Linux 7.3 kernel
  packaged as `assets/vmlinuz-virt` by the same pinned Podroid v1.3.0 release.
  Upstream source: https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-7.3.tar.xz.
  Configuration and build recipe: https://github.com/ExTV/Podroid/blob/v1.3.0/Dockerfile
  and https://github.com/ExTV/Podroid/tree/v1.3.0. Preserve the corresponding
  source, build inputs and license alongside distributed binaries.
- **HiddenApiBypass 6.1**: Apache-2.0, https://github.com/LSPosed/AndroidHiddenApiBypass.
  Used only to access the AVF system API after checking the declared permissions.
- **UML supervisor and QEMU network router**: GPL-2.0, unmodified executables
  from Podroid v1.3.0. Sources and build recipes:
  https://github.com/ExTV/Podroid/tree/v1.3.0. QEMU runs with `-M none` solely
  to connect UML's Ethernet frames to libslirp; it does not emulate a CPU.
- **libslirp**: BSD-3-Clause, from the same Podroid release. Source and build
  recipe are referenced in Podroid's Dockerfile and CREDITS.md. Preserve all
  corresponding source and license notices when distributing the runtime.
- **Debian packages and Node.js** retain their copyright and license records
  inside the guest filesystem, including /usr/share/doc and /usr/local/LICENSE.

The Android integration and guest init script are project code.

Signed release builds attach `android-runtime-sources.tar` containing the pinned
upstream kernel, native runtime build recipes, QEMU and Node source archives
listed in `source-inputs.json`. They also attach matching Debian source packages
and the Go toolchain source, plus `debian-packages.tsv` mapping installed binaries
to exact source package versions. The guest retains package copyright notices
under `/usr/share/doc`, the Node license and the Go source tree.
