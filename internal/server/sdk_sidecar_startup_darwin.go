//go:build darwin && !android_local

package server

import "time"

// Real cold SDK imports on supported macOS runners exceed three seconds.
// Keep startup bounded while allowing the native SDK to open its socket.
const sdkSidecarStartupTimeout = 15 * time.Second
