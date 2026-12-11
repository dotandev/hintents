// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"encoding/json"
	"fmt"
	"os"
	"time"

	"github.com/dotandev/hintents/internal/mcp"
	"github.com/dotandev/hintents/internal/version"
	"github.com/spf13/cobra"
)

var (
	mcpTimeoutFlag     time.Duration
	mcpPrintConfigFlag bool
)

var mcpCmd = &cobra.Command{
	Use:     "mcp",
	GroupID: "utility",
	Short:   "Run erst as an MCP server for AI agents (Claude, Cursor, VS Code)",
	Long: `Start a Model Context Protocol (MCP) server on stdio.

MCP lets AI coding agents call erst directly: ask your agent "why did
transaction 5c0a... fail on testnet?" and it replays and explains it with
erst instead of guessing.

Tools exposed:
  explain_transaction   Plain-English root cause of a failed transaction
  debug_transaction     Full local replay: trace, events, budget, suggestions
  debug_auth            Authorization and multi-sig threshold analysis
  decode_xdr            Base64 XDR to JSON
  inspect_contract_abi  Contract functions and types from a .wasm file
  estimate_cost         Dry-run an envelope and estimate its fee
  doctor                Diagnose the erst installation
  version               Installed erst version

Register with Claude Code:
  claude mcp add erst -- erst mcp

Print config for other clients:
  erst mcp --print-config

Credentials are taken from the environment (for example ERST_RPC_TOKEN), never
from tool arguments.`,
	Args: cobra.NoArgs,
	// stdout is the protocol channel: skip the root pre-run, which can print
	// an update banner, and never write anything to stdout but JSON-RPC.
	PersistentPreRunE: func(cmd *cobra.Command, args []string) error { return nil },
	RunE: func(cmd *cobra.Command, args []string) error {
		bin, err := os.Executable()
		if err != nil {
			return fmt.Errorf("locate erst binary: %w", err)
		}

		if mcpPrintConfigFlag {
			return printMCPConfig(cmd, bin)
		}

		server := mcp.NewServer(
			mcp.Info{Name: "erst", Title: "Erstt - Soroban debugger", Version: version.Version},
			mcp.Instructions,
			&mcp.ExecRunner{Binary: bin, Timeout: mcpTimeoutFlag},
			mcp.DefaultTools(),
		)
		fmt.Fprintf(os.Stderr, "erst MCP server %s ready on stdio\n", version.Version)
		return server.Serve(cmd.Context(), os.Stdin, os.Stdout)
	},
}

func printMCPConfig(cmd *cobra.Command, bin string) error {
	cfg := map[string]any{
		"mcpServers": map[string]any{
			"erst": map[string]any{
				"command": bin,
				"args":    []string{"mcp"},
			},
		},
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	out := cmd.OutOrStdout()
	fmt.Fprintln(out, "# Claude Code")
	fmt.Fprintf(out, "claude mcp add erst -- %s mcp\n\n", bin)
	fmt.Fprintln(out, "# Claude Desktop, Cursor, Windsurf and other clients (mcpServers JSON)")
	fmt.Fprintln(out, string(data))
	return nil
}

func init() {
	mcpCmd.Flags().DurationVar(&mcpTimeoutFlag, "timeout", 3*time.Minute, "Maximum run time for a single tool call")
	mcpCmd.Flags().BoolVar(&mcpPrintConfigFlag, "print-config", false, "Print client configuration snippets and exit")
	rootCmd.AddCommand(mcpCmd)
}
