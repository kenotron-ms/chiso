package termuxbridge

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

type Targets struct {
	Browser        *BrowserBroker
	SessiondSocket string
	ChatSocket     string
	Providers      func(map[string]string) error
	PhoneJobs      func(context.Context, string, json.RawMessage) (json.RawMessage, error)
	Close          func()
	DialSessiond   func(context.Context) (net.Conn, error)
}
type PeerOptions struct {
	Directory        string
	RuntimeDirectory string
	Bootstrap        Bootstrap
	Start            func(context.Context) (Targets, error)
}
type peer struct {
	identity         *identity
	ownerCertificate string
	info             PeerInfo
	targets          Targets
	cancel           context.CancelFunc
	mu               sync.Mutex
	connections      map[net.Conn]bool
}

// RunPeer is a singleton native runtime under Termux's UID. A repeated launch
// reconciles with the existing private control socket. It never restarts
// sessiond, sends terminal input, or resubmits an agent message.
func RunPeer(ctx context.Context, opts PeerOptions) error {
	b := opts.Bootstrap
	owner, err := parseCertificate(b.Certificate)
	if err != nil {
		return err
	}
	nonce, err := hex.DecodeString(b.Nonce)
	if err != nil || len(nonce) != 32 || b.ID != identityID(owner) || !loopback(b.Callback) || b.Operation == "" {
		return errors.New("Invalid workspace bootstrap")
	}
	binary, err := os.Executable()
	if err != nil {
		return err
	}
	build, err := SourceFingerprint(binary)
	if err != nil {
		return err
	}
	if build != b.Build || binary != b.Executable {
		return errors.New("Workspace executable changed")
	}
	for _, dir := range []string{opts.Directory, opts.RuntimeDirectory} {
		if !filepath.IsAbs(dir) {
			return errors.New("Private workspace directory required")
		}
		if err = os.MkdirAll(dir, 0700); err != nil {
			return err
		}
	}
	lock, err := os.OpenFile(filepath.Join(opts.RuntimeDirectory, "runtime.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	controlPath := filepath.Join(opts.RuntimeDirectory, "peer.sock")
	deadline := time.Now().Add(12 * time.Second)
	for {
		err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			break
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) && !errors.Is(err, syscall.EAGAIN) {
			return err
		}
		response, callErr := reconcile(ctx, controlPath, b)
		if callErr == nil && response.Kind == "reconciled" {
			return nil
		}
		if callErr == nil && response.Kind != "replacing" {
			return errors.New("Workspace reconciliation refused")
		}
		if time.Now().After(deadline) {
			return errors.New("Workspace is still recovering")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	ownerPath := filepath.Join(opts.Directory, "owner.pem")
	if data, readErr := os.ReadFile(ownerPath); readErr == nil {
		previous, parseErr := parseCertificate(string(data))
		if parseErr != nil || !bytes.Equal(previous.Raw, owner.Raw) {
			return errors.New("Workspace ownership changed")
		}
	} else if !os.IsNotExist(readErr) {
		return readErr
	} else if err = atomicfile.Write(ownerPath, []byte(b.Certificate), 0600); err != nil {
		return err
	}
	id, err := loadIdentity(filepath.Join(opts.Directory, "identity"))
	if err != nil {
		return err
	}
	generation, err := randomID()
	if err != nil {
		return err
	}
	lifetime, cancel := context.WithCancel(ctx)
	defer cancel()
	targets, err := opts.Start(lifetime)
	if err != nil {
		return err
	}
	defer func() {
		cancel()
		if targets.Close != nil {
			targets.Close()
		}
	}()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	tlsListener := tls.NewListener(listener, id.server(owner))
	if err = os.Remove(controlPath); err != nil && !os.IsNotExist(err) {
		return err
	}
	control, err := net.Listen("unix", controlPath)
	if err != nil {
		return err
	}
	defer control.Close()
	defer os.Remove(controlPath)
	if err = os.Chmod(controlPath, 0600); err != nil {
		return err
	}
	home, _ := os.UserHomeDir()
	username := "Termux"
	if u, e := user.Current(); e == nil {
		username = u.Username
	}
	p := &peer{identity: id, ownerCertificate: b.Certificate, info: PeerInfo{ID: b.ID, Address: listener.Addr().String(), Certificate: certificatePEM(id.leaf), Generation: generation, Build: build, Home: home, Binary: binary, User: username, PID: os.Getpid()}, targets: targets, cancel: cancel, connections: map[net.Conn]bool{}}
	defer p.closeConnections()
	data, _ := json.Marshal(p.info)
	if err = atomicfile.Write(filepath.Join(opts.Directory, "runtime.json"), data, 0600); err != nil {
		return err
	}
	go p.serve(lifetime, tlsListener, false)
	go p.serve(lifetime, control, true)
	// Bootstrap acknowledgement failure does not destroy a live singleton.
	// The next launch reconciles through its private control socket.
	_ = p.notify(lifetime, b)
	<-lifetime.Done()
	return nil
}
func reconcile(ctx context.Context, path string, b Bootstrap) (message, error) {
	var response message
	c, err := (&net.Dialer{Timeout: time.Second}).DialContext(ctx, "unix", path)
	if err != nil {
		return response, err
	}
	defer c.Close()
	withDeadline(ctx, c)
	if err = writeMessage(c, message{Kind: "reconnect", Bootstrap: &b}); err != nil {
		return response, err
	}
	return readMessage(reader(c))
}
func (p *peer) notify(ctx context.Context, b Bootstrap) error {
	cert, err := parseCertificate(b.Certificate)
	if err != nil {
		return err
	}
	d := tls.Dialer{NetDialer: &net.Dialer{Timeout: handshakeTimeout}, Config: p.identity.client(cert)}
	c, err := d.DialContext(ctx, "tcp", b.Callback)
	if err != nil {
		return err
	}
	defer c.Close()
	withDeadline(ctx, c)
	if err = writeMessage(c, message{Kind: "hello", Nonce: b.Nonce, Info: &p.info}); err != nil {
		return err
	}
	response, err := readMessage(reader(c))
	if err == nil && (response.Kind != "accepted" || response.Info == nil || response.Info.Generation != p.info.Generation) {
		err = errors.New("Workspace callback not accepted")
	}
	return err
}
func (p *peer) serve(ctx context.Context, listener net.Listener, control bool) {
	slots := make(chan struct{}, 32)
	for {
		c, err := listener.Accept()
		if err != nil {
			return
		}
		select {
		case slots <- struct{}{}:
			p.mu.Lock()
			p.connections[c] = true
			p.mu.Unlock()
			go func() {
				defer func() { c.Close(); p.mu.Lock(); delete(p.connections, c); p.mu.Unlock(); <-slots }()
				p.handle(ctx, c, control)
			}()
		default:
			c.Close()
		}
	}
}
func (p *peer) handle(ctx context.Context, c net.Conn, control bool) {
	withDeadline(ctx, c)
	r := reader(c)
	request, err := readMessage(r)
	if err != nil {
		return
	}
	if control {
		b := request.Bootstrap
		if request.Kind != "reconnect" || b == nil || b.ID != p.info.ID || !loopback(b.Callback) {
			return
		}
		owner, err := parseCertificate(b.Certificate)
		if err != nil {
			return
		}
		expected, _ := parseCertificate(p.ownerCertificate)
		if !bytes.Equal(owner.Raw, expected.Raw) {
			return
		}
		if b.Build != p.info.Build || b.Executable != p.info.Binary {
			_ = writeMessage(c, message{Kind: "replacing"})
			p.cancel()
			return
		}
		if err = p.notify(ctx, *b); err != nil {
			_ = writeMessage(c, message{Kind: "error", Error: "Workspace callback unavailable"})
			return
		}
		_ = writeMessage(c, message{Kind: "reconciled", Info: &p.info})
		return
	}
	if request.Generation != p.info.Generation {
		_ = writeMessage(c, message{Kind: "error", Error: "Workspace runtime changed"})
		return
	}
	if request.Kind == "browser" {
		if p.targets.Browser == nil {
			return
		}
		if writeMessage(c, message{Kind: "ready", Info: &p.info}) != nil {
			return
		}
		_ = c.SetDeadline(time.Time{})
		p.targets.Browser.pump(ctx, c, r)
		return
	}
	if request.Kind == "probe" {
		_ = writeMessage(c, message{Kind: "ready", Info: &p.info})
		return
	}
	if request.Kind == "providers" {
		if p.targets.Providers == nil {
			return
		}
		if writeMessage(c, message{Kind: "ready", Info: &p.info}) != nil {
			return
		}
		keys, err := readMessage(r)
		if err != nil || keys.Kind != "providers" {
			return
		}
		response := message{Kind: "saved", Info: &p.info}
		if err = p.targets.Providers(keys.Providers); err != nil {
			response.Error = "Could not save workspace providers"
		}
		_ = writeMessage(c, response)
		return
	}
	if request.Kind == "phone-jobs" {
		if p.targets.PhoneJobs == nil {
			return
		}
		if writeMessage(c, message{Kind: "ready", Info: &p.info}) != nil {
			return
		}
		call, err := readMessage(r)
		if err != nil || call.Kind != "phone-jobs" {
			return
		}
		body, err := p.targets.PhoneJobs(ctx, call.PhoneAction, call.PhoneBody)
		response := message{Kind: "phone-jobs", Info: &p.info, PhoneBody: body}
		if err != nil {
			response.Error = err.Error()
		}
		_ = writeMessage(c, response)
		return
	}
	path := ""
	switch request.Kind {
	case "sessiond":
		path = p.targets.SessiondSocket
	case "chat":
		path = p.targets.ChatSocket
	}
	if path == "" {
		_ = writeMessage(c, message{Kind: "error", Error: "Workspace stream unavailable"})
		return
	}
	var upstream net.Conn
	if request.Kind == "sessiond" && p.targets.DialSessiond != nil {
		upstream, err = p.targets.DialSessiond(ctx)
	} else {
		upstream, err = (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "unix", path)
	}
	if err != nil {
		_ = writeMessage(c, message{Kind: "error", Error: "Workspace stream unavailable"})
		return
	}
	defer upstream.Close()
	if writeMessage(c, message{Kind: "ready", Info: &p.info}) != nil {
		return
	}
	_ = c.SetDeadline(time.Time{})
	relay(&bufferedConn{c, r}, upstream)
}
func (p *peer) closeConnections() {
	p.mu.Lock()
	connections := make([]net.Conn, 0, len(p.connections))
	for c := range p.connections {
		connections = append(connections, c)
	}
	p.mu.Unlock()
	for _, c := range connections {
		_ = c.Close()
	}
}
