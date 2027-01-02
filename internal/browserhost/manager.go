package browserhost

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

type record struct {
	Scope  string `json:"scope"`
	Page   Page   `json:"page"`
	Closed bool   `json:"closed,omitempty"`
}
type Manager struct {
	newTabAction       sync.Mutex
	mu                 sync.Mutex
	create             sync.Mutex
	tabs               map[string]*Tab
	tombstones         map[string]record
	factory            Factory
	store              string
	host, kind, hostOS string
	closed             bool
	selections         map[string]Selection
}
type Selection struct {
	ID       string `json:"id"`
	Revision uint64 `json:"revision"`
}

func New(factory Factory, store, host, kind, hostOS string) *Manager {
	m := &Manager{factory: factory, store: store, host: host, kind: kind, hostOS: hostOS, tabs: map[string]*Tab{}, tombstones: map[string]record{}, selections: map[string]Selection{}}
	if store != "" {
		if data, e := os.ReadFile(store); e == nil {
			var rows []record
			if json.Unmarshal(data, &rows) == nil {
				for _, r := range rows {
					if ValidScope(r.Scope) && ValidID(r.Page.ID) && ValidURL(r.Page.URL) {
						if r.Closed {
							m.tombstones[r.Scope+"/"+r.Page.ID] = r
						} else {
							m.tabs[r.Scope+"/"+r.Page.ID] = m.tab(r.Scope, r.Page)
						}
					}
				}
			}
		}
	}
	return m
}
func (m *Manager) tab(scope string, p Page) *Tab {
	return &Tab{manager: m, scope: scope, page: p, clients: map[string]*viewer{}, viewport: Viewport{1280, 720, 1}}
}
func (m *Manager) persistLocked() {
	if m.store == "" {
		return
	}
	rows := []record{}
	for _, t := range m.tabs {
		t.mu.Lock()
		p := t.page
		t.mu.Unlock()
		rows = append(rows, record{Scope: t.scope, Page: p})
	}
	for _, r := range m.tombstones {
		rows = append(rows, r)
	}
	data, e := json.Marshal(rows)
	if e != nil {
		return
	}
	dir := filepath.Dir(m.store)
	if os.MkdirAll(dir, 0700) != nil {
		return
	}
	f, e := os.CreateTemp(dir, ".tabs-*")
	if e != nil {
		return
	}
	defer os.Remove(f.Name())
	if f.Chmod(0600) != nil {
		f.Close()
		return
	}
	_, e = f.Write(data)
	if f.Close() != nil || e != nil {
		return
	}
	_ = os.Rename(f.Name(), m.store)
}
func (m *Manager) Ensure(ctx context.Context, scope, id, rawURL string) (*Tab, error) {
	if !ValidScope(scope) || !ValidID(id) || ScopeForNative(id) != scope || !ValidURL(rawURL) {
		return nil, errors.New("Invalid browser tab")
	}
	m.create.Lock()
	defer m.create.Unlock()
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, ErrUnavailable
	}
	if _, closed := m.tombstones[scope+"/"+id]; closed {
		m.mu.Unlock()
		return nil, errors.New("Browser tab closed")
	}
	t := m.tabs[scope+"/"+id]
	m.mu.Unlock()
	if t == nil {
		t = m.tab(scope, Page{ID: id, URL: rawURL})
		m.mu.Lock()
		if len(m.tabs) >= 64 {
			m.mu.Unlock()
			return nil, errors.New("Close an unused browser tab")
		}
		m.tabs[scope+"/"+id] = t
		m.mu.Unlock()
	}
	t.mu.Lock()
	existing := t.source
	t.mu.Unlock()
	if existing != nil {
		if alive, ok := existing.(interface{ Alive() bool }); !ok || alive.Alive() {
			return t, nil
		}
		t.stop(true)
		t = m.tab(scope, t.State().Page)
		m.mu.Lock()
		m.tabs[scope+"/"+id] = t
		m.mu.Unlock()
	}
	source, e := m.factory(ctx, scope, id, t.page.URL)
	if e != nil {
		return nil, e
	}
	if e = t.start(source); e != nil {
		source.Close()
		return nil, e
	}
	m.mu.Lock()
	m.persistLocked()
	m.mu.Unlock()
	return t, nil
}
func (m *Manager) Get(scope, id string) (*Tab, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tabs[scope+"/"+id]
	return t, ok
}
func (m *Manager) Forget(scope, id string) {
	m.mu.Lock()
	t := m.tabs[scope+"/"+id]
	delete(m.tabs, scope+"/"+id)
	if t != nil {
		m.tombstones[scope+"/"+id] = record{Scope: scope, Page: t.State().Page, Closed: true}
	}
	m.persistLocked()
	m.mu.Unlock()
	if t != nil {
		t.stop(false)
	}
}
func (m *Manager) CloseTab(scope, id string) {
	m.mu.Lock()
	t := m.tabs[scope+"/"+id]
	delete(m.tabs, scope+"/"+id)
	if t != nil {
		m.tombstones[scope+"/"+id] = record{Scope: scope, Page: t.State().Page, Closed: true}
	}
	m.persistLocked()
	m.mu.Unlock()
	if t != nil {
		t.stop(true)
	}
}
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	tabs := []*Tab{}
	for _, t := range m.tabs {
		tabs = append(tabs, t)
	}
	m.mu.Unlock()
	for _, t := range tabs {
		t.stop(true)
	}
}
func (m *Manager) Detach() {
	m.mu.Lock()
	m.closed = true
	tabs := []*Tab{}
	for _, t := range m.tabs {
		tabs = append(tabs, t)
	}
	m.mu.Unlock()
	for _, t := range tabs {
		t.stop(false)
	}
}
func (m *Manager) List(scope string) []State {
	m.mu.Lock()
	tabs := []*Tab{}
	for _, t := range m.tabs {
		if t.scope == scope {
			tabs = append(tabs, t)
		}
	}
	m.mu.Unlock()
	states := []State{}
	for _, t := range tabs {
		states = append(states, t.State())
	}
	sort.Slice(states, func(i, j int) bool { return states[i].ID < states[j].ID })
	return states
}
func (m *Manager) NewTab(ctx context.Context, scope, rawURL string) (*Tab, error) {
	prefix := strings.TrimPrefix(scope, "chat-")
	if scope == "desktop" {
		prefix = "browser"
	}
	return m.Ensure(ctx, scope, prefix+":"+rand.Text(), rawURL)
}

// Serve runs behind the app's authentication and caller-scope checks. A private
// desktop IPC listener may mount it too; it is never an anonymous viewer server.
func (m *Manager) Serve(w http.ResponseWriter, r *http.Request, scope, id, op string) {
	if !ValidScope(scope) || !SameOrigin(r) {
		http.Error(w, "Browser access unavailable", 403)
		return
	}
	if id == "" {
		switch r.Method {
		case http.MethodGet:
			WriteJSON(w, map[string]any{"tabs": m.List(scope), "host": m.host, "hostOS": m.hostOS, "backend": m.kind, "selection": m.Selection(scope)})
		case http.MethodPost:
			var p struct {
				ID  string `json:"id"`
				URL string `json:"url"`
			}
			if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16000)).Decode(&p) != nil {
				http.Error(w, "Invalid browser tab", 400)
				return
			}
			var t *Tab
			var e error
			if p.ID != "" {
				t, e = m.Ensure(r.Context(), scope, p.ID, p.URL)
			} else {
				t, e = m.NewTab(r.Context(), scope, p.URL)
			}
			if e != nil {
				http.Error(w, e.Error(), 503)
				return
			}
			WriteJSON(w, t.State())
		default:
			w.WriteHeader(405)
		}
		return
	}
	t, ok := m.Get(scope, id)
	if !ok {
		http.Error(w, "Browser tab closed", 404)
		return
	}
	if r.Method == http.MethodDelete && op == "" {
		m.CloseTab(scope, id)
		w.WriteHeader(204)
		return
	}
	if op == "" && r.Method == http.MethodGet {
		t.refresh(r.Context())
		WriteJSON(w, t.State())
		return
	}
	var e error
	t, e = m.Ensure(r.Context(), scope, id, t.State().URL)
	if e != nil {
		http.Error(w, e.Error(), 503)
		return
	}
	switch op {
	case "clients":
		if r.Method != http.MethodPost {
			w.WriteHeader(405)
			return
		}
		var p struct {
			Name string `json:"name"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&p) != nil {
			http.Error(w, "Invalid viewer", 400)
			return
		}
		v, e := t.register(p.Name)
		if e != nil {
			http.Error(w, e.Error(), 409)
			return
		}
		WriteJSON(w, map[string]any{"clientID": v.actor.ID, "clientProof": v.proof, "state": t.State(), "hostOS": m.hostOS})
	case "control":
		t.controlSocket(w, r)
	case "rfb":
		t.rfbSocket(w, r)
	case "cursor":
		t.cursor(w, r)
	default:
		http.NotFound(w, r)
	}
}
func (m *Manager) Selection(scope string) Selection {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.selections[scope]
}
func (m *Manager) selectTab(scope, id string) {
	m.mu.Lock()
	s := m.selections[scope]
	s.ID = id
	s.Revision++
	m.selections[scope] = s
	m.mu.Unlock()
}

// ClosedIDs is authoritative source closure, distinct from a detached viewer.
func (m *Manager) ClosedIDs() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	ids := make([]string, 0, len(m.tombstones))
	for _, r := range m.tombstones {
		ids = append(ids, r.Page.ID)
	}
	return ids
}
