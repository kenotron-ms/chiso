#!/usr/bin/env python3
"""Recheck the requested Lean contract and audit every theorem's assumptions."""
from pathlib import Path
import re
import subprocess

root = Path(__file__).resolve().parent
source = (root / 'WorkSeparation.lean').read_text()
version = subprocess.run(['lean', '--version'], cwd=root, check=True, capture_output=True, text=True).stdout.strip()
if not re.search(r'version 4\.36\.0[,)]', version):
    raise SystemExit(f'Unexpected proof toolchain: {version}')
theorems = re.findall(r'^theorem (\w+)', source, re.MULTILINE)
audits = re.findall(r'^#print axioms (\w+)$', source, re.MULTILINE)
if not theorems or len(set(theorems)) != len(theorems) or sorted(theorems) != sorted(audits):
    raise SystemExit('Every theorem must have exactly one explicit axiom audit')
if re.search(r'^import (?!Std$)', source, re.MULTILINE):
    raise SystemExit('The standalone contract imports only the pinned standard library')
result = subprocess.run(['lean', 'WorkSeparation.lean'], cwd=root, capture_output=True, text=True)
print(result.stdout, end='')
print(result.stderr, end='')
if result.returncode or re.search(r'\b(?:warning|error):', result.stdout + result.stderr):
    raise SystemExit('Lean proof check failed')
allowed = {'propext', 'Classical.choice', 'Quot.sound'}
observed = set()
for name, none, axioms in re.findall(
    r"^'Chiso\.WorkSeparation\.(\w+)' (does not depend on any axioms|depends on axioms: \[([^]]*)\])$",
    result.stdout, re.MULTILINE,
):
    observed.add(name)
    dependencies = {item.strip() for item in axioms.split(',') if item.strip()}
    if dependencies - allowed:
        raise SystemExit(f'{name} uses unapproved axioms: {sorted(dependencies - allowed)}')
if observed != set(theorems):
    raise SystemExit('Missing theorem audit output')
print(f'PASS: {len(theorems)} kernel-checked theorems; only standard Lean axioms; pinned Lean 4.36.0.')
