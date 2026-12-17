// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func fakeSim(t *testing.T, script string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell-script fakes need a Unix shell")
	}
	p := filepath.Join(t.TempDir(), "erst-sim")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestValidateSimulatorBinary(t *testing.T) {
	cases := []struct {
		name    string
		script  string
		want    string
		wantErr bool
	}{
		{
			name:   "build with --version",
			script: `echo "erst-sim 0.2.0"`,
			want:   "erst-sim 0.2.0",
		},
		{
			// v0.1.0 ignores --version, logs to stderr and answers on stdout.
			name:   "released build without --version",
			script: `echo "INFO erst_sim: Simulator initializing..." >&2; echo '{"status":"error","error":"Invalid JSON: EOF"}'`,
			want:   "unknown (this build has no --version)",
		},
		{
			name:    "unrelated program",
			script:  `echo "hello"`,
			wantErr: true,
		},
		{
			name:    "JSON without status",
			script:  `echo '{"ok":true}'`,
			wantErr: true,
		},
		{
			name:    "failing program",
			script:  `exit 3`,
			wantErr: true,
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := validateSimulatorBinary(fakeSim(t, c.script))
			if c.wantErr {
				if err == nil {
					t.Fatalf("want error, got version %q", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if !strings.EqualFold(got, c.want) {
				t.Fatalf("version = %q, want %q", got, c.want)
			}
		})
	}
}
