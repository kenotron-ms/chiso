//go:build android_local

package server

import "time"

// Loading the bundled agent SDKs under UML takes longer than on a desktop.
// Keep the readiness handshake, with enough time for a cold phone startup.
const sdkSidecarStartupTimeout = 30 * time.Second
