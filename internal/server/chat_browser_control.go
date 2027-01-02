package server

import (
	"context"
	"sync"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/input"
)

// This lock orders takeover and disconnect against the complete press/release
// pair. Frame capture and other tabs do not wait for a click.
type tabControl struct {
	mu         sync.Mutex
	viewers    uint64
	owner      uint64
	generation uint64
	changed    chan struct{}
}

type viewerState struct {
	Viewer     uint64 `json:"viewer"`
	Controller uint64 `json:"controller"`
	Generation uint64 `json:"generation"`
}

func (c *tabControl) newViewer() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.viewers++
	return c.viewers
}

func (c *tabControl) snapshot(viewer uint64) (viewerState, <-chan struct{}) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return viewerState{viewer, c.owner, c.generation}, c.changed
}

func (c *tabControl) setLocked(owner uint64) {
	if c.owner == owner {
		return
	}
	c.owner = owner
	c.generation++
	close(c.changed)
	c.changed = make(chan struct{})
}

func (c *tabControl) take(viewer uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.setLocked(viewer)
}

func (c *tabControl) release(viewer uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.owner == viewer {
		c.setLocked(0)
	}
}

type viewerClick struct {
	Type       string   `json:"type"`
	Generation uint64   `json:"generation"`
	X          *float64 `json:"x"`
	Y          *float64 `json:"y"`
}

func (cast *tabCast) click(ctx context.Context, viewer uint64, click viewerClick) error {
	c := &cast.control
	c.mu.Lock()
	defer c.mu.Unlock()
	if ctx.Err() != nil || c.owner != viewer || c.generation != click.Generation {
		return nil
	}
	x, y := *click.X, *click.Y
	if x < 0 || x >= 1 || y < 0 || y >= 1 {
		return nil
	}
	cast.mu.Lock()
	geometry := cast.geometry
	cast.mu.Unlock()
	if geometry == nil || geometry.PageScaleFactor <= 0 {
		return nil
	}
	event := input.DispatchMouseEventParams{
		Type:   input.DispatchMouseEventTypeMousePressed,
		Button: input.MouseButtonLeft, Buttons: 1, ClickCount: 1,
		X: x * geometry.DeviceWidth / geometry.PageScaleFactor,
		Y: (y*geometry.DeviceHeight - geometry.OffsetTop) / geometry.PageScaleFactor,
	}
	if event.Y < 0 {
		return nil
	}
	// A viewer may leave between press and release. Finish the admitted pair.
	call, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	if _, err := cdp.Call(call, cast.target, input.DispatchMouseEvent, event); err != nil {
		return err
	}
	event.Type = input.DispatchMouseEventTypeMouseReleased
	event.Buttons = 0
	_, err := cdp.Call(call, cast.target, input.DispatchMouseEvent, event)
	return err
}
