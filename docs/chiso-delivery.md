# Chiso delivery and compatibility

The canonical repository is [`kenotron-ms/chiso`](https://github.com/kenotron-ms/chiso).
GitHub redirects the previous repository URL. Contributor history is retained.
The public brand domain is `chiso.ai`; it is not an automatic migration of an
installed server's origin, saved hosts, browser storage or credentials.

## Publication surfaces

The repository's GitHub Pages configuration publishes the website, user guide
and Storybook at <https://chiso.ai/>, `/docs/` and `/storybook/`. Cloudflare provides
DNS-only apex A records pointing to GitHub Pages. Public links and canonical
metadata use the brand domain; the previous repository Pages URL redirects to it.
This website binding preserves installed application and server origins.

Current README, user/developer guides, design-system documentation, marketing
copy and Storybook publication names say Chiso. Dated designs, research, plans,
release notes and existing verification records retain their original wording
and filenames as historical evidence. Existing demonstration recordings retain
the captured interface; they are not proof of the final rebrand UI.

The source and migration inventories remain in
[chiso-source-rename.md](chiso-source-rename.md) and
[chiso-runtime-migration.md](chiso-runtime-migration.md). Run the deterministic
tracked-content and named-path inventory against the final integrated commit;
preparation counts and phase-owned dispositions are not a final residual audit.
The stricter delivery audit consumes the source inventory without changing its
replay rules, checks every retained text occurrence and named path, and refuses
a final PASS for a dirty tracked corpus, missing replacement/current-document link
or inherited M glyph:

```sh
python3 scripts/audit-chiso-delivery.py --compare 49658356c0c11ad0ff1fd265ef1f3534de16a114 \
  --output /home/ken/artifacts/chiso-rename/final-delivery-audit
```

It records exact paths, lines, columns, tokens, file hashes, reasons and old/new
file dispositions. Symlink blobs are counted once, matching Git tracked-content
search; the five saved-source/command aliases and their resolved targets are
verified separately. Active bundle self-references must use the canonical Chiso
namespace. `--allow-dirty` produces a preparation preview, never PASS.

## Downloads and Homebrew

Each supported CLI platform has both `chiso_<os>_<arch>.tar.gz` and
`muxterm_<os>_<arch>.tar.gz`. Both contain `chiso` and `muxterm` executables.
`checksums.txt` covers all eight archives: Linux amd64/arm64 and macOS
amd64/arm64. The arm64 Linux archive is built and exercised on a native runner.
Existing updaters must still be able to request the old archive and executable.

The existing Homebrew tap formula remains `kenotron-ms/tap/muxterm`, with Ruby
class `Muxterm`. An explicit tag-workflow job renders it from the published
checksum manifest, using canonical Chiso archive URLs and installing both
commands. This preserves upgrades without GoReleaser's deprecated `brews`
configuration. The renderer refuses missing platforms or malformed checksums.
GoReleaser is pinned to the version used for packaging verification. After publication,
a disposable Mac job installs the previous formula, upgrades to the newly published
formula, checks both command names and observes the actual Homebrew app/terminal
with a real browser and sessiond. This is a required release result, not a syntax-only
formula check.

The Mac app keeps `Muxterm.app` and `Muxterm-<version>-macos-arm64` distribution
filenames for installed updater continuity; menus and display names say Chiso.
The signed Android APK keeps its existing filename, package ID and certificate.
Mac artifacts have `macos-checksums.txt`; Android publication also produces
`android-checksums.txt`. Native signing and upgrade continuity must be verified
on their actual platform, as described in the migration specification.

The `Release packaging` workflow performs snapshot packaging without publication,
checks both commands in all eight archives against the manifest and checks the
rendered formula's Ruby syntax. The `Release` workflow publishes only on `v*`
tag pushes. Pages deployment on main does not itself publish a binary release.

## Final integration gates

Preparation does not authorize intermediate rename publication. Preserve the
actual source PR #762 as the final integrated merge to main. Once the final
migration handoff, current platform checks and identity gates pass, merge the
native baseline fix #764, merge delivery PR #766 into its migration branch,
then merge migration PR #763 into the source branch. Refresh each exact head,
review the resulting diff and wait for its required checks before advancing.
The resulting source PR must include the migration, delivery and native histories
before its merge to main; do not publish the source-only rename as an intermediate
application. Keep merge commits so the original phase commits remain auditable.

Before tagging, verify the integrated code with a real dev-local browser and
sessiond, harness/MCP calls, required Android/PWA and upgrade DTU evidence,
current Mac checks, final artwork and screenshots. Refresh the deterministic
residual audit with a reason for every retained occurrence and named path.
After publication, inspect the release jobs, download actual assets and verify
their checksums and supported-platform coverage. Record hosting, signing or
provider dependencies explicitly when they remain unavailable.
