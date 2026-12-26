//go:build linux || android

package localipc

import (
	"errors"
	"golang.org/x/sys/unix"
	"net"
	"os"
)

func verifyOwner(conn net.Conn) error {
	c, ok := conn.(*net.UnixConn)
	if !ok {
		return errors.New("Private app socket required")
	}
	raw, err := c.SyscallConn()
	if err != nil {
		return err
	}
	var credentials *unix.Ucred
	var readErr error
	if err = raw.Control(func(fd uintptr) {
		credentials, readErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}); err != nil {
		return err
	}
	if readErr != nil {
		return readErr
	}
	if credentials == nil || credentials.Uid != uint32(os.Getuid()) {
		return errors.New("Private app socket owner changed")
	}
	return nil
}
