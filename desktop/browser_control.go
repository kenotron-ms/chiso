package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kenotron-ms/chiso/internal/browserhost"
)

const (
	maxBrowserEvalScriptBytes    = 16384
	maxBrowserEvalResultBytes    = 65536
	maxBrowserEvalDepth          = 32
	maxBrowserEvalErrorBytes     = 2048
	maxBrowserEvalErrorNameBytes = 128
)

var errBrowserEvalTimeout = errors.New("JavaScript evaluation timed out")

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

type browserEvalError struct {
	Code    string `json:"code"`
	Name    string `json:"name,omitempty"`
	Message string `json:"message"`
}

type browserEvalOutcome struct {
	OK        bool              `json:"ok"`
	Value     json.RawMessage   `json:"value,omitempty"`
	Undefined bool              `json:"undefined,omitempty"`
	Error     *browserEvalError `json:"error,omitempty"`
}

type browserRefSnapshot struct {
	DocumentID string
	URL        string
	Selectors  map[string]string
}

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
	c.initBrowserStreams()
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
	mux.HandleFunc("/api/sdk-browser", c.handleBrowserStreams)
	mux.HandleFunc("/api/sdk-browser/", c.handleBrowserStreams)
	mux.HandleFunc("GET /tabs", c.handleBrowserControlTabs)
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
	if c.browserStreams != nil {
		c.browserStreams.Detach()
	}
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

func (c *Companion) handleBrowserControlAction(writer http.ResponseWriter, request *http.Request) {
	request.Body = http.MaxBytesReader(writer, request.Body, 64<<10)
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	var command browserControlCommand
	if err := decoder.Decode(&command); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		http.Error(writer, "Invalid browser command", http.StatusBadRequest)
		return
	}
	if len(command.URL) > 4000 || len(command.Selector) > 1000 || len(command.Text) > 16000 || len(command.Script) > maxBrowserEvalScriptBytes {
		http.Error(writer, "Browser command too large", http.StatusBadRequest)
		return
	}
	if c.browserStreams != nil {
		scope := browserhost.ScopeForNative(command.ID)
		if command.SessionID != "" {
			if !chatSessionID.MatchString(command.SessionID) {
				http.Error(writer, "Invalid chat identity", 400)
				return
			}
			scope = "chat-" + command.SessionID
		}
		c.importBrowserStreams(scope)
		data, _ := json.Marshal(command)
		var action browserhost.Command
		_ = json.Unmarshal(data, &action)
		ctx, stop := context.WithTimeout(request.Context(), 20*time.Second)
		defer stop()
		result, e := c.browserStreams.Action(ctx, scope, action)
		if e != nil {
			http.Error(writer, e.Error(), 409)
			return
		}
		browserControlJSON(writer, result)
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
		return c.runBrowserEvaluate(id, command.Script), nil
	}
	if command.Ref != "" {
		if command.Selector != "" {
			return nil, errors.New("choose either ref or selector")
		}
		snapshot := c.browserRefs[id]
		if snapshot.DocumentID != "" {
			doc, e := c.browserEvaluate(id, "String(window[Symbol.for('chiso.browserAutomation')]?.documentID||'')")
			if e != nil || doc != snapshot.DocumentID {
				return nil, errors.New("page changed; inspect again")
			}
		}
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
		data, err := c.browserScreenshot(id)
		if err != nil {
			return nil, err
		}
		if len(data) > 1800000 {
			return nil, errors.New("screenshot too large")
		}
		return map[string]string{"mimeType": "image/jpeg", "data": data}, nil
	case "inspect", "click", "type", "key", "scroll":
		if command.Action == "type" && command.Text == "" {
			return nil, errors.New("text is required")
		}
		if command.Action == "key" && !strings.Contains("|Enter|Tab|Escape|Backspace|ArrowLeft|ArrowUp|ArrowRight|ArrowDown|Home|End|Delete|", "|"+command.Key+"|") {
			return nil, errors.New("unsupported key")
		}
		code := []byte(browserhost.AutomationScript)
		arguments, err := json.Marshal(command)
		if err != nil {
			return nil, err
		}
		response, err := c.browserEvaluate(id, "("+string(code)+")("+string(arguments)+","+strconv.FormatBool(c.browserViewVisible(id))+")")
		if err != nil {
			return nil, err
		}
		var outcome struct {
			Result json.RawMessage `json:"result"`
			Error  string          `json:"error"`
		}
		if err := json.Unmarshal([]byte(response), &outcome); err != nil {
			return nil, errors.New("browser returned an invalid result")
		}
		if outcome.Error != "" {
			return nil, errors.New(outcome.Error)
		}
		if command.Action == "inspect" {
			var page struct {
				DocumentID string `json:"documentID"`
				URL        string `json:"url"`
				Title      string `json:"title"`
				Text       string `json:"text"`
				Nodes      []struct {
					Selector string            `json:"selector"`
					Role     string            `json:"role"`
					Name     string            `json:"name"`
					States   map[string]string `json:"states"`
					Depth    int               `json:"depth"`
				} `json:"nodes"`
			}
			if err := json.Unmarshal(outcome.Result, &page); err != nil {
				return nil, errors.New("invalid browser inspection")
			}
			selectors := make(map[string]string)
			tree := make([]string, 0, len(page.Nodes))
			elements := make([]string, 0)
			for _, node := range page.Nodes {
				line := node.Role
				if node.Name != "" {
					line += " " + strconv.Quote(node.Name)
				}
				keys := make([]string, 0, len(node.States))
				for key := range node.States {
					keys = append(keys, key)
				}
				sort.Strings(keys)
				for _, key := range keys {
					line += " " + key + "=" + strconv.Quote(node.States[key])
				}
				if node.Selector != "" {
					ref := "e" + strconv.Itoa(len(selectors)+1)
					selectors[ref] = node.Selector
					line = ref + " " + line
					elements = append(elements, line)
				}
				tree = append(tree, strings.Repeat("  ", node.Depth)+line)
			}
			if c.browserRefs == nil {
				c.browserRefs = make(map[string]browserRefSnapshot)
			}
			c.browserRefs[id] = browserRefSnapshot{URL: page.URL, Selectors: selectors, DocumentID: page.DocumentID}
			return map[string]any{"url": page.URL, "title": page.Title, "text": page.Text, "tree": strings.Join(tree, "\n"), "semantics": "DOM/ARIA", "elements": elements}, nil
		}
		return outcome.Result, nil
	default:
		return nil, errors.New("unsupported browser action")
	}
}

func (c *Companion) runBrowserEvaluate(id, script string) browserEvalOutcome {
	expr := strings.TrimSuffix(strings.TrimSpace(script), ";")
	raw, err := c.browserEvaluatePage(id, buildBrowserEvaluateBody(expr, true))
	if err != nil && isBrowserEvalSyntaxError(err) {
		raw, err = c.browserEvaluatePage(id, buildBrowserEvaluateBody(script, false))
	}
	if err != nil {
		return browserEvalFailure(err)
	}
	return parseBrowserEvalOutcome(raw)
}

func isBrowserEvalSyntaxError(err error) bool {
	return err != nil && strings.HasPrefix(err.Error(), "js_exception:")
}

func browserEvalFailure(err error) browserEvalOutcome {
	if errors.Is(err, errBrowserEvalTimeout) {
		return browserEvalOutcome{
			OK:    false,
			Error: &browserEvalError{Code: "timeout", Message: "JavaScript evaluation timed out"},
		}
	}
	msg := err.Error()
	if detail, ok := strings.CutPrefix(msg, "js_exception:"); ok {
		detail = strings.TrimSpace(detail)
		detail = strings.TrimPrefix(detail, "SyntaxError:")
		detail = strings.TrimSpace(detail)
		if detail == "" {
			detail = "Invalid JavaScript syntax"
		}
		return browserEvalOutcome{
			OK: false,
			Error: &browserEvalError{
				Code:    "syntax_error",
				Name:    "SyntaxError",
				Message: clampUTF8(detail, maxBrowserEvalErrorBytes),
			},
		}
	}
	if detail, ok := strings.CutPrefix(msg, "non_json_result:"); ok {
		detail = strings.TrimSpace(detail)
		if detail == "" {
			detail = "JavaScript result is not JSON-compatible"
		}
		return browserEvalOutcome{
			OK:    false,
			Error: &browserEvalError{Code: "non_json_result", Message: clampUTF8(detail, maxBrowserEvalErrorBytes)},
		}
	}
	if detail, ok := strings.CutPrefix(msg, "webview_error:"); ok {
		detail = strings.TrimSpace(detail)
		if detail == "" {
			detail = "JavaScript evaluation failed"
		}
		return browserEvalOutcome{
			OK:    false,
			Error: &browserEvalError{Code: "webview_error", Message: clampUTF8(detail, maxBrowserEvalErrorBytes)},
		}
	}
	return browserEvalOutcome{
		OK:    false,
		Error: &browserEvalError{Code: "webview_error", Message: clampUTF8(strings.TrimSpace(msg), maxBrowserEvalErrorBytes)},
	}
}

func parseBrowserEvalOutcome(raw string) browserEvalOutcome {
	if len(raw) > maxBrowserEvalResultBytes+4096 {
		return browserEvalOutcome{
			OK: false,
			Error: &browserEvalError{
				Code:    "result_too_large",
				Message: fmt.Sprintf("JavaScript result exceeded %d byte limit", maxBrowserEvalResultBytes),
			},
		}
	}
	var outcome browserEvalOutcome
	if err := json.Unmarshal([]byte(raw), &outcome); err != nil {
		return browserEvalOutcome{
			OK:    false,
			Error: &browserEvalError{Code: "webview_error", Message: "browser returned an invalid evaluation result"},
		}
	}
	if outcome.OK {
		if len(outcome.Value) == 0 || !json.Valid(outcome.Value) {
			return browserEvalOutcome{
				OK:    false,
				Error: &browserEvalError{Code: "webview_error", Message: "browser returned an invalid evaluation value"},
			}
		}
		if len(outcome.Value) > maxBrowserEvalResultBytes {
			return browserEvalOutcome{
				OK: false,
				Error: &browserEvalError{
					Code:    "result_too_large",
					Message: fmt.Sprintf("JavaScript result exceeded %d byte limit", maxBrowserEvalResultBytes),
				},
			}
		}
		outcome.Error = nil
		return outcome
	}
	if outcome.Error == nil {
		return browserEvalOutcome{
			OK:    false,
			Error: &browserEvalError{Code: "webview_error", Message: "JavaScript evaluation failed"},
		}
	}
	if outcome.Error.Code == "" {
		outcome.Error.Code = "js_exception"
	}
	outcome.Error.Name = clampUTF8(outcome.Error.Name, maxBrowserEvalErrorNameBytes)
	outcome.Error.Message = clampUTF8(outcome.Error.Message, maxBrowserEvalErrorBytes)
	outcome.Value = nil
	outcome.Undefined = false
	return outcome
}

func clampUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && !utf8.RuneStart(s[maxBytes]) {
		maxBytes--
	}
	return s[:maxBytes]
}

func buildBrowserEvaluateBody(script string, asExpression bool) string {
	var runner string
	if asExpression {
		runner = "await (async () => (\n" + script + "\n))()"
	} else {
		runner = "await (async () => {\n" + script + "\n})()"
	}
	return `const __chisoLimit = ` + strconv.Itoa(maxBrowserEvalResultBytes) + `;
const __chisoMaxDepth = ` + strconv.Itoa(maxBrowserEvalDepth) + `;
const __chisoCode = Symbol();
const __chisoTrim = (text, max) => {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max) : s;
};
const __chisoFail = (code, message, name) => {
  const err = { code, message: __chisoTrim(message, ` + strconv.Itoa(maxBrowserEvalErrorBytes) + `) };
  if (name) err.name = __chisoTrim(name, ` + strconv.Itoa(maxBrowserEvalErrorNameBytes) + `);
  return JSON.stringify({ ok: false, error: err });
};
const __chisoUTF8Len = typeof TextEncoder === 'function'
  ? (enc => s => enc.encode(s).length)(new TextEncoder())
  : s => s.length * 3;
const __chisoEncode = root => {
  let bytes = 0;
  const seen = new Set();
  const addBytes = n => {
    bytes += n;
    if (bytes > __chisoLimit) {
      const e = new Error('JavaScript result exceeded ' + __chisoLimit + ' byte limit');
      e[__chisoCode] = 'result_too_large';
      throw e;
    }
  };
  const nonJSON = message => {
    const e = new Error(message);
    e[__chisoCode] = 'non_json_result';
    throw e;
  };
  const encode = (value, depth) => {
    if (depth > __chisoMaxDepth) {
      nonJSON('JavaScript result exceeded maximum nesting depth of ' + __chisoMaxDepth);
    }
    if (value === null) {
      addBytes(4);
      return 'null';
    }
    const kind = typeof value;
    if (kind === 'boolean') {
      addBytes(value ? 4 : 5);
      return value ? 'true' : 'false';
    }
    if (kind === 'number') {
      if (!Number.isFinite(value)) {
        nonJSON('JavaScript result contains a non-finite number');
      }
      const s = String(value);
      addBytes(s.length);
      return s;
    }
    if (kind === 'string') {
      if (value.length > __chisoLimit) {
        addBytes(__chisoLimit + 1);
      }
      const s = JSON.stringify(value);
      addBytes(__chisoUTF8Len(s));
      return s;
    }
    if (kind === 'bigint' || kind === 'function' || kind === 'symbol' || kind === 'undefined') {
      nonJSON('JavaScript result contains non-JSON type: ' + kind);
    }
    if (typeof Window !== 'undefined' && value instanceof Window) {
      nonJSON('DOM Window is not JSON-compatible');
    }
    if (typeof Node !== 'undefined' && value instanceof Node) {
      nonJSON('DOM Node is not JSON-compatible');
    }
    if (seen.has(value)) {
      nonJSON('JavaScript result contains a circular reference');
    }
    if (typeof value.toJSON === 'function') {
      seen.add(value);
      try {
        return encode(value.toJSON(), depth + 1);
      } finally {
        seen.delete(value);
      }
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        addBytes(2);
        const parts = [];
        for (let i = 0; i < value.length; i++) {
          if (i > 0) addBytes(1);
          const item = value[i];
          if (item === undefined) {
            addBytes(4);
            parts.push('null');
          } else {
            parts.push(encode(item, depth + 1));
          }
        }
        return '[' + parts.join(',') + ']';
      }
      if (value instanceof Map || value instanceof Set || value instanceof RegExp || value instanceof Error || value instanceof Promise || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        nonJSON('JavaScript result contains non-JSON object: ' + Object.prototype.toString.call(value));
      }
      addBytes(2);
      const keys = Object.keys(value);
      if (keys.length > __chisoLimit) {
        addBytes(__chisoLimit + 1);
      }
      const parts = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const prop = value[key];
        if (prop === undefined) continue;
        if (parts.length > 0) addBytes(1);
        const encodedKey = JSON.stringify(key);
        addBytes(__chisoUTF8Len(encodedKey) + 1);
        parts.push(encodedKey + ':' + encode(prop, depth + 1));
      }
      return '{' + parts.join(',') + '}';
    } finally {
      seen.delete(value);
    }
  };
  return encode(root, 0);
};
try {
  const __chisoValue = ` + runner + `;
  if (__chisoValue === undefined) {
    return '{"ok":true,"value":null,"undefined":true}';
  }
  return '{"ok":true,"value":' + __chisoEncode(__chisoValue) + '}';
} catch (__chisoErr) {
  try {
    if (__chisoErr && typeof __chisoErr === 'object' && typeof __chisoErr[__chisoCode] === 'string') {
      return __chisoFail(__chisoErr[__chisoCode], __chisoErr.message);
    }
    const name = __chisoErr && typeof __chisoErr === 'object' && typeof __chisoErr.name === 'string' && __chisoErr.name ? __chisoErr.name : 'Error';
    const message = __chisoErr && typeof __chisoErr === 'object' && 'message' in __chisoErr ? __chisoErr.message : __chisoErr;
    return __chisoFail('js_exception', message, name);
  } catch {
    return '{"ok":false,"error":{"code":"js_exception","name":"Error","message":"JavaScript exception occurred"}}';
  }
}`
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
