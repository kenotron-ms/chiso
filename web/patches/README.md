`sonner-web-component` stays pinned to 0.1.4. Its patch keeps the library's motion,
thresholds and lifecycle while fixing pointer ownership, cancellation, accidental
clicks after movement, and interaction timer pausing. It also preserves explicitly
infinite durations during receipt updates. `npm ci` applies the patch with
`patch-package`; upgrades must reconcile it against the new upstream source.
