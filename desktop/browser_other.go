//go:build !darwin

package main

import "errors"

type browserRect struct{ X, Y, Width, Height float64 }
type browserTab struct {
	captures int
	control  browserViewerControl
}

func (*browserTab) viewerEdit(string, string, string, int) {}

func (*browserTab) viewerInput(string, float64, float64, float64, float64) bool { return false }

type browserTabState struct {
	ID           string `json:"id"`
	URL          string `json:"url"`
	Title        string `json:"title"`
	CanGoBack    bool   `json:"canGoBack"`
	CanGoForward bool   `json:"canGoForward"`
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
func (c *Companion) browserScreenshot(string) (string, float64, float64, error) {
	return "", 0, 0, errors.New("native browser view requires macOS")
}
