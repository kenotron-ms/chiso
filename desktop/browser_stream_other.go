//go:build !darwin

package main

import (
	"context"
	"github.com/kenotron-ms/chiso/internal/browserhost"
)

func (c *Companion) browserStreamSnapshot(context.Context, string) ([]byte, error) {
	return nil, browserhost.ErrUnavailable
}
func (c *Companion) browserStreamInput(string, string, map[string]any) error {
	return browserhost.ErrUnavailable
}
func (c *Companion) browserStreamResize(string, browserhost.Viewport) error {
	return browserhost.ErrUnavailable
}
func (c *Companion) browserStreamViewed(string, bool) error { return browserhost.ErrUnavailable }
func (c *Companion) browserStreamControl(string, int) error { return browserhost.ErrUnavailable }
func (c *Companion) browserStreamAgent(string, bool) error  { return browserhost.ErrUnavailable }
