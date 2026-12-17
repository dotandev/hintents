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

func TestFindSimBinary_SimulatorPathAlias(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell-script stand-in for erst-sim")
	}
	path := filepath.Join(t.TempDir(), "erst-sim")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ERST_SIM_PATH", "")
	t.Setenv("ERST_SIMULATOR_PATH", path)

	got, source, err := findSimBinary("")
	if err != nil {
		t.Fatal(err)
	}
	if got != path || source != "env ERST_SIMULATOR_PATH" {
		t.Fatalf("findSimBinary = %q (%s), want %q from ERST_SIMULATOR_PATH", got, source, path)
	}
}
