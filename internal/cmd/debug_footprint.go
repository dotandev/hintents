// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"fmt"

	"github.com/dotandev/hintents/internal/simulator"
	"github.com/dotandev/hintents/internal/visualizer"
)

// footprintFinding is one line of the "Footprint" section: a category and the
// keys in it.
type footprintFinding struct {
	title string
	hint  string
	color string
	keys  []simulator.FootprintKey
}

func footprintFindings(r *simulator.FootprintReport) []footprintFinding {
	if r.IsEmpty() {
		return nil
	}
	all := []footprintFinding{
		{
			title: "Declared read-only but written",
			hint:  "fails on chain; declare these read-write",
			color: "red",
			keys:  r.WriteToReadOnly,
		},
		{
			title: "Declared but never accessed",
			hint:  "remove them to save read bytes and fee",
			color: "yellow",
			keys:  r.Unused,
		},
		{
			title: "Declared read-write but only read",
			hint:  "declare them read-only to save write fee and contention",
			color: "yellow",
			keys:  r.Downgradable,
		},
	}
	findings := make([]footprintFinding, 0, len(all))
	for _, f := range all {
		if len(f.keys) > 0 {
			findings = append(findings, f)
		}
	}
	return findings
}

// formatFootprintKey renders a key for the terminal, preferring the decoded
// description the simulator provides.
func formatFootprintKey(k simulator.FootprintKey) string {
	if k.Description != "" {
		return k.Description
	}
	if k.KeyType != "" {
		return fmt.Sprintf("%s %s", k.KeyType, k.Key)
	}
	return k.Key
}

// printFootprintReport prints the "Footprint" section of erst debug. It prints
// nothing when the declared footprint matched what the transaction used.
func printFootprintReport(r *simulator.FootprintReport) {
	findings := footprintFindings(r)
	if len(findings) == 0 {
		return
	}
	fmt.Printf("\n  %s  Footprint:\n", visualizer.Colorize("──", "bold"))
	for _, f := range findings {
		fmt.Printf("    %s  %s (%d): %s\n",
			visualizer.Warning(),
			visualizer.Colorize(f.title, f.color),
			len(f.keys),
			visualizer.Colorize(f.hint, "dim"),
		)
		for _, k := range f.keys {
			fmt.Printf("      - %s\n", formatFootprintKey(k))
		}
	}
}
