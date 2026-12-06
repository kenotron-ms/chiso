//go:build unix

package sessiond

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/kenotron-ms/chiso/internal/identity"
)

// RegisterSystemRuntime holds a discovery receipt only for the lifetime of a
// supervised system daemon. A login's /run/user/UID can differ from that
// daemon's runtime; custom XDG runtimes must still remain independent.
func RegisterSystemRuntime(socket string) (func(), error) {
	if identity.Getenv("MUXTERM_SERVICE_SCOPE") != "system" {
		return func() {}, nil
	}
	path := filepath.Join(snapshotDir(), ".system-sessiond-runtime")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err != nil {
		return nil, err
	}
	fail := func(err error) (func(), error) { file.Close(); return nil, err }
	if err := ownedRuntimeReceipt(file); err != nil {
		return fail(err)
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return fail(err)
	}
	if err := file.Truncate(0); err != nil {
		return fail(err)
	}
	if _, err := file.WriteString(socket); err != nil {
		return fail(err)
	}
	return func() { _ = file.Close() }, nil
}

func ownedRuntimeReceipt(file *os.File) error {
	info, err := file.Stat()
	if err != nil {
		return err
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if !ok || int(owner.Uid) != os.Getuid() || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return fmt.Errorf("unsafe system runtime receipt %s", file.Name())
	}
	return nil
}

// ClientSocketPath never starts a daemon or changes its runtime. Prefer the
// caller's socket; only a normal login runtime may discover a live system
// daemon registered in the SAME data store. Arbitrary XDG roots never fall back.
func ClientSocketPath() (string, error) {
	preferred, err := SocketPath()
	if err != nil {
		return "", err
	}
	if _, err := os.Lstat(preferred); err == nil || !os.IsNotExist(err) {
		return preferred, err
	}
	runtime := os.Getenv("XDG_RUNTIME_DIR")
	if runtime != "" && runtime != fmt.Sprintf("/run/user/%d", os.Getuid()) {
		return preferred, nil
	}
	file, err := os.OpenFile(filepath.Join(snapshotDir(), ".system-sessiond-runtime"), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if os.IsNotExist(err) {
		return preferred, nil
	}
	if err != nil {
		return "", err
	}
	defer file.Close()
	if err := ownedRuntimeReceipt(file); err != nil {
		return "", err
	}
	// A stopped daemon leaves a harmless receipt. Never trust it without its
	// exclusive lifetime lock, which is independent of the general data lock.
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_SH|syscall.LOCK_NB); err == nil {
		_ = syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
		return preferred, nil
	} else if err != syscall.EWOULDBLOCK && err != syscall.EAGAIN {
		return "", err
	}
	raw, err := io.ReadAll(io.LimitReader(file, 4097))
	if err != nil {
		return "", err
	}
	socket := string(raw)
	if len(raw) > 4096 || !filepath.IsAbs(socket) || filepath.Base(socket) != "sessiond.sock" {
		return "", fmt.Errorf("invalid system runtime receipt")
	}
	parent, err := os.Stat(filepath.Dir(socket))
	if err != nil {
		return "", err
	}
	owner, ok := parent.Sys().(*syscall.Stat_t)
	if !ok || int(owner.Uid) != os.Getuid() || !parent.IsDir() || parent.Mode().Perm()&0077 != 0 {
		return "", fmt.Errorf("unsafe system daemon runtime %s", filepath.Dir(socket))
	}
	return socket, nil
}
