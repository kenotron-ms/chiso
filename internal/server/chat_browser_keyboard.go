package server

import (
	"context"
	"time"
	"unicode/utf16"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/input"
)

type keyInput struct {
	Key       string `json:"key"`
	Code      string `json:"code"`
	KeyCode   int64  `json:"keyCode"`
	Modifiers int64  `json:"modifiers"`
	Text      string `json:"text"`
}

func (cast *tabCast) cancelInputLocked() error {
	if err := cast.cancelPointerLocked(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return cast.resetKeyboard(ctx)
}

func (cast *tabCast) resetKeyboard(ctx context.Context) error {
	c := &cast.control
	if c.composing {
		if _, err := cdp.Call(ctx, cast.target, input.ImeSetComposition, input.ImeSetCompositionParams{}); err != nil {
			return err
		}
		c.composing = false
	}
	for code, up := range c.keys {
		if _, err := cdp.Call(ctx, cast.target, input.DispatchKeyEvent, up); err != nil {
			return err
		}
		delete(c.keys, code)
	}
	return nil
}

func (cast *tabCast) keyboardLocked(msg viewerInput) error {
	c := &cast.control
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	switch msg.Type {
	case "blur":
		return cast.resetKeyboard(ctx)
	case "preedit":
		// Blink uses UTF-16 offsets into the candidate.
		end := int64(len(utf16.Encode([]rune(msg.Text))))
		c.composing = true
		_, err := cdp.Call(ctx, cast.target, input.ImeSetComposition, input.ImeSetCompositionParams{
			Text: msg.Text, SelectionStart: end, SelectionEnd: end,
		})
		if err == nil {
			c.composing = msg.Text != ""
		}
		return err
	case "text", "commit":
		if msg.Text == "" {
			if msg.Type == "commit" && c.composing {
				_, err := cdp.Call(ctx, cast.target, input.ImeSetComposition, input.ImeSetCompositionParams{})
				c.composing = err != nil
				return err
			}
			return nil
		}
		_, err := cdp.Call(ctx, cast.target, input.InsertText, input.InsertTextParams{Text: msg.Text})
		if err == nil {
			c.composing = false
		}
		return err
	}

	if len(msg.Key) > 128 || len(msg.Code) > 64 || len(msg.Text) > 16 || msg.Modifiers&^15 != 0 {
		return nil
	}
	code := msg.Code
	if code == "" {
		code = msg.Key
	}
	up, held := c.keys[code]
	if msg.Type == "keyUp" {
		if !held {
			return nil
		}
		up.Modifiers = msg.Modifiers
		if _, err := cdp.Call(ctx, cast.target, input.DispatchKeyEvent, up); err != nil {
			return err
		}
		delete(c.keys, code)
		return nil
	}

	if !held && len(c.keys) >= 32 {
		return nil
	}
	up = input.DispatchKeyEventParams{Type: input.DispatchKeyEventTypeKeyUp, Key: msg.Key, Code: msg.Code, WindowsVirtualKeyCode: msg.KeyCode}
	if c.keys == nil {
		c.keys = make(map[string]input.DispatchKeyEventParams)
	}
	c.keys[code] = up
	down := up
	down.Type = input.DispatchKeyEventTypeRawKeyDown
	down.Modifiers = msg.Modifiers
	down.AutoRepeat = &held
	if msg.Text != "" {
		down.Type = input.DispatchKeyEventTypeKeyDown
		down.Text = msg.Text
	}
	_, err := cdp.Call(ctx, cast.target, input.DispatchKeyEvent, down)
	return err
}
