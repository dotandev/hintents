// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/dotandev/hintents/internal/authtrace"
	"github.com/dotandev/hintents/internal/config"
	"github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/logger"
	"github.com/dotandev/hintents/internal/rpc"
	"github.com/spf13/cobra"
)

var (
	authNetworkFlag    string
	authRPCURLFlag     string
	authDetailedFlag   bool
	authJSONOutputFlag bool
)

var authDebugCmd = &cobra.Command{
	Use:     "auth-debug <transaction-hash>",
	GroupID: "core",
	Short:   "Debug multi-signature and threshold-based authorization failures",
	Long: `Analyze multi-signature authorization flows and identify which signatures or thresholds failed.

Every account the transaction needs (its source, each operation's source and,
for a fee bump, the fee source) is checked: which of its signers signed, the
weight collected, and the threshold the operations require. Soroban
authorization entries are listed with the address and call they authorize.

Signers and thresholds are read from the ledger now, not as they were when the
transaction ran, so a signer change since then is reflected in the result.

Examples:
  erst auth-debug <tx-hash>
  erst auth-debug --detailed <tx-hash>
  erst auth-debug --json <tx-hash>`,
	Args: cobra.ExactArgs(1),
	PreRunE: func(cmd *cobra.Command, args []string) error {
		if !cmd.Flags().Changed("network") {
			token := "" // auth_debug doesn't have a token flag, check env/config
			token = os.Getenv("ERST_RPC_TOKEN")
			if token == "" {
				if cfg, err := config.LoadConfig(); err == nil && cfg.RPCToken != "" {
					token = cfg.RPCToken
				}
			}
			probeCtx, probeCancel := context.WithTimeout(cmd.Context(), 5*time.Second)
			defer probeCancel()
			if resolved, err := rpc.ResolveNetwork(probeCtx, args[0], token); err == nil {
				authNetworkFlag = string(resolved)
				// stderr, so --json output on stdout stays parseable.
				fmt.Fprintf(os.Stderr, "Resolved network: %s\n", authNetworkFlag)
			}
		}
		switch rpc.Network(authNetworkFlag) {
		case rpc.Testnet, rpc.Mainnet, rpc.Futurenet:
		default:
			return errors.WrapInvalidNetwork(authNetworkFlag)
		}
		return nil
	},
	RunE: func(cmd *cobra.Command, args []string) error {
		txHash := args[0]

		opts := []rpc.ClientOption{
			rpc.WithNetwork(rpc.Network(authNetworkFlag)),
		}
		if authRPCURLFlag != "" {
			opts = append(opts, rpc.WithHorizonURL(authRPCURLFlag))
		}

		client, err := rpc.NewClient(opts...)
		if err != nil {
			return errors.WrapValidationError(fmt.Sprintf("failed to create client: %v", err))
		}

		logger.Logger.Info("Fetching transaction for auth analysis", "tx_hash", txHash)

		resp, err := client.GetTransaction(cmd.Context(), txHash)
		if err != nil {
			return errors.WrapRPCConnectionFailed(err)
		}

		config := authtrace.Config{
			TraceCustomContracts: true,
			CaptureSigDetails:    true,
			MaxEventDepth:        1000,
		}

		tracker := authtrace.NewTracker(config)
		trace, err := analyzeAuth(cmd.Context(), client.GetLedgerEntries, resp.EnvelopeXdr, resp.ResultXdr, client.GetNetworkPassphrase(), tracker)
		if err != nil {
			return errors.WrapValidationError(fmt.Sprintf("auth analysis failed: %v", err))
		}
		reporter := authtrace.NewDetailedReporter(trace)

		if authJSONOutputFlag {
			jsonStr, err := reporter.GenerateJSONString()
			if err != nil {
				return err
			}
			fmt.Println(jsonStr)
		} else {
			fmt.Println(reporter.GenerateReport())
			if authDetailedFlag {
				printDetailedAnalysis(reporter)
			}
		}

		return nil
	},
}

func printDetailedAnalysis(reporter *authtrace.DetailedReporter) {
	metrics := reporter.SummaryMetrics()
	fmt.Println("\n--- SUMMARY METRICS ---")
	for key, value := range metrics {
		fmt.Printf("%s: %v\n", key, value)
	}

	missingKeys := reporter.IdentifyMissingKeys()
	if len(missingKeys) > 0 {
		fmt.Println("\n--- MISSING SIGNATURES ---")
		for _, signer := range missingKeys {
			fmt.Printf("  - %s (required weight: %d)\n", signer.SignerKey, signer.Weight)
		}
	}
}

func init() {
	authDebugCmd.Flags().StringVarP(&authNetworkFlag, "network", "n", string(rpc.Mainnet), "Stellar network (testnet, mainnet, futurenet)")
	authDebugCmd.Flags().StringVar(&authRPCURLFlag, "rpc-url", "", "Custom Horizon RPC URL")
	authDebugCmd.Flags().BoolVar(&authDetailedFlag, "detailed", false, "Show detailed analysis and missing signatures")
	authDebugCmd.Flags().BoolVar(&authJSONOutputFlag, "json", false, "Output as JSON")

	_ = authDebugCmd.RegisterFlagCompletionFunc("network", completeNetworkFlag)

	rootCmd.AddCommand(authDebugCmd)
}
