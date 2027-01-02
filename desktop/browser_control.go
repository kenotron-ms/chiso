package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/browserautomation"
)

type browserControlCommand struct {
	SessionID  string  `json:"sessionId,omitempty"`
	Background bool    `json:"background,omitempty"`
	Action     string  `json:"action"`
	ID         string  `json:"id,omitempty"`
	URL        string  `json:"url,omitempty"`
	Selector   string  `json:"selector,omitempty"`
	Ref        string  `json:"ref,omitempty"`
	Text       string  `json:"text,omitempty"`
	Key        string  `json:"key,omitempty"`
	Script     string  `json:"script,omitempty"`
	X          float64 `json:"x,omitempty"`
	Y          float64 `json:"y,omitempty"`
	DeltaX     float64 `json:"deltaX,omitempty"`
	DeltaY     float64 `json:"deltaY,omitempty"`
}

type browserRefSnapshot = browserautomation.Snapshot

func browserControlSocketPath() (string, error) {
	if path := desktopEnv("MUXTERM_BROWSER_CONTROL_SOCKET"); path != "" {
		return path, nil
	}
	_, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(desktopRoot(), "browser-control.sock"), nil
}

func (c *Companion) startBrowserControl() error {
	path, err := browserControlSocketPath()
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0700); err != nil {
		return err
	}
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return fmt.Errorf("browser control path exists and is not a socket: %s", path)
		}
		connection, dialErr := net.DialTimeout("unix", path, 250*time.Millisecond)
		if dialErr == nil {
			_ = connection.Close()
			return errors.New("another Chiso desktop app already owns browser control")
		}
		if err := os.Remove(path); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	if err := os.Chmod(path, 0600); err != nil {
		_ = listener.Close()
		return err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /tabs", c.handleBrowserControlTabs)
	mux.HandleFunc("POST /capture", c.handleBrowserCapture)
	mux.HandleFunc("POST /viewer", c.handleBrowserViewer)
	mux.HandleFunc("POST /action", c.handleBrowserControlAction)
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	c.mu.Lock()
	c.browserControl = server
	c.browserListener = listener
	c.browserSocket = path
	c.mu.Unlock()
	go func() { _ = server.Serve(listener) }()
	return nil
}

func (c *Companion) stopBrowserControl() {
	c.mu.Lock()
	server, listener, path := c.browserControl, c.browserListener, c.browserSocket
	c.browserControl, c.browserListener, c.browserSocket = nil, nil, ""
	c.mu.Unlock()
	if server != nil {
		_ = server.Close()
	}
	if listener != nil {
		_ = listener.Close()
	}
	if path != "" {
		_ = os.Remove(path)
	}
}

func browserControlJSON(writer http.ResponseWriter, value any) {
	writer.Header().Set("Content-Type", "application/json")
	writer.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(writer).Encode(value)
}

func (c *Companion) handleBrowserControlTabs(writer http.ResponseWriter, request *http.Request) {
	c.bridgeMu.Lock()
	active, tabs := c.browserState()
	active, tabs = scopedBrowserTabs(active, tabs, request.URL.Query().Get("sessionId"))
	visible := c.browserViewVisible(active)
	c.bridgeMu.Unlock()
	sort.Slice(tabs, func(i, j int) bool { return tabs[i].ID < tabs[j].ID })
	browserControlJSON(writer, map[string]any{"active": active, "visible": visible, "tabs": tabs})
}

func (c *Companion) browserViewVisible(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return id != "" && c.activeBrowser == id && c.browserVisible && c.browserRect.Width > 0 && c.browserRect.Height > 0
}

// The open IPC request owns a drawable presentation. Closing the connection
// also releases it if the server process exits between snapshot requests.
func (c *Companion) handleBrowserCapture(w http.ResponseWriter, r *http.Request) {
	chat, id := r.URL.Query().Get("sessionId"), r.URL.Query().Get("id")
	if chat == "" || !strings.HasPrefix(id, chat+":") {
		http.NotFound(w, r)
		return
	}
	c.bridgeMu.Lock()
	c.mu.Lock()
	tab := c.browserTabs[id]
	lease := r.URL.Query().Get("lease")
	if tab != nil && lease != "" && tab.control.lease != "" {
		c.mu.Unlock()
		c.bridgeMu.Unlock()
		http.Error(w, "Capture busy", 409)
		return
	}
	if tab != nil {
		if lease != "" {
			tab.control.lease = lease
		}
		tab.captures++
	}
	c.mu.Unlock()
	if tab == nil {
		c.bridgeMu.Unlock()
		http.NotFound(w, r)
		return
	}
	c.browserLayout()
	c.bridgeMu.Unlock()
	defer func() {
		c.bridgeMu.Lock()
		defer c.bridgeMu.Unlock()
		c.mu.Lock()
		tab.captures--
		if lease != "" && tab.control.lease == lease {
			tab.control.lease = ""
			if !tab.control.Local {
				tab.control.set(0, false)
			}
		}
		c.mu.Unlock()
		c.browserLayout()
	}()
	w.WriteHeader(http.StatusOK)
	if http.NewResponseController(w).Flush() == nil {
		<-r.Context().Done()
	}
}

func (c *Companion) handleBrowserControlAction(writer http.ResponseWriter, request *http.Request) {
	request.Body = http.MaxBytesReader(writer, request.Body, 64<<10)
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	var command browserControlCommand
	if err := decoder.Decode(&command); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		http.Error(writer, "Invalid browser command", http.StatusBadRequest)
		return
	}
	if len(command.URL) > 4000 || len(command.Selector) > 1000 || len(command.Text) > 16000 || len(command.Script) > browserautomation.MaxScriptBytes {
		http.Error(writer, "Browser command too large", http.StatusBadRequest)
		return
	}
	if command.Action == "new_tab" {
		id, err := c.openBrowserChatTab(c.token, command.URL, command.Background, command.SessionID)
		if err != nil {
			http.Error(writer, err.Error(), http.StatusBadRequest)
			return
		}
		browserControlJSON(writer, map[string]string{"id": id})
		return
	}
	if command.Action == "navigate" {
		if strings.TrimSpace(command.URL) == "" {
			http.Error(writer, "URL is required", http.StatusBadRequest)
			return
		}
		// URL preparation may establish an SSH tunnel, so keep it outside
		// bridgeMu while native browser messages continue to flow.
		address, err := c.prepareBrowserURL(command.URL)
		if err != nil {
			http.Error(writer, err.Error(), http.StatusBadRequest)
			return
		}
		command.URL = address.String()
	}
	c.bridgeMu.Lock()
	defer c.bridgeMu.Unlock()
	result, err := c.runBrowserControl(command)
	if err != nil {
		http.Error(writer, err.Error(), http.StatusBadRequest)
		return
	}
	browserControlJSON(writer, result)
}

func (c *Companion) runBrowserControl(command browserControlCommand) (any, error) {
	active, tabs := c.browserState()
	active, tabs = scopedBrowserTabs(active, tabs, command.SessionID)
	if command.Action == "tabs" {
		return map[string]any{"active": active, "visible": c.browserViewVisible(active), "tabs": tabs}, nil
	}
	id := command.ID
	if id == "" {
		return nil, errors.New("browser tab id is required; use tabs or new_tab to get an id")
	}
	found := false
	for _, tab := range tabs {
		if tab.ID == id {
			found = true
			break
		}
	}
	if !found {
		return nil, errors.New("native browser tab not found")
	}
	tab := c.browserTabs[id]
	if tab.control.Controller != 0 || tab.control.Local {
		switch command.Action {
		case "screenshot", "inspect", "select_tab":
		default:
			return nil, errors.New("Release browser control first")
		}
	}
	if command.Action == "evaluate" {
		if command.Ref != "" || command.Selector != "" {
			return nil, errors.New("evaluate does not accept ref or selector")
		}
		if strings.TrimSpace(command.Script) == "" {
			return nil, errors.New("script is required")
		}
		if strings.ContainsRune(command.Script, '\x00') {
			return nil, errors.New("script must not contain null bytes")
		}
		return browserautomation.Evaluate(command.Script, func(body string) (string, error) { return c.browserEvaluatePage(id, body) }), nil
	}
	if command.Ref != "" {
		if command.Selector != "" {
			return nil, errors.New("choose either ref or selector")
		}
		snapshot := c.browserRefs[id]
		for _, tab := range tabs {
			if tab.ID == id && tab.URL != snapshot.URL {
				return nil, errors.New("page changed; inspect again")
			}
		}
		command.Selector = snapshot.Selectors[command.Ref]
		if command.Selector == "" {
			return nil, errors.New("element ref expired; inspect again")
		}
	}
	switch command.Action {
	case "select_tab":
		if command.SessionID != "" {
			c.announceBrowserTab(id, "", false, command.SessionID)
			return map[string]string{"selected": id}, nil
		}
		return map[string]string{"selected": id}, c.browserSelect(id)
	case "navigate":
		if err := c.browserAction(id, "navigate", command.URL); err != nil {
			return nil, err
		}
		delete(c.browserRefs, id)
		return map[string]string{"navigated": command.URL}, nil
	case "back", "forward", "reload":
		if err := c.browserAction(id, command.Action, ""); err != nil {
			return nil, err
		}
		delete(c.browserRefs, id)
		return map[string]string{"action": command.Action}, nil
	case "screenshot":
		data, width, height, err := c.browserScreenshot(id)
		if err != nil {
			return nil, err
		}
		if len(data) > 1800000 {
			return nil, errors.New("screenshot too large")
		}
		return map[string]any{"mimeType": "image/jpeg", "data": data, "cssWidth": width, "cssHeight": height, "control": tab.control}, nil
	case "inspect", "click", "type", "key", "scroll":
		if command.Action == "type" && command.Text == "" {
			return nil, errors.New("text is required")
		}
		if command.Action == "key" && !strings.Contains("|Enter|Tab|Escape|Backspace|ArrowLeft|ArrowUp|ArrowRight|ArrowDown|Home|End|Delete|", "|"+command.Key+"|") {
			return nil, errors.New("unsupported key")
		}
		expr, err := browserautomation.Expression(command, c.browserViewVisible(id))
		if err != nil {
			return nil, err
		}
		response, err := c.browserEvaluate(id, expr)
		if err != nil {
			return nil, err
		}
		result, snapshot, err := browserautomation.Parse(command.Action, response)
		if err == nil && command.Action == "inspect" {
			if c.browserRefs == nil {
				c.browserRefs = make(map[string]browserRefSnapshot)
			}
			c.browserRefs[id] = snapshot
		}
		return result, err
	default:
		return nil, errors.New("unsupported browser action")
	}
}

// A chat may address only its own tabs; an unscoped human client retains the app view.
func scopedBrowserTabs(active string, tabs []browserTabState, sessionID string) (string, []browserTabState) {
	if sessionID == "" {
		return active, tabs
	}
	scoped := make([]browserTabState, 0)
	for _, tab := range tabs {
		if strings.HasPrefix(tab.ID, sessionID+":") {
			scoped = append(scoped, tab)
		}
	}
	if !strings.HasPrefix(active, sessionID+":") {
		active = ""
	}
	return active, scoped
}
