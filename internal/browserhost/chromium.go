package browserhost

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

func ChromiumExecutable() string {
	if runtime.GOOS == "android" || runtime.GOOS == "windows" {
		return ""
	}
	candidates := []string{os.Getenv("CHISO_BROWSER_EXECUTABLE"), "chromium", "chromium-browser", "google-chrome", "google-chrome-stable"}
	if runtime.GOOS == "darwin" {
		candidates = append(candidates, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium")
	}
	for _, c := range candidates {
		if c != "" {
			if p, e := exec.LookPath(c); e == nil {
				return p
			}
		}
	}
	return ""
}

type ChromeFactory struct {
	mu               sync.Mutex
	root, executable string
	runtimes         map[string]*chromeRuntime
}
type chromeRuntime struct {
	rpc        *cdp
	cmd        *exec.Cmd
	done       chan struct{}
	references int
	log        *os.File
}

func NewChromeFactory(root string) *ChromeFactory {
	return &ChromeFactory{root: root, executable: ChromiumExecutable(), runtimes: map[string]*chromeRuntime{}}
}
func (f *ChromeFactory) Create(ctx context.Context, scope, id, address string) (Source, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	r := f.runtimes[scope]
	if r != nil {
		select {
		case <-r.done:
			r = nil
			delete(f.runtimes, scope)
		default:
		}
	}
	if r == nil {
		var e error
		r, e = f.launch(ctx, scope)
		if e != nil {
			return nil, e
		}
		f.runtimes[scope] = r
	}
	if address == "" {
		address = "about:blank"
	}
	data, e := r.rpc.call(ctx, "", "Target.createTarget", map[string]any{"url": address, "background": false, "newWindow": true})
	if e != nil {
		return nil, e
	}
	var target struct {
		TargetID string `json:"targetId"`
	}
	if json.Unmarshal(data, &target) != nil || target.TargetID == "" {
		return nil, ErrUnavailable
	}
	data, e = r.rpc.call(ctx, "", "Target.attachToTarget", map[string]any{"targetId": target.TargetID, "flatten": true})
	if e != nil {
		return nil, e
	}
	var attached struct {
		SessionID string `json:"sessionId"`
	}
	if json.Unmarshal(data, &attached) != nil || attached.SessionID == "" {
		return nil, ErrUnavailable
	}
	s := &chromeSource{factory: f, runtime: r, scope: scope, id: id, target: target.TargetID, session: attached.SessionID, frames: make(chan []byte, 1), refs: map[string]string{}}
	r.rpc.mu.Lock()
	r.rpc.listeners[s.session] = s.event
	r.rpc.mu.Unlock()
	r.references++
	if _, e = s.call(ctx, "Page.enable", map[string]any{}); e != nil {
		r.rpc.mu.Lock()
		delete(r.rpc.listeners, s.session)
		r.rpc.mu.Unlock()
		r.references--
		r.rpc.notify("", "Target.closeTarget", map[string]any{"targetId": s.target})
		return nil, e
	}
	if _, e = s.call(ctx, "Runtime.enable", map[string]any{}); e != nil {
		return nil, e
	}
	return s, nil
}
func (f *ChromeFactory) launch(ctx context.Context, scope string) (*chromeRuntime, error) {
	if f.executable == "" {
		return nil, errors.New("Install Chrome or Chromium")
	}
	dir := filepath.Join(f.root, scope)
	if e := os.MkdirAll(dir, 0700); e != nil {
		return nil, e
	}
	inR, inW, e := os.Pipe()
	if e != nil {
		return nil, e
	}
	outR, outW, e := os.Pipe()
	if e != nil {
		inR.Close()
		inW.Close()
		return nil, e
	}
	args := []string{"--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-extensions", "--force-device-scale-factor=2", "--remote-debugging-pipe", "--user-data-dir=" + dir, "--window-size=1280,720", "about:blank"}
	if os.Getenv("CHISO_BROWSER_NO_SANDBOX") == "1" {
		args = append(args, "--no-sandbox")
	}
	cmd := exec.Command(f.executable, args...)
	cmd.ExtraFiles = []*os.File{inR, outW}
	logFile, e := os.OpenFile(filepath.Join(dir, "runtime.log"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
	if e != nil {
		inR.Close()
		inW.Close()
		outR.Close()
		outW.Close()
		return nil, e
	}
	cmd.Stderr = logFile
	if e = cmd.Start(); e != nil {
		inR.Close()
		inW.Close()
		outR.Close()
		outW.Close()
		logFile.Close()
		return nil, e
	}
	inR.Close()
	outW.Close()
	r := &chromeRuntime{rpc: newCDP(outR, inW), cmd: cmd, done: make(chan struct{}), log: logFile}
	go func() { cmd.Wait(); r.rpc.close(); logFile.Close(); close(r.done) }()
	start, stop := context.WithTimeout(ctx, 15*time.Second)
	defer stop()
	if _, e = r.rpc.call(start, "", "Browser.getVersion", map[string]any{}); e != nil {
		r.rpc.close()
		cmd.Process.Kill()
		return nil, errors.New("Browser could not start; check browser setup")
	}
	return r, nil
}

type chromeSource struct {
	factory                    *ChromeFactory
	runtime                    *chromeRuntime
	scope, id, target, session string
	mu                         sync.Mutex
	latest                     []byte
	frames                     chan []byte
	viewed                     bool
	agentActive                bool
	world                      int
	epoch                      atomic.Uint64
	refs                       map[string]string
	refEpoch                   uint64
	closed                     sync.Once
}

func (s *chromeSource) call(ctx context.Context, method string, p any) (json.RawMessage, error) {
	return s.runtime.rpc.call(ctx, s.session, method, p)
}
func (s *chromeSource) event(e cdpMessage) {
	if e.Method == "Page.frameNavigated" {
		var navigation struct {
			Frame struct {
				ParentID string `json:"parentId"`
			}
		}
		if json.Unmarshal(e.Params, &navigation) != nil || navigation.Frame.ParentID != "" {
			return
		}
		s.epoch.Add(1)
		s.mu.Lock()
		s.world = 0
		s.mu.Unlock()
	}
	if e.Method != "Page.screencastFrame" {
		return
	}
	var p struct {
		Data      string `json:"data"`
		SessionID int    `json:"sessionId"`
	}
	if json.Unmarshal(e.Params, &p) != nil {
		return
	}
	s.runtime.rpc.notify(s.session, "Page.screencastFrameAck", map[string]any{"sessionId": p.SessionID})
	b, err := base64.StdEncoding.DecodeString(p.Data)
	if err != nil || len(b) > 16<<20 {
		return
	}
	s.mu.Lock()
	s.latest = b
	s.mu.Unlock()
	select {
	case s.frames <- b:
	default:
		select {
		case <-s.frames:
		default:
		}
		select {
		case s.frames <- b:
		default:
		}
	}
}
func (s *chromeSource) Page(ctx context.Context) (Page, error) {
	b, e := s.call(ctx, "Page.getNavigationHistory", map[string]any{})
	if e != nil {
		return Page{}, e
	}
	var h struct {
		CurrentIndex int `json:"currentIndex"`
		Entries      []struct{ URL, Title string }
	}
	if json.Unmarshal(b, &h) != nil || h.CurrentIndex < 0 || h.CurrentIndex >= len(h.Entries) {
		return Page{}, ErrUnavailable
	}
	entry := h.Entries[h.CurrentIndex]
	// A newly created window can report an empty provisional history entry.
	// Preserve the requested URL so a viewer can attach and wake navigation.
	if entry.URL == "" {
		return Page{}, ErrUnavailable
	}
	return Page{ID: s.id, URL: entry.URL, Title: entry.Title, CanGoBack: h.CurrentIndex > 0, CanGoForward: h.CurrentIndex < len(h.Entries)-1}, nil
}
func (s *chromeSource) Snapshot(ctx context.Context) ([]byte, error) {
	s.mu.Lock()
	b := s.latest
	s.mu.Unlock()
	if len(b) > 0 {
		return b, nil
	}
	select {
	case b = <-s.frames:
		return b, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-s.runtime.done:
		return nil, ErrUnavailable
	}
}
func (s *chromeSource) Input(ctx context.Context, kind string, p map[string]any) error {
	method := map[string]string{"mouse": "Input.dispatchMouseEvent", "key": "Input.dispatchKeyEvent", "text": "Input.insertText"}[kind]
	if method == "" {
		return errors.New("Unsupported browser input")
	}
	PrepareInput(kind, p)
	_, e := s.call(ctx, method, p)
	return e
}
func (s *chromeSource) Resize(ctx context.Context, v Viewport) error {
	data, e := s.runtime.rpc.call(ctx, "", "Browser.getWindowForTarget", map[string]any{"targetId": s.target})
	if e != nil {
		return e
	}
	var window struct {
		WindowID int `json:"windowId"`
	}
	if json.Unmarshal(data, &window) != nil {
		return ErrUnavailable
	}
	if _, e = s.runtime.rpc.call(ctx, "", "Browser.setContentsSize", map[string]any{"windowId": window.WindowID, "width": v.Width, "height": v.Height}); e != nil {
		return e
	}
	_, e = s.call(ctx, "Emulation.setDeviceMetricsOverride", map[string]any{"width": v.Width, "height": v.Height, "deviceScaleFactor": v.Scale, "mobile": false})
	return e
}
func (s *chromeSource) Viewed(viewed bool) error {
	s.mu.Lock()
	if s.viewed == viewed {
		s.mu.Unlock()
		return nil
	}
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if viewed {
		if _, e := s.call(ctx, "Page.setWebLifecycleState", map[string]any{"state": "active"}); e != nil {
			return e
		}
		if _, e := s.call(ctx, "Emulation.setFocusEmulationEnabled", map[string]any{"enabled": true}); e != nil {
			return e
		}
		// Lifecycle activation leaves the page hidden. Activate its compositor
		// afterwards; this never selects a tab in the Chiso UI.
		if _, e := s.call(ctx, "Page.bringToFront", map[string]any{}); e != nil {
			return e
		}
	}
	method := "Page.stopScreencast"
	p := map[string]any{}
	if viewed {
		method = "Page.startScreencast"
		p = map[string]any{"format": "jpeg", "quality": 80, "maxWidth": 3840, "maxHeight": 2160, "everyNthFrame": 1}
	}
	_, e := s.call(ctx, method, p)
	if e == nil {
		s.mu.Lock()
		s.viewed = viewed
		freeze := !viewed && !s.agentActive
		s.mu.Unlock()
		if freeze {
			if _, e = s.call(ctx, "Emulation.setFocusEmulationEnabled", map[string]any{"enabled": false}); e != nil {
				return e
			}
			_, e = s.call(ctx, "Page.setWebLifecycleState", map[string]any{"state": "frozen"})
		}
	}
	return e
}
func (s *chromeSource) AgentActivity(value bool) error {
	s.mu.Lock()
	s.agentActive = value
	viewed := s.viewed
	active := viewed || value
	s.mu.Unlock()
	// Avoid hiding a live viewer's compositor during a read-only agent action.
	if viewed {
		return nil
	}
	state := "frozen"
	if active {
		state = "active"
	}
	ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	if !active {
		if _, e := s.call(ctx, "Emulation.setFocusEmulationEnabled", map[string]any{"enabled": false}); e != nil {
			return e
		}
	}
	_, e := s.call(ctx, "Page.setWebLifecycleState", map[string]any{"state": state})
	return e
}
func (s *chromeSource) Control(actor *Actor) error { return nil }
func (s *chromeSource) Alive() bool {
	select {
	case <-s.runtime.done:
		return false
	case <-s.runtime.rpc.done:
		return false
	default:
		return true
	}
}
func (f *ChromeFactory) Close() {
	f.mu.Lock()
	rs := []*chromeRuntime{}
	for _, r := range f.runtimes {
		rs = append(rs, r)
	}
	f.runtimes = map[string]*chromeRuntime{}
	f.mu.Unlock()
	for _, r := range rs {
		r.rpc.close()
		select {
		case <-r.done:
		default:
			_ = r.cmd.Process.Kill()
		}
	}
}
func (s *chromeSource) evaluate(ctx context.Context, expression string, isolated bool) (json.RawMessage, error) {
	p := map[string]any{"expression": expression, "returnByValue": true, "awaitPromise": true}
	if isolated {
		s.mu.Lock()
		world := s.world
		s.mu.Unlock()
		if world == 0 {
			tree, e := s.call(ctx, "Page.getFrameTree", map[string]any{})
			if e != nil {
				return nil, e
			}
			var frame struct {
				FrameTree struct{ Frame struct{ ID string } }
			}
			if json.Unmarshal(tree, &frame) != nil {
				return nil, ErrUnavailable
			}
			b, e := s.call(ctx, "Page.createIsolatedWorld", map[string]any{"frameId": frame.FrameTree.Frame.ID, "worldName": "Chiso Browser Automation"})
			if e != nil {
				return nil, e
			}
			var result struct{ ExecutionContextID int }
			if json.Unmarshal(b, &result) != nil {
				return nil, ErrUnavailable
			}
			world = result.ExecutionContextID
			s.mu.Lock()
			s.world = world
			s.mu.Unlock()
		}
		p["contextId"] = world
	}
	b, e := s.call(ctx, "Runtime.evaluate", p)
	if e != nil {
		return nil, e
	}
	var response struct {
		Result           struct{ Value json.RawMessage }
		ExceptionDetails *struct {
			Text      string
			Exception struct{ Description string }
		}
	}
	if json.Unmarshal(b, &response) != nil {
		return nil, ErrUnavailable
	}
	if response.ExceptionDetails != nil {
		return nil, fmt.Errorf("JavaScript: %s", response.ExceptionDetails.Exception.Description)
	}
	return response.Result.Value, nil
}
func (s *chromeSource) Action(ctx context.Context, c Command) (any, error) {
	switch c.Action {
	case "navigate":
		if !ValidURL(c.URL) {
			return nil, errors.New("Use an HTTP or HTTPS address")
		}
		_, e := s.call(ctx, "Page.navigate", map[string]any{"url": c.URL})
		return map[string]string{"navigated": c.URL}, e
	case "reload":
		_, e := s.call(ctx, "Page.reload", map[string]any{})
		return map[string]string{"action": "reload"}, e
	case "back", "forward":
		b, e := s.call(ctx, "Page.getNavigationHistory", map[string]any{})
		if e != nil {
			return nil, e
		}
		var h struct {
			CurrentIndex int
			Entries      []struct{ ID int }
		}
		if json.Unmarshal(b, &h) != nil {
			return nil, ErrUnavailable
		}
		i := h.CurrentIndex - 1
		if c.Action == "forward" {
			i = h.CurrentIndex + 1
		}
		if i < 0 || i >= len(h.Entries) {
			return map[string]bool{"changed": false}, nil
		}
		_, e = s.call(ctx, "Page.navigateToHistoryEntry", map[string]any{"entryId": h.Entries[i].ID})
		return map[string]string{"action": c.Action}, e
	case "screenshot":
		b, e := s.call(ctx, "Page.captureScreenshot", map[string]any{"format": "jpeg", "quality": 75, "captureBeyondViewport": false})
		if e != nil {
			return nil, e
		}
		var p struct{ Data string }
		if json.Unmarshal(b, &p) != nil || len(p.Data) > 6<<20 {
			return nil, errors.New("Screenshot too large")
		}
		return map[string]string{"mimeType": "image/jpeg", "data": p.Data}, nil
	case "evaluate":
		return s.evaluateUser(ctx, c.Script)
	case "inspect", "click", "type", "key", "scroll":
		return s.automate(ctx, c)
	case "select_tab":
		return map[string]string{"selected": s.id}, nil
	default:
		return nil, errors.New("Unsupported browser action")
	}
}
func (s *chromeSource) Cursor(ctx context.Context, point *Point) (any, error) {
	b, _ := json.Marshal(point)
	return s.evaluate(ctx, CursorExpression(string(b)), true)
}
func (s *chromeSource) Close() error {
	s.closed.Do(func() {
		s.runtime.rpc.mu.Lock()
		delete(s.runtime.rpc.listeners, s.session)
		s.runtime.rpc.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		s.runtime.rpc.call(ctx, "", "Target.closeTarget", map[string]any{"targetId": s.target})
		s.factory.mu.Lock()
		s.runtime.references--
		last := s.runtime.references == 0
		if last {
			delete(s.factory.runtimes, s.scope)
		}
		s.factory.mu.Unlock()
		if last {
			s.runtime.rpc.call(ctx, "", "Browser.close", map[string]any{})
			s.runtime.rpc.close()
			select {
			case <-s.runtime.done:
			case <-time.After(time.Second):
				s.runtime.cmd.Process.Kill()
			}
		}
	})
	return nil
}

// Profile paths are app-owned and remain after closing a tab; closing a browser
// is not permission to delete cookies or native history.
func ProfileRoot(dataRoot string) string {
	return filepath.Join(strings.TrimSpace(dataRoot), "browsers")
}
