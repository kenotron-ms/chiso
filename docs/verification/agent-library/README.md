# Agent library

Final Chromium captures of the implemented library, recorded against isolated
dev-local server/sessiond instances. The installer uses an interactive fixture
through the real PTY boundary; the Codex and Claude captures show official
anonymous first-run menus. The response capture shows a real authenticated Codex
response with the selected model/default.

The implementation PR records the acceptance matrix, command results and platform
limitations. These screenshots establish the visible states; they do not establish
Mac Gatekeeper, native account handoff or VoiceOver acceptance.

The current grid includes the default-agent star sticker. Desktop and phone model
default captures show the installed/enabled detail controls and horizontal thinking
meter. Cross-tab enable/disable and draft preservation were verified in Chromium.

Default setup captures use deterministic CLI fixtures through real sessiond PTYs.
The previous default stays selected until install/enable succeeds; a failed setup
keeps it unchanged. Closing or reconnecting retains the same pending request.

Recovery captures show explicit next actions for installer, model/runtime, saved
preferences, host connection, protected work and uncertain outcomes. These use
controlled provider boundaries with the real server/sessiond and Chromium. The
lifecycle diagram and recovery contract live in `docs/design-system/`.
