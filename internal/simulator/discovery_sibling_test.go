// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSimBinaryIn(t *testing.T) {
	dir := t.TempDir()
	if _, ok := simBinaryIn(dir); ok {
		t.Fatal("found erst-sim in an empty directory")
	}

	name := "erst-sim"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	got, ok := simBinaryIn(dir)
	if !ok || got != path {
		t.Fatalf("simBinaryIn = %q, %v; want %q, true", got, ok, path)
	}

	if runtime.GOOS != "windows" {
		if err := os.Chmod(path, 0o644); err != nil {
			t.Fatal(err)
		}
		if _, ok := simBinaryIn(dir); ok {
			t.Fatal("accepted a non-executable erst-sim")
		}
	}
}
