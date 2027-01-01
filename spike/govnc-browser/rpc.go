package main

import (
	"encoding/json"
	"errors"
	"github.com/gorilla/websocket"
	"net/http"
	"strings"
	"sync"
	"time"
)

type response struct {
	ID     int
	Method string
	Params json.RawMessage
	Result json.RawMessage
	Error  *struct{ Message string }
}
type rpc struct {
	conn      *websocket.Conn
	mu, write sync.Mutex
	id        int
	pending   map[int]chan response
	events    chan response
	done      chan struct{}
	once      sync.Once
}

var targetMu sync.Mutex
var sourceAddress string

func connectTarget(_ string) (*rpc, error) {
	targetMu.Lock()
	defer targetMu.Unlock()
	if sourceAddress == "" {
		h := http.Client{Timeout: 2 * time.Second}
		r, e := h.Get(debugAddress + "/json/list")
		if e != nil {
			return nil, e
		}
		defer r.Body.Close()
		var targets []struct{ Type, URL, WebSocketDebuggerURL string }
		if e = json.NewDecoder(r.Body).Decode(&targets); e != nil {
			return nil, e
		}
		for _, t := range targets {
			if t.Type == "page" && strings.HasPrefix(t.URL, sourceOrigin+"/source") {
				if sourceAddress != "" {
					return nil, errors.New("Ambiguous source")
				}
				sourceAddress = t.WebSocketDebuggerURL
			}
		}
	}
	if sourceAddress == "" {
		return nil, errors.New("Browser starting")
	}
	c, _, e := websocket.DefaultDialer.Dial(sourceAddress, nil)
	if e != nil {
		return nil, e
	}
	c.SetReadLimit(24 << 20)
	p := &rpc{conn: c, pending: map[int]chan response{}, events: make(chan response, 1), done: make(chan struct{})}
	go p.read()
	return p, nil
}
func (c *rpc) close() { c.once.Do(func() { close(c.done); c.conn.Close() }) }
func (c *rpc) read() {
	defer c.close()
	for {
		var r response
		if c.conn.ReadJSON(&r) != nil {
			return
		}
		if r.ID != 0 {
			c.mu.Lock()
			ch := c.pending[r.ID]
			c.mu.Unlock()
			if ch != nil {
				select {
				case ch <- r:
				default:
				}
			}
			continue
		}
		if r.Method == "Page.screencastFrame" {
			var frame struct{ SessionID int }
			json.Unmarshal(r.Params, &frame)
			c.send("Page.screencastFrameAck", map[string]any{"sessionId": frame.SessionID}, nil)
		}
		select {
		case c.events <- r:
		default:
			select {
			case <-c.events:
			default:
			}
			select {
			case c.events <- r:
			default:
			}
		}
	}
}
func (c *rpc) send(method string, params any, ch chan response) (int, error) {
	c.mu.Lock()
	c.id++
	id := c.id
	if ch != nil {
		c.pending[id] = ch
	}
	c.mu.Unlock()
	c.write.Lock()
	defer c.write.Unlock()
	c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return id, c.conn.WriteJSON(map[string]any{"id": id, "method": method, "params": params})
}
func (c *rpc) call(method string, params any) (json.RawMessage, error) {
	ch := make(chan response, 1)
	id, e := c.send(method, params, ch)
	defer func() { c.mu.Lock(); delete(c.pending, id); c.mu.Unlock() }()
	if e != nil {
		return nil, e
	}
	select {
	case r := <-ch:
		if r.Error != nil {
			return nil, errors.New(r.Error.Message)
		}
		return r.Result, nil
	case <-c.done:
		return nil, errors.New("Browser disconnected")
	case <-time.After(10 * time.Second):
		return nil, errors.New("Browser response unconfirmed")
	}
}
func evaluate(c *rpc, expression string) (json.RawMessage, error) {
	b, e := c.call("Runtime.evaluate", map[string]any{"expression": expression, "awaitPromise": true, "returnByValue": true})
	if e != nil {
		return nil, e
	}
	var r struct {
		Result           struct{ Value json.RawMessage }
		ExceptionDetails json.RawMessage
	}
	if json.Unmarshal(b, &r) != nil || len(r.ExceptionDetails) > 0 {
		return nil, errors.New("Page unavailable")
	}
	return r.Result.Value, nil
}
