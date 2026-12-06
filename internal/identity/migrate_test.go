package identity

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMigrateStateRenamesDirectoriesAndPreservesFiles(t *testing.T) {
	roots := migrationTestRoots(t)
	for i, root := range roots {
		canonical, legacy := root.paths()
		target, alias := legacy, canonical
		if i == 1 || i == 3 {
			target, alias = canonical, legacy
		}
		if err := os.Mkdir(target, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(target, "state"), []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Base(target), alias); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := MigrateState(); err != nil {
			t.Fatal(err)
		}
	}
	for _, root := range roots {
		canonical, legacy := root.paths()
		dest, old := canonical, legacy
		if root.preferred == root.legacy {
			dest, old = legacy, canonical
		}
		info, err := os.Lstat(dest)
		if err != nil || !info.IsDir() {
			t.Fatalf("expected physical directory %s: %v", dest, err)
		}
		if _, err := os.Lstat(old); !os.IsNotExist(err) {
			t.Fatalf("old path still exists %s: %v", old, err)
		}
		if data, err := os.ReadFile(filepath.Join(dest, "state")); err != nil || string(data) != "keep" {
			t.Fatalf("state changed in %s: %q, %v", dest, data, err)
		}
	}
}

func TestMigrateStateRefusesActiveDataOwner(t *testing.T) {
	roots := migrationTestRoots(t)
	_, legacy := roots[0].paths()
	if err := os.MkdirAll(legacy, 0700); err != nil {
		t.Fatal(err)
	}
	release, err := LockData("server")
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if err := MigrateState(); err == nil || !strings.Contains(err.Error(), "already has an owner") {
		t.Fatalf("expected active owner refusal, got %v", err)
	}
	if _, err := os.Stat(legacy); err != nil {
		t.Fatalf("config moved despite active data owner: %v", err)
	}
}

func migrationTestRoots(t *testing.T) []stateRoot {
	t.Helper()
	for _, key := range []string{"XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"} {
		t.Setenv(key, t.TempDir())
	}
	roots, err := stateRoots()
	if err != nil {
		t.Fatal(err)
	}
	return roots
}
