#!/usr/bin/env python3
"""Reproduce the source rename and enumerate every retained legacy occurrence.

Run from a clean checkout of the baseline with --apply, then --inventory DIR.
Inventory output is transient evidence and belongs outside the repository.
"""
import argparse
import collections
import hashlib
import json
import pathlib
import re
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
SELF = 'scripts/rename-chiso.py'
PRIVATE_ANDROID_TYPES = {'MuxtermWebView': 'ChisoWebView',
                         'MuxtermChromeClient': 'ChisoChromeClient',
                         'MuxtermSession': 'ChisoSession'}
PRIVATE_ANDROID_MOVES = {
    'android/app/src/main/java/io/ampbox/muxterm/MuxtermWebView.kt':
        'android/app/src/main/java/io/ampbox/muxterm/ChisoWebView.kt',
    'android/app/src/main/java/io/ampbox/muxterm/MuxtermChromeClient.kt':
        'android/app/src/main/java/io/ampbox/muxterm/ChisoChromeClient.kt',
    'android/app/src/main/java/io/ampbox/muxterm/car/MuxtermSession.kt':
        'android/app/src/main/java/io/ampbox/muxterm/car/ChisoSession.kt',
}
PRIVATE_ANDROID_REFERENCES = set(PRIVATE_ANDROID_MOVES) | set(PRIVATE_ANDROID_MOVES.values()) | {
    'android/app/src/main/java/io/ampbox/muxterm/MainActivity.kt',
    'android/app/src/main/java/io/ampbox/muxterm/car/MuxtermCarAppService.kt',
    'android/app/src/main/java/io/ampbox/muxterm/car/FleetRepository.kt',
}
DOM_CONSUMERS = {'desktop/assets/browser.js', 'desktop/assets/shell.css', 'desktop/local.go'} | PRIVATE_ANDROID_REFERENCES
LEGACY = re.compile(r'(?i:muxterm)|(?<![\w])(?:mux-|MUX-|Mux(?=[A-Z])|mux(?=[A-Z]))')
# Separate delivery nodes own these surfaces. Every occurrence is still inventoried.
DEFERRED = {
    'docs/design': 'historical design record',
    'docs/plans/': 'historical implementation plan',
    'docs/verification/': 'historical verification evidence',
    'docs/': 'current documentation owned by Work #191',
    'site/': 'marketing-and-publication owned by Work #191',
    '.github/': 'release-and-publication owned by Work #191',
    'android/': 'native-client-identity owned by Work #190',
    'desktop/': 'native-client-identity owned by Work #190',
}
FIXED_FILES = {'modules/hooks-muxterm-session': 'legacy cached hook source directory alias; canonical package lives in hooks-chiso-session',
               'AGENTS.md': 'operator safety instructions retain exact installed names',
               'LICENSE': 'historical copyright attribution',
               'README.md': 'public documentation owned by Work #191',
               'install.sh': 'installation compatibility owned by Work #190',
               '.goreleaser.yaml': 'release artifacts owned by Work #191',
               'cmd/muxterm': 'legacy source entry point for existing native/build callers; canonical command is cmd/chiso',
               'docs/chiso-source-rename.md': 'rename specification and compatibility handoff',
               SELF: 'reproducible rename specification'}
BUNDLE_ALIASES = {'behaviors/muxterm.yaml': 'chiso.yaml',
                  'agents/muxterm-expert.md': 'chiso-expert.md',
                  'context/muxterm-awareness.md': 'chiso-awareness.md'}
BEHAVIOR_MCP_LAUNCH = '''          command: sh
          args:
            - -c
            - |
              if command -v chiso >/dev/null 2>&1; then
                exec chiso mcp
              elif command -v muxterm >/dev/null 2>&1; then
                exec muxterm mcp
              else
                echo 'Chiso or legacy muxterm command not found' >&2
                exit 127
              fi'''
BEHAVIOR_LEGACY_LINES = {
    'elif command -v muxterm >/dev/null 2>&1; then',
    'exec muxterm mcp',
    "echo 'Chiso or legacy muxterm command not found' >&2",
}
# Wire/storage identities stay byte-for-byte compatible until Work #190 migrates them.
# Unlike a file exclusion, each protected occurrence gets its own residual entry.
COMPAT = re.compile(
    r'docs/muxterm-client-protocol\.md|'
    r'MUXTERM_[A-Z0-9_]*|'
    r'__muxtermDesktop\w*|__muxterm(?:Browser\w*|PendingBrowserOpens|OpenChatPopout|ChatPopout)|muxtermDesktopVersion|'
    r'io\.ampbox\.muxterm(?:\.desktop)?|com\.muxterm(?:[-.][\w-]+)?|'
    r'muxterm(?:\.sdk\.[\w.-]*|\.(?:lastWorkspaceId|lastMainSurface|terminal-files-width|dashboard\.split|palette\.recent|desktop\.[\w.]+|browserAutomation|visualization\.[\w.]+))|'
    r'muxtermMainSurface|muxterm:(?!\s)|'
    r'muxterm-(?:chat-draft|chat-transcript|goalify-choice|side-chat-selection|guest-lease|amplifier-unified-v1)|'
    r'(?<![\w])muxterm_(?:session|pkce|remote_oauth)|'
    r'muxterm(?:-sessiond)?\.service|muxterm-desktop|'
    r'muxterm\.ampbox\.io|muxterm-dev\.ampbox\.io|'
    r'muxterm-(?:agent|work|close-assessment-v1|turn)(?![\w-])|'
    r'muxterm-browser-(?:open|ready|state)|muxterm-mac-(?:auto-update|update)|muxterm-notification-window|'
    r'muxterm-folder-chosen|muxtermNative|muxterm-native(?:-shell-style)?(?![\w-])|'
    r'mux-(?:theme-palette|app-theme|app-mode)|muxDebug|muxSelectedSDKChat'
)


# Inventory-only classifications for Work #190. These never affect --apply,
# so replay of the original source rename remains deterministic.
MIGRATION_CONTRACTS = {
    'scripts/render-homebrew-formula.py': 'Homebrew formula class and executable upgrade compatibility',
    'scripts/audit-chiso-delivery.py': 'final legacy-reference disposition specification',
    'tools/verify-chiso-android-upgrade.py': 'published Android package, preferences and signing compatibility rehearsal',
    'tools/verify-chiso-runtime-migration.py': 'real browser/sessiond legacy store, service and rollback compatibility rehearsal',
    'internal/identity/paths.go': 'shared legacy/canonical directory discovery and migration',
    'internal/server/sdk_project_memory.go': 'legacy/canonical memory response metadata headers',
    'internal/amplifierchat/sidecar/main.py': 'Amplifier runtime storage and authenticated HTTP compatibility',
    'sdk-chat/inbox-reminder.mjs': 'legacy/canonical authenticated reminder headers',
    'internal/identity/headers.go': 'bidirectional HTTP wire compatibility with conflict rejection',
    'internal/identity/env.go': 'canonical environment precedence with legacy aliases',
    'internal/identity/owner.go': 'shared data ownership across legacy directory aliases',
    'internal/deploy/ssh.go': 'legacy/canonical deployment supervisor and executable compatibility',
    'internal/service/commander.go': 'installed service family discovery and aliases',
    'internal/update/apply.go': 'legacy archive executable and installed service compatibility',
    'scripts/verify-arm64-self-update.py': 'legacy/canonical release asset and executable fixtures',
    'docs/chiso-runtime-migration.md': 'runtime compatibility and recovery specification',
}


def tracked():
    return sorted(p for p in subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0') if p)


def deferred(path):
    if path in FIXED_FILES:
        return FIXED_FILES[path]
    return next((v for k, v in DEFERRED.items() if path.startswith(k)), '')


def transform(text, path=''):
    if path in PRIVATE_ANDROID_REFERENCES:
        # These helpers are direct construction details, not Android manifest
        # components. Preserve every package, bridge, preference and service ID.
        return re.sub(r'\b(?:MuxtermWebView|MuxtermChromeClient|MuxtermSession)\b',
                      lambda match: PRIVATE_ANDROID_TYPES[match.group()], text)
    if path in {'bundle.md', 'behaviors/muxterm.yaml', 'behaviors/chiso.yaml',
                'agents/muxterm-expert.md', 'agents/chiso-expert.md',
                'context/muxterm-awareness.md', 'context/chiso-awareness.md'}:
        # Active bundle self-references resolve through bundle.name, not the
        # repository URL. Saved application links retain their separate scheme.
        text = text.replace('muxterm:', 'chiso:')
        text = re.sub(r'chiso:agents/(?:muxterm|chiso)-expert', 'chiso:chiso-expert', text)
    if path == 'desktop/assets/browser.js':
        # DOM selectors are frontend consumers; native bridge wire names stay stable.
        return text.replace('mux-', 'chiso-')
    if path == 'desktop/local.go':
        # Readiness consumes the frontend root; native storage/wire IDs stay stable.
        return text.replace('strings.Contains(string(body), "<mux-app>")',
                            '(strings.Contains(string(body), "<chiso-app>") || strings.Contains(string(body), "<mux-app>"))')
    if path == 'desktop/assets/shell.css':
        return text.replace('\nmux-app {', '\nchiso-app, mux-app {')
    protected = []

    def keep(match):
        protected.append(match.group())
        return f'\x00KEEP{len(protected)-1}\x00'

    # Persisted directory roots and SSH config markers must survive this source rename.
    text = re.sub(r'''(?<=["'])muxterm(?=["'])''',
                  lambda m: keep(m) if re.search(r'\b(?:filepath\.Join|join|path\.join)\(|/\s*["\x27]$', text[text.rfind('\n', 0, m.start()):m.start()]) else m.group(), text)
    if path.startswith('internal/authserver/'):
        text = re.sub(r'muxterm-(?:mcp|web)', keep, text)
    text = COMPAT.sub(keep, text)
    text = re.sub(r'(?:\.config|\.local/share|XDG_(?:CONFIG|DATA|RUNTIME)_(?:HOME|DIR)\}?|runtime|/run/user/\d+|/tmp/xdg)/muxterm(?=[/"\s.]|$)', keep, text)
    text = re.sub(r'(?<!kenotron-ms/)muxterm/sdk-chat(?:/goal-receipts)?', keep, text)
    text = re.sub(r'# (?:>>>|<<<) muxterm remote:', keep, text)
    text = re.sub(r'muxterm-%d', keep, text)  # fallback runtime directory, keyed by UID
    text = re.sub(r'muxterm-\{os\.getuid\(\)\}', keep, text)
    if path == 'internal/update/apply.go':
        text = re.sub(r'(?<="restart", )"muxterm"', keep, text)
    text = re.sub(r'muxterm', lambda m: 'CHISO' if m.group().isupper() else 'Chiso' if m.group()[0].isupper() else 'chiso', text, flags=re.I)
    text = re.sub(r'(?<![\w])Mux(?=[A-Z])', 'Chiso', text)
    text = re.sub(r'(?<![\w])mux(?=[A-Z])', 'chiso', text)
    text = re.sub(r'(?<![\w])mux-', 'chiso-', text)
    text = re.sub(r'(?<![\w])MUX-', 'CHISO-', text)
    for i, value in enumerate(protected):
        text = text.replace(f'\x00KEEP{i}\x00', value)
    if path == 'internal/server/sdk_chat.go':
        text = text.replace('strings.HasPrefix(segment, "chiso-")', 'strings.HasPrefix(segment, "chiso-") || strings.HasPrefix(segment, "muxterm-")')
    if path == 'internal/sessiond/lane_approval.go':
        text = text.replace('strings.HasPrefix(harness, "chiso")', '(strings.HasPrefix(harness, "chiso") || strings.HasPrefix(harness, "muxterm"))')
    text = re.sub(r'\bmuxcfg\b', 'chisocfg', text)
    if path == 'scripts/verify-arm64-self-update.py':
        text = text.replace('binary = root / "muxterm"', 'binary = root / "chiso"')
    if path == 'web/src/lib/terminal-registry.ts':
        assert text.endswith("  };\n}\n")
        text = text[:-2] + "  // Existing verification clients may still use the original browser hook.\n  (window as unknown as { __muxterm?: Record<string, unknown> }).__muxterm =\n    (window as unknown as { __chiso?: Record<string, unknown> }).__chiso;\n}\n"
    if path == 'modules/hooks-muxterm-session/pyproject.toml':
        text = text.replace('hooks-chiso-session = "amplifier_module_hooks_chiso_session:mount"', 'hooks-chiso-session = "amplifier_module_hooks_chiso_session:mount"\nhooks-muxterm-session = "amplifier_module_hooks_chiso_session:mount"')
    if path in {'behaviors/muxterm.yaml', 'behaviors/chiso.yaml'}:
        # A saved legacy include can refresh before its installed CLI upgrades.
        # Resolve by existence, then exec once; never retry a failed MCP server.
        old = '          command: chiso\n          args: ["mcp"]'
        if old not in text:
            raise RuntimeError('unexpected behavior MCP launch configuration')
        text = text.replace(old, BEHAVIOR_MCP_LAUNCH, 1)
    return text


def newpath(path):
    if path in PRIVATE_ANDROID_MOVES:
        return PRIVATE_ANDROID_MOVES[path]
    if deferred(path):
        return path
    return re.sub('muxterm|(?<=/)mux(?=-)', lambda m: 'Chiso' if m.group()[0].isupper() else 'chiso', path, flags=re.I)


def command_alias():
    alias = ROOT / 'cmd/muxterm'
    if alias.is_symlink():
        if alias.readlink().as_posix() != 'chiso':
            raise RuntimeError('refusing to overwrite an unexpected command alias')
        return
    if alias.exists():
        # Git moves can leave empty parent directories. Never remove local files.
        children = sorted(alias.rglob('*'), key=lambda p: len(p.parts), reverse=True)
        if any(not p.is_dir() or p.is_symlink() for p in children):
            raise RuntimeError('legacy command directory still contains local files')
        for child in children:
            child.rmdir()
        alias.rmdir()
    alias.symlink_to('chiso', target_is_directory=True)


def bundle_aliases():
    for name, target in BUNDLE_ALIASES.items():
        alias = ROOT / name
        if alias.is_symlink() and alias.readlink().as_posix() == target:
            continue
        if alias.exists() or alias.is_symlink():
            raise RuntimeError(f'refusing to overwrite an unexpected bundle alias: {name}')
        alias.symlink_to(target)


def inventory(destination, baseline=None):
    files, paths, counts = [], [], collections.Counter()
    names = subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', baseline], cwd=ROOT).decode().splitlines() if baseline else tracked()
    for name in names:
        p = ROOT / name
        reason = ('published Amplifier source-path alias; canonical bundle resolves through chiso'
                  if name in BUNDLE_ALIASES and p.is_symlink() and not baseline
                  else MIGRATION_CONTRACTS.get(name) or deferred(name))
        if LEGACY.search(name):
            paths.append({'path': name, 'reason': reason or 'compatibility source path; inspect before delivery'})
        try:
            raw = subprocess.check_output(['git', 'show', baseline+':'+name], cwd=ROOT) if baseline else p.readlink().as_posix().encode() if p.is_symlink() else p.read_bytes()
            text = raw.decode()
        except (UnicodeError, OSError):
            continue
        matches = []
        for lineno, line in enumerate(text.splitlines(), 1):
            for m in LEGACY.finditer(line):
                why = reason
                if not why and name == 'sdk-chat/instance-xdg.mjs' and line == "  const canonical = name.replace(/^(MUXTERM|CHISO)_/, 'CHISO_');" and m.group() == 'MUXTERM':
                    why = 'exact legacy environment namespace matcher; both input spellings resolve canonical-first'
                if name == 'behaviors/chiso.yaml' and line.strip() in BEHAVIOR_LEGACY_LINES:
                    why = 'legacy MCP command discovery for saved behavior includes refreshed before CLI upgrade'
                if not why:
                    why = 'compatibility-contract' if COMPAT.search(line) or re.search(r'(?:Join|join)\(.*[\x22\x27]muxterm[\x22\x27]|/\s*[\x22\x27]muxterm[\x22\x27]|(?:\.config|\.local/share|XDG_(?:CONFIG|DATA|RUNTIME)_(?:HOME|DIR)|/run/user/\d+|/tmp/xdg)/muxterm|muxterm-%d|muxterm-\{os\.getuid\(\)\}|muxterm/sdk-chat|# (?:>>>|<<<) muxterm remote:|HasPrefix\((?:segment|harness), \x22muxterm|__muxterm|hooks-muxterm-session', line) or (name.startswith('internal/authserver/') and re.search('muxterm-(?:web|mcp)', line)) or (name == 'internal/update/apply.go' and '"restart", "muxterm"' in line) else 'UNCLASSIFIED'
                matches.append({'line': lineno, 'column': m.start()+1, 'token': m.group(), 'text': line, 'reason': why})
                counts[why] += 1
        if matches:
            files.append({'path': name, 'sha256': hashlib.sha256(raw).hexdigest(), 'occurrences': matches})
    destination.mkdir(parents=True, exist_ok=True)
    report = {'head': subprocess.check_output(['git', 'rev-parse', baseline or 'HEAD'], cwd=ROOT).decode().strip(),
              'files': files, 'namedPaths': paths, 'counts': dict(sorted(counts.items())),
              'legacyTermCount': sum(m['token'].lower() == 'muxterm' for f in files for m in f['occurrences'])}
    if not baseline:
        report['visualResiduals'] = [
            {'path': name, 'status': 'BLOCKED-app-monogram', 'owner': 'Work #191',
             'reason': 'Inherited M glyph remains visible; branding phase must resolve the mark and regenerate affected outputs.'}
            for name in ['web/public/icons/icon.svg', 'web/public/icons/icon-maskable.svg']
            if 'M214 719V307l298 286 298-286v412' in (ROOT / name).read_text()
        ]
    (destination / 'inventory.json').write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps({'files': len(files), 'namedPaths': len(paths), 'counts': report['counts']}, indent=2))
    return report


def compare(destination, baseline, after):
    before = inventory(destination / 'before', baseline)
    prior = {f['path']: f for f in before['files']}
    current = {f['path']: f for f in after['files']}
    names = sorted(set(prior) | {p['path'] for p in before['namedPaths']})
    dispositions = []
    for old in names:
        new = newpath(old)
        reason = deferred(old)
        residual = current.get(new, {}).get('occurrences', [])
        if not ((ROOT / new).exists() or (ROOT / new).is_symlink()):
            status = 'FAIL-missing-path'
        elif any(m['reason'] == 'UNCLASSIFIED' for m in residual):
            status = 'FAIL-unclassified'
        elif 'owned by Work #190' in reason:
            status = 'BLOCKED-native-migration-190'
        elif 'owned by Work #191' in reason:
            status = 'BLOCKED-delivery-191'
        elif reason:
            status = 'PASS-retained-explained'
        elif residual:
            status = 'PASS-compatibility-preserved'
        else:
            status = 'PASS-renamed'
        dispositions.append({'oldPath': old, 'newPath': new, 'status': status,
                             'reason': reason or ('wire/storage compatibility; migrate through Work #190' if residual else 'application source rename'),
                             'beforeOccurrences': len(prior.get(old, {}).get('occurrences', [])),
                             'afterOccurrences': len(residual)})
    (destination / 'dispositions.json').write_text(json.dumps(dispositions, indent=2)+'\n')
    print('Per-file dispositions:', json.dumps(dict(collections.Counter(d['status'] for d in dispositions)), sort_keys=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--baseline', help='Rebuild the transformation deterministically from this Git revision')
    parser.add_argument('--inventory', type=pathlib.Path)
    parser.add_argument('--compare', help='Include before/after per-file dispositions against this revision')
    args = parser.parse_args()
    if args.apply:
        moves = []
        source_paths = subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', args.baseline], cwd=ROOT).decode().splitlines() if args.baseline else tracked()
        for name in source_paths:
            if deferred(name) and name not in DOM_CONSUMERS:
                continue
            old_path = ROOT / name
            p = ROOT / (newpath(name) if args.baseline and not (old_path.exists() or old_path.is_symlink()) else name)
            p.parent.mkdir(parents=True, exist_ok=True)
            if p.is_symlink():
                target = p.readlink().as_posix()
                renamed = transform(target)
                if renamed != target:
                    p.unlink()
                    p.symlink_to(renamed)
            else:
                try:
                    original = subprocess.check_output(['git', 'show', args.baseline+':'+name], cwd=ROOT).decode() if args.baseline else p.read_text()
                except (UnicodeError, OSError):
                    continue
                changed = transform(original, name)
                if changed != original or args.baseline:
                    p.write_text(changed)
            target = newpath(name)
            same_file = (ROOT / target).exists() and old_path.resolve() == (ROOT / target).resolve()
            if target != name and not same_file and (old_path.exists() or old_path.is_symlink()):
                moves.append((name, target))
        for old, new in moves:
            (ROOT / new).parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(['git', 'mv', old, new], cwd=ROOT, check=True)
        print(f'Moved {len(moves)} tracked paths')
        command_alias()
        bundle_aliases()
    if args.inventory:
        report = inventory(args.inventory, None if args.apply else args.baseline)
        if args.compare:
            compare(args.inventory, args.compare, report)


if __name__ == '__main__':
    main()
