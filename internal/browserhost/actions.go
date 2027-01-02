package browserhost

import (
	"context"
	"errors"
	"time"
)

func (m *Manager) Action(ctx context.Context, scope string, c Command) (any, error) {
	if c.Action == "tabs" {
		return map[string]any{"tabs": m.List(scope)}, nil
	}
	if c.Action == "new_tab" {
		m.newTabAction.Lock()
		defer m.newTabAction.Unlock()
		// A repeated creation receipt only reconciles its existing identity.
		// It must not replay selection after a person's newer navigation.
		if c.ID != "" {
			if t, ok := m.Get(scope, c.ID); ok {
				return map[string]string{"id": t.State().ID}, nil
			}
		}
		var t *Tab
		var e error
		if c.ID != "" {
			t, e = m.Ensure(ctx, scope, c.ID, c.URL)
		} else {
			t, e = m.NewTab(ctx, scope, c.URL)
		}
		if e != nil {
			return nil, e
		}
		if !c.Background {
			if _, e = t.AgentAction(ctx, Command{Action: "select_tab"}); e != nil {
				return nil, e
			}
			m.selectTab(scope, t.State().ID)
		}
		return map[string]string{"id": t.State().ID}, nil
	}
	t, ok := m.Get(scope, c.ID)
	if !ok {
		return nil, errors.New("Browser tab not found")
	}
	var e error
	t, e = m.Ensure(ctx, scope, c.ID, t.State().URL)
	if e != nil {
		return nil, e
	}
	value, e := t.AgentAction(ctx, c)
	if e == nil && c.Action == "select_tab" {
		m.selectTab(scope, c.ID)
	}
	return value, e
}
func (t *Tab) NativeTake(ctx context.Context, vp Viewport) error {
	return t.Control(ctx, Actor{ID: "native", Name: t.manager.host, Kind: "human", Native: true}, "takeControl", map[string]any{"width": vp.Width, "height": vp.Height, "scale": vp.Scale})
}
func (t *Tab) NativeRelease(ctx context.Context) error {
	return t.Control(ctx, Actor{ID: "native"}, "releaseControl", map[string]any{})
}
func (t *Tab) TryNativeInput(vp Viewport) bool {
	if !t.op.TryLock() {
		return false
	}
	defer t.op.Unlock()
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.owner != nil && !t.owner.Native {
		return false
	}
	if t.owner == nil {
		t.owner = &Actor{ID: "native", Name: t.manager.host, Kind: "human", Native: true}
		t.broadcastLocked()
	}
	t.viewport = vp.Bounded()
	t.metrics = true
	return true
}
func (t *Tab) NativeViewing(value bool) { t.nativeViewing.Store(value); t.signal() }
func (t *Tab) NativePresence(value bool) {
	was := t.nativePresent.Swap(value)
	if was == value {
		return
	}
	epoch := t.nativePresenceEpoch.Add(1)
	if !value {
		go func() {
			time.Sleep(400 * time.Millisecond)
			if !t.nativePresent.Load() && t.nativePresenceEpoch.Load() == epoch {
				ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
				defer stop()
				_ = t.NativeRelease(ctx)
			}
		}()
	}
}
func (t *Tab) UpdatePage(page Page) { t.mu.Lock(); page.ID = t.page.ID; t.page = page; t.mu.Unlock() }
