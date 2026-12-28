//go:build !linux && !darwin

package loginbackend

import (
	"fmt"
	"runtime"
)

// New reports that no login backend is implemented for this GOOS yet.
// Windows (LogonUser) is not implemented yet.
// Callers MUST treat this error as "fail closed for non-loopback access,"
// per the design doc's Error Handling section — never as "no auth needed."
func New() (LoginBackend, error) {
	return nil, fmt.Errorf("loginbackend: no backend implemented for GOOS=%s", runtime.GOOS)
}
