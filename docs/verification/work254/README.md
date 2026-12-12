# Opt-in Work bubbles

Final real dev-local browser captures for Work #254.

Verified scoped selection, live canonical plans, drag/drop, keyboard and touch, light/dark responsive layouts, native steering, and account/state-root isolation. Detailed commands, outcomes and review evidence are in the pull request.

The implementation reuses Chiso’s scoped Work snapshots, canonical plan renderer and shared buttons. It uses app-contained Pointer Events/CSS motion rather than copying the candidate library’s body-fixed overlay code.
