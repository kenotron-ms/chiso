package termuxbridge

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

// Launch is delivered only through the Android app's private backend socket.
// The public status surface never includes its one-use bootstrap capability.
type Launch struct {
	Operation  string   `json:"operation"`
	Executable string   `json:"executable"`
	Arguments  []string `json:"arguments"`
}
type Status struct {
	State          string `json:"state"`
	Enabled        bool   `json:"enabled"`
	ShareProviders bool   `json:"shareProviders"`
	Operation      string `json:"operation,omitempty"`
	Reason         string `json:"reason,omitempty"`
	Home           string `json:"home,omitempty"`
}
type savedPeer struct {
	Enabled        bool      `json:"enabled"`
	ShareProviders bool      `json:"shareProviders"`
	Info           *PeerInfo `json:"peer,omitempty"`
}
type pendingBootstrap struct {
	bootstrap Bootstrap
	listener  net.Listener
	expires   time.Time
	issued    bool
}

type Manager struct {
	mu                 sync.Mutex
	id                 *identity
	dir, binary, build string
	saved              savedPeer
	pending            *pendingBootstrap
	state, reason      string
	Changed            func()
	BeforeChat         func(context.Context) error
	browserConnections map[net.Conn]context.CancelFunc
}

func SourceFingerprint(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
func NewManager(dir, binary string) (*Manager, error) {
	id, err := loadIdentity(dir)
	if err != nil {
		return nil, err
	}
	build, err := SourceFingerprint(binary)
	if err != nil {
		return nil, err
	}
	m := &Manager{id: id, dir: dir, binary: binary, build: build, state: "disconnected"}
	if b, e := os.ReadFile(filepath.Join(dir, "peer.json")); e == nil {
		if err = json.Unmarshal(b, &m.saved); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(e) {
		return nil, e
	}
	return m, nil
}
func (m *Manager) saveLocked() error {
	data, err := json.Marshal(m.saved)
	if err != nil {
		return err
	}
	return atomicfile.Write(filepath.Join(m.dir, "peer.json"), data, 0600)
}
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := Status{State: m.state, Enabled: m.saved.Enabled, ShareProviders: m.saved.ShareProviders, Reason: m.reason}
	if m.pending != nil {
		s.Operation = m.pending.bootstrap.Operation
	}
	if m.saved.Info != nil {
		s.Home = m.saved.Info.Home
	}
	return s
}

func (m *Manager) ShareProviders(share bool) error {
	m.mu.Lock()
	m.saved.ShareProviders = share
	err := m.saveLocked()
	m.mu.Unlock()
	if err == nil {
		m.notify()
	}
	return err
}
func (m *Manager) Peer() *PeerInfo {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.saved.Info == nil {
		return nil
	}
	copy := *m.saved.Info
	return &copy
}
func (m *Manager) notify() {
	if m.Changed != nil {
		m.Changed()
	}
}

// Probe observes the existing process; it never starts one or replays input.
func (m *Manager) Probe(ctx context.Context) (*PeerInfo, error) {
	info := m.Peer()
	if info == nil {
		return nil, errors.New("Connect Termux")
	}
	c, r, err := m.open(ctx, info, "probe")
	if err == nil {
		defer c.Close()
		if r.Info == nil || r.Info.Generation != info.Generation || r.Info.Build != m.build || r.Info.Binary != m.binary {
			err = errors.New("Termux runtime changed")
		}
	}
	m.mu.Lock()
	previous := m.state
	if err == nil {
		m.state = "connected"
		m.reason = ""
	} else if m.pending == nil {
		m.state = "disconnected"
	}
	m.mu.Unlock()
	if previous != m.Status().State {
		m.notify()
	}
	if err != nil {
		return nil, err
	}
	return info, nil
}
func (m *Manager) open(ctx context.Context, info *PeerInfo, kind string) (net.Conn, message, error) {
	var empty message
	m.mu.Lock()
	enabled := m.saved.Enabled
	m.mu.Unlock()
	if !enabled {
		return nil, empty, ErrNotReady
	}
	if info == nil || !loopback(info.Address) {
		return nil, empty, errors.New("Connect Termux")
	}
	cert, err := parseCertificate(info.Certificate)
	if err != nil {
		return nil, empty, err
	}
	dialer := tls.Dialer{NetDialer: &net.Dialer{Timeout: handshakeTimeout}, Config: m.id.client(cert)}
	c, err := dialer.DialContext(ctx, "tcp", info.Address)
	if err != nil {
		return nil, empty, err
	}
	withDeadline(ctx, c)
	m.mu.Lock()
	enabled = m.saved.Enabled
	m.mu.Unlock()
	if !enabled {
		c.Close()
		return nil, empty, ErrNotReady
	}
	r := reader(c)
	if err = writeMessage(c, message{Kind: kind, Generation: info.Generation}); err == nil {
		empty, err = readMessage(r)
	}
	if err == nil && empty.Error != "" {
		err = errors.New(empty.Error)
	}
	if err == nil && (empty.Info == nil || empty.Info.ID != info.ID || empty.Info.Generation != info.Generation) {
		err = errors.New("Termux runtime changed")
	}
	if err != nil {
		c.Close()
		return nil, empty, err
	}
	_ = c.SetDeadline(time.Time{})
	return &bufferedConn{c, r}, empty, nil
}
func (m *Manager) Dial(ctx context.Context, kind string) (net.Conn, error) {
	if kind != "sessiond" && kind != "chat" {
		return nil, errors.New("Invalid workspace stream")
	}
	if kind == "chat" && m.BeforeChat != nil {
		if err := m.BeforeChat(ctx); err != nil {
			return nil, ErrNotReady
		}
	}
	c, _, err := m.open(ctx, m.Peer(), kind)
	if err != nil && kind == "chat" {
		return nil, ErrNotReady
	}
	return c, err
}

// ErrNotReady is raised only before a chat HTTP stream exists. Callers can
// preserve a definitely-unsent draft without replaying uncertain delivery.
var ErrNotReady = errors.New("Termux workspace is reconnecting")

func (m *Manager) SyncProviders(ctx context.Context, keys map[string]string) error {
	c, _, err := m.open(ctx, m.Peer(), "providers")
	if err != nil {
		return err
	}
	defer c.Close()
	withDeadline(ctx, c)
	if err = writeMessage(c, message{Kind: "providers", Providers: keys}); err != nil {
		return err
	}
	response, err := readMessage(reader(c))
	if err == nil && response.Error != "" {
		err = errors.New(response.Error)
	}
	return err
}

// PhoneJobs uses the owner-pinned TLS control channel, not the workspace's
// ordinary MCP HTTP socket. Native event assertion is not exposed to shell tools.
func (m *Manager) PhoneJobs(ctx context.Context, action string, body json.RawMessage) (json.RawMessage, error) {
	if action == "events" && m.BeforeChat != nil {
		if err := m.BeforeChat(ctx); err != nil {
			return nil, ErrNotReady
		}
	}
	c, _, err := m.open(ctx, m.Peer(), "phone-jobs")
	if err != nil {
		return nil, err
	}
	defer c.Close()
	withDeadline(ctx, c)
	if err = writeMessage(c, message{Kind: "phone-jobs", PhoneAction: action, PhoneBody: body}); err != nil {
		return nil, err
	}
	response, err := readMessage(reader(c))
	if err == nil && response.Error != "" {
		err = errors.New(response.Error)
	}
	if err == nil && response.Kind != "phone-jobs" {
		err = errors.New("Phone control unavailable")
	}
	return response.PhoneBody, err
}

// Prepare returns the same operation until it is claimed or canonically fails.
// Reconciliation after a lost callback reuses Termux's locked runtime identity.
func (m *Manager) Prepare(ctx context.Context) (*Launch, error) {
	m.mu.Lock()
	if !m.saved.Enabled {
		m.saved.Enabled = true
		if err := m.saveLocked(); err != nil {
			m.mu.Unlock()
			return nil, err
		}
	}
	m.mu.Unlock()
	if info, err := m.Probe(ctx); err == nil && info != nil {
		return nil, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pending != nil && time.Now().Before(m.pending.expires) {
		return m.launchLocked(), nil
	}
	if m.pending != nil {
		m.pending.listener.Close()
		m.pending = nil
	}
	op, err := randomID()
	if err != nil {
		return nil, err
	}
	nonce, err := randomID()
	if err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	b := Bootstrap{Executable: m.binary, ID: identityID(m.id.leaf), Operation: op, Nonce: nonce, Callback: ln.Addr().String(), Certificate: certificatePEM(m.id.leaf), Build: m.build}
	p := &pendingBootstrap{bootstrap: b, listener: tls.NewListener(ln, m.id.server(nil)), expires: time.Now().Add(60 * time.Second)}
	m.pending = p
	m.saved.Enabled = true
	m.state = "connecting"
	m.reason = ""
	if err = m.saveLocked(); err != nil {
		p.listener.Close()
		m.pending = nil
		return nil, err
	}
	go m.accept(p)
	return m.launchLocked(), nil
}
func (m *Manager) launchLocked() *Launch {
	if m.pending == nil || m.pending.issued {
		return nil
	}
	b, _ := json.Marshal(m.pending.bootstrap)
	return &Launch{Operation: m.pending.bootstrap.Operation, Executable: m.binary, Arguments: []string{"android-termux", string(b)}}
}
func (m *Manager) Claim(operation string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pending == nil || m.pending.bootstrap.Operation != operation || m.pending.issued {
		return false
	}
	m.pending.issued = true
	return true
}
func (m *Manager) Failed(operation, reason string) {
	m.mu.Lock()
	if m.pending == nil || m.pending.bootstrap.Operation != operation {
		m.mu.Unlock()
		return
	}
	m.pending.listener.Close()
	m.pending = nil
	m.state = "setup-required"
	m.reason = reason
	m.mu.Unlock()
	m.notify()
}
func (m *Manager) detachBrowsersLocked() []func() {
	closers := make([]func(), 0, len(m.browserConnections))
	for c, cancel := range m.browserConnections {
		conn := c
		stop := cancel
		closers = append(closers, func() { stop(); conn.Close() })
	}
	m.browserConnections = nil
	return closers
}
func (m *Manager) Forget() error {
	m.mu.Lock()
	if m.pending != nil {
		m.pending.listener.Close()
		m.pending = nil
	}
	m.saved.Enabled = false
	m.state = "disconnected"
	m.reason = ""
	closers := m.detachBrowsersLocked()
	err := m.saveLocked()
	m.mu.Unlock()
	for _, close := range closers {
		close()
	}
	m.notify()
	return err
}
func (m *Manager) Close() {
	m.mu.Lock()
	if m.pending != nil {
		m.pending.listener.Close()
		m.pending = nil
	}
	closers := m.detachBrowsersLocked()
	m.mu.Unlock()
	for _, close := range closers {
		close()
	}
}

func (m *Manager) accept(p *pendingBootstrap) {
	go func() { time.Sleep(time.Until(p.expires)); _ = p.listener.Close() }()
	slots := make(chan struct{}, 4)
	for {
		c, err := p.listener.Accept()
		if err != nil {
			return
		}
		select {
		case slots <- struct{}{}:
			go func() { defer func() { <-slots }(); defer c.Close(); m.acceptHello(p, c) }()
		default:
			c.Close()
		}
	}
}
func (m *Manager) acceptHello(p *pendingBootstrap, c net.Conn) {
	_ = c.SetDeadline(time.Now().Add(handshakeTimeout))
	tlsConn, ok := c.(*tls.Conn)
	if !ok || tlsConn.Handshake() != nil {
		return
	}
	r := reader(c)
	hello, err := readMessage(r)
	if err != nil || hello.Kind != "hello" || hello.Info == nil {
		return
	}
	m.mu.Lock()
	current := m.pending == p && time.Now().Before(p.expires) && subtle.ConstantTimeCompare([]byte(hello.Nonce), []byte(p.bootstrap.Nonce)) == 1
	m.mu.Unlock()
	if !current {
		return
	}
	state := tlsConn.ConnectionState()
	if len(state.PeerCertificates) != 1 {
		return
	}
	info := *hello.Info
	info.Certificate = certificatePEM(state.PeerCertificates[0])
	if info.ID != p.bootstrap.ID || info.Build != m.build || info.Binary != m.binary || !loopback(info.Address) || info.Generation == "" || !filepath.IsAbs(info.Home) || info.PID <= 0 {
		return
	}
	probe, reply, err := m.open(context.Background(), &info, "probe")
	if err != nil {
		return
	}
	probe.Close()
	if reply.Info.Build != m.build || reply.Info.Binary != m.binary {
		return
	}
	m.mu.Lock()
	if m.pending != p {
		m.mu.Unlock()
		return
	}
	m.saved.Info = &info
	if err = m.saveLocked(); err == nil {
		m.pending = nil
		m.state = "connected"
		m.reason = ""
	}
	m.mu.Unlock()
	if err != nil {
		return
	}
	_ = writeMessage(c, message{Kind: "accepted", Info: &info})
	p.listener.Close()
	m.notify()
}
