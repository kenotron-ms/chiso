package server

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	crush "github.com/charmbracelet/crush/chisoembedded"
	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/termuxbridge"
	"github.com/kenotron-ms/chiso/internal/transport"
)

const termuxHostID = "termux:phone"

type nativeTermux struct {
	manager         *termuxbridge.Manager
	syncMu          sync.Mutex
	credentialStamp string
}
type termuxTransport struct{ manager *termuxbridge.Manager }

func NewTermuxTransport(manager *termuxbridge.Manager) RemoteTransport {
	return &termuxTransport{manager}
}
func (t *termuxTransport) Name() string { return "termux" }
func (t *termuxTransport) host() transport.HostRef {
	return transport.HostRef{ID: termuxHostID, DisplayName: "Termux", Addr: "On this phone"}
}
func (t *termuxTransport) Discover(context.Context) ([]transport.HostRef, error) {
	if !t.manager.Status().Enabled {
		return []transport.HostRef{}, nil
	}
	return []transport.HostRef{t.host()}, nil
}
func (t *termuxTransport) Dial(ctx context.Context, h transport.HostRef) (net.Conn, error) {
	if h.ID != termuxHostID {
		return nil, errors.New("Unknown Termux workspace")
	}
	return t.manager.Dial(ctx, "sessiond")
}
func (t *termuxTransport) DialChat(ctx context.Context, h transport.HostRef) (net.Conn, error) {
	if h.ID != termuxHostID {
		return nil, errors.New("Unknown Termux workspace")
	}
	return t.manager.Dial(ctx, "chat")
}
func (t *termuxTransport) Probe(ctx context.Context, h transport.HostRef) (ProbeReport, error) {
	if h.ID != termuxHostID {
		return ProbeReport{}, errors.New("Unknown Termux workspace")
	}
	p, err := t.manager.Probe(ctx)
	if err != nil {
		return ProbeReport{State: "unknown"}, err
	}
	return ProbeReport{State: "present", Path: p.Binary, User: p.User}, nil
}
func (t *termuxTransport) Install(context.Context, transport.HostRef) error {
	return errors.New("Open Termux setup")
}
func (t *termuxTransport) Forget(_ context.Context, h transport.HostRef) error {
	if h.ID != termuxHostID {
		return errors.New("Unknown Termux workspace")
	}
	return t.manager.Forget()
}

func (s *Server) installNativeTermux(m *termuxbridge.Manager, protect func(http.Handler) http.Handler) {
	s.termux = &nativeTermux{manager: m}
	m.BeforeChat = s.syncTermuxProviders
	m.Changed = func() {
		status := m.Status()
		if !status.Enabled {
			s.hub.Remotes().Remove(termuxHostID)
			return
		}
		if status.State != "connected" {
			return
		}
		peer := m.Peer()
		if peer == nil {
			return
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if s.syncTermuxProviders(ctx) != nil {
				return
			}
			current := m.Peer()
			if current == nil || current.Generation != peer.Generation || !m.Status().Enabled {
				return
			}
			_ = s.hub.Remotes().Add(transport.HostRef{ID: termuxHostID, DisplayName: "Termux", Addr: "On this phone"})
		}()
	}
	for _, route := range []string{"GET /api/android/termux", "POST /api/android/termux/{action}"} {
		s.mux.Handle(route, protect(http.HandlerFunc(s.handleNativeTermux)))
	}
}
func nativeJSON(w http.ResponseWriter, status int, value any) {
	data, err := json.Marshal(value)
	if err != nil {
		http.Error(w, "Response unavailable", 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	_, _ = w.Write(data)
}
func (s *Server) handleNativeTermux(w http.ResponseWriter, r *http.Request) {
	m := s.termux.manager
	if r.Method == http.MethodGet {
		nativeJSON(w, 200, m.Status())
		return
	}
	if !s.connectionRequestMutation(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	switch r.PathValue("action") {
	case "observe":
		if m.Status().Enabled {
			_, _ = m.Probe(ctx)
		}
	case "connect":
		var preference struct {
			ShareProviders bool `json:"shareProviders"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&preference) != nil {
			nativeJSON(w, 400, map[string]string{"error": "Invalid workspace preference"})
			return
		}
		if m.ShareProviders(preference.ShareProviders) != nil {
			nativeJSON(w, 500, map[string]string{"error": "Could not save workspace preference"})
			return
		}
		if _, err := m.Prepare(ctx); err != nil {
			nativeJSON(w, 503, map[string]string{"error": "Termux setup unavailable"})
			return
		}
	case "launch":
		status := m.Status()
		if !status.Enabled || status.State == "setup-required" {
			nativeJSON(w, 200, map[string]any{"status": status})
			return
		}
		launch, err := m.Prepare(ctx)
		if err != nil {
			nativeJSON(w, 503, map[string]string{"error": "Termux setup unavailable"})
			return
		}
		if launch != nil && !m.Claim(launch.Operation) {
			launch = nil
		}
		nativeJSON(w, 200, map[string]any{"status": m.Status(), "launch": launch})
		return
	case "failed":
		var in struct{ Operation, Reason string }
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&in) != nil {
			nativeJSON(w, 400, map[string]string{"error": "Invalid setup result"})
			return
		}
		if in.Reason != "install" && in.Reason != "permission" && in.Reason != "external" {
			in.Reason = "start"
		}
		m.Failed(in.Operation, in.Reason)
	case "forget":
		if m.Forget() != nil {
			nativeJSON(w, 500, map[string]string{"error": "Could not forget Termux"})
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	nativeJSON(w, 200, m.Status())
}
func (s *Server) syncTermuxProviders(ctx context.Context) error {
	if s.termux == nil {
		return nil
	}
	t := s.termux
	status := t.manager.Status()
	peer := t.manager.Peer()
	if !status.Enabled || status.State != "connected" || peer == nil {
		return termuxbridge.ErrNotReady
	}
	stamp := peer.Generation + ":" + strconv.FormatBool(status.ShareProviders) + ":" + sharedProviderStamp()
	t.syncMu.Lock()
	defer t.syncMu.Unlock()
	if t.credentialStamp == stamp {
		return nil
	}
	keys := map[string]string{}
	if status.ShareProviders {
		keys = sharedProviderKeys()
	}
	if err := t.manager.SyncProviders(ctx, keys); err != nil {
		return err
	}
	current := t.manager.Peer()
	if current == nil || current.Generation != peer.Generation {
		return termuxbridge.ErrNotReady
	}
	t.credentialStamp = stamp
	return nil
}
func nativeProviderImportsPath() string {
	return filepath.Join(sdkDataDir(), "native-provider-imports.json")
}
func loadNativeProviderImports() (map[string]bool, error) {
	result := map[string]bool{}
	data, err := os.ReadFile(nativeProviderImportsPath())
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(data, &result); err != nil {
		return nil, err
	}
	return result, nil
}
func saveNativeProviderImports(imported map[string]bool) error {
	data, err := json.Marshal(imported)
	if err != nil {
		return err
	}
	return atomicfile.Write(nativeProviderImportsPath(), data, 0600)
}

// An explicit edit in Termux becomes its own credential. Later phone snapshots
// cannot overwrite it or its native subscription account.
func markNativeProviderOwned(id string) error {
	imported, err := loadNativeProviderImports()
	if err != nil {
		return err
	}
	imported[id] = false
	return saveNativeProviderImports(imported)
}

// ApplyNativeProviderSnapshot is reachable only through the paired native
// transport, never a public GET or an agent-visible credential response.
func (s *Server) ApplyNativeProviderSnapshot(keys map[string]string) error {
	known := map[string]bool{}
	for _, p := range crush.ProviderCatalog() {
		known[p.ID] = true
	}
	for id, key := range keys {
		if !known[id] || key == "" || len(key) > 32*1024 || strings.ContainsAny(key, "\x00\r\n") {
			return errors.New("Invalid provider snapshot")
		}
	}
	sharedProviderMu.Lock()
	defer sharedProviderMu.Unlock()
	imported, err := loadNativeProviderImports()
	if err != nil {
		return err
	}
	for id, fromPhone := range imported {
		if !known[id] {
			return errors.New("Unknown provider import")
		}
		if fromPhone && keys[id] == "" {
			if id == "anthropic" {
				_, err = s.ai.ClearKey()
			} else {
				err = sharedProviderStore(id).Clear()
			}
			if err != nil {
				return err
			}
			delete(imported, id)
		}
	}
	for id, key := range keys {
		fromPhone, known := imported[id]
		if known && !fromPhone {
			continue
		}
		if !known && sharedProviderStore(id).Present() {
			imported[id] = false
			continue
		}
		if id == "anthropic" {
			_, err = s.ai.SaveKey(key)
		} else {
			err = sharedProviderStore(id).Save(key)
		}
		if err != nil {
			return err
		}
		imported[id] = true
	}
	if err = saveNativeProviderImports(imported); err != nil {
		return err
	}
	s.sdkChats.reads.invalidate()
	return nil
}
