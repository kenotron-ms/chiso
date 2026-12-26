//go:build !linux && !android

package localipc

import "net"

func verifyOwner(net.Conn) error { return nil }
