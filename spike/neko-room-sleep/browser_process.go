//go:build linux

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// Supervisord isolates Chromium in a process group. Its renderers, GPU and
// network processes inherit that group; Neko, Xorg and this controller do not.
type browserGeneration struct {
	PID     int
	Started string
}

func findBrowser() (browserGeneration, error) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return browserGeneration{}, err
	}
	var found browserGeneration
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		base := filepath.Join("/proc", entry.Name())
		data, err := os.ReadFile(filepath.Join(base, "cmdline"))
		if err != nil {
			continue
		}
		args := strings.Split(string(data), "\x00")
		if len(args) == 0 || filepath.Base(args[0]) != "chromium" {
			continue
		}
		profile, debug, child := false, false, false
		for _, arg := range args {
			profile = profile || arg == "--user-data-dir=/home/neko/.config/chromium"
			debug = debug || arg == "--remote-debugging-port=9222"
			child = child || strings.HasPrefix(arg, "--type=")
		}
		if !profile || !debug || child {
			continue
		}
		info, err := os.Stat(base)
		if err != nil {
			continue
		}
		owner, ok := info.Sys().(*syscall.Stat_t)
		if !ok || int(owner.Uid) != os.Geteuid() {
			return found, errors.New("Browser owner mismatch")
		}
		pgid, err := syscall.Getpgid(pid)
		if err != nil || pgid != pid || pgid == syscall.Getpgrp() {
			return found, errors.New("Browser process group unavailable")
		}
		stat, err := os.ReadFile(filepath.Join(base, "stat"))
		if err != nil {
			return found, err
		}
		end := strings.LastIndexByte(string(stat), ')')
		if end < 0 {
			return found, errors.New("Browser identity unavailable")
		}
		fields := strings.Fields(string(stat[end+1:]))
		if len(fields) < 20 {
			return found, errors.New("Browser identity unavailable")
		}
		if found.PID != 0 {
			return found, errors.New("Multiple browser processes")
		}
		found = browserGeneration{PID: pid, Started: fields[19]}
	}
	if found.PID == 0 {
		return found, errors.New("Browser starting")
	}
	return found, nil
}

func (g *room) signalBrowser(signal syscall.Signal) error {
	current, err := findBrowser()
	if err != nil {
		return err
	}
	// The kernel start time fences PID reuse; never signal another generation.
	if g.browser.PID != 0 && g.browser != current {
		return errors.New("Browser restarted; reopen the prototype")
	}
	g.browser = current
	return syscall.Kill(-current.PID, signal)
}
