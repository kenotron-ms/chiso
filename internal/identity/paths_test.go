package identity

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStateDirectoryPreparation(t *testing.T) {
	for _, tc := range []struct {
		name, existing, alias, want string
	}{
		{name: "fresh", want: "chiso"},
		{name: "legacy", existing: "muxterm", want: "muxterm"},
		{name: "chiso only", existing: "chiso", want: "chiso"},
		{name: "legacy with alias", existing: "muxterm", alias: "chiso", want: "muxterm"},
		{name: "chiso with alias", existing: "chiso", alias: "muxterm", want: "chiso"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := t.TempDir()
			if tc.existing != "" {
				if err := os.Mkdir(filepath.Join(base, tc.existing), 0700); err != nil {
					t.Fatal(err)
				}
			}
			if tc.alias != "" {
				if err := os.Symlink(tc.existing, filepath.Join(base, tc.alias)); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				root := stateRoot{base, "chiso", "muxterm", "chiso"}
				if err := root.withLock(root.prepare); err != nil {
					t.Fatal(err)
				}
			}
			want := filepath.Join(base, tc.want)
			if got := Directory(base); got != want {
				t.Fatalf("Directory() = %q, want %q", got, want)
			}
			info, err := os.Lstat(want)
			if err != nil || !info.IsDir() {
				t.Fatalf("expected a real directory at %s: %v", want, err)
			}
			other := "chiso"
			if tc.want == "chiso" {
				other = "muxterm"
			}
			path := filepath.Join(base, other)
			if tc.alias == "" {
				if _, err := os.Lstat(path); !os.IsNotExist(err) {
					t.Fatalf("unexpected second state path %s: %v", path, err)
				}
			} else if target, err := os.Readlink(path); err != nil || target != tc.existing {
				t.Fatalf("existing alias changed: target %q, error %v", target, err)
			}
		})
	}
}

func TestStateDirectoryRefusesIndependentStores(t *testing.T) {
	base := t.TempDir()
	for _, name := range []string{"chiso", "muxterm"} {
		if err := os.Mkdir(filepath.Join(base, name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	root := stateRoot{base, "chiso", "muxterm", "chiso"}
	if err := root.withLock(root.prepare); err == nil || !strings.Contains(err.Error(), "independent directories") {
		t.Fatalf("expected independent store refusal, got %v", err)
	}
}

func TestRuntimeDirectoryRetainsSocketPath(t *testing.T) {
	base := t.TempDir()
	t.Setenv("XDG_RUNTIME_DIR", base)
	legacy := filepath.Join(base, "muxterm")
	canonical := filepath.Join(base, "chiso")
	if got := RuntimeDirectory(); got != canonical {
		t.Fatalf("fresh runtime path = %q, want %q", got, canonical)
	}
	if err := os.Mkdir(canonical, 0700); err != nil {
		t.Fatal(err)
	}
	if got := RuntimeDirectory(); got != canonical {
		t.Fatalf("Chiso-only runtime path = %q, want %q", got, canonical)
	}
	if err := os.Symlink("chiso", legacy); err != nil {
		t.Fatal(err)
	}
	if got := RuntimeDirectory(); got != legacy {
		t.Fatalf("aliased runtime path = %q, want %q", got, legacy)
	}
}
