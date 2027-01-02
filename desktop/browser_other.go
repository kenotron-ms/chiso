//go:build !darwin

package main

import (
	"errors"
	"github.com/kenotron-ms/chiso/internal/browserhost"
)

type browserRect struct{ X, Y, Width, Height float64 }
type browserTab struct{ streamForeign bool }
type browserTabState struct {
	ID           string             `json:"id"`
	URL          string             `json:"url"`
	Title        string             `json:"title"`
	CanGoBack    bool               `json:"canGoBack"`
	CanGoForward bool               `json:"canGoForward"`
	Stream       *browserhost.State `json:"stream,omitempty"`
	NativeDirect bool               `json:"nativeDirect"`
}

func (c *Companion) browserOpen(string, string, bool) error {
	return errors.New("native browser view requires macOS")
}
func (c *Companion) browserLayout() {}
func (c *Companion) browserSelect(string) error {
	return errors.New("native browser view requires macOS")
}
func (c *Companion) browserClose(string) {}
func (c *Companion) browserCloseAll()    {}
func (c *Companion) browserAction(string, string, string) error {
	return errors.New("native browser view requires macOS")
}
func (c *Companion) browserState() (string, []browserTabState) { return "", nil }
func (c *Companion) browserEvaluate(string, string) (string, error) {
	return "", errors.New("native browser view requires macOS")
}
func (c *Companion) browserEvaluatePage(string, string) (string, error) {
	return "", errors.New("native browser view requires macOS")
}
func (c *Companion) browserScreenshot(string) (string, error) {
	return "", errors.New("native browser view requires macOS")
}
