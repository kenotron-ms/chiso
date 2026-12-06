package main

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/sessiond"
)

func lockServerState() (func(), error) {
	release, err := identity.LockData("server")
	if err != nil {
		return nil, err
	}
	// Legacy servers do not hold the new lock. Check their shared handoff before
	// any store opens or a new token is published. Uncertainty is a refusal.
	registered, registrationErr := sessiond.ServerURL()
	if registrationErr != nil && !errors.Is(registrationErr, os.ErrNotExist) {
		release()
		return nil, registrationErr
	}
	if registrationErr == nil {
		endpoint, err := url.Parse(registered)
		if err != nil || endpoint.Host == "" {
			release()
			return nil, fmt.Errorf("invalid existing server registration; inspect it before retrying")
		}
		conn, err := net.DialTimeout("tcp", endpoint.Host, 250*time.Millisecond)
		if err == nil {
			conn.Close()
			release()
			return nil, fmt.Errorf("existing server at %s still owns this instance; stop its supervisor before retrying", registered)
		}
		if !errors.Is(err, syscall.ECONNREFUSED) {
			release()
			return nil, fmt.Errorf("cannot establish that registered server %s has stopped: %w", registered, err)
		}
	}
	return release, nil
}
