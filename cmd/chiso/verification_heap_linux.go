//go:build integration_verification && linux

package main

// Explicitly tagged isolated candidates can record allocation evidence without
// exposing a profiling listener. Normal builds do not install this signal hook.
// CHISO_VERIFICATION_HEAP_DIR must name an absolute private output directory.
// SIGUSR2 writes heap/allocation/goroutine profiles and runtime metrics before
// and after a forced GC. Use this only in an isolated verification instance.
import (
	"encoding/json"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/metrics"
	"runtime/pprof"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/identity"
)

func init() {
	directory := identity.Getenv("MUXTERM_VERIFICATION_HEAP_DIR")
	if !filepath.IsAbs(directory) {
		return
	}
	requests := make(chan os.Signal, 1)
	signal.Notify(requests, syscall.SIGUSR2)
	go func() {
		for range requests {
			if err := verificationHeapCapture(directory); err != nil {
				log.Printf("isolated heap capture: %v", err)
			}
		}
	}()
}

func verificationHeapCapture(directory string) error {
	if err := os.MkdirAll(directory, 0700); err != nil {
		return err
	}
	capture, err := os.MkdirTemp(directory, "capture-")
	if err != nil {
		return err
	}
	for _, phase := range []string{"before-gc", "after-gc"} {
		if phase == "after-gc" {
			runtime.GC()
		}
		var memory runtime.MemStats
		runtime.ReadMemStats(&memory)
		descriptions := metrics.All()
		samples := make([]metrics.Sample, len(descriptions))
		for i, description := range descriptions {
			samples[i].Name = description.Name
		}
		metrics.Read(samples)
		values := make(map[string]any, len(samples))
		for _, sample := range samples {
			switch sample.Value.Kind() {
			case metrics.KindUint64:
				values[sample.Name] = sample.Value.Uint64()
			case metrics.KindFloat64:
				values[sample.Name] = sample.Value.Float64()
			}
		}
		data, err := json.MarshalIndent(map[string]any{
			"at": time.Now().UTC(), "pid": os.Getpid(), "phase": phase,
			"memory": memory, "metrics": values, "goroutines": runtime.NumGoroutine(),
			"memProfileRate": runtime.MemProfileRate,
		}, "", "  ")
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(capture, phase+".json"), data, 0600); err != nil {
			return err
		}
		for _, name := range []string{"heap", "allocs", "goroutine"} {
			file, err := os.OpenFile(filepath.Join(capture, phase+"-"+name+".pprof"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				return err
			}
			writeErr := pprof.Lookup(name).WriteTo(file, 0)
			closeErr := file.Close()
			if writeErr != nil {
				return writeErr
			}
			if closeErr != nil {
				return closeErr
			}
		}
	}
	return os.WriteFile(filepath.Join(capture, "complete"), []byte(time.Now().UTC().Format(time.RFC3339Nano)), 0600)
}
