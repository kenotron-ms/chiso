#!/usr/bin/env python3
"""Classify tracked legacy text and paths without changing the source replay.

Writes detailed evidence outside the repository. A final PASS requires a clean
tracked corpus, explicit dispositions and resolved visible artwork. This audit
checks naming only; platform/runtime/release gates remain separate evidence.
"""
import argparse
import collections
import importlib.util
import json
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('chiso_source_rename', ROOT / 'scripts/rename-chiso.py')
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)

HISTORICAL = {
    'docs/design': 'Historical design/proposal and its original identifiers; preserved for design history, not current setup guidance.',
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
    'README.md': 'Existing Homebrew formula/launch command remains muxterm so current installations and upgrade instructions continue to resolve.',
    'install.sh': 'Bootstrap accepts historical archive/executable/service identities and publishes a legacy command alias for existing installations.',
    '.goreleaser.yaml': 'Build IDs, binary aliases and archive names publish the historical artifacts requested by installed updaters alongside Chiso.',
    'scripts/render-homebrew-formula.py': 'Existing Homebrew formula class Muxterm and muxterm executable remain its upgrade and command compatibility identities.',
    'scripts/rename-chiso.py': 'Reproducible source transformation and inventory explicitly name the legacy values being renamed or retained.',
    'scripts/audit-chiso-delivery.py': 'Final residual classification explicitly names legacy identities and the policies explaining their retention.',
    'docs/chiso-source-rename.md': 'Source migration specification records original identifiers, baseline counts and compatibility boundaries.',
    'docs/chiso-runtime-migration.md': 'Runtime migration/recovery specification documents exact old paths, wire names, native IDs and rollback contracts.',
    'docs/chiso-delivery.md': 'Delivery specification documents retained distribution/formula/native identities and historical-record policy.',
    'docs/RELEASE_NOTES_sessiond_cutover.md': 'Historical release notes preserve the names and commands used for the sessiond cutover.',
    'docs/handoff.md': 'Historical implementation handoff preserves the state and identifiers handed to its original successor.',
    'docs/session-state-protocol.md': 'Protocol examples retain existing spool discovery paths and environment aliases accepted from older reporting producers.',
    'docs/sdk-chat-attachments-backend.md': 'Attachment paths retain the shared legacy data directory so existing attachment references resolve.',
    'docs/guides/installation-and-updates.md': 'Homebrew formula/command and explicitly documented MUXTERM environment aliases retain installed upgrade compatibility.',
    'docs/guides/goal-ledger.md': 'Stored muxterm-work ownership mode remains byte-compatible with existing Work/goal ledgers.',
    'docs/guides/work-goal-completion.md': 'Stored muxterm-work ownership mode remains byte-compatible with existing Work/goal ledgers.',
    'docs/guides/work-inbox.md': 'Existing external GitHub acknowledgment label muxterm:claimed remains discoverable on historical issues.',
    'docs/user/installation.md': 'Existing Homebrew formula/command and Muxterm.app filename preserve installed upgrades while the displayed brand is Chiso.',
    'site/index.html': 'Existing external GitHub issue label muxterm:work remains the label used by the demonstrated integration.',
    'cmd/muxterm': 'Legacy Go command source alias preserves existing build callers; canonical implementation is cmd/chiso.',
    'modules/hooks-muxterm-session': 'Legacy cached Amplifier source-directory alias resolves to the canonical hooks-chiso-session module.',
}


def reason(path, text, previous):
    if path in EXACT:
        # Current entry points may retain only the compatibility strings named
        # by their policy. Do not let a future visible old heading pass silently.
        allowed = {
            'README.md': r'kenotron-ms/tap/muxterm|^muxterm$',
            'site/index.html': r'muxterm:work',
            'docs/user/installation.md': r'Muxterm\.app|kenotron-ms/tap/muxterm|^muxterm$',
        }
        if path in allowed and not re.search(allowed[path], text):
            return 'UNCLASSIFIED-current-brand'
        return EXACT[path]
    for prefix, why in HISTORICAL.items():
        if path.startswith(prefix):
            return why
    if path.startswith('.github/'):
        if re.search(r'kenotron-ms/muxterm(?:/|["\x27])', text):
            return 'UNCLASSIFIED-old-canonical-URL'
        return 'Release/native rehearsal contract: retains legacy archive, installed package, signing/verification setting or paired artifact identity consumed by existing upgrade workflows.'
    if path.startswith('android/'):
        if path == 'android/README.md':
            return 'Historical Android probe results and installed package/signing/diagnostic identities; current introductory branding says Chiso.'
        return 'Android installed package/component/class, preference, signing, notification or legacy-server identity remains stable for in-place upgrades and saved-host continuity.'
    if path.startswith('desktop/'):
        if path == 'desktop/README.md':
            return 'Installed Mac data directory, Muxterm.app filename and existing native workflow artifact remain stable for updates and retained settings.'
        return 'Installed Mac bundle/executable/archive, bridge wire identifier, settings path or verification fixture retains compatibility with the existing signed application and updater.'
    if path in source.MIGRATION_CONTRACTS:
        return source.MIGRATION_CONTRACTS[path]
    if previous == 'compatibility-contract':
        if re.search(r'MUXTERM_[A-Z_]+', text):
            return 'Legacy environment setting is still read or emitted beside CHISO so existing launchers and native/reporting clients keep working.'
        if re.search(r'__muxterm|muxtermNative|muxterm-native|muxtermDesktop|muxterm-mac-|muxterm-browser-', text):
            return 'Native/browser bridge wire name or historical browser observation hook remains accepted by installed clients.'
        if re.search(r'muxterm-agent|hooks-muxterm-session', text):
            return 'Existing external agent/hook distribution identity or cached entry point remains resolvable.'
        if re.search(r'muxterm-work|muxterm-amplifier-unified-v1', text):
            return 'Persisted Work ownership mode or native-session ID salt preserves existing goal ownership and session identity.'
        if re.search(r'muxterm[_-](?:session|pkce|remote_oauth|web|mcp)', text):
            return 'Existing OAuth client/cookie or daemon discovery name preserves authentication and live discovery continuity.'
        if re.search(r'muxterm:|muxterm-chat-|muxterm\.|mux-(?:theme|app)|muxDebug|muxSelectedSDKChat', text):
            return 'Existing browser storage, notification receipt, transcript reference or native persisted selection remains readable without data loss.'
        return 'Existing legacy directory, remote configuration marker, source prefix or protocol value is accepted alongside its canonical identity for rollback and older-client continuity.'
    if previous and 'owned by Work' not in previous and previous != 'UNCLASSIFIED':
        return previous
    return 'UNCLASSIFIED'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=pathlib.Path, required=True)
    parser.add_argument('--compare', help='Git baseline for an additional old/new per-file disposition report')
    parser.add_argument('--allow-dirty', action='store_true', help='Preview only; cannot report a final PASS')
    args = parser.parse_args()
    if args.output.resolve().is_relative_to(ROOT):
        parser.error('write transient evidence outside the repository')
    report = source.inventory(args.output / 'source-inventory')
    rows, paths = [], []
    for file in report['files']:
        for item in file['occurrences']:
            rows.append({'path': file['path'], 'sha256': file['sha256'], **item,
                         'reason': reason(file['path'], item['text'], item['reason'])})
    for item in report['namedPaths']:
        paths.append({**item, 'reason': reason(item['path'], item['path'], item['reason'])})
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
                why = reason(new, residual[0]['text'], residual[0]['reason'])
            dispositions.append({'oldPath': old, 'newPath': new,
                                 'status': 'FAIL-missing-path' if missing else 'PASS-retained-explained' if residual else 'PASS-renamed',
                                 'reason': why,
                                 'beforeOccurrences': len(old_files.get(old, {}).get('occurrences', [])),
                                 'afterOccurrences': len(residual)})
        (args.output / 'file-dispositions.json').write_text(json.dumps(dispositions, indent=2)+'\n')
    dirty = bool(subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=no'], cwd=ROOT))
    failures = [item for item in rows + paths if item['reason'].startswith('UNCLASSIFIED')]
    visual = report.get('visualResiduals', [])
    missing_paths = [item for item in dispositions if item['status'].startswith('FAIL')]
    status = 'FAIL' if failures or visual or dirty or missing_paths else 'PASS'
    if args.allow_dirty:
        status = 'PREVIEW'
    result = {'head': report['head'], 'status': status, 'dirtyTrackedCorpus': dirty,
              'legacyTermCount': report['legacyTermCount'],
              'contentOccurrences': rows, 'namedPaths': paths,
              'reasonCounts': dict(sorted(collections.Counter(x['reason'] for x in rows).items())),
              'unclassified': failures, 'visualResiduals': visual, 'missingPaths': missing_paths,
              'comparisonBaseline': args.compare,
              'fileDispositionCounts': dict(sorted(collections.Counter(x['status'] for x in dispositions).items()))}
    (args.output / 'delivery-audit.json').write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps({k: v for k, v in result.items() if k not in ['contentOccurrences', 'namedPaths']}, indent=2))
    print(f'Tracked named paths: {len(paths)}; content occurrences: {len(rows)}')
    if status == 'FAIL':
        raise SystemExit(1)


if __name__ == '__main__':
    main()
