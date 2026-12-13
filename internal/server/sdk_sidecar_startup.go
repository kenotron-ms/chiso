//go:build !android_local && !darwin

package server

import "time"

const sdkSidecarStartupTimeout = 3 * time.Second
