package main

import (
	"context"
	"github.com/anchorbrowser/govnc"
	"github.com/anchorbrowser/govnc/rfb"
	"github.com/gorilla/websocket"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type clientKey struct{}
type wsStream struct {
	ws     *websocket.Conn
	reader io.Reader
	mu     sync.Mutex
}

func (s *wsStream) Read(p []byte) (int, error) {
	for {
		if s.reader == nil {
			kind, r, e := s.ws.NextReader()
			if e != nil {
				return 0, e
			}
			if kind != websocket.BinaryMessage {
				continue
			}
			s.reader = r
		}
		n, e := s.reader.Read(p)
		if e == io.EOF {
			s.reader = nil
			if n > 0 {
				return n, nil
			}
			continue
		}
		return n, e
	}
}
func (s *wsStream) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	e := s.ws.WriteMessage(websocket.BinaryMessage, p)
	if e != nil {
		return 0, e
	}
	return len(p), nil
}
func (s *wsStream) Close() error { return s.ws.Close() }
func (g *worker) serveVNC(w http.ResponseWriter, q *http.Request) {
	if !g.authorized(w, q) {
		return
	}
	id := q.URL.Query().Get("client")
	if !memberID.MatchString(id) || !g.room.clientAllowed(q, id) {
		http.Error(w, "Client identity required", 403)
		return
	}
	u := websocket.Upgrader{CheckOrigin: sameOrigin, Subprotocols: []string{"chiso-native"}}
	ws, e := u.Upgrade(w, q, nil)
	if e != nil {
		return
	}
	ws.SetReadLimit(1 << 20)
	defer ws.Close()
	g.server.ServeConn(context.WithValue(q.Context(), clientKey{}, id), &wsStream{ws: ws})
}
func key(sym uint32) (string, string, int, int) {
	switch sym {
	case 0xffe1:
		return "Shift", "ShiftLeft", 16, 8
	case 0xffe2:
		return "Shift", "ShiftRight", 16, 8
	case 0xffe3:
		return "Control", "ControlLeft", 17, 2
	case 0xffe4:
		return "Control", "ControlRight", 17, 2
	case 0xffe9:
		return "Alt", "AltLeft", 18, 1
	case 0xffea:
		return "Alt", "AltRight", 18, 1
	case 0xffeb, 0xffe7:
		return "Meta", "MetaLeft", 91, 4
	case 0xffec, 0xffe8:
		return "Meta", "MetaRight", 92, 4
	}
	names := map[uint32]struct {
		name, code string
		vk         int
	}{0xff08: {"Backspace", "Backspace", 8}, 0xff09: {"Tab", "Tab", 9}, 0xff0d: {"Enter", "Enter", 13}, 0xff1b: {"Escape", "Escape", 27}, 0xffff: {"Delete", "Delete", 46}, 0xff50: {"Home", "Home", 36}, 0xff57: {"End", "End", 35}, 0xff51: {"ArrowLeft", "ArrowLeft", 37}, 0xff52: {"ArrowUp", "ArrowUp", 38}, 0xff53: {"ArrowRight", "ArrowRight", 39}, 0xff54: {"ArrowDown", "ArrowDown", 40}, 0xff55: {"PageUp", "PageUp", 33}, 0xff56: {"PageDown", "PageDown", 34}}
	if n, ok := names[sym]; ok {
		return n.name, n.code, n.vk, 0
	}
	if sym >= 0x1000000 {
		sym &= 0xffffff
	}
	if sym < 32 || sym > utf8.MaxRune || sym >= 0xff00 {
		return "", "", 0, 0
	}
	s := string(rune(sym))
	code := ""
	vk := 0
	if sym >= 'a' && sym <= 'z' || sym >= 'A' && sym <= 'Z' {
		code = "Key" + strings.ToUpper(s)
		vk = int(strings.ToUpper(s)[0])
	} else if sym >= '0' && sym <= '9' {
		code = "Digit" + s
		vk = int(sym)
	} else if sym == ' ' {
		code = "Space"
		vk = 32
	}
	return s, code, vk, 0
}
func (g *worker) sessionHooks(s *govnc.Session) govnc.Hooks {
	id, _ := s.Context().Value(clientKey{}).(string)
	g.viewers.Add(1)
	g.sessions.Add(1)
	seenEpoch := uint64(0)
	mods := 0
	mask := uint8(0)
	var lastClick time.Time
	lastX, lastY, count := 0.0, 0.0, 0
	return govnc.Hooks{
		Key: []govnc.KeyHandler{func(_ context.Context, ev rfb.KeyEvent) bool {
			r := g.room
			r.mu.Lock()
			defer r.mu.Unlock()
			if seenEpoch != r.epoch {
				seenEpoch = r.epoch
				mods = 0
				mask = 0
			}
			if r.owner != id {
				return true
			}
			k, code, vk, bit := key(ev.Keysym)
			if k == "" {
				return true
			}
			if ev.Down {
				mods |= bit
			} else {
				mods &^= bit
			}
			typ := "keyUp"
			if ev.Down {
				typ = "keyDown"
			}
			p := map[string]any{"type": typ, "key": k, "code": code, "windowsVirtualKeyCode": vk, "modifiers": mods}
			if ev.Down && bit == 0 && len([]rune(k)) == 1 && mods&7 == 0 {
				p["text"] = k
			}
			if ev.Down && k == "Enter" && mods&7 == 0 {
				p["text"] = "\r"
			}
			if ev.Down {
				r.keys[k] = p
			} else {
				delete(r.keys, k)
			}
			g.command("Input.dispatchKeyEvent", p)
			g.inputs.Add(1)
			return true
		}},
		Pointer: []govnc.PointerHandler{func(_ context.Context, ev rfb.PointerEvent) bool {
			r := g.room
			r.mu.Lock()
			defer r.mu.Unlock()
			if seenEpoch != r.epoch {
				seenEpoch = r.epoch
				mods = 0
				mask = 0
			}
			if r.owner != id {
				return true
			}
			w, h := g.frameW.Load(), g.frameH.Load()
			if w == 0 || h == 0 {
				return true
			}
			x, y := float64(ev.X)*float64(r.size.Width)/float64(w), float64(ev.Y)*float64(r.size.Height)/float64(h)
			buttons := 0
			if ev.Mask&1 != 0 {
				buttons |= 1
			}
			if ev.Mask&2 != 0 {
				buttons |= 4
			}
			if ev.Mask&4 != 0 {
				buttons |= 2
			}
			r.pointer = map[string]any{"x": x, "y": y}
			g.command("Input.dispatchMouseEvent", map[string]any{"type": "mouseMoved", "x": x, "y": y, "button": pointerButton(buttons), "buttons": buttons, "modifiers": mods})
			for i, b := range []string{"left", "middle", "right"} {
				bit := uint8(1 << i)
				if ev.Mask&bit == mask&bit {
					continue
				}
				typ := "mouseReleased"
				if ev.Mask&bit != 0 {
					typ = "mousePressed"
					if time.Since(lastClick) < 500*time.Millisecond && abs(x-lastX) < 5 && abs(y-lastY) < 5 {
						count++
					} else {
						count = 1
					}
					lastClick = time.Now()
					lastX, lastY = x, y
					r.buttons[b] = true
				} else {
					delete(r.buttons, b)
				}
				g.command("Input.dispatchMouseEvent", map[string]any{"type": typ, "x": x, "y": y, "button": b, "buttons": buttons, "clickCount": count, "modifiers": mods})
			}
			dx, dy := 0, 0
			fresh := ev.Mask &^ mask
			if fresh&8 != 0 {
				dy = -53
			}
			if fresh&16 != 0 {
				dy = 53
			}
			if fresh&32 != 0 {
				dx = -53
			}
			if fresh&64 != 0 {
				dx = 53
			}
			if dx != 0 || dy != 0 {
				g.command("Input.dispatchMouseEvent", map[string]any{"type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy, "modifiers": mods})
			}
			mask = ev.Mask
			g.inputs.Add(1)
			return true
		}},
		Closed: func(error) { g.viewers.Add(-1) },
	}
}
func abs(n float64) float64 {
	if n < 0 {
		return -n
	}
	return n
}

func pointerButton(buttons int) string {
	if buttons&1 != 0 {
		return "left"
	}
	if buttons&2 != 0 {
		return "right"
	}
	if buttons&4 != 0 {
		return "middle"
	}
	return "none"
}
