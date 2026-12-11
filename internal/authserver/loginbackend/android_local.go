//go:build linux && android_local

package loginbackend

import "fmt"

// The Android-owned guest is reached through the app's private transport and
// runs with --no-auth. Keep password login unavailable in this build rather
// than linking PAM or introducing a password backend that accepts everything.
func New() (LoginBackend, error) {
	return nil, fmt.Errorf("Linux password login is unavailable in the Android local runtime")
}
