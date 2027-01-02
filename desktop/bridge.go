package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/kenotron-ms/chiso/internal/browserhost"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type browserMessage struct {
	Type       string             `json:"type"`
	Scale      float64            `json:"scale"`
	Control    *bool              `json:"control,omitempty"`
	ID         string             `json:"id"`
	URL        string             `json:"url"`
	Visible    bool               `json:"visible"`
	Port       int                `json:"port,omitempty"`
	Enabled    *bool              `json:"enabled,omitempty"`
	Rect       browserRect        `json:"rect"`
	Exclusions []browserExclusion `json:"exclusions"`
}

func (c *Companion) chooseChatFolder(window application.Window, requestID string) {
	if requestID == "" {
		return
	}
	path, err := c.app.Dialog.OpenFile().AttachToWindow(window).SetTitle("Choose a folder for your chat").CanChooseFiles(false).CanChooseDirectories(true).PromptForSingleSelection()
	result := struct {
		ID    string `json:"id"`
		Path  string `json:"path,omitempty"`
		Error string `json:"error,omitempty"`
	}{ID: requestID, Path: path}
	if err != nil {
		result.Error = err.Error()
	}
	encoded, _ := json.Marshal(result)
	c.evalChisoJS("window.dispatchEvent(new CustomEvent('chiso-folder-chosen', {detail:" + string(encoded) + "}))")
}

func (c *Companion) evalChisoJS(script string) {
	if window, ok := c.app.Window.GetByName("chiso"); ok {
		window.ExecJS(script)
	}
}

const chatPopoutWindowPrefix = "chat-popout:"

var chatSessionID = regexp.MustCompile("^[0-9a-fA-F]{32}$")

func (c *Companion) openChatPopout(server *url.URL, rawURL string) {
	target, err := url.Parse(rawURL)
	if err != nil || target.Scheme != server.Scheme || !strings.EqualFold(target.Host, server.Host) || strings.TrimSuffix(target.Path, "/") != strings.TrimSuffix(server.Path, "/") || target.User != nil {
		return
	}
	params, err := url.ParseQuery(target.Fragment)
	if err != nil || !chatSessionID.MatchString(params.Get("chat")) {
		return
	}
	route := url.Values{"chat": {params.Get("chat")}}
	if host := params.Get("host"); host != "" {
		route.Set("host", host)
	}
	address := *server
	address.Fragment = route.Encode()
	address.RawFragment = ""
	query := address.Query()
	query.Set("view", "chat-popout")
	address.RawQuery = query.Encode()

	name := fmt.Sprintf("%s%x", chatPopoutWindowPrefix, sha256.Sum256([]byte(address.String())))
	if window, ok := c.app.Window.GetByName(name); ok {
		window.Show()
		window.Focus()
		return
	}
	window := c.app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name: name, Title: "Chiso Chat", URL: address.String(),
		Width: 920, Height: 760, MinWidth: 360, MinHeight: 420,
		JS: `window.__chisoChatPopout = () => window.webkit.messageHandlers.external.postMessage('chiso.desktop:{"type":"chat-popout-main"}');
		window.__chisoOpenChatPopout = url => window.webkit.messageHandlers.external.postMessage('chiso.desktop:' + JSON.stringify({type:'chat-popout',url}));`,
	})
	window.Focus()
}

func (c *Companion) browserMessage(window application.Window, raw string, origin *application.OriginInfo) {
	popout := strings.HasPrefix(window.Name(), chatPopoutWindowPrefix)
	if !strings.HasPrefix(raw, "chiso.desktop:") || (window.Name() != "chiso" && !popout) || origin == nil || !origin.IsMainFrame {
		return
	}
	var message browserMessage
	if err := json.Unmarshal([]byte(strings.TrimPrefix(raw, "chiso.desktop:")), &message); err != nil {
		return
	}
	originURL := origin.Origin
	go func() {
		c.bridgeMu.Lock()
		c.mu.Lock()
		serverURL := c.activeChisoURL
		localURL := ""
		if c.local != nil {
			localURL = c.local.url
		}
		c.mu.Unlock()
		server, serverErr := url.Parse(serverURL)
		messageURL, messageErr := url.Parse(originURL)
		if serverErr != nil || messageErr != nil || server.Scheme != messageURL.Scheme || !strings.EqualFold(server.Host, messageURL.Host) {
			c.bridgeMu.Unlock()
			return
		}
		if message.Type == "chat-popout" {
			defer c.bridgeMu.Unlock()
			c.openChatPopout(server, message.URL)
			return
		}
		if popout {
			c.bridgeMu.Unlock()
			if message.Type == "chat-popout-main" {
				if mainWindow, ok := c.app.Window.GetByName("chiso"); ok {
					mainWindow.Show()
					mainWindow.Focus()
				} else {
					_ = c.openChisoURL(serverURL)
				}
			}
			return
		}
		if message.Type == "mac-update-check" || message.Type == "mac-update-install" {
			allowed := serverURL == localURL && localURL != ""
			c.bridgeMu.Unlock()
			if allowed {
				c.runMacUpdate(context.Background(), message.Type)
			} else {
				c.evalChisoJS("window.dispatchEvent(new CustomEvent('chiso-mac-update', {detail:{phase:'error',error:'Mac updates require the local Chiso workspace.'}}))")
			}
			return
		}
		if message.Type == "choose-chat-folder" {
			allowed := serverURL == localURL && localURL != ""
			c.bridgeMu.Unlock()
			if allowed {
				c.chooseChatFolder(window, message.ID)
			} else {
				encoded, _ := json.Marshal(struct {
					ID       string `json:"id"`
					Fallback bool   `json:"fallback"`
				}{ID: message.ID, Fallback: true})
				c.evalChisoJS("window.dispatchEvent(new CustomEvent('chiso-folder-chosen', {detail:" + string(encoded) + "}))")
			}
			return
		}
		if message.Type == "mac-server-status" || message.Type == "mac-server-set" || message.Type == "mac-server-port" {
			allowed := serverURL == localURL && localURL != ""
			c.bridgeMu.Unlock()
			if !allowed || message.ID == "" || len(message.ID) > 100 {
				return
			}
			var status LocalStatus
			var err error
			if message.Type == "mac-server-port" {
				status, err = c.SetServerPort(c.token, message.Port)
			} else if message.Type == "mac-server-set" {
				if message.Enabled == nil {
					return
				}
				status, err = c.SetBackgroundServer(c.token, *message.Enabled)
			} else {
				status, err = c.GetLocalStatus(c.token)
			}
			result := map[string]any{"id": message.ID, "enabled": status.Installed, "running": status.Background, "port": status.Port, "pending": status.PortPending, "url": status.URL}
			if err != nil {
				result["error"] = err.Error()
			}
			data, _ := json.Marshal(result)
			c.evalChisoJS("window.dispatchEvent(new CustomEvent('chiso-mac-server', {detail:" + string(data) + "}))")
			return
		}
		if message.Type == "mac-auto-status" || message.Type == "mac-auto-set" {
			allowed := serverURL == localURL && localURL != ""
			c.bridgeMu.Unlock()
			if !allowed {
				c.emitMacAutomaticUpdateError("Automatic Mac updates require the local Chiso workspace.")
				return
			}
			if message.Type == "mac-auto-set" {
				if message.Enabled == nil {
					c.emitMacAutomaticUpdateError("Choose on or off for automatic updates.")
					return
				}
				if err := c.setMacAutomaticUpdates(*message.Enabled); err != nil {
					c.emitMacAutomaticUpdateError(err.Error())
					return
				}
			}
			c.emitMacAutomaticUpdateStatus()
			return
		}
		if message.Type == "stream-control" {
			c.bridgeMu.Unlock()
			var actionErr error
			if message.Control != nil {
				actionErr = c.browserNativeControl(message.ID, *message.Control)
			}
			c.bridgeMu.Lock()
			_, tabs := c.browserState()
			c.bridgeMu.Unlock()
			state := map[string]any{"tabs": tabs, "host": c.browserHostname}
			if actionErr != nil {
				state["error"] = actionErr.Error()
			}
			data, _ := json.Marshal(state)
			c.evalChisoJS("window.__chisoDesktopReceive?.(" + string(data) + ")")
			return
		}
		defer c.bridgeMu.Unlock()
		var actionErr error
		switch message.Type {
		case "layout":
			if message.Rect.Width >= 0 && message.Rect.Height >= 0 && message.Rect.Width < 10000 && message.Rect.Height < 10000 {
				c.mu.Lock()
				hasViewport := message.Rect.Width > 0 && message.Rect.Height > 0
				if hasViewport {
					c.browserRect = message.Rect
					c.browserScale = message.Scale
					if !(c.browserScale >= 1 && c.browserScale <= 2) {
						c.browserScale = 1
					}
				}
				c.browserVisible = message.Visible && hasViewport
				c.browserExclusions = validBrowserExclusions(message.Exclusions)
				c.mu.Unlock()
				c.browserLayout()
			}
		case "open":
			if message.ID == "" {
				return
			}
			address := ""
			if message.URL != "" {
				u, err := c.prepareBrowserURL(message.URL)
				actionErr = err
				if err == nil {
					address = u.String()
				}
			}
			if actionErr == nil {
				actionErr = c.browserOpen(message.ID, address, true)
				if actionErr == nil && c.browserStreams != nil {
					ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
					_, actionErr = c.browserStreams.Ensure(ctx, browserhost.ScopeForNative(message.ID), message.ID, address)
					stop()
				}
			}
		case "navigate":
			if !c.browserNativeMayInput(message.ID) {
				actionErr = browserhost.ErrControl
				break
			}
			address, err := c.prepareBrowserURL(message.URL)
			actionErr = err
			if actionErr == nil {
				actionErr = c.browserAction(message.ID, "navigate", address.String())
			}
		case "back", "forward", "reload":
			if !c.browserNativeMayInput(message.ID) {
				actionErr = browserhost.ErrControl
				break
			}
			actionErr = c.browserAction(message.ID, message.Type, "")
		case "external":
			address, err := prepareExternalURL(message.URL)
			actionErr = err
			if actionErr == nil {
				actionErr = c.app.Browser.OpenURL(address.String())
			}
		case "select":
			actionErr = c.browserSelect(message.ID)
		case "close":
			c.browserClose(message.ID)
		case "status":
		default:
			return
		}
		active, tabs := c.browserState()
		sort.Slice(tabs, func(i, j int) bool { return tabs[i].ID < tabs[j].ID })
		state := struct {
			Active string            `json:"active"`
			Tabs   []browserTabState `json:"tabs"`
			Error  string            `json:"error,omitempty"`
			Host   string            `json:"host"`
			Closed []string          `json:"closed,omitempty"`
		}{Active: active, Tabs: tabs, Host: c.browserHostname}
		if c.browserStreams != nil {
			state.Closed = c.browserStreams.ClosedIDs()
		}
		if actionErr != nil {
			state.Error = actionErr.Error()
		}
		encoded, _ := json.Marshal(state)
		c.evalChisoJS("window.__chisoDesktopReceive?.(" + string(encoded) + ")")
	}()
}
