---
bundle:
  name: chiso
  version: 1.0.0
  description: Amplifier bundle for managing chiso — create panes, run commands, manage workspaces

includes:
  - bundle: git+https://github.com/microsoft/amplifier-foundation@main
  - bundle: muxterm:behaviors/chiso
---

@muxterm:context/chiso-awareness.md

---

@foundation:context/shared/common-system-base.md
