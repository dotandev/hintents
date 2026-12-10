// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package config

import (
	"os"
	"testing"
)

func TestSearchPaths_ReadsTheFileErstInitWrites(t *testing.T) {
	paths := SearchPaths()
	if paths[0] != "erst.toml" || paths[1] != ".erst.toml" {
		t.Fatalf("search order = %v; want erst.toml then .erst.toml first", paths)
	}

	dir := t.TempDir()
	wd, _ := os.Getwd()
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(wd) })
	t.Setenv("HOME", dir)

	if err := os.WriteFile("erst.toml", []byte("rpc_url = \"https://rpc.example.com\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := &Config{}
	if err := cfg.loadFromFile(); err != nil {
		t.Fatal(err)
	}
	if cfg.RpcUrl != "https://rpc.example.com" {
		t.Fatalf("rpc_url from erst.toml = %q", cfg.RpcUrl)
	}
}
