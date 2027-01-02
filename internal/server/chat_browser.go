package server

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"

	"github.com/kenotron-ms/chiso/internal/browserautomation"
)

const chromiumHostID = "local-chromium"
const browserNewTabHeader = "X-Chiso-Browser-New-Tab"
const browserCommandRoute = "POST /api/sdk-chats/{id}/browser"
const browserListingRoute = "GET /api/sdk-chats/{id}/browser"

type browserCommand struct {
	Action     string `json:"action"`
	HostID     string `json:"hostId"`
	ID         string `json:"id"`
	URL        string `json:"url"`
	Background bool   `json:"background"`
	Selector   string `json:"selector,omitempty"`
	Ref        string `json:"ref,omitempty"`
	Text       string `json:"text,omitempty"`
	Script     string `json:"script,omitempty"`
}

type browserTab struct {
	CanKeyboard bool      `json:"canKeyboard,omitempty"`
	CanResize   bool      `json:"canResize,omitempty"`
	CanPointer  bool      `json:"canPointer,omitempty"`
	CanClick    bool      `json:"canClick,omitempty"`
	HostID      string    `json:"hostId"`
	SessionID   string    `json:"sessionId"`
	ID          target.ID `json:"id"`
	URL         string    `json:"url"`
	Title       string    `json:"title"`
}

type browserListing struct {
	HostID         string       `json:"hostId"`
	SessionID      string       `json:"sessionId"`
	CanCreate      bool         `json:"canCreate"`
	RouteCanCreate bool         `json:"routeCanCreate,omitempty"`
	Tabs           []browserTab `json:"tabs"`
}

// Each chat gets a private Chromium process, profile and debugging pipe.
// The HTTP client never owns the process or supplies a debugging endpoint.
type chatBrowser struct {
	mu      sync.Mutex
	life    context.Context
	retire  context.CancelFunc
	root    context.Context
	stop    context.CancelFunc
	idle    *time.Timer
	actions map[target.ID]*pageActions
	casts   map[browserViewKey]*tabCast
}

func (s *Server) browserForRequest(r *http.Request) (*chatBrowser, string, int) {
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	id := r.PathValue("id")
	if r.Header.Get("X-Chiso-Remote-Chat") != "" {
		listing := r.Pattern == browserListingRoute && r.Header.Get("Upgrade") == ""
		view := r.Pattern == browserViewRoute && strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
		create := r.Pattern == browserCommandRoute && r.Header.Get("Upgrade") == "" && r.Header.Get(browserNewTabHeader) == "1"
		if !((r.Method == http.MethodGet && (listing || view)) || create) || r.Header.Get("X-Chiso-Origin") != "" ||
			r.Header.Get("X-Chiso-Remote-Origin-Chat") != "" || !s.remoteChatBridgeRequest(r) {
			return nil, "", http.StatusForbidden
		}
	} else if !humanBrowserRequest(r) || r.Header.Get("X-Chiso-Origin") != "" {
		if !s.agentChatRequest(r) {
			return nil, "", http.StatusForbidden
		}
		origin := h.originTokenChats[r.Header.Get("X-Chiso-Origin")]
		if origin == "" || id != origin {
			return nil, "", http.StatusForbidden
		}
	}
	chat := h.chats[id]
	if chat == nil || chat.Archived || h.recoveryClosing {
		return nil, "", http.StatusNotFound
	}
	if h.browsers == nil {
		h.browsers = make(map[string]*chatBrowser)
	}
	if h.browsers[id] == nil {
		life, cancel := context.WithCancel(context.Background())
		h.browsers[id] = &chatBrowser{life: life, retire: cancel}
	}
	return h.browsers[id], id, 0
}

func (b *chatBrowser) start() error {
	if b.root != nil && b.root.Err() == nil {
		return nil
	}
	b.reset()
	opts := []chromedp.ExecAllocatorOption{chromedp.Headless, chromedp.NoFirstRun, chromedp.NoDefaultBrowserCheck,
		chromedp.Flag("no-sandbox", false), chromedp.Flag("disable-background-networking", true),
		// Keep native compositor DIPs stable across host displays. Each tab
		// receives its controller's DPR through the device metrics override.
		chromedp.Flag("force-device-scale-factor", "1"), chromedp.StartTimeout(8 * time.Second)}
	if path := os.Getenv("CHISO_CHROMIUM_EXECUTABLE"); path != "" {
		opts = append(opts, chromedp.ExecPath(path))
	}
	alloc, release := chromedp.NewExecAllocator(b.life, opts...)
	ctx, stop := chromedp.NewContext(alloc)
	if err := chromedp.Do(ctx); err != nil {
		stop()
		release()
		return err
	}
	b.root = ctx
	b.stop = func() { stop(); release() }
	return nil
}

func (b *chatBrowser) reset() {
	if b.idle != nil {
		b.idle.Stop()
		b.idle = nil
	}
	b.actions = nil
	if b.stop != nil {
		b.stop()
		b.stop = nil
		b.root = nil
	}
}

// A short grace period reuses a successful capability probe for the ensuing
// create. Chromium is authoritative about popups and page-initiated closure.
func (b *chatBrowser) releaseIfEmpty() {
	if b.idle != nil {
		return
	}
	root := b.root
	b.idle = time.AfterFunc(5*time.Second, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		if root != b.root {
			return
		}
		b.idle = nil
		ctx, cancel := context.WithTimeout(root, 3*time.Second)
		defer cancel()
		pages, err := b.pages(ctx)
		if root.Err() != nil || (err == nil && len(pages) == 0) {
			b.reset()
		}
	})
}

func (b *chatBrowser) pages(ctx context.Context) ([]*target.Info, error) {
	infos, err := chromedp.Targets(ctx)
	if err != nil {
		return nil, err
	}
	pages := infos[:0]
	rootID := chromedp.FromContext(b.root).Target.TargetID
	for _, info := range infos {
		if info.Type == "page" && info.Subtype == "" && info.TargetID != rootID {
			pages = append(pages, info)
		}
	}
	for id := range b.actions {
		if !slices.ContainsFunc(pages, func(info *target.Info) bool { return info.TargetID == id }) {
			delete(b.actions, id)
		}
	}
	return pages, nil
}

func (b *chatBrowser) run(ctx context.Context, chat string, cmd browserCommand) (any, int) {
	switch cmd.Action {
	case "inspect", "type", "evaluate":
		return b.pageAction(ctx, cmd)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if ctx.Err() != nil || b.life.Err() != nil {
		return "Chat unavailable", 404
	}
	listing := browserListing{HostID: chromiumHostID, SessionID: chat, Tabs: []browserTab{}}
	list := cmd.Action == "tabs" || cmd.Action == "hosts"
	if !list && cmd.Action != "new_tab" && b.root == nil {
		return "Tab unavailable", 404
	}
	if err := b.start(); err != nil {
		log.Printf("chat browser startup: %v", err)
		if list {
			return listing, 200
		}
		return "Chromium unavailable", 503
	}
	// Finish admitted commands even if the viewer disconnects. Listing the
	// chat reconciles an uncertain creation without issuing it a second time.
	call, cancel := context.WithTimeout(b.root, 10*time.Second)
	defer cancel()
	c := chromedp.FromContext(b.root)
	if cmd.Action == "new_tab" {
		// Each chat tab is the selected page of its own headless window. A
		// viewer can stream it without hiding a sibling tab's compositor.
		result, err := cdp.Call(call, c.Browser, target.CreateTarget, target.CreateTargetParams{
			URL: cmd.URL, NewWindow: new(true), Background: &cmd.Background,
		})
		if err != nil {
			b.releaseIfEmpty()
			return "Tab creation unconfirmed", 502
		}
		return browserTab{HostID: chromiumHostID, SessionID: chat, ID: result.TargetID, URL: cmd.URL}, 201
	}
	infos, err := b.pages(call)
	if err != nil {
		return "Chromium unavailable", 503
	}
	listing.CanCreate = true
	for _, info := range infos {
		tab := browserTab{HostID: chromiumHostID, SessionID: chat, ID: info.TargetID, URL: info.URL, Title: info.Title}
		listing.Tabs = append(listing.Tabs, tab)
	}
	if len(listing.Tabs) == 0 {
		b.releaseIfEmpty()
	}
	if list {
		sort.Slice(listing.Tabs, func(i, j int) bool { return listing.Tabs[i].ID < listing.Tabs[j].ID })
		return listing, 200
	}
	for _, tab := range listing.Tabs {
		if string(tab.ID) != cmd.ID {
			continue
		}
		if cmd.Action == "close_tab" {
			if _, err := cdp.Call(call, c.Browser, target.CloseTarget, target.CloseTargetParams{TargetID: tab.ID}); err != nil {
				return "Tab closure unconfirmed", 502
			}
			b.releaseIfEmpty()
		}
		return tab, 200
	}
	return "Tab unavailable", 404
}

func (s *Server) handleChatBrowser(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	b, chat, status := s.browserForRequest(r)
	if status != 0 {
		http.Error(w, "Chat unavailable", status)
		return
	}
	cmd := browserCommand{Action: "tabs"}
	if r.Method == http.MethodPost {
		cmd = browserCommand{}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&cmd); err != nil || decoder.Decode(&struct{}{}) != io.EOF || cmd.HostID != chromiumHostID {
			http.Error(w, "Invalid browser command", 400)
			return
		}
		if r.Header.Get("X-Chiso-Remote-Chat") != "" && cmd.Action != "new_tab" {
			http.Error(w, "Browser command unavailable", http.StatusForbidden)
			return
		}
		switch cmd.Action {
		case "hosts", "tabs":
		case "tab_info", "close_tab", "inspect", "type", "evaluate":
			if len(cmd.Selector) > 1000 || len(cmd.Text) > 16000 || len(cmd.Script) > browserautomation.MaxScriptBytes {
				http.Error(w, "Browser command too large", 400)
				return
			}
			if cmd.Ref != "" && cmd.Selector != "" {
				http.Error(w, "Choose either ref or selector", 400)
				return
			}
			if cmd.Action == "evaluate" && (cmd.Ref != "" || cmd.Selector != "" || strings.TrimSpace(cmd.Script) == "" || strings.ContainsRune(cmd.Script, '\x00')) {
				http.Error(w, "Provide a script and tab ID", 400)
				return
			}
			if cmd.Action == "type" && cmd.Text == "" {
				http.Error(w, "Text is required", 400)
				return
			}
			if cmd.ID == "" {
				http.Error(w, "Choose a tab", 400)
				return
			}
		case "new_tab":
			if cmd.URL == "" {
				cmd.URL = "about:blank"
			}
			if cmd.URL != "about:blank" {
				u, err := url.ParseRequestURI(cmd.URL)
				if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil {
					http.Error(w, "Use an HTTP or HTTPS address", 400)
					return
				}
			}
		default:
			http.Error(w, "Unknown browser action", 400)
			return
		}
	}
	value, status := b.run(r.Context(), chat, cmd)
	if listing, ok := value.(browserListing); ok && r.Method == http.MethodGet {
		listing.RouteCanCreate = r.Header.Get("X-Chiso-Remote-Chat") == "1" && r.Header.Get(browserNewTabHeader) == "1"
		if path := macBrowserSocket(); path != "" {
			tabs, err := listMacTabs(r.Context(), path, chat)
			if err == nil {
				listing.Tabs = append(listing.Tabs, tabs...)
			}
		}
		value = listing
	}
	if message, ok := value.(string); ok {
		http.Error(w, message, status)
		return
	}
	writeSDKJSON(w, status, value)
}
