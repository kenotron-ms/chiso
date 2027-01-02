package browserhost

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
)

// Chrome's inherited DevTools pipes disappear with this process. No debug TCP
// port or discoverable browser endpoint is exposed to other app clients.
type cdp struct {
	write       io.WriteCloser
	read        io.ReadCloser
	mu, sending sync.Mutex
	sequence    int
	pending     map[int]chan cdpMessage
	listeners   map[string]func(cdpMessage)
	done        chan struct{}
	once        sync.Once
}
type cdpMessage struct {
	ID      int             `json:"id,omitempty"`
	Session string          `json:"sessionId,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func newCDP(read io.ReadCloser, write io.WriteCloser) *cdp {
	c := &cdp{read: read, write: write, pending: map[int]chan cdpMessage{}, listeners: map[string]func(cdpMessage){}, done: make(chan struct{})}
	go c.loop()
	return c
}
func (c *cdp) close() { c.once.Do(func() { close(c.done); c.read.Close(); c.write.Close() }) }
func (c *cdp) loop() {
	defer c.close()
	reader := bufio.NewReaderSize(c.read, 128<<10)
	for {
		data, e := reader.ReadBytes(0)
		if e != nil || len(data) > 24<<20 {
			return
		}
		var msg cdpMessage
		if json.Unmarshal(data[:len(data)-1], &msg) != nil {
			continue
		}
		c.mu.Lock()
		pending := c.pending[msg.ID]
		fn := c.listeners[msg.Session]
		c.mu.Unlock()
		if msg.ID != 0 {
			if pending != nil {
				select {
				case pending <- msg:
				default:
				}
			}
		} else if fn != nil {
			fn(msg)
		}
	}
}
func (c *cdp) send(session, method string, params any) (int, chan cdpMessage, error) {
	c.mu.Lock()
	c.sequence++
	id := c.sequence
	ch := make(chan cdpMessage, 1)
	c.pending[id] = ch
	c.mu.Unlock()
	payload := map[string]any{"id": id, "method": method, "params": params}
	if session != "" {
		payload["sessionId"] = session
	}
	data, e := json.Marshal(payload)
	if e != nil {
		return id, ch, e
	}
	c.sending.Lock()
	_, e = c.write.Write(append(data, 0))
	c.sending.Unlock()
	return id, ch, e
}
func (c *cdp) call(ctx context.Context, session, method string, params any) (json.RawMessage, error) {
	id, ch, e := c.send(session, method, params)
	defer func() { c.mu.Lock(); delete(c.pending, id); c.mu.Unlock() }()
	if e != nil {
		return nil, e
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-c.done:
		return nil, ErrUnavailable
	case r := <-ch:
		if r.Error != nil {
			return nil, errors.New(r.Error.Message)
		}
		return r.Result, nil
	}
}
func (c *cdp) notify(session, method string, params any) {
	id, _, _ := c.send(session, method, params)
	c.mu.Lock()
	delete(c.pending, id)
	c.mu.Unlock()
}
