// Package browserhost owns browser tabs, authenticated viewers and input leases.
// Capture backends own pixels and native input; viewers never receive CDP access.
package browserhost

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

var ErrUnavailable = errors.New("Browser unavailable")
var ErrControl = errors.New("Take control")

type Viewport struct {
	Width  int     `json:"width"`
	Height int     `json:"height"`
	Scale  float64 `json:"scale"`
}

func (v Viewport) Bounded() Viewport {
	v.Width = max(320, min(1920, v.Width))
	v.Height = max(200, min(1080, v.Height))
	if !(v.Scale >= 1 && v.Scale <= 2) {
		v.Scale = 1
	}
	return v
}

type Actor struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Native bool   `json:"native,omitempty"`
}
type Page struct {
	ID           string `json:"id"`
	URL          string `json:"url"`
	Title        string `json:"title"`
	CanGoBack    bool   `json:"canGoBack"`
	CanGoForward bool   `json:"canGoForward"`
}
type Command struct {
	Action     string  `json:"action"`
	ID         string  `json:"id,omitempty"`
	URL        string  `json:"url,omitempty"`
	Background bool    `json:"background,omitempty"`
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
type Source interface {
	Page(context.Context) (Page, error)
	Snapshot(context.Context) ([]byte, error)
	Input(context.Context, string, map[string]any) error
	Resize(context.Context, Viewport) error
	Viewed(bool) error
	Control(*Actor) error
	Action(context.Context, Command) (any, error)
	Cursor(context.Context, *Point) (any, error)
	Close() error
}
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}
type Factory func(context.Context, string, string, string) (Source, error)

var scopePattern = regexp.MustCompile(`^(chat|project)-[a-fA-F0-9]{32}$`)
var idPattern = regexp.MustCompile(`^[a-zA-Z0-9:_-]{1,180}$`)

func ValidScope(scope string) bool { return scope == "desktop" || scopePattern.MatchString(scope) }
func ValidID(id string) bool       { return idPattern.MatchString(id) }
func ScopeForNative(id string) string {
	prefix, _, ok := strings.Cut(id, ":")
	if ok && scopePattern.MatchString("chat-"+prefix) {
		return "chat-" + prefix
	}
	if ok && scopePattern.MatchString(prefix) {
		return prefix
	}
	return "desktop"
}
func ValidURL(raw string) bool {
	if raw == "" || raw == "about:blank" {
		return true
	}
	u, e := url.Parse(raw)
	return e == nil && u.User == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && len(raw) <= 8000
}
func SameOrigin(r *http.Request) bool {
	if origin := r.Header.Get("Origin"); origin != "" {
		u, e := url.Parse(origin)
		return e == nil && strings.EqualFold(u.Host, r.Host)
	}
	return true
}
func WriteJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(value)
}

func PrepareInput(kind string, p map[string]any) {
	delete(p, "commands")
	method := map[string]string{"key": "Input.dispatchKeyEvent", "mouse": "Input.dispatchMouseEvent", "text": "Input.insertText"}[kind]
	nativeKeyCommands(method, p)
}

// ValidInput bounds untrusted viewer payloads before native event construction.
func ValidInput(kind string, p map[string]any) bool {
	number := func(key string, lo, hi float64) bool {
		v, ok := p[key]
		if !ok {
			return true
		}
		n, ok := v.(float64)
		return ok && !math.IsNaN(n) && !math.IsInf(n, 0) && n >= lo && n <= hi
	}
	text := func(key string, limit int) bool {
		v, ok := p[key]
		if !ok {
			return true
		}
		str, ok := v.(string)
		return ok && len(str) <= limit
	}
	if !number("modifiers", 0, 15) {
		return false
	}
	switch kind {
	case "mouse":
		typ, _ := p["type"].(string)
		button, _ := p["button"].(string)
		if typ != "mouseMoved" && typ != "mousePressed" && typ != "mouseReleased" && typ != "mouseWheel" {
			return false
		}
		if button != "" && button != "none" && button != "left" && button != "middle" && button != "right" && button != "back" && button != "forward" {
			return false
		}
		return number("x", -10000, 100000) && number("y", -10000, 100000) && number("deltaX", -100000, 100000) && number("deltaY", -100000, 100000) && number("buttons", 0, 31) && number("clickCount", 0, 3)
	case "key":
		typ, _ := p["type"].(string)
		return (typ == "keyDown" || typ == "keyUp" || typ == "rawKeyDown") && text("key", 128) && text("code", 128) && text("text", 4096) && number("windowsVirtualKeyCode", 0, 65535) && number("location", 0, 3)
	case "text":
		return text("text", 16384)
	}
	return false
}
