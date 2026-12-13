#!/usr/bin/env python3
"""Inspect the packaged payload, not just Gradle task success."""
import hashlib
import json
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as apk:
    manifest = json.loads(apk.read('assets/uml/manifest.json'))
    assert manifest['format'] == 3, 'Unsupported runtime format'
    for name, key, size_key in [
        ('rootfs.imgz', 'rootfs_sha256', None),
        ('application.imgz', 'application_sha256', 'application_bytes'),
        ('boot.imgz', 'boot_sha256', 'boot_bytes'),
        ('avf-kernel', 'avf_kernel_sha256', 'avf_kernel_bytes'),
    ]:
        entry = 'assets/uml/' + name
        with apk.open(entry) as source:
            digest = hashlib.file_digest(source, 'sha256').hexdigest()
        assert digest == manifest[key], f'Payload digest mismatch: {name}'
        if size_key:
            assert apk.getinfo(entry).file_size == manifest[size_key], f'Payload size mismatch: {name}'
    assert apk.read('assets/uml/THIRD-PARTY-NOTICES.md'), 'Missing runtime notices'
    native = ['libchiso-uml.so', 'libchiso-uml-stub.so', 'libchiso-uml-supervisor.so', 'libchiso-uml-router.so', 'libslirp.so']
    for name in native:
        assert apk.read('lib/arm64-v8a/' + name)[:4] == b'\x7fELF', f'Invalid native executable: {name}'
    print(f'Verified AVF kernel, UML executables, and all Linux image digests: {manifest["version"]}')
