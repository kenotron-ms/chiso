package main

import (
	"encoding/json"
	"net/http"
	"strings"
)

// bridgeMu orders viewer commands, local takeover, presentation teardown and
// native input delivery. A disconnected cast cannot release a newer cast.
type browserViewerControl struct {
	lease         string
	width, height int
	Controller    uint64 `json:"controller"`
	Generation    uint64 `json:"generation"`
	Local         bool   `json:"local"`
}

func (s *browserViewerControl) set(viewer uint64, local bool) {
	if s.Controller != viewer || s.Local != local {
		s.Controller, s.Local = viewer, local
		s.Generation++
		s.width, s.height = 0, 0
	}
}

func (c *Companion) handleBrowserViewer(w http.ResponseWriter, r *http.Request) {
	var cmd struct {
		SessionID, ID, Lease, Action string
		Viewer, Generation           uint64
		X, Y                         *float64
		DeltaX, DeltaY               float64
		Key, Text                    string
		Modifiers                    int
		Width, Height                int
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&cmd) != nil ||
		cmd.Viewer == 0 || cmd.SessionID == "" || !strings.HasPrefix(cmd.ID, cmd.SessionID+":") {
		http.Error(w, "Invalid viewer", 400)
		return
	}
	c.bridgeMu.Lock()
	defer c.bridgeMu.Unlock()
	tab := c.browserTabs[cmd.ID]
	if tab == nil || cmd.Lease == "" || cmd.Lease != tab.control.lease {
		http.NotFound(w, r)
		return
	}
	state := &tab.control
	before := state.Generation
	switch cmd.Action {
	case "take":
		state.set(cmd.Viewer, false)
	case "release":
		if state.Controller == cmd.Viewer {
			state.set(0, false)
		}
	case "resize":
		if state.Controller == cmd.Viewer && state.Generation == cmd.Generation &&
			cmd.Width > 0 && cmd.Height > 0 && cmd.Width <= 4096 && cmd.Height <= 4096 &&
			(state.width != cmd.Width || state.height != cmd.Height) {
			state.width, state.height = cmd.Width, cmd.Height
			c.browserLayout()
		}
	case "keyDown", "text", "commit", "preedit", "blur":
		if state.Controller == cmd.Viewer && state.Generation == cmd.Generation && len(cmd.Key) <= 128 && cmd.Modifiers&^15 == 0 {
			tab.viewerEdit(cmd.Action, cmd.Key, cmd.Text, cmd.Modifiers)
		}
	case "click", "down", "move", "up", "wheel", "cancel":
		if state.Controller != cmd.Viewer || state.Generation != cmd.Generation {
			break
		}
		var x, y float64
		if cmd.Action != "cancel" {
			if cmd.X == nil || cmd.Y == nil || *cmd.X < 0 || *cmd.X >= 1 || *cmd.Y < 0 || *cmd.Y >= 1 {
				break
			}
			x, y = *cmd.X, *cmd.Y
		}
		if !tab.viewerInput(cmd.Action, x, y, cmd.DeltaX, cmd.DeltaY) {
			http.Error(w, "Pointer unavailable", 409)
			return
		}
	default:
		http.Error(w, "Unknown viewer action", 400)
		return
	}
	if before != state.Generation {
		c.browserLayout()
	}
	browserControlJSON(w, state)
}
