#!/usr/bin/env python3
"""Mirror pinned upstream runtime sources beside each distributed APK."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
INPUTS = Path(__file__).with_name('source-inputs.json')


def download(entry, cache):
    target = cache / entry['name']
    def digest(path):
        with path.open('rb') as source:
            return hashlib.file_digest(source, 'sha256').hexdigest()
    if not target.is_file() or digest(target) != entry['sha256']:
        partial = target.with_suffix(target.suffix + '.partial')
        try:
            print('Downloading runtime source:', entry['name'], flush=True)
            urllib.request.urlretrieve(entry['url'], partial)
            if digest(partial) != entry['sha256']:
                raise ValueError('Source checksum mismatch: ' + entry['name'])
            partial.replace(target)
        finally:
            partial.unlink(missing_ok=True)
    return target


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    args.output.mkdir(parents=True, exist_ok=True)
    inputs = json.loads(INPUTS.read_text())
    with ThreadPoolExecutor(max_workers=4) as pool:
        paths = list(pool.map(lambda item: download(item, args.cache), inputs))
    archive = args.output / 'android-runtime-sources.tar'
    with tarfile.open(archive, 'w') as out:
        for path in paths:
            out.add(path, arcname='upstream/' + path.name)
        for name in ['source-inputs.json', 'THIRD-PARTY-NOTICES.md', 'Dockerfile', 'README.md']:
            out.add(INPUTS.with_name(name), arcname='chiso-runtime/' + name)
        for name in ['LICENSE', 'go.mod', 'go.sum']:
            out.add(ROOT / name, arcname='chiso-runtime/' + name)
    print('Collected runtime source archives and build recipes:', archive.name)
