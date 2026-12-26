// Package localipc dials private app IPC without accepting a different Android UID.
package localipc

import (
	"context"
	"net"
	"runtime"
	"time"
)

func DialContext(ctx context.Context, path string) (net.Conn, error) {
	c, err := (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "unix", path)
	if err != nil {
		return nil, err
	}
	if runtime.GOOS == "android" {
		if err = verifyOwner(c); err != nil {
			c.Close()
			return nil, err
		}
	}
	return c, nil
}
