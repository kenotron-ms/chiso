package server

import (
	"context"
	"errors"
	"math"
	"sync"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/emulation"
	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/page"
)

// The controller lock orders input and cleanup against ownership changes.
type tabControl struct {
	mu            sync.Mutex
	viewers       uint64
	local         bool
	owner         uint64
	generation    uint64
	changed       chan struct{}
	width, height int64 // last requested viewport, in CSS pixels
	density       float64
	held          bool
	composing     bool
	keys          map[string]input.DispatchKeyEventParams
}

type viewerState struct {
	Local      bool   `json:"local,omitempty"`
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
	return viewerState{Viewer: viewer, Controller: c.owner, Generation: c.generation, Local: c.local}, c.changed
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

func (cast *tabCast) take(viewer uint64) error {
	cast.actions.mu.Lock()
	defer cast.actions.mu.Unlock()
	c := &cast.control
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.owner != viewer {
		if err := cast.cancelInputLocked(); err != nil {
			return err
		}
		c.setLocked(viewer)
	}
	return nil
}

func (cast *tabCast) release(viewer uint64) {
	c := &cast.control
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.owner == viewer && viewer != 0 {
		// A failed cleanup is retried before the next take.
		_ = cast.cancelInputLocked()
		c.setLocked(0)
	}
}

type viewerInput struct {
	keyInput
	Type       string   `json:"type"`
	Generation uint64   `json:"generation"`
	Width      int64    `json:"width"`
	Height     int64    `json:"height"`
	Density    float64  `json:"dpr"`
	X          *float64 `json:"x"`
	Y          *float64 `json:"y"`
	DeltaX     float64  `json:"deltaX"`
	DeltaY     float64  `json:"deltaY"`
}

// Finish admitted input independently of the viewer socket's lifetime.
func (cast *tabCast) dispatch(event input.DispatchMouseEventParams) error {
	call, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if event.Type == input.DispatchMouseEventTypeMouseWheel {
		// Chromium requires both deltas, including zero for a single-axis wheel.
		type wheelParams struct {
			input.DispatchMouseEventParams
			XDelta float64 `json:"deltaX"`
			YDelta float64 `json:"deltaY"`
		}
		cmd := cdp.Command[wheelParams, cdp.Empty]{Method: input.CommandDispatchMouseEvent}
		_, err := cdp.Call(call, cast.target, cmd, wheelParams{event, event.DeltaX, event.DeltaY})
		return err
	}
	_, err := cdp.Call(call, cast.target, input.DispatchMouseEvent, event)
	return err
}

func (cast *tabCast) cancelPointerLocked() error {
	if !cast.control.held {
		return nil
	}
	// A drag of selected text may have started native HTML drag-and-drop.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := cdp.Call(ctx, cast.target, input.CancelDragging, cdp.Empty{}); err != nil {
		return err
	}
	// CDP has no mouseCancel. Blink clears its pending mouse click when
	// switching to touch emulation. Restore the managed tab's regular
	// pointer capabilities even if the first acknowledgement times out.
	_, resetErr := cdp.Call(ctx, cast.target, emulation.SetTouchEmulationEnabled, emulation.SetTouchEmulationEnabledParams{Enabled: true})
	restore, stop := context.WithTimeout(context.Background(), 2*time.Second)
	defer stop()
	_, restoreErr := cdp.Call(restore, cast.target, emulation.SetTouchEmulationEnabled, emulation.SetTouchEmulationEnabledParams{Enabled: false})
	if err := errors.Join(resetErr, restoreErr); err != nil {
		return err
	}
	// A no-button move also releases capture held by a child frame. Send
	// the up outside the viewport, past Chromium's edge hit-test area.
	const outside = -32768
	if err := cast.dispatch(input.DispatchMouseEventParams{Type: input.DispatchMouseEventTypeMouseMoved, X: outside, Y: outside}); err != nil {
		return err
	}
	err := cast.dispatch(input.DispatchMouseEventParams{
		Type: input.DispatchMouseEventTypeMouseReleased, Button: input.MouseButtonLeft, X: outside, Y: outside,
	})
	if err == nil {
		cast.control.held = false
	}
	return err
}

// Limit the backing surface independently of the CSS layout. Round both
// budget dimensions down so Chromium rounding to whole pixels still fits.
func captureDensity(width, height int64, requested float64) float64 {
	const maxPixels = 4 * 1024 * 1024
	// Older viewers omit DPR.
	if requested <= 0 {
		requested = 1
	}
	w, h := float64(width), float64(height)
	scale := min(max(requested, 0.5), 4)
	if math.Ceil(w*scale)*math.Ceil(h*scale) <= maxPixels {
		return scale
	}
	limit := math.Sqrt(maxPixels / (w * h))
	return math.Min(math.Floor(w*limit)/w, math.Floor(h*limit)/h)
}

func (cast *tabCast) resizeLocked(width, height int64, requested float64) error {
	c := &cast.control
	if width < 1 || height < 1 || width > 4096 || height > 4096 {
		return nil
	}
	density := captureDensity(width, height, requested)
	if width == c.width && height == c.height && density == c.density {
		return nil
	}
	if err := cast.cancelPointerLocked(); err != nil {
		return err
	}
	cast.metricsMu.Lock()
	defer cast.metricsMu.Unlock()
	call, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	// Re-arm the capture at the new surface size. A static document may
	// otherwise leave viewers on the last frame from the old compositor surface.
	if _, err := cdp.Call(call, cast.target, page.StopScreencast, cdp.Empty{}); err != nil {
		return err
	}
	metrics := emulation.SetDeviceMetricsOverrideParams{Width: width, Height: height, DeviceScaleFactor: density}
	// Set the compositor bounds at backing resolution, then remove the clip
	// while preserving those bounds so ordinary document scrolling keeps working.
	if density != 1 {
		metrics.Viewport = &page.Viewport{Width: float64(width), Height: float64(height), Scale: 1}
	}
	_, err := cdp.Call(call, cast.target, emulation.SetDeviceMetricsOverride, metrics)
	if err == nil && density != 1 {
		metrics.Viewport = nil
		metrics.Scale = density
		metrics.DontSetVisibleSize = new(true)
		_, err = cdp.Call(call, cast.target, emulation.SetDeviceMetricsOverride, metrics)
	}
	if err != nil {
		cast.stop()
		return err
	}
	// Keep passive viewers receiving frames even if the controller disconnects
	// while the resize command is in flight.
	restart, stop := context.WithTimeout(context.Background(), 2*time.Second)
	defer stop()
	if startErr := startScreencast(restart, cast.target); startErr != nil {
		cast.stop()
		return startErr
	}
	c.width, c.height, c.density = width, height, density
	return nil
}

// Detaching resets DPR to the host default. Restore CSS-sized bounds first
// so the retained document keeps its layout after the final viewer leaves.
func (cast *tabCast) restoreLayout(ctx context.Context) error {
	c := &cast.control
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.density == 0 || c.density == 1 {
		return nil
	}
	_, err := cdp.Call(ctx, cast.target, emulation.SetDeviceMetricsOverride, emulation.SetDeviceMetricsOverrideParams{
		Width: c.width, Height: c.height, DeviceScaleFactor: 1,
	})
	return err
}

func (cast *tabCast) handleInput(ctx context.Context, viewer uint64, msg viewerInput) error {
	c := &cast.control
	c.mu.Lock()
	defer c.mu.Unlock()
	if ctx.Err() != nil || c.owner != viewer || c.generation != msg.Generation {
		return nil
	}
	switch msg.Type {
	case "keyDown", "keyUp", "text", "preedit", "commit", "blur":
		return cast.keyboardLocked(msg)
	case "resize":
		return cast.resizeLocked(msg.Width, msg.Height, msg.Density)
	case "cancel":
		return cast.cancelPointerLocked()
	}
	if msg.X == nil || msg.Y == nil || *msg.X < 0 || *msg.X >= 1 || *msg.Y < 0 || *msg.Y >= 1 {
		return nil
	}
	cast.mu.Lock()
	g := cast.geometry
	cast.mu.Unlock()
	if g == nil || g.surface.PageScaleFactor <= 0 || (c.width > 0 && (g.Width != float64(c.width) || g.Height != float64(c.height))) {
		return nil
	}
	width, height := g.surface.DeviceWidth/g.surface.PageScaleFactor, g.surface.DeviceHeight/g.surface.PageScaleFactor
	event := input.DispatchMouseEventParams{X: *msg.X * width, Y: *msg.Y*height - g.surface.OffsetTop/g.surface.PageScaleFactor}
	if event.Y < 0 {
		return nil
	}
	if c.held {
		event.Buttons = 1
	}
	switch msg.Type {
	case "down", "click":
		if c.held {
			return nil
		}
		event.Type = input.DispatchMouseEventTypeMousePressed
		event.Button, event.Buttons, event.ClickCount = input.MouseButtonLeft, 1, 1
		c.held = true
		if err := cast.dispatch(event); err != nil || msg.Type == "down" {
			return err
		}
		fallthrough // Older viewers send a complete click in one message.
	case "up":
		if !c.held {
			return nil
		}
		event.Type = input.DispatchMouseEventTypeMouseReleased
		event.Button, event.Buttons, event.ClickCount = input.MouseButtonLeft, 0, 1
		if err := cast.dispatch(event); err != nil {
			return err
		}
		c.held = false
		return nil
	case "move":
		event.Type = input.DispatchMouseEventTypeMouseMoved
		if c.held {
			event.Button = input.MouseButtonLeft
		}
	case "wheel":
		event.Type = input.DispatchMouseEventTypeMouseWheel
		// Chromium scrolls by the requested CSS distance even on a dense surface.
		event.DeltaX = msg.DeltaX * g.Width / g.surface.PageScaleFactor
		event.DeltaY = msg.DeltaY * g.Height / g.surface.PageScaleFactor
	default:
		return nil
	}
	return cast.dispatch(event)
}
