// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dotandev/hintents/internal/simulator"
)

const testSVG = `<svg xmlns="http://www.w3.org/2000/svg"><text>WasmInsnExec</text></svg>`

func inTempDir(t *testing.T) {
	t.Helper()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(wd) })
}

func TestWriteFlamegraphSVG(t *testing.T) {
	inTempDir(t)
	path, err := writeFlamegraph("7b3cdeadbeef0123", "svg", &simulator.SimulationResponse{Flamegraph: testSVG})
	if err != nil {
		t.Fatal(err)
	}
	if path != "7b3cdeadbeef.flamegraph.svg" {
		t.Fatalf("path = %q", path)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != testSVG {
		t.Fatalf("svg not written verbatim: %q, %v", got, err)
	}
}

func TestWriteFlamegraphHTMLIncludesTotals(t *testing.T) {
	inTempDir(t)
	resp := &simulator.SimulationResponse{
		Flamegraph:  testSVG,
		BudgetUsage: &simulator.BudgetUsage{CPUInstructions: 2310000, CPUUsagePercent: 2.3, MemoryBytes: 412000},
	}
	path, err := writeFlamegraph("<tx>", "html", resp)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		t.Fatal(err)
	}
	page := string(got)
	for _, want := range []string{"<!doctype html>", testSVG, "2310000 CPU instructions", "&lt;tx&gt;"} {
		if !strings.Contains(page, want) {
			t.Fatalf("html missing %q", want)
		}
	}
}

func TestWriteFlamegraphNothingToWrite(t *testing.T) {
	inTempDir(t)
	path, err := writeFlamegraph("tx", "html", &simulator.SimulationResponse{})
	if err != nil || path != "" {
		t.Fatalf("empty flamegraph should write nothing: %q, %v", path, err)
	}
}

func TestWriteFlamegraphRejectsUnknownFormat(t *testing.T) {
	inTempDir(t)
	if _, err := writeFlamegraph("tx", "png", &simulator.SimulationResponse{Flamegraph: testSVG}); err == nil {
		t.Fatal("expected an error for --profile-format png")
	}
}

func TestFlamegraphPathIsAValidFileName(t *testing.T) {
	cases := map[string]string{
		"7b3c9e1f00aa77bb": "7b3c9e1f00aa.flamegraph.html",
		"<tx>":             "_tx_.flamegraph.html",
		"a/b\\c:d":         "a_b_c_d.flamegraph.html",
		"":                 "erst.flamegraph.html",
		"..":               "erst.flamegraph.html",
		"my_contract":      "my_contract.flamegraph.html",
	}
	for label, want := range cases {
		if got := flamegraphPath(label, "html"); got != want {
			t.Errorf("flamegraphPath(%q) = %q, want %q", label, got, want)
		}
	}
}
