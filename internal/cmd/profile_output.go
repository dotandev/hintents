// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"fmt"
	"html"
	"os"
	"strings"

	"github.com/dotandev/hintents/internal/simulator"
)

// flamegraphPath is where --profile writes the flamegraph for a run.
func flamegraphPath(label, format string) string {
	// The label becomes a file name, so keep only characters every OS
	// accepts (Windows rejects <, >, :, ", |, ?, * and path separators).
	label = strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_', r == '.':
			return r
		}
		return '_'
	}, label)
	if len(label) > 12 {
		label = label[:12]
	}
	if strings.Trim(label, "._") == "" {
		label = "erst"
	}
	return fmt.Sprintf("%s.flamegraph.%s", label, format)
}

func validProfileFormat(format string) error {
	switch format {
	case "html", "svg":
		return nil
	default:
		return fmt.Errorf("--profile-format must be html or svg, got %q", format)
	}
}

// writeFlamegraph saves the flamegraph the simulator returned for --profile:
// the raw SVG, or an HTML page that shows it with the run's totals. It
// returns the path written, or "" when the simulator returned no flamegraph.
func writeFlamegraph(label, format string, resp *simulator.SimulationResponse) (string, error) {
	if resp == nil || strings.TrimSpace(resp.Flamegraph) == "" {
		return "", nil
	}
	if err := validProfileFormat(format); err != nil {
		return "", err
	}
	path := flamegraphPath(label, format)

	content := resp.Flamegraph
	if format == "html" {
		content = flamegraphHTML(label, resp)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return "", fmt.Errorf("writing flamegraph: %w", err)
	}
	return path, nil
}

func flamegraphHTML(label string, resp *simulator.SimulationResponse) string {
	var totals string
	if b := resp.BudgetUsage; b != nil {
		totals = fmt.Sprintf(
			"<p>%d CPU instructions (%.1f%% of the limit), %d bytes of memory (%.1f%%).</p>",
			b.CPUInstructions, b.CPUUsagePercent, b.MemoryBytes, b.MemoryUsagePercent,
		)
	}
	return fmt.Sprintf(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Erstt flamegraph: %[1]s</title>
<style>
  body { margin: 0; padding: 24px; font: 14px/1.5 system-ui, sans-serif; background: #fff; color: #18181b; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p { margin: 0 0 16px; color: #52525b; }
  svg { width: 100%%; height: auto; }
  @media (prefers-color-scheme: dark) { body { background: #0d0e10; color: #f4f4f5; } p { color: #a1a1aa; } }
</style>
</head>
<body>
<h1>Where the budget went: %[1]s</h1>
%[2]s
<p>Each bar is CPU instructions charged to one host cost type, grouped by area. Open the .svg version to click and zoom.</p>
%[3]s
</body>
</html>
`, html.EscapeString(label), totals, resp.Flamegraph)
}

// reportFlamegraph writes the --profile flamegraph for a run, if one was
// requested, and says where it went.
func reportFlamegraph(label string, resp *simulator.SimulationResponse) {
	if !ProfileFlag {
		return
	}
	path, err := writeFlamegraph(label, ProfileFormatFlag, resp)
	switch {
	case err != nil:
		fmt.Fprintf(os.Stderr, "Warning: %v\n", err)
	case path == "":
		fmt.Fprintln(os.Stderr, "Warning: --profile was set but the simulator returned no flamegraph; update erst-sim.")
	default:
		fmt.Printf("Flamegraph written to %s\n", path)
	}
}
