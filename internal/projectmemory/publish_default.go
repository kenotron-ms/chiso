//go:build !android

package projectmemory

import "os"

func publishRevision(source, target string) error { return os.Link(source, target) }
