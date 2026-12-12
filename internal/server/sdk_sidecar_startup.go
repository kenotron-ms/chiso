//go:build !android_local

package server

import "time"

const sdkSidecarStartupTimeout = 3 * time.Second
