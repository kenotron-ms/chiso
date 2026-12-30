#!/usr/bin/env python3
"""Classify tracked legacy text and paths without changing the source replay.

Writes detailed evidence outside the repository. A final PASS requires a clean
tracked corpus, explicit dispositions and resolved visible artwork. This audit
checks naming only; platform/runtime/release gates remain separate evidence.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
import pathlib
import re
import subprocess
from urllib.parse import unquote, urlsplit

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('chiso_source_rename', ROOT / 'scripts/rename-chiso.py')
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)

# Actual Git symlink blobs and resolved source graphs are separate evidence.
LEGACY_SOURCE_ALIASES = {
    'behaviors/muxterm.yaml': ('chiso.yaml', 'Published behavior include path for saved legacy bundle registrations.'),
    'agents/muxterm-expert.md': ('chiso-expert.md', 'Published expert-agent source path for saved legacy includes.'),
    'context/muxterm-awareness.md': ('chiso-awareness.md', 'Published awareness-context source path for saved legacy includes.'),
    'cmd/muxterm': ('chiso', 'Legacy Go command entry point for existing build callers.'),
    'modules/hooks-muxterm-session': ('hooks-chiso-session', 'Legacy hook source subdirectory for cached and saved bundle registrations.'),
}
ACTIVE_BUNDLE_SOURCES = {'bundle.md', 'behaviors/chiso.yaml', 'agents/chiso-expert.md', 'context/chiso-awareness.md'}

HISTORICAL = {
    'docs/designs/': 'Historical dated design/proposal and its original identifiers; preserved for design history, not current setup guidance.',
    'docs/design/': 'Historical design/proposal and its original identifiers; preserved for design history, not current setup guidance.',
    'docs/plans/': 'Historical implementation plan or associated mockup; original commands, paths and evidence remain attributable.',
    'docs/verification/': 'Existing verification record/capture; preserves the exact interface, command and identity observed at the time.',
    'docs/research/': 'Historical investigation or experiment; original identifiers preserve the recorded observation.',
    'docs/evidence/': 'Recorded historical process/argv evidence; altering identifiers would falsify the captured result.',
    'docs/superpowers/': 'Dated design specification and historical plan; preserve its original source context.',
    'docs/decisions/': 'Dated architectural decision; preserves historical terminology and original integration contracts.',
    'docs/muxterm-app-design/': 'Archived cross-client layout investigation; filename and original application references preserve its history.',
    'site/video/': 'Existing demonstration recording/provenance; original capture names are retained and are not final-brand verification.',
}
EXACT = {
    'AGENTS.md': 'Operator safety rules name the real installed production units, paths and binaries; renaming these instructions could target the wrong service.',
    'LICENSE': 'Original copyright attribution and account ownership are preserved.',
    'scripts/rename-chiso.py': 'Reproducible source transformation and inventory explicitly name the legacy values being renamed or retained.',
    'scripts/audit-chiso-delivery.py': 'Final residual classification explicitly names legacy identities and the policies explaining their retention.',
    'docs/chiso-source-rename.md': 'Source migration specification records original identifiers, baseline counts and compatibility boundaries.',
    'docs/chiso-runtime-migration.md': 'Runtime migration/recovery specification documents exact old paths, wire names, native IDs and rollback contracts.',
    'docs/chiso-delivery.md': 'Delivery specification documents retained distribution/formula/native identities and historical-record policy.',
    'docs/RELEASE_NOTES_sessiond_cutover.md': 'Historical release notes preserve the names and commands used for the sessiond cutover.',
    'docs/handoff.md': 'Historical implementation handoff preserves the state and identifiers handed to its original successor.',
    'cmd/muxterm': 'Legacy Go command source alias preserves existing build callers; canonical implementation is cmd/chiso.',
    'modules/hooks-muxterm-session': 'Legacy cached Amplifier source-directory alias resolves to the canonical hooks-chiso-session module.',
}


# These are identifier spans, not permissions for their containing line/file.
# A second plain brand word on the same line remains unclassified.
# The source phase kept this doc path until the delivery phase renamed it.
DELIVERY_COMPAT = re.compile(source.COMPAT.pattern.replace(r'docs/muxterm-client-protocol\.md|', ''))
TOKEN_RULES = [
    (DELIVERY_COMPAT, 'Exact legacy environment, stored preference, auth/wire, native bridge or installed-domain contract retained for older clients and rollback.'),
    (re.compile(r'Muxterm\.(?:app|icns)|Muxterm-[A-Za-z0-9_${}#.*+-]+\.(?:zip|dmg|apk|png)|muxterm_(?:linux|darwin)_[a-z0-9_*]+(?:\.tar\.gz)?'), 'Existing published native/CLI archive or app/icon filename remains discoverable by installed updaters.'),
    (re.compile(r'muxterm-(?:server|android|linux-arm64|macos-arm64|published|browser-captures|home)(?:[-_.][A-Za-z0-9*]+)*'), 'Exact native executable, signing alias or shared release/rehearsal artifact name remains consumed by the existing installer/verifier.'),
    (re.compile(r'io[./]ampbox[./]muxterm(?:[.]desktop)?|MuxtermCarAppService'), 'Existing Android installed namespace/component/native class identity remains aligned with the upgrade-compatible application package.'),
    (re.compile(r'(?:hooks-)?muxterm-session|muxterm-agent'), 'External agent/hook distribution or cached source entry point keeps its published compatibility name.'),
]
# Capture groups narrow a surrounding-context rule to the actual identity.
CONTEXT_RULES = [
    (re.compile(r'\^\((?P<legacy>MUXTERM)\|CHISO\)_'), 'Legacy environment-family prefix is rewritten with its canonical counterpart so inherited child bridge variables are cleared or paired consistently.'),
    (re.compile(r'join\(instanceDataHome\(\), ["\x27](?P<legacy>muxterm)["\x27]'), 'Exact legacy SDK chat data segment follows the instance-owned data root so existing chats, connections and receipts remain shared.'),
    (re.compile(r'(?:filepath\.)?[Jj]oin\([^\n)]*?["\x27](?P<legacy>muxterm)["\x27]'), 'Existing on-disk root segment preserves shared state and rollback directory discovery.'),
    (re.compile(r'(?:[/\\]|\b)(?P<legacy>muxterm)(?=/(?:sdk-chat|agent-sessions|session-state|sessiond|server|github-release|chat|config|remote|keys|work|attachments))'), 'Existing on-disk or documented discovery path continues to reach shared persisted state.'),
    (re.compile(r'kenotron-ms/tap/(?P<legacy>muxterm)\b'), 'Existing Homebrew formula name remains the update identity for installed users.'),
    (re.compile(r'Contents/MacOS/(?P<legacy>muxterm)\b'), 'Installed native bundle executable filename must continue matching signed bundle/updater layout.'),
    (re.compile(r'CFBundleExecutable</key><string>(?P<legacy>muxterm)</string>'), 'Mac bundle executable key retains the installed executable filename.'),
    (re.compile(r'findProperty\("(?P<legacy>muxterm(?:Url|Version|VersionCode))"\)'), 'Legacy Android Gradle property is still accepted as a fallback to the canonical property.'),
    (re.compile(r'(?:const val TAG|TAG|tag)\s*=\s*["\x27](?P<legacy>muxterm)["\x27]'), 'Existing native diagnostic log tag remains usable by documented troubleshooting commands.'),
]
# Only specifications/history may use file-wide policy. Runtime consumers,
# workflows and package configuration must match an identifier span above.
SPECIFICATION_FILES = {
    'AGENTS.md', 'LICENSE', 'scripts/rename-chiso.py', 'scripts/audit-chiso-delivery.py',
    'docs/chiso-source-rename.md', 'docs/chiso-runtime-migration.md', 'docs/chiso-delivery.md',
    'docs/RELEASE_NOTES_sessiond_cutover.md', 'docs/handoff.md',
}


TOKEN_RULES += [
    (re.compile(r'X-Muxterm-|muxterm[.]desktop:|muxtermCompanionToken|muxtermBrowserResult|__muxterm\b|Open(?:Remote)?MuxtermWindow|OpenMuxtermBrowser'), 'Exact exported native/HTTP bridge or observation identity remains accepted by installed clients.'),
    (re.compile(r'muxterm-(?:web|mcp)\b|muxterm_wrapper\b|muxterm_wrapper[.]xml'), 'Existing OAuth client or Android preference-store identity preserves authentication and saved settings.'),
    (re.compile(r'muxterm-(?:car|notify)\b|muxterm-(?:quit-(?:app|sessiond)|browser-control|mac-(?:release-http|auto-sessiond))[^\s"\x27/]*'), 'Existing native diagnostic tag or verifier log filename remains usable by its troubleshooting consumer.'),
    (re.compile(r'older-muxterm\b|Formula/muxterm[.]rb|Muxterm[.]zip|Muxterm-(?=["\x27])|muxterm_(?=[${"\x27])'), 'Exact legacy formula, archive prefix or older-client fixture filename is part of distribution/upgrade compatibility.'),
    (re.compile(r'(?<=/)muxterm(?=[/"\x27`.,\s})]|$)'), 'Exact installed command/source path or persisted root segment remains discoverable by legacy consumers.'),
    (re.compile(r'muxterm-%d|muxterm-\{os[.]getuid\(\)\}'), 'Per-user legacy fallback runtime directory remains shared with existing daemons.'),
    (re.compile(r'mcp_muxterm_fleet_status\b'), 'Existing Android transcript fixture retains an old MCP tool name so historical activity rows remain recognized.'),
]
CONTEXT_RULES += [
    (re.compile(r'/\s*["\x27](?P<legacy>muxterm)["\x27]'), 'Exact path segment retains shared disk state and rollback aliases.'),
    (re.compile(r'(?P<legacy>muxterm)(?=[.]desktop:)'), 'Native webkit message prefix remains an installed bridge protocol.'),
    (re.compile(r'(?P<legacy>mux-app)(?=[>\s{])'), 'Legacy frontend root selector remains accepted during mixed-version native startup.'),
    (re.compile(r'# (?:>>>|<<<) (?P<legacy>muxterm) remote:'), 'Existing SSH config block delimiters keep prior remote entries editable without duplication.'),
    (re.compile(r'HasPrefix\((?:segment|harness),\s*"(?P<legacy>muxterm-?)"'), 'Legacy transcript or harness prefix remains recognized for historical sessions.'),
    (re.compile(r'(?:const val TAG|TAG|tag)\s*=\s*["\x27](?P<legacy>muxterm(?:-car|-notify)?)["\x27]'), 'Exact native diagnostic log tag preserves troubleshooting commands.'),
]
SCOPED_RULES = {
    'behaviors/chiso.yaml': [r'(?:command -v|exec) (?P<legacy>muxterm)\b', r'Chiso or legacy (?P<legacy>muxterm) command not found'],
    'internal/transport/ssh/provision.go': [r'command -v chiso \|\| command -v (?P<legacy>muxterm)\b'],
    'internal/transport/ssh/ssh.go': [
        r'Empty resolves chiso first, then the legacy (?P<legacy>muxterm) command through a login shell[.]',
        r'(?:command -v|exec) (?P<legacy>muxterm)\b',
        r'chiso or legacy (?P<legacy>muxterm) command not found',
    ],
    'tools/verify-chiso-ssh-compat/main.go': [r'os[.]Args\[1\] != "chiso" && os[.]Args\[1\] != "(?P<legacy>muxterm)"'],
    'tools/verify-chiso-launchd-migration.py': [r"'chiso',\s*'(?P<legacy>muxterm)'", r"'(?P<legacy>muxterm-)'\+str\(os[.]getuid\(\)\)"],
    'desktop/bridge.go': [r'GetByName\("(?P<legacy>muxterm)"', r'window[.]Name\(\) != "(?P<legacy>muxterm)"'],
    'desktop/browser_darwin.go': [r'GetByName\("(?P<legacy>muxterm)"'],
    'desktop/companion.go': [r'GetByName\("(?P<legacy>muxterm)"', r'Name:\s*"(?P<legacy>muxterm)", Title: "Chiso"'],
    'install.sh': [r'ARCHIVE_BINARY=(?P<legacy>muxterm)\b', r'for unit in (?P<legacy>muxterm) ', r'for executable in chiso (?P<legacy>muxterm);', r'\$TARBALL" (?P<legacy>muxterm) ', r'Archive contains neither a chiso nor (?P<legacy>muxterm) executable'],
    '.github/workflows/linux-arm64.yml': [r'\.tar\.gz chiso (?P<legacy>muxterm) ', r'\.tar\.gz" (?P<legacy>muxterm) >'],
    '.github/workflows/release-preflight.yml': [r'for name in chiso (?P<legacy>muxterm);', r'grep -x (?P<legacy>muxterm)$'],
    '.github/workflows/release.yml': [r'android/(?P<legacy>Muxterm)-'],
    'internal/deploy/ssh.go': [r'for unit in (?P<legacy>muxterm) ', r'(?:family|alias_family)=(?P<legacy>muxterm)\b', r'"\$family" = (?P<legacy>muxterm) ', r'[.]?(?P<legacy>muxterm)-alias', r'/etc/systemd/system/(?P<legacy>muxterm)\$suffix'],
    'internal/service/commander.go': [r'(?:family|current)\s*(?:==|=)\s*"(?P<legacy>muxterm)"'],
    'internal/identity/paths.go': [r'"chiso", "(?P<legacy>muxterm)"'],
    'internal/update/apply.go': [r'name != "(?P<legacy>muxterm)"'],
    'internal/amplifierchat/sidecar/main.py': [r'(?P<legacy>muxterm)-\{os.getuid\(\)\}'],
    'modules/hooks-chiso-session/amplifier_module_hooks_chiso_session/state.py': [r'(?P<legacy>muxterm)-\{os.getuid\(\)\}'],
    'scripts/verify-arm64-self-update.py': [r'\("(?P<legacy>muxterm) "', r'"(?P<legacy>muxterm) " \+ TARGET_VERSION'],
    'tools/verify-chiso-android-upgrade.py': [r'log.tag[.](?P<legacy>muxterm)', r'\x27(?P<legacy>Muxterm):V\x27'],
    'tools/verify-chiso-runtime-migration.py': [
        r'\x27(?P<legacy>muxterm)\x27',
        r'; (?P<legacy>muxterm) version\b',
        r'command -v (?P<legacy>muxterm)\b',
        r"identity_lines\[0\]!='(?P<legacy>muxterm) 0[.]1[.]190 \(MCP: stdio\)'",
    ],
}


# Runtime and distribution migration uses exact old values. Keep each rule
# scoped to its reader, writer or upgrade fixture rather than exempting files.
for migration_path, migration_patterns in {
    'internal/identity/paths_test.go': [r'["\x27](?P<legacy>muxterm)["\x27]'],
    'internal/mcp/tools_feedback.go': [r'(?P<legacy>muxterm)_feedback'],
    'internal/server/sdk_work_github.go': [r'(?P<legacy>muxterm)%3Awork'],
    'internal/sessiond/agent_catalog.go': [r'Base\(executable\) == "(?P<legacy>muxterm)"'],
    'internal/update/homebrew.go': [r'b.formula != "(?P<legacy>muxterm)"'],
    'sdk-chat/README.md': [r'legacy `(?P<legacy>muxterm)`', r'installed `(?P<legacy>muxterm) mcp`'],
    'sdk-chat/unified-stream.mjs': [r"[\"'](?P<legacy>muxterm)[\"']",r'(?:command -v|exec) (?P<legacy>muxterm)\b',r'legacy (?P<legacy>muxterm) (?:command|connector)',r'servers[.](?P<legacy>muxterm)',r'named (?P<legacy>muxterm)'],
    'tools/observe-chiso-android-webview.py': [r'(?P<legacy>(?:muxterm|mux)-(?:app|sdk-chat))'],
    'tools/verify-chiso-runtime-migration.py': [r'(?P<legacy>(?:muxterm|mux)-(?:app|sdk-chat))'],
    'web/src/lib/browser-storage.ts': [r'\^(?P<legacy>muxterm)',r'chiso\|(?P<legacy>muxterm)\):notifications:v2'],
    'sdk-chat/user-mcp.mjs': [r'\(CHISO\|(?P<legacy>MUXTERM)\)_'],
    'web/scripts/common-mcp-fixture.mjs': [r'\(CHISO\|(?P<legacy>MUXTERM)\)_'],
    'web/scripts/verify-common-mcp.mjs': [r'mcp__(?P<legacy>muxterm)_session'],
}.items():
    SCOPED_RULES.setdefault(migration_path, []).extend(migration_patterns)
SCOPED_RULES.setdefault('.github/workflows/verify-homebrew.yml', []).extend([
    r'(?P<legacy>muxterm) version',r'brew uninstall (?P<legacy>muxterm)',
])


def reason(path, text, column=1, token='', named=False, lineno=None):
    if path in SPECIFICATION_FILES:
        return EXACT[path]
    for prefix, why in HISTORICAL.items():
        if path.startswith(prefix):
            return why
    if path == 'android/README.md':
        content = (ROOT / path).read_text().split('## Historical verification, before the Chiso rename', 1)
        if len(content) == 2 and lineno is not None and lineno > len(content[0].splitlines())+1:
            return 'Historical pre-rebrand Android probe result; retains the exact observed interface and diagnostic commands.'
    if named:
        if path in LEGACY_SOURCE_ALIASES:
            return LEGACY_SOURCE_ALIASES[path][1]
        if path in ['cmd/muxterm', 'modules/hooks-muxterm-session']:
            return EXACT[path]
        if re.fullmatch(r'desktop/build/Muxterm(?:-1024\.png|\.icns)', path):
            return 'Installed Mac icon resource filename remains referenced by bundle packaging and signing; actual artwork is separately verified.'
    start, end = column-1, column-1+len(token)
    for match in re.finditer(r'Muxterm(?:WebView|ChromeClient|Session)\b', text):
        if match.start() <= start and end <= match.end():
            return 'UNCLASSIFIED-private-Android-helper'
    if path in ACTIVE_BUNDLE_SOURCES:
        for match in re.finditer(r'muxterm:', text, re.I):
            if match.start() <= start and end <= match.end():
                return 'UNCLASSIFIED-active-self-namespace'
    selectors = {
        'tools/observe-chiso-android-webview.py': r"querySelector\('chiso-app,(?P<legacy>mux-app)'\)",
        'tools/verify-chiso-launchd-migration.py': r"expected_root = '(?P<legacy>mux-app)' if stage in ",
    }
    if path in selectors:
        for match in re.finditer(selectors[path], text):
            left, right = match.span('legacy')
            if left <= start and end <= right:
                return 'Real platform verifier recognizes the published legacy frontend root separately from the canonical candidate; no current product label is exempted.'
    if path == '.github/workflows/release.yml':
        for value in [r'^\s*(?P<legacy>muxterm) version$', r'\$\((?P<legacy>muxterm) version\)']:
            for match in re.finditer(value, text):
                left, right = match.span('legacy')
                if left <= start and end <= right:
                    return 'Homebrew upgrade verification deliberately invokes the legacy command before and after upgrade to prove installed command compatibility.'
    if path == 'sdk-chat/unified-mcp.mjs':
        for match in re.finditer(r"name:\s*'(?P<legacy>muxterm_session)'", text):
            left, right = match.span('legacy')
            if left <= start and end <= right:
                return 'Legacy Unified MCP tool namespace retained for native transcript/resume compatibility; attachment credentials and URL remain transient, and the HTTP server advertises Chiso.'
    for match in re.finditer(r'https://(?:github[.]com|raw[.]githubusercontent[.]com)/kenotron-ms/(?P<legacy>muxterm)(?:/|$)', text):
        left, right = match.span('legacy')
        if left <= start and end <= right and path != 'tools/verify-chiso-runtime-migration.py':
            return 'UNCLASSIFIED-old-canonical-URL'
    for value in SCOPED_RULES.get(path, []):
        for match in re.finditer(value, text):
            left, right = match.span('legacy')
            if left <= start and end <= right:
                return 'Exact legacy executable, fixture, supervisor or persisted root value is paired with the canonical identity for upgrade/rollback continuity.'
    for pattern, why in TOKEN_RULES:
        for match in pattern.finditer(text):
            if match.start() <= start and end <= match.end():
                return why
    for pattern, why in CONTEXT_RULES:
        for match in pattern.finditer(text):
            left, right = match.span('legacy')
            if left <= start and end <= right:
                return why
    # Exact source spellings within specifications that generate an old client
    # or formula. The accepted span remains the quoted command/class token.
    patterns = {
        '.goreleaser.yaml': [r'^\s*binary:\s*(?P<legacy>muxterm)$', r'^\s*- id:\s*(?P<legacy>muxterm-(?:linux|darwin|compat))$'],
        'scripts/render-homebrew-formula.py': [r'class (?P<legacy>Muxterm) < Formula', r'bin[.]install "chiso", "(?P<legacy>muxterm)"', r'system "#\{bin\}/(?P<legacy>muxterm)"'],
        'README.md': [r'`(?P<legacy>muxterm)` remains a compatibility alias'],
        'docs/user/installation.md': [r'`(?P<legacy>muxterm)` remains a compatibility alias'],
        'docs/guides/installation-and-updates.md': [r'legacy `(?P<legacy>muxterm)` alias', r'`(?P<legacy>muxterm)` environment'],
    }
    for value in patterns.get(path, []):
        for match in re.finditer(value, text):
            left, right = match.span('legacy')
            if left <= start and end <= right:
                return 'Exact retained Homebrew formula or executable compatibility identifier; canonical distribution also supplies chiso.'
    return 'UNCLASSIFIED-current-token'



def tracked_blob_inventory(destination):
    report = source.inventory(destination)
    files = []
    for item in report['files']:
        path = ROOT / item['path']
        if path.is_symlink():
            # The source phase additionally examines resolved bundle aliases.
            # Final tracked-content counts use the symlink blob, as git grep does.
            raw = path.readlink().as_posix().encode()
            occurrences = [{'line': lineno, 'column': match.start()+1, 'token': match.group(),
                            'text': line, 'reason': 'tracked symlink target'}
                           for lineno, line in enumerate(raw.decode().splitlines(), 1)
                           for match in source.LEGACY.finditer(line)]
            if not occurrences:
                continue
            item = {**item, 'sha256': hashlib.sha256(raw).hexdigest(), 'occurrences': occurrences}
        files.append(item)
    report['files'] = files
    report['legacyTermCount'] = sum(x['token'].lower() == 'muxterm' for f in files for x in f['occurrences'])
    return report


def source_aliases():
    result = []
    for name, (target, why) in sorted(LEGACY_SOURCE_ALIASES.items()):
        path = ROOT / name
        actual = path.readlink().as_posix() if path.is_symlink() else None
        valid = actual == target and path.exists() and path.resolve().is_relative_to(ROOT)
        result.append({'path': name, 'expectedTarget': target, 'target': actual, 'valid': valid,
                       'reason': why,
                       'trackedBlobSha256': hashlib.sha256(actual.encode()).hexdigest() if actual else None,
                       'resolvedFileSha256': hashlib.sha256(path.read_bytes()).hexdigest() if valid and path.is_file() else None})
    return result


def current_document_links():
    current_roots = {'README.md', 'VISION.md', 'ARCHITECTURE.md', 'docs/README.md',
                     'desktop/README.md', 'android/README.md', 'docs/chiso-client-protocol.md',
                     'docs/chiso-source-rename.md', 'docs/chiso-runtime-migration.md', 'docs/chiso-delivery.md'}
    checked, missing = 0, []
    for name in source.tracked():
        if not name.endswith('.md') or not (name in current_roots or name.startswith(('docs/guides/', 'docs/user/', 'docs/design-system/'))):
            continue
        for lineno, line in enumerate((ROOT / name).read_text().splitlines(), 1):
            for match in re.finditer(r'\]\(([^\s)]+)', line):
                target = urlsplit(match[1])
                if target.scheme or target.netloc or not target.path or target.path.startswith('/'):
                    continue
                checked += 1
                if not (ROOT / name).parent.joinpath(unquote(target.path)).exists():
                    missing.append({'path': name, 'line': lineno, 'target': match[1]})
    return {'checked': checked, 'missing': missing}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=pathlib.Path, required=True)
    parser.add_argument('--compare', help='Git baseline for an additional old/new per-file disposition report')
    parser.add_argument('--allow-dirty', action='store_true', help='Preview only; cannot report a final PASS')
    args = parser.parse_args()
    if args.output.resolve().is_relative_to(ROOT):
        parser.error('write transient evidence outside the repository')
    report = tracked_blob_inventory(args.output / 'source-inventory')
    rows, paths = [], []
    for file in report['files']:
        for item in file['occurrences']:
            rows.append({'path': file['path'], 'sha256': file['sha256'], **item,
                         'reason': reason(file['path'], item['text'], item['column'], item['token'], lineno=item['line'])})
    for item in report['namedPaths']:
        occurrences = [{'column': match.start()+1, 'token': match.group(),
                        'reason': reason(item['path'], item['path'], match.start()+1, match.group(), named=True)}
                       for match in source.LEGACY.finditer(item['path'])]
        why = '; '.join(sorted({x['reason'] for x in occurrences}))
        if any(x['reason'].startswith('UNCLASSIFIED') for x in occurrences):
            why = 'UNCLASSIFIED-named-path-token: ' + why
        paths.append({**item, 'reason': why, 'occurrences': occurrences})
    dispositions = []
    if args.compare:
        before = source.inventory(args.output / 'baseline-inventory', args.compare)
        current = {f['path']: f for f in report['files']}
        old_files = {f['path']: f for f in before['files']}
        for old in sorted(set(old_files) | {x['path'] for x in before['namedPaths']}):
            new = 'docs/chiso-client-protocol.md' if old == 'docs/muxterm-client-protocol.md' else source.newpath(old)
            replacement = ROOT / new
            residual = current.get(new, {}).get('occurrences', [])
            missing = not (replacement.exists() or replacement.is_symlink())
            why = 'Application/documentation path and content renamed to Chiso.'
            if residual:
                reasons = [reason(new, x['text'], x['column'], x['token'], lineno=x['line']) for x in residual]
                why = '; '.join(sorted(set(reasons)))
            unclassified = residual and any(x.startswith('UNCLASSIFIED') for x in reasons)
            dispositions.append({'oldPath': old, 'newPath': new,
                                 'status': 'FAIL-missing-path' if missing else 'FAIL-unclassified' if unclassified else 'PASS-retained-explained' if residual else 'PASS-renamed',
                                 'reason': why,
                                 'beforeOccurrences': len(old_files.get(old, {}).get('occurrences', [])),
                                 'afterOccurrences': len(residual)})
        (args.output / 'file-dispositions.json').write_text(json.dumps(dispositions, indent=2)+'\n')
    dirty = bool(subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=no'], cwd=ROOT))
    failures = [item for item in rows + paths if item['reason'].startswith('UNCLASSIFIED')]
    visual = report.get('visualResiduals', [])
    missing_paths = [item for item in dispositions if item['status'].startswith('FAIL')]
    links = current_document_links()
    aliases = source_aliases()
    status = 'FAIL' if failures or visual or dirty or missing_paths or links['missing'] or any(not x['valid'] for x in aliases) else 'PASS'
    if args.allow_dirty:
        status = 'PREVIEW'
    result = {'head': report['head'], 'status': status, 'dirtyTrackedCorpus': dirty,
              'legacyTermCount': report['legacyTermCount'],
              'contentOccurrences': rows, 'namedPaths': paths,
              'reasonCounts': dict(sorted(collections.Counter(x['reason'] for x in rows).items())),
              'unclassified': failures, 'visualResiduals': visual, 'missingPaths': missing_paths,
              'comparisonBaseline': args.compare, 'currentDocumentLinks': links, 'sourceAliases': aliases,
              'fileDispositionCounts': dict(sorted(collections.Counter(x['status'] for x in dispositions).items()))}
    (args.output / 'delivery-audit.json').write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps({k: v for k, v in result.items() if k not in ['contentOccurrences', 'namedPaths']}, indent=2))
    print(f'Tracked named paths: {len(paths)}; content occurrences: {len(rows)}')
    if status == 'FAIL':
        raise SystemExit(1)


if __name__ == '__main__':
    main()
