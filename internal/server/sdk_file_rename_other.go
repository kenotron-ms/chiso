//go:build !linux && !darwin

package server

import "errors"

func renameUtilityEntry(_ int, _ string, _ int, _ string) error {
	return errors.ErrUnsupported
}
