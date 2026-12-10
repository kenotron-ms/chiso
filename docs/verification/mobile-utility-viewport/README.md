# Mobile utility viewport

Final browser captures from isolated dev-local with real sessiond. The phone terminal utility starts at the app viewport top; a 47px emulated safe area insets its controls once. Landscape emulation includes 44px side insets. The installed desktop PWA preserves its split boundary and reserves actual window chrome when narrow.

- [Phone](phone-terminal.png), [safe area](phone-safe-area.png), [landscape](phone-landscape.png)
- [Desktop PWA](desktop-wco.png), [narrow desktop PWA](narrow-native-wco.png)

Phone layouts and keyboard viewport resizing were emulated in Chromium; these captures do not establish physical-phone or mobile-OS keyboard behavior. Detailed observations and checks are in the PR description.
