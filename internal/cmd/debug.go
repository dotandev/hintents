// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dotandev/hintents/internal/analyzer"
	"github.com/dotandev/hintents/internal/config"
	"github.com/dotandev/hintents/internal/debug"
	"github.com/dotandev/hintents/internal/decenstorage"
	"github.com/dotandev/hintents/internal/decoder"
	"github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/logger"
	"github.com/dotandev/hintents/internal/lto"
	"github.com/dotandev/hintents/internal/rpc"
	"github.com/dotandev/hintents/internal/security"
	"github.com/dotandev/hintents/internal/session"
	"github.com/dotandev/hintents/internal/simulator"
	"github.com/dotandev/hintents/internal/snapshot"
	"github.com/dotandev/hintents/internal/telemetry"
	"github.com/dotandev/hintents/internal/tokenflow"
	simtypes "github.com/dotandev/hintents/internal/types"
	"github.com/dotandev/hintents/internal/version"
	"github.com/dotandev/hintents/internal/visualizer"
	"github.com/dotandev/hintents/internal/wat"
	"github.com/dotandev/hintents/internal/watch"

	"github.com/spf13/cobra"
	"github.com/stellar/go-stellar-sdk/xdr"
	"go.opentelemetry.io/otel/attribute"
)

var (
	networkFlag          string
	rpcURLFlag           string
	rpcTokenFlag         string
	tracingEnabled       bool
	otlpExporterURL      string
	generateTrace        bool
	traceOutputFile      string
	snapshotFlag         string
	compareNetworkFlag   string
	verbose              bool
	wasmPath             string
	args                 []string
	mockLedgerEntryFlags []string
	mockLedgerManifest   string
	themeFlag            string
	noCacheFlag          bool
	demoMode             bool
	watchFlag            bool
	watchTimeoutFlag     int
	hotReloadFlag        bool
	hotReloadInterval    time.Duration
	snapshotsFlag        bool
	keepArtifactsFlag    bool
	protocolVersionFlag  uint32
	protocolDiffFlag     string
	auditKeyFlag         string
	publishIPFSFlag      bool
	publishArweaveFlag   bool
	ipfsNodeFlag         string
	arweaveGatewayFlag   string
	arweaveWalletFlag    string
	mockTimeFlag         int64
	mockBaseFeeFlag      uint32
	mockGasPriceFlag     uint64
	exportSVGFlag        string
	loadSnapshotsFlag    string
	saveSnapshotsFlag    string
	wasmBase64           string
	wasmFunctionFlag     string
	assetSafetyFlag      bool
	stepBackFlag         int
)

const fallbackBaseReserve uint32 = 5_000_000

// DebugCommand holds dependencies for the debug command
type DebugCommand struct {
	Runner simulator.RunnerInterface
}

// NewDebugCommand creates a new debug command with dependencies
func NewDebugCommand(runner simulator.RunnerInterface) *cobra.Command {
	debugCmd := &DebugCommand{Runner: runner}
	return debugCmd.createCommand()
}

func (d *DebugCommand) createCommand() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "debug <transaction-hash>",
		Short: "Debug a failed Soroban transaction",
		Long: `Fetch a transaction envelope from the Stellar network and prepare it for simulation.

Example:
  erst debug 5c0a1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab
  erst debug --network testnet <tx-hash>`,
		Args: cobra.ExactArgs(1),
		PreRunE: func(cmd *cobra.Command, args []string) error {
			// Validate network flag
			switch rpc.Network(networkFlag) {
			case rpc.Testnet, rpc.Mainnet, rpc.Futurenet:
				return nil
			default:
				return errors.WrapInvalidNetwork(networkFlag)
			}
		},
		RunE: d.runDebug,
	}

	// Set up flags
	cmd.Flags().StringVarP(&networkFlag, "network", "n", string(rpc.Mainnet), "Stellar network to use (testnet, mainnet, futurenet)")
	cmd.Flags().StringVar(&rpcURLFlag, "rpc-url", "", "Custom Horizon RPC URL to use")
	cmd.Flags().StringVar(&rpcTokenFlag, "rpc-token", "", "RPC authentication token (can also use ERST_RPC_TOKEN env var)")
	cmd.Flags().BoolVar(&snapshotsFlag, "snapshots", false, "Enable simulator snapshot capture (default: disabled)")

	return cmd
}

func (d *DebugCommand) runDebug(cmd *cobra.Command, cmdArgs []string) error {
	txHash := cmdArgs[0]

	snapshotPath := filepath.Join(".erst", "snapshots", fmt.Sprintf("debug-%s.json", txHash))
	if !keepArtifactsFlag {
		defer os.Remove(snapshotPath)
	}

	token := rpcTokenFlag
	if token == "" {
		token = os.Getenv("ERST_RPC_TOKEN")
	}
	if token == "" {
		cfg, err := config.Load()
		if err == nil && cfg.RPCToken != "" {
			token = cfg.RPCToken
		}
	}

	opts := []rpc.ClientOption{
		rpc.WithNetwork(rpc.Network(networkFlag)),
		rpc.WithToken(token),
	}
	if rpcURLFlag != "" {
		opts = append(opts, rpc.WithHorizonURL(rpcURLFlag))
	}

	client, err := rpc.NewClient(opts...)
	if err != nil {
		return errors.WrapValidationError(fmt.Sprintf("failed to create client: %v", err))
	}

	fmt.Printf("Debugging transaction: %s\n", txHash)
	fmt.Printf("Network: %s\n", networkFlag)
	if rpcURLFlag != "" {
		fmt.Printf("RPC URL: %s\n", rpcURLFlag)
	}

	// Fetch transaction details
	resp, err := client.GetTransaction(cmd.Context(), txHash)
	if err != nil {
		return errors.WrapRPCConnectionFailed(err)
	}

	fmt.Printf("Transaction fetched successfully. Envelope size: %d bytes\n", len(resp.EnvelopeXdr))
	archivalSettings, settingsErr := client.GetStateArchivalSettings(cmd.Context())
	if settingsErr != nil {
		fmt.Printf("%s Could not fetch state archival TTL settings from %s: %v; replay will use simulator fallback values.\n",
			visualizer.Warning(), networkFlag, settingsErr)
	}

	simReq := &simulator.SimulationRequest{
		EnvelopeXdr:   resp.EnvelopeXdr,
		ResultMetaXdr: resp.ResultMetaXdr,
	}
	applyStateArchivalSettings(simReq, archivalSettings)
	_, err = d.Runner.Run(cmd.Context(), simReq)
	if err != nil {
		return errors.WrapSimulationFailed(err, txHash)
	}

	return nil
}

var debugCmd = &cobra.Command{
	Use:   "debug <transaction-hash>",
	Short: "Debug a failed Soroban transaction",
	Long: `Fetch and simulate a Soroban transaction to debug failures and analyze execution.

This command retrieves the transaction envelope from the Stellar network, runs it
through the local simulator, and displays detailed execution traces including:
  - Transaction status and error messages
  - Contract events and diagnostic logs
  - Token flows (XLM and Soroban assets)
  - Execution metadata and state changes

The simulation results are stored in a session that can be saved for later analysis.

Local WASM Replay Mode:
  Use --wasm flag to test contracts locally without network data.`,
	Example: `  # Debug a transaction on mainnet
  erst debug 5c0a1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab

  # Debug on testnet
  erst debug --network testnet abc123...def789

  # Debug and compare results between networks
  erst debug --network mainnet --compare-network testnet abc123...def789

  # Debug and save the session
  erst debug abc123...def789 && erst session save

  # Compare execution across networks
  erst debug --network testnet --compare-network mainnet <tx-hash>

  # Local WASM replay (no network required)
  erst debug --wasm ./contract.wasm --function transfer --args GABC... --args GXYZ... --args 100

  # Demo mode (test color output, no network required)
  erst debug --demo`,
	Args: cobra.MaximumNArgs(1),
	PreRunE: func(cmd *cobra.Command, args []string) error {
		if hotReloadFlag && wasmPath == "" {
			return errors.WrapValidationError("--hot-reload requires --wasm")
		}

		// Demo mode, local WASM replay, and offline registry load don't need a
		// transaction hash or network connectivity.
		if demoMode || wasmPath != "" || loadSnapshotsFlag != "" {
			return nil
		}

		if len(args) == 0 {
			return errors.WrapValidationError("transaction hash is required when not using --wasm or --demo flag")
		}

		if err := rpc.ValidateTransactionHash(args[0]); err != nil {
			return errors.WrapValidationError(fmt.Sprintf("invalid transaction hash format: %v", err))
		}

		if !cmd.Flags().Changed("network") {
			token := rpcTokenFlag
			if token == "" {
				token = os.Getenv("ERST_RPC_TOKEN")
			}
			probeCtx, probeCancel := context.WithTimeout(cmd.Context(), 5*time.Second)
			defer probeCancel()
			if resolved, err := rpc.ResolveNetwork(probeCtx, args[0], token); err == nil {
				networkFlag = string(resolved)
				fmt.Printf("Resolved network: %s\n", networkFlag)
			}
		}

		// Validate network flag
		switch rpc.Network(networkFlag) {
		case rpc.Testnet, rpc.Mainnet, rpc.Futurenet:
			// valid
		default:
			return errors.WrapInvalidNetwork(networkFlag)
		}

		// Validate compare network flag if present
		if compareNetworkFlag != "" {
			switch rpc.Network(compareNetworkFlag) {
			case rpc.Testnet, rpc.Mainnet, rpc.Futurenet:
				// valid
			default:
				return errors.WrapInvalidNetwork(compareNetworkFlag)
			}
		}
		return nil
	},
	RunE: func(cmd *cobra.Command, cmdArgs []string) error {
		if verbose {
			logger.SetLevel(slog.LevelInfo)
		} else {
			logger.SetLevel(slog.LevelWarn)
		}

		// Apply theme if specified, otherwise auto-detect
		if themeFlag != "" {
			visualizer.SetTheme(visualizer.Theme(themeFlag))
		} else {
			visualizer.SetTheme(visualizer.DetectTheme())
		}

		// Demo mode: print sample output for testing color detection (no network)
		if demoMode {
			return runDemoMode(cmdArgs)
		}

		// Offline replay from a saved snapshot registry
		if loadSnapshotsFlag != "" {
			return runFromRegistry(cmd.Context(), loadSnapshotsFlag)
		}

		// Local WASM replay mode
		if wasmPath != "" {
			return runLocalWasmReplay()
		}

		if ProfileFlag {
			if err := validProfileFormat(ProfileFormatFlag); err != nil {
				return errors.WrapValidationError(err.Error())
			}
		}

		// Network transaction replay mode
		ctx := cmd.Context()
		txHash := cmdArgs[0]
		var protocolDiffVersions []uint32
		if protocolDiffFlag != "" {
			if compareNetworkFlag != "" {
				return errors.WrapValidationError("--protocol-diff cannot be combined with --compare-network")
			}
			if protocolVersionFlag != 0 {
				return errors.WrapValidationError("--protocol-diff cannot be combined with --protocol-version")
			}
			var parseErr error
			protocolDiffVersions, parseErr = parseProtocolDiff(protocolDiffFlag)
			if parseErr != nil {
				return errors.WrapValidationError(parseErr.Error())
			}
		}

		// Load persisted viewer state for this transaction (best-effort).
		var uiStore *session.UIStateStore
		if s, err := session.NewUIStateStore(); err == nil {
			uiStore = s
			defer uiStore.Close()
			if prev, err := uiStore.LoadSectionState(ctx, txHash); err == nil && len(prev) > 0 {
				fmt.Printf("Restoring viewer state: last session showed [%s] for this transaction.\n", strings.Join(prev, ", "))
			}
		}

		// Initialize OpenTelemetry if enabled
		if tracingEnabled {
			cleanup, err := telemetry.Init(ctx, telemetry.Config{
				Enabled:     true,
				ExporterURL: otlpExporterURL,
				ServiceName: "erst",
			})
			if err != nil {
				return errors.WrapValidationError(fmt.Sprintf("failed to initialize telemetry: %v", err))
			}
			defer cleanup()
		}

		// Start root span
		tracer := telemetry.GetTracer()
		ctx, span := tracer.Start(ctx, "debug_transaction")
		span.SetAttributes(
			attribute.String("transaction.hash", txHash),
			attribute.String("network", networkFlag),
		)
		defer span.End()

		var horizonURL string
		token := rpcTokenFlag
		if token == "" {
			token = os.Getenv("ERST_RPC_TOKEN")
		}
		if token == "" {
			if cfg, err := config.Load(); err == nil && cfg.RPCToken != "" {
				token = cfg.RPCToken
			}
		}

		opts := []rpc.ClientOption{
			rpc.WithNetwork(rpc.Network(networkFlag)),
			rpc.WithToken(token),
		}

		if rpcURLFlag != "" {
			urls := strings.Split(rpcURLFlag, ",")
			for i := range urls {
				urls[i] = strings.TrimSpace(urls[i])
			}
			opts = append(opts, rpc.WithAltURLs(urls))
			horizonURL = urls[0]
		} else {
			cfg, err := config.Load()
			if err == nil {
				if len(cfg.RpcUrls) > 0 {
					opts = append(opts, rpc.WithAltURLs(cfg.RpcUrls))
					horizonURL = cfg.RpcUrls[0]
				} else if cfg.RpcUrl != "" {
					// cfg.RpcUrl is the Soroban RPC endpoint (its default is
					// endpoints.SorobanTestnet, etc.) — NOT a Horizon URL.
					// Feeding it to WithHorizonURL sends Horizon REST calls
					// (e.g. GetTransaction) to the Soroban JSON-RPC endpoint
					// instead, which breaks every default `erst debug <tx>`
					// invocation. Leave horizonURL unset so it falls back to
					// the client's real per-network default below.
					opts = append(opts, rpc.WithSorobanURL(cfg.RpcUrl))
				}
				if cfg.FailureThreshold > 0 {
					opts = append(opts, rpc.WithCircuitBreakerThreshold(cfg.FailureThreshold))
				}
				if cfg.RetryTimeout > 0 {
					opts = append(opts, rpc.WithCircuitBreakerTimeout(cfg.RetryTimeout))
				}
			}
		}

		client, err := rpc.NewClient(opts...)
		if err != nil {
			return errors.WrapValidationError(fmt.Sprintf("failed to create client: %v", err))
		}

		if horizonURL == "" {
			// Extract horizon URL from valid client if not explicitly set
			horizonURL = client.HorizonURL
		}

		if noCacheFlag {
			client.CacheEnabled = false
			fmt.Println("🚫 Cache disabled by --no-cache flag")
		}

		_ = client.CheckStaleness(ctx, networkFlag)

		fmt.Printf("Debugging transaction: %s\n", txHash)
		fmt.Printf("Primary Network: %s\n", networkFlag)
		if compareNetworkFlag != "" {
			fmt.Printf("Comparing against Network: %s\n", compareNetworkFlag)
		}

		// Fetch transaction details
		if watchFlag {
			spinner := watch.NewSpinner()
			spinner.Start("Waiting for transaction to appear on-chain...")
			watchCtx, cancelWatch := context.WithTimeout(ctx, time.Duration(watchTimeoutFlag)*time.Second)
			defer cancelWatch()

			statusCh, err := client.WatchTransaction(watchCtx, txHash)
			if err != nil {
				spinner.StopWithError("Failed to start transaction watch")
				return errors.WrapSimulationLogicError(fmt.Sprintf("watch mode error: %v", err))
			}

			var finalStatus *rpc.TxStatus
			for status := range statusCh {
				if status.IsFinal() {
					statusCopy := status
					finalStatus = &statusCopy
					break
				}
			}

			if err := watchCtx.Err(); err != nil {
				spinner.StopWithError("Transaction not found within timeout")
				return errors.WrapTransactionNotFound(fmt.Errorf("not found after %d seconds", watchTimeoutFlag))
			}

			if finalStatus == nil {
				spinner.StopWithError("Transaction watch ended unexpectedly")
				return errors.WrapSimulationLogicError("watch mode ended before a final transaction status was received")
			}

			spinner.StopWithMessage(fmt.Sprintf("Transaction reached %s. Starting debug...", strings.ToLower(finalStatus.Status)))
		}

		fmt.Printf("Fetching transaction: %s\n", txHash)
		resp, err := client.GetTransaction(ctx, txHash)
		if err != nil {
			return errors.WrapRPCConnectionFailed(err)
		}

		fmt.Printf("Transaction fetched successfully. Envelope size: %d bytes\n", len(resp.EnvelopeXdr))
		archivalSettings, archivalSettingsErr := client.GetStateArchivalSettings(ctx)
		if archivalSettingsErr != nil {
			fmt.Printf("%s Could not fetch state archival TTL settings from %s: %v; replay will use simulator fallback values.\n",
				visualizer.Warning(), networkFlag, archivalSettingsErr)
		}

		// Load config to get MaxTraceDepth for decoder calls
		cfg, _ := config.Load()
		maxDepth := 50
		if cfg != nil {
			maxDepth = cfg.MaxTraceDepth
		}

		// Initialize Simulator Runner
		runner, err := simulator.NewRunnerWithMockTime("", tracingEnabled, mockTimeFlag)
		if err != nil {
			return errors.WrapSimulatorNotFound(err.Error())
		}
		defer runner.Close()

		var ledgerProtocol uint32
		baseReserve := fallbackBaseReserve
		if resp.LedgerSequence > 0 {
			header, headerErr := client.GetLedgerHeader(ctx, resp.LedgerSequence)
			if headerErr != nil {
				fmt.Printf("%s Could not fetch ledger header for ledger %d: %v; using fallback base reserve %d stroops.\n",
					visualizer.Warning(), resp.LedgerSequence, headerErr, fallbackBaseReserve)
			} else {
				ledgerProtocol = header.ProtocolVersion
				fmt.Printf("Transaction ledger protocol: %d\n", ledgerProtocol)
				if header.BaseReserve > 0 {
					baseReserve = uint32(header.BaseReserve)
				} else {
					fmt.Printf("%s Ledger header has no positive base reserve; using fallback %d stroops.\n",
						visualizer.Warning(), fallbackBaseReserve)
				}
			}
		} else {
			fmt.Printf("%s Transaction response has no ledger sequence; using default simulator host protocol %d and fallback base reserve %d stroops.\n",
				visualizer.Warning(), simulator.HostProtocolVersion, fallbackBaseReserve)
		}

		targetProtocol := ledgerProtocol
		if protocolVersionFlag > 0 {
			if err := simulator.Validate(protocolVersionFlag); err != nil {
				return fmt.Errorf("invalid protocol version %d: %w", protocolVersionFlag, err)
			}
			targetProtocol = protocolVersionFlag
			fmt.Printf("Using protocol version override: %d\n", targetProtocol)
		}

		primaryRunner := runner
		var primaryProtocolVersion *uint32
		if len(protocolDiffVersions) == 0 && targetProtocol > 0 {
			primaryRunner, primaryProtocolVersion, _ = selectProtocolRunner(runner, targetProtocol, networkFlag)
			if primaryRunner != runner {
				defer primaryRunner.Close()
			}
		} else if len(protocolDiffVersions) == 0 {
			defaultProtocol := runnerHostProtocol(runner)
			primaryProtocolVersion = &defaultProtocol
			fmt.Printf("%s Could not determine the transaction's ledger protocol; using default simulator host protocol %d.\n",
				visualizer.Warning(), defaultProtocol)
		}

		// Determine timestamps to simulate. Without an explicit --timestamp the
		// replay runs at the ledger close time the transaction actually saw.
		simulationTime := TimestampFlag
		if simulationTime == 0 {
			simulationTime = resp.LedgerCloseTime
		}
		timestamps := []int64{simulationTime}
		if WindowFlag > 0 && TimestampFlag > 0 {
			// Simulate 5 steps across the window
			step := WindowFlag / 4
			for i := 1; i <= 4; i++ {
				timestamps = append(timestamps, TimestampFlag+int64(i)*step)
			}
		}

		overrideEntries, err := loadMockLedgerOverrides()
		if err != nil {
			return err
		}

		var lastSimResp *simulator.SimulationResponse

		// Collected per-timestamp states written to disk when --save-snapshots is set.
		type snapshotEntry struct {
			ts      int64
			entries map[string]string
		}
		var collectedEntries []snapshotEntry

		for _, ts := range timestamps {
			if len(timestamps) > 1 {
				fmt.Printf("\n--- Simulating at Timestamp: %d ---\n", ts)
			}

			var simResp *simulator.SimulationResponse
			var ledgerEntries map[string]string

			if compareNetworkFlag == "" {
				// Single Network Run
				if snapshotFlag != "" {
					snap, err := snapshot.Load(snapshotFlag)
					if err != nil {
						return errors.WrapValidationError(fmt.Sprintf("failed to load snapshot: %v", err))
					}
					ledgerEntries = snap.ToMap()
					fmt.Printf("Loaded %d ledger entries from snapshot\n", len(ledgerEntries))
				} else {
					ledgerEntries, err = client.ResolveReplayState(ctx, resp.EnvelopeXdr, resp.ResultMetaXdr)
					if err != nil {
						return err
					}
				}

				if len(overrideEntries) > 0 {
					ledgerEntries = simulator.MergeLedgerOverrides(ledgerEntries, overrideEntries)
					fmt.Printf("Applied %d mock ledger override entries\n", len(overrideEntries))
				}

				if saveSnapshotsFlag != "" {
					collectedEntries = append(collectedEntries, snapshotEntry{ts: ts, entries: ledgerEntries})
				}

				fmt.Printf("Running simulation on %s...\n", networkFlag)
				simReq := &simulator.SimulationRequest{
					EnvelopeXdr:       resp.EnvelopeXdr,
					ResultMetaXdr:     resp.ResultMetaXdr,
					LedgerEntries:     ledgerEntries,
					Timestamp:         ts,
					LedgerSequence:    resp.LedgerSequence,
					NetworkPassphrase: client.Config.NetworkPassphrase,
					ProtocolVersion:   primaryProtocolVersion,
					BaseReserve:       &baseReserve,
					EnableSnapshots:   snapshotsFlag,
					EnableAssetSafety: assetSafetyFlag,
					Profile:           ProfileFlag,
				}
				applyStateArchivalSettings(simReq, archivalSettings)

				applySimulationFeeMocks(simReq)

				if len(protocolDiffVersions) > 0 {
					comparison, diffErr := runner.RunMultiProtocol(ctx, simReq, protocolDiffVersions)
					if diffErr != nil {
						return errors.WrapSimulationFailed(diffErr, "")
					}
					protocolResponses := make([]*simulator.SimulationResponse, len(comparison.Results))
					protocolLabels := make([]string, len(comparison.Results))
					for i, result := range comparison.Results {
						label := fmt.Sprintf("protocol %d", result.ProtocolVersion)
						if !result.BinaryAvailable {
							fmt.Printf("%s No protocol-%d simulator binary is available; this run uses default host protocol %d.\n",
								visualizer.Warning(), result.ProtocolVersion, runnerHostProtocol(runner))
							label += fmt.Sprintf(" (default host %d)", runnerHostProtocol(runner))
						}
						response := result.Response
						if result.Error != nil {
							response = &simulator.SimulationResponse{
								Status: "error",
								Error:  result.Error.Error(),
							}
						} else if response == nil {
							response = &simulator.SimulationResponse{
								Status: "error",
								Error:  "simulator returned no response",
							}
						}
						protocolResponses[i] = response
						protocolLabels[i] = label
						printSimulationResult(label, response)
					}
					if len(protocolResponses) == 2 {
						diffResults(protocolResponses[0], protocolResponses[1], protocolLabels[0], protocolLabels[1])
					}
					if len(protocolResponses) > 0 {
						simResp = protocolResponses[0]
					}
				} else {
					simResp, err = primaryRunner.Run(ctx, simReq)
					if err != nil {
						return errors.WrapSimulationFailed(err, "")
					}
					printSimulationResult(networkFlag, simResp)
				}
				reportFlamegraph(txHash, simResp)
				if assetSafetyFlag {
					analyzer.PrintAssetAnomalies(simResp.AssetAnomalies)
				}
				// Budget usage is already rendered inside printSimulationResult; skip duplicate block.

				// Render colored before/after ledger state diff.
				if postState, diffErr := rpc.ExtractPostStateLedgerEntries(resp.ResultMetaXdr); diffErr == nil {
					visualizer.RenderLedgerStateDiff(ledgerEntries, postState, false)
				}

				// Fetch contract bytecode on demand for any contract calls in the trace; cache via RPC client
				if client != nil && simResp != nil && len(simResp.DiagnosticEvents) > 0 {
					contractIDs := collectContractIDsFromDiagnosticEvents(simResp.DiagnosticEvents)
					if len(contractIDs) > 0 {
						_, _ = rpc.FetchBytecodeForTraceContractCalls(ctx, client, contractIDs, nil)
					}
				}
			} else {
				// Comparison Run
				var wg sync.WaitGroup
				var primaryResult, compareResult *simulator.SimulationResponse
				var primaryErr, compareErr error

				wg.Add(2)
				go func() {
					defer wg.Done()
					var entries map[string]string
					var extractErr error
					entries, extractErr = client.ResolveReplayState(ctx, resp.EnvelopeXdr, resp.ResultMetaXdr)
					if extractErr != nil {
						primaryErr = extractErr
						return
					}
					if len(overrideEntries) > 0 {
						entries = simulator.MergeLedgerOverrides(entries, overrideEntries)
						fmt.Printf("Applied %d mock ledger override entries to primary comparison\n", len(overrideEntries))
					}
					primaryReq := &simulator.SimulationRequest{
						EnvelopeXdr:       resp.EnvelopeXdr,
						ResultMetaXdr:     resp.ResultMetaXdr,
						LedgerEntries:     entries,
						Timestamp:         ts,
						LedgerSequence:    resp.LedgerSequence,
						EnableSnapshots:   snapshotsFlag,
						NetworkPassphrase: client.Config.NetworkPassphrase,
						ProtocolVersion:   primaryProtocolVersion,
						BaseReserve:       &baseReserve,
					}
					applyStateArchivalSettings(primaryReq, archivalSettings)
					applySimulationFeeMocks(primaryReq)
					primaryResult, primaryErr = primaryRunner.Run(ctx, primaryReq)
				}()

				go func() {
					defer wg.Done()
					compareOpts := []rpc.ClientOption{
						rpc.WithNetwork(rpc.Network(compareNetworkFlag)),
						rpc.WithToken(rpcTokenFlag),
					}
					compareClient, clientErr := rpc.NewClient(compareOpts...)
					if clientErr != nil {
						compareErr = errors.WrapValidationError(fmt.Sprintf("failed to create compare client: %v", clientErr))
						return
					}
					if noCacheFlag {
						compareClient.CacheEnabled = false
					}
					compareArchivalSettings, settingsErr := compareClient.GetStateArchivalSettings(ctx)
					if settingsErr != nil {
						fmt.Printf("%s Could not fetch state archival TTL settings from %s: %v; replay will use simulator fallback values.\n",
							visualizer.Warning(), compareNetworkFlag, settingsErr)
					}

					compareResp, txErr := compareClient.GetTransaction(ctx, txHash)
					if txErr != nil {
						compareErr = errors.WrapRPCConnectionFailed(txErr)
						return
					}
					compareProtocol := protocolVersionFlag
					compareBaseReserve := fallbackBaseReserve
					if compareResp.LedgerSequence > 0 {
						header, headerErr := compareClient.GetLedgerHeader(ctx, compareResp.LedgerSequence)
						if headerErr != nil {
							fmt.Printf("%s Could not fetch ledger header for %s ledger %d: %v; using fallback base reserve %d stroops.\n",
								visualizer.Warning(), compareNetworkFlag, compareResp.LedgerSequence, headerErr, fallbackBaseReserve)
						} else {
							if compareProtocol == 0 {
								compareProtocol = header.ProtocolVersion
							}
							if header.BaseReserve > 0 {
								compareBaseReserve = uint32(header.BaseReserve)
							} else {
								fmt.Printf("%s %s ledger header has no positive base reserve; using fallback %d stroops.\n",
									visualizer.Warning(), compareNetworkFlag, fallbackBaseReserve)
							}
						}
					} else {
						fmt.Printf("%s %s transaction has no ledger sequence; using fallback base reserve %d stroops.\n",
							visualizer.Warning(), compareNetworkFlag, fallbackBaseReserve)
					}
					compareRunner, compareProtocolVersion := runner, (*uint32)(nil)
					if compareProtocol > 0 {
						compareRunner, compareProtocolVersion, _ = selectProtocolRunner(runner, compareProtocol, compareNetworkFlag)
						if compareRunner != runner {
							defer compareRunner.Close()
						}
					} else {
						defaultProtocol := runnerHostProtocol(runner)
						compareProtocolVersion = &defaultProtocol
						fmt.Printf("%s Could not determine the protocol for %s; using default simulator host protocol %d.\n",
							visualizer.Warning(), compareNetworkFlag, defaultProtocol)
					}

					entries, extractErr := compareClient.ResolveReplayState(ctx, compareResp.EnvelopeXdr, compareResp.ResultMetaXdr)
					if extractErr != nil {
						compareErr = extractErr
						return
					}

					if len(overrideEntries) > 0 {
						entries = simulator.MergeLedgerOverrides(entries, overrideEntries)
						fmt.Printf("Applied %d mock ledger override entries to compare comparison\n", len(overrideEntries))
					}

					compareReq := &simulator.SimulationRequest{
						EnvelopeXdr:       compareResp.EnvelopeXdr,
						ResultMetaXdr:     compareResp.ResultMetaXdr,
						LedgerEntries:     entries,
						Timestamp:         ts,
						LedgerSequence:    compareResp.LedgerSequence,
						EnableSnapshots:   snapshotsFlag,
						NetworkPassphrase: compareClient.Config.NetworkPassphrase,
						ProtocolVersion:   compareProtocolVersion,
						BaseReserve:       &compareBaseReserve,
					}
					applyStateArchivalSettings(compareReq, compareArchivalSettings)
					applySimulationFeeMocks(compareReq)
					compareResult, compareErr = compareRunner.Run(ctx, compareReq)
				}()

				wg.Wait()
				if primaryErr != nil {
					return errors.WrapRPCConnectionFailed(primaryErr)
				}
				if compareErr != nil {
					return errors.WrapRPCConnectionFailed(compareErr)
				}
				// Fetch contract bytecode on demand for contract calls in the trace; cache via RPC client
				if client != nil && primaryResult != nil && len(primaryResult.DiagnosticEvents) > 0 {
					contractIDs := collectContractIDsFromDiagnosticEvents(primaryResult.DiagnosticEvents)
					if len(contractIDs) > 0 {
						_, _ = rpc.FetchBytecodeForTraceContractCalls(ctx, client, contractIDs, nil)
					}
				}

				simResp = primaryResult // Use primary for further analysis
				printSimulationResult(networkFlag, primaryResult)
				printSimulationResult(compareNetworkFlag, compareResult)
				diffResults(primaryResult, compareResult, networkFlag, compareNetworkFlag)
			}
			lastSimResp = simResp

			if exportSVGFlag != "" && simResp != nil && len(simResp.DiagnosticEvents) > 0 {
				callTree, err := decoder.DecodeDiagnosticEvents(simResp.DiagnosticEvents, maxDepth)
				if err != nil {
					fmt.Printf("%s Error building call tree for SVG: %v\n", visualizer.Symbol("error"), err)
				} else {
					svg := visualizer.GenerateCallGraphSVG(callTree, maxDepth)
					err := os.WriteFile(exportSVGFlag, []byte(svg), 0644)
					if err != nil {
						fmt.Printf("%s Error saving SVG: %v\n", visualizer.Symbol("error"), err)
					} else {
						fmt.Printf("%s Call graph exported to: %s\n", visualizer.Symbol("success"), exportSVGFlag)
					}
				}
			}
		}

		if lastSimResp == nil {
			return errors.WrapSimulationLogicError("no simulation results generated")
		}

		// Time-travel: Step back N steps from the end of execution trace
		if stepBackFlag > 0 {
			originalEventCount := len(lastSimResp.Events)
			originalLogCount := len(lastSimResp.Logs)

			if stepBackFlag >= originalEventCount {
				fmt.Printf("%s Cannot step back %d steps: only %d events in trace\n", visualizer.Error(), stepBackFlag, originalEventCount)
				return errors.WrapSimulationLogicError("step-back value exceeds trace length")
			}

			// Truncate events and logs to step back from the end
			newEventCount := originalEventCount - stepBackFlag
			lastSimResp.Events = lastSimResp.Events[:newEventCount]

			// Also truncate logs proportionally
			if originalLogCount > 0 {
				newLogCount := originalLogCount - stepBackFlag
				if newLogCount < 0 {
					newLogCount = 0
				}
				lastSimResp.Logs = lastSimResp.Logs[:newLogCount]
			}

			fmt.Printf("%s Time-travel: Stepped back %d steps from end of trace\n", visualizer.Symbol("clock"), stepBackFlag)
			fmt.Printf("  Events: %d → %d\n", originalEventCount, len(lastSimResp.Events))
			fmt.Printf("  Logs: %d → %d\n", originalLogCount, len(lastSimResp.Logs))
		}

		// Persist snapshot registry to disk when --save-snapshots is set.
		if saveSnapshotsFlag != "" && len(collectedEntries) > 0 {
			reg := debug.New(version.Version, txHash, networkFlag, resp.EnvelopeXdr, resp.ResultMetaXdr)
			for _, ce := range collectedEntries {
				reg.Add(ce.ts, snapshot.FromMap(ce.entries))
			}
			if err := reg.SaveToFile(saveSnapshotsFlag); err != nil {
				fmt.Printf("Warning: failed to save snapshot registry: %v\n", err)
			} else {
				fmt.Printf("Snapshot registry saved: %s (%d entr%s)\n",
					saveSnapshotsFlag, len(reg.Entries), pluralIes(len(reg.Entries)))
			}
		}

		// Analysis: Error Suggestions (Heuristic-based)
		if len(lastSimResp.Events) > 0 {
			suggestionEngine := decoder.NewSuggestionEngine()

			// Decode events for analysis
			callTree, err := decoder.DecodeEvents(lastSimResp.Events, maxDepth)
			if err == nil && callTree != nil {
				suggestions := suggestionEngine.AnalyzeCallTree(callTree)
				if len(suggestions) > 0 {
					fmt.Print(decoder.FormatSuggestions(suggestions))
				}
			}
		}

		// Analysis: Security
		fmt.Printf("\n=== Security Analysis ===\n")
		secDetector := security.NewDetector()
		findings := secDetector.Analyze(resp.EnvelopeXdr, resp.ResultMetaXdr, lastSimResp.Events, lastSimResp.Logs)
		if len(findings) == 0 {
			fmt.Printf("%s No security issues detected\n", visualizer.Success())
		} else {
			verifiedCount := 0
			heuristicCount := 0

			for _, finding := range findings {
				if finding.Type == security.FindingVerifiedRisk {
					verifiedCount++
				} else {
					heuristicCount++
				}
			}

			if verifiedCount > 0 {
				fmt.Printf("\n[!]  VERIFIED SECURITY RISKS: %d\n", verifiedCount)
			}
			if heuristicCount > 0 {
				fmt.Printf("* HEURISTIC WARNINGS: %d\n", heuristicCount)
			}

			fmt.Printf("\nFindings:\n")
			for i, finding := range findings {
				icon := "*"
				if finding.Type == security.FindingVerifiedRisk {
					icon = "[!]"
				}
				fmt.Printf("%d. %s [%s] %s - %s\n", i+1, icon, finding.Type, finding.Severity, finding.Title)
				fmt.Printf("   %s\n", finding.Description)
				if finding.Evidence != "" {
					fmt.Printf("   Evidence: %s\n", finding.Evidence)
				}
			}
		}

		// Analysis: Token Flows
		hasTokenFlows := false
		if report, err := tokenflow.BuildReport(resp.EnvelopeXdr, resp.ResultMetaXdr); err == nil && len(report.Agg) > 0 {
			hasTokenFlows = true
			fmt.Printf("\nToken Flow Summary:\n")
			for _, line := range report.SummaryLines() {
				fmt.Printf("  %s\n", line)
			}
			fmt.Printf("\nToken Flow Chart (Mermaid):\n")
			fmt.Println(report.MermaidFlowchart())
		}

		// Persist viewer state so the next debug of this transaction restores context.
		if uiStore != nil {
			_ = uiStore.SaveSectionState(ctx, txHash, collectVisibleSections(lastSimResp, findings, hasTokenFlows))
		}

		// Session Management
		simReq := &simulator.SimulationRequest{
			EnvelopeXdr:     resp.EnvelopeXdr,
			ResultMetaXdr:   resp.ResultMetaXdr,
			EnableSnapshots: snapshotsFlag,
		}
		applyStateArchivalSettings(simReq, archivalSettings)
		applySimulationFeeMocks(simReq)
		simReqJSON, err := json.Marshal(simReq)
		if err != nil {
			fmt.Printf("Warning: failed to serialize simulation data: %v\n", err)
		}
		simRespJSON, err := json.Marshal(lastSimResp)
		if err != nil {
			fmt.Printf("Warning: failed to serialize simulation results: %v\n", err)
		}

		sessionData := &session.Data{
			ID:              session.GenerateID(txHash),
			CreatedAt:       time.Now(),
			LastAccessAt:    time.Now(),
			Status:          "active",
			Network:         networkFlag,
			HorizonURL:      horizonURL,
			TxHash:          txHash,
			EnvelopeXdr:     resp.EnvelopeXdr,
			ResultXdr:       resp.ResultXdr,
			ResultMetaXdr:   resp.ResultMetaXdr,
			SimRequestJSON:  string(simReqJSON),
			SimResponseJSON: string(simRespJSON),
			ErstVersion:     version.Version,
			SchemaVersion:   session.SchemaVersion,
		}
		SetCurrentSession(sessionData)
		fmt.Printf("\nSession created: %s\n", sessionData.ID)
		fmt.Printf("Run 'erst session save' to persist this session.\n")

		// Publish signed audit trail to decentralised storage when requested.
		if publishIPFSFlag || publishArweaveFlag {
			if auditKeyFlag == "" {
				return errors.WrapCliArgumentRequired("audit-key")
			}
			auditLog, auditErr := Generate(
				txHash,
				resp.EnvelopeXdr,
				resp.ResultMetaXdr,
				lastSimResp.Events,
				lastSimResp.Logs,
				auditKeyFlag,
				nil,
			)
			if auditErr != nil {
				return fmt.Errorf("failed to generate audit log: %w", auditErr)
			}
			auditBytes, auditErr := json.Marshal(auditLog)
			if auditErr != nil {
				return fmt.Errorf("failed to marshal audit log: %w", auditErr)
			}

			pub := decenstorage.New(decenstorage.PublishConfig{
				IPFSNode:       ipfsNodeFlag,
				ArweaveGateway: arweaveGatewayFlag,
				ArweaveWallet:  arweaveWalletFlag,
			})

			fmt.Printf("\n=== Decentralised Storage ===\n")

			if publishIPFSFlag {
				result, ipfsErr := pub.PublishIPFS(ctx, auditBytes)
				if ipfsErr != nil {
					fmt.Printf("IPFS publish failed: %v\n", ipfsErr)
				} else {
					fmt.Printf("IPFS CID : %s\n", result.CID)
					fmt.Printf("IPFS URL : %s\n", result.URL)
				}
			}

			if publishArweaveFlag {
				result, arErr := pub.PublishArweave(ctx, auditBytes)
				if arErr != nil {
					fmt.Printf("Arweave publish failed: %v\n", arErr)
				} else {
					fmt.Printf("Arweave TXID : %s\n", result.TXID)
					fmt.Printf("Arweave URL  : %s\n", result.URL)
				}
			}
		}

		return nil
	},
}

// runDemoMode prints sample output without network/WASM - for testing color detection.
func runDemoMode(cmdArgs []string) error {
	txHash := "5c0a1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab"
	if len(cmdArgs) > 0 && len(cmdArgs[0]) == 64 {
		txHash = cmdArgs[0]
	}

	fmt.Printf("Fetching transaction: %s\n", txHash)
	fmt.Printf("Transaction fetched successfully. Envelope size: 256 bytes\n")
	fmt.Printf("\n--- Result for %s ---\n", networkFlag)
	fmt.Printf("Status: success\n")
	fmt.Printf("\nResource Usage:\n")
	fmt.Printf("  CPU Instructions: 12345\n")
	fmt.Printf("  Memory Bytes: 1024\n")
	fmt.Printf("  Operations: 5\n")
	fmt.Printf("\nEvents: 2, Logs: 3\n")
	fmt.Printf("\n=== Security Analysis ===\n")
	fmt.Printf("%s No security issues detected\n", visualizer.Success())
	fmt.Printf("\nToken Flow Summary:\n")
	fmt.Printf("  %s XLM transferred\n", visualizer.Symbol("arrow_r"))
	fmt.Printf("\nSession ready. Use 'erst session save' to persist.\n")
	return nil
}

func runLocalWasmReplay() error {
	fmt.Printf("%s  WARNING: Using Mock State (not mainnet data)\n", visualizer.Warning())
	fmt.Println()

	// Verify WASM file exists
	wasmBytes, err := os.ReadFile(wasmPath)
	if err != nil {
		return errors.WrapValidationError(fmt.Sprintf("WASM file not found or unreadable: %s", wasmPath))
	}
	wasmBase64 = base64.StdEncoding.EncodeToString(wasmBytes)

	fmt.Printf("%s Local WASM Replay Mode\n", visualizer.Symbol("wrench"))
	fmt.Printf("WASM File: %s\n", wasmPath)
	if wasmFunctionFlag != "" {
		fmt.Printf("Function: %s\n", wasmFunctionFlag)
	}
	fmt.Printf("Arguments: %v\n", args)
	fmt.Println()

	// Check for LTO in the project that produced the WASM
	checkLTOWarning(wasmPath)

	// Create simulator runner
	runner, err := simulator.NewRunner("", tracingEnabled)
	if err != nil {
		return errors.WrapSimulatorNotFound(err.Error())
	}
	defer runner.Close()

	ctx := context.Background()
	if hotReloadFlag {
		return runLocalWasmReplaySession(ctx, runner, os.Stdin, os.Stdout)
	}
	return runLocalWasmReplayOnce(ctx, runner, false)
}

// newLocalWasmSimulationRequest reads the WASM (again, so hot reload picks up
// a rebuilt contract) and builds a transaction that installs it and calls the
// chosen function.
func newLocalWasmSimulationRequest(forceNoCache bool) (*simulator.SimulationRequest, *localInvocation, error) {
	wasmBytes, err := os.ReadFile(wasmPath)
	if err != nil {
		return nil, nil, errors.WrapValidationError(fmt.Sprintf("WASM file not found or unreadable: %s", wasmPath))
	}
	inv, err := buildLocalInvocation(wasmBytes, wasmFunctionFlag, args)
	if err != nil {
		return nil, nil, errors.WrapValidationError(err.Error())
	}
	wasmBase64 = base64.StdEncoding.EncodeToString(wasmBytes)
	req := &simulator.SimulationRequest{
		Profile:         ProfileFlag,
		EnvelopeXdr:     inv.EnvelopeXdr,
		LedgerEntries:   inv.LedgerEntries,
		LedgerSequence:  inv.LedgerSequence,
		WasmPath:        &wasmPath,
		NoCache:         noCacheFlag || forceNoCache,
		ContractWasm:    &wasmBase64, // Pass the WASM binary for source mapping
		EnableSnapshots: snapshotsFlag,
	}
	applySimulationFeeMocks(req)
	return req, inv, nil
}

func loadMockLedgerOverrides() (map[string]string, error) {
	var overrides map[string]string
	if mockLedgerManifest != "" {
		manifestOverrides, err := simulator.LoadLedgerOverrideManifest(mockLedgerManifest)
		if err != nil {
			return nil, errors.WrapValidationError(fmt.Sprintf("failed to load mock ledger manifest: %v", err))
		}
		overrides = simulator.MergeLedgerOverrides(overrides, manifestOverrides)
	}

	if len(mockLedgerEntryFlags) > 0 {
		flagOverrides, err := simulator.ParseLedgerOverrideFlags(mockLedgerEntryFlags)
		if err != nil {
			return nil, errors.WrapValidationError(fmt.Sprintf("failed to parse mock ledger entries: %v", err))
		}
		overrides = simulator.MergeLedgerOverrides(overrides, flagOverrides)
	}

	return overrides, nil
}

func runLocalWasmReplayOnce(ctx context.Context, runner simulator.RunnerInterface, forceNoCache bool) error {
	req, inv, err := newLocalWasmSimulationRequest(forceNoCache)
	if err != nil {
		return err
	}

	overrideEntries, err := loadMockLedgerOverrides()
	if err != nil {
		return err
	}
	if len(overrideEntries) > 0 {
		req.LedgerEntries = simulator.MergeLedgerOverrides(req.LedgerEntries, overrideEntries)
		fmt.Printf("Applied %d mock ledger override entries for local replay\n", len(overrideEntries))
	}

	// Run simulation
	fmt.Printf("%s Calling %s locally...\n", visualizer.Symbol("play"), inv.summary())
	resp, err := runner.Run(ctx, req)
	if err == nil {
		reportFlamegraph(filepath.Base(strings.TrimSuffix(wasmPath, filepath.Ext(wasmPath))), resp)
	}
	if err != nil {
		if msg := localFailureMessage(err); msg != "" {
			fmt.Printf("\n%s Execution failed\n%s\n", visualizer.Error(), msg)
			return fmt.Errorf("contract call failed")
		}
		fmt.Printf("%s Technical failure: %v\n", visualizer.Error(), err)
		return err
	}

	// Display results
	fmt.Println()
	if resp.Status == "error" {
		fmt.Printf("%s Execution failed\n", visualizer.Error())
		if resp.Error != "" {
			fmt.Printf("Error: %s\n", resp.Error)
		}

		if resp.StackTrace != nil {
			printWasmBacktrace(resp.StackTrace)
		}

		if resp.SourceLocation != nil {
			fmt.Printf("%s Top-level Location: %s:%d\n", visualizer.Symbol("location"), resp.SourceLocation.File, resp.SourceLocation.Line)
			displaySourceLocation(resp.SourceLocation)
		}

		// Fallback to WAT disassembly if source mapping is unavailable but we have an offset
		if resp.SourceLocation == nil && resp.WasmOffset != nil {
			fmt.Println()
			wasmBytes, err := os.ReadFile(wasmPath)
			if err == nil {
				fallbackMsg := wat.FormatFallback(wasmBytes, *resp.WasmOffset, 5)
				fmt.Println(fallbackMsg)
			}
		}
	} else {
		fmt.Printf("%s Execution completed successfully\n", visualizer.Success())
	}
	fmt.Println()

	if len(resp.Logs) > 0 {
		fmt.Printf("%s Logs:\n", visualizer.Symbol("logs"))
		for _, log := range resp.Logs {
			fmt.Printf("  %s\n", log)
		}
		fmt.Println()
	}

	if len(resp.Events) > 0 {
		fmt.Printf("%s Events:\n", visualizer.Symbol("events"))
		for _, event := range resp.Events {
			if deprecatedFn, ok := findDeprecatedHostFunction(event); ok {
				fmt.Printf("  %s %s %s\n", event, visualizer.Warning(), visualizer.Colorize("deprecated host fn: "+deprecatedFn, "yellow"))
				continue
			}
			fmt.Printf("  %s\n", event)
		}
		fmt.Println()
	}

	if verbose {
		fmt.Printf("%s Full Response:\n", visualizer.Symbol("magnify"))
		jsonBytes, _ := json.MarshalIndent(resp, "", "  ")
		fmt.Println(string(jsonBytes))
	}

	return nil
}

func runLocalWasmReplaySession(ctx context.Context, runner simulator.RunnerInterface, in io.Reader, out io.Writer) error {
	fmt.Println("[watcher] Hot reload enabled")
	if err := runLocalWasmReplayOnce(ctx, runner, false); err != nil {
		return err
	}

	initialFP, err := watch.ComputeWasmFingerprint(wasmPath, 5, 50*time.Millisecond)
	if err != nil {
		return errors.WrapValidationError(fmt.Sprintf("failed to fingerprint initial wasm: %v", err))
	}
	lastAppliedHash := initialFP.Hash

	cfg := watch.DefaultWasmReloaderConfig(wasmPath, hotReloadInterval)
	reloadEvents, reloadErrors, err := watch.StartWasmReloader(ctx, cfg)
	if err != nil {
		return errors.WrapValidationError(fmt.Sprintf("failed to start wasm watcher: %v", err))
	}
	fmt.Println("[watcher] Watching for WASM changes")

	reader := bufio.NewReader(in)
	var pending *watch.ReloadEvent

	for {
		if pending != nil {
			choice, promptErr := promptHotReloadChoice(reader, out)
			if promptErr != nil {
				return promptErr
			}

			switch choice {
			case 'r':
				fmt.Println("[watcher] Re-running simulation with updated WASM")
				if err := runLocalWasmReplayOnce(ctx, runner, true); err != nil {
					fmt.Printf("[watcher] Re-run failed: %v\n", err)
				} else {
					lastAppliedHash = pending.Hash
				}
			case 's':
				fmt.Println("[watcher] Reload skipped")
			case 'q':
				fmt.Println("[watcher] Exiting hot reload session")
				return nil
			}
			pending = drainLatestReloadEvent(reloadEvents, lastAppliedHash)
			continue
		}

		select {
		case <-ctx.Done():
			return nil
		case watchErr, ok := <-reloadErrors:
			if !ok {
				reloadErrors = nil
				continue
			}
			fmt.Printf("[watcher] Warning: %v\n", watchErr)
		case event, ok := <-reloadEvents:
			if !ok {
				return nil
			}
			if event.Hash == lastAppliedHash {
				continue
			}
			fmt.Println("[watcher] WASM updated (hash changed)")
			fmt.Println("[watcher] Reload available")
			pending = &event
		}
	}
}

func promptHotReloadChoice(reader *bufio.Reader, out io.Writer) (byte, error) {
	for {
		fmt.Fprint(out, "Re-run simulation? (r = reload, s = skip, q = quit): ")
		line, err := reader.ReadString('\n')
		if err != nil {
			if err == io.EOF && strings.TrimSpace(line) != "" {
				// Accept final line without trailing newline.
			} else {
				return 0, err
			}
		}

		choice := strings.ToLower(strings.TrimSpace(line))
		switch choice {
		case "r", "s", "q":
			return choice[0], nil
		default:
			fmt.Fprintln(out, "Invalid choice. Please enter r, s, or q.")
		}
	}
}

func drainLatestReloadEvent(events <-chan watch.ReloadEvent, lastAppliedHash string) *watch.ReloadEvent {
	var latest *watch.ReloadEvent
	for {
		select {
		case event, ok := <-events:
			if !ok {
				return latest
			}
			if event.Hash == lastAppliedHash {
				continue
			}
			ev := event
			latest = &ev
		default:
			return latest
		}
	}
}

func extractLedgerKeys(metaXdr string) ([]string, error) {
	data, err := base64.StdEncoding.DecodeString(metaXdr)
	if err != nil {
		return nil, err
	}

	// Horizon's result_meta_xdr is a TransactionMeta value directly — NOT
	// wrapped in a TransactionResultMeta (that type belongs to stellar-core's
	// ledger-close-meta stream and starts with an unrelated TransactionResultPair,
	// i.e. a 32-byte hash). Decoding as the wrapper type fails immediately on
	// every real transaction.
	var meta xdr.TransactionMeta
	if err := xdr.SafeUnmarshal(data, &meta); err != nil {
		return nil, err
	}

	keysMap := make(map[string]struct{})
	addKey := func(k xdr.LedgerKey) {
		b, _ := k.MarshalBinary()
		keysMap[base64.StdEncoding.EncodeToString(b)] = struct{}{}
	}

	collectChanges := func(changes xdr.LedgerEntryChanges) {
		for _, c := range changes {
			switch c.Type {
			case xdr.LedgerEntryChangeTypeLedgerEntryCreated:
				k, err := c.Created.LedgerKey()
				if err == nil {
					addKey(k)
				}
			case xdr.LedgerEntryChangeTypeLedgerEntryUpdated:
				k, err := c.Updated.LedgerKey()
				if err == nil {
					addKey(k)
				}
			case xdr.LedgerEntryChangeTypeLedgerEntryRemoved:
				if c.Removed != nil {
					addKey(*c.Removed)
				}
			case xdr.LedgerEntryChangeTypeLedgerEntryState:
				k, err := c.State.LedgerKey()
				if err == nil {
					addKey(k)
				}
			}
		}
	}

	// Transaction apply processing changes. (Fee-processing changes come from
	// Horizon's separate fee_meta_xdr field, which this function doesn't
	// receive, so there's nothing to collect for fees here.)
	switch meta.V {
	case 0:
		if meta.Operations != nil {
			for _, op := range *meta.Operations {
				collectChanges(op.Changes)
			}
		}
	case 1:
		if v1 := meta.V1; v1 != nil {
			collectChanges(v1.TxChanges)
			for _, op := range v1.Operations {
				collectChanges(op.Changes)
			}
		}
	case 2:
		if v2 := meta.V2; v2 != nil {
			collectChanges(v2.TxChangesBefore)
			collectChanges(v2.TxChangesAfter)
			for _, op := range v2.Operations {
				collectChanges(op.Changes)
			}
		}
	case 3:
		if v3 := meta.V3; v3 != nil {
			collectChanges(v3.TxChangesBefore)
			collectChanges(v3.TxChangesAfter)
			for _, op := range v3.Operations {
				collectChanges(op.Changes)
			}
		}
	case 4:
		if v4 := meta.V4; v4 != nil {
			collectChanges(v4.TxChangesBefore)
			collectChanges(v4.TxChangesAfter)
			for _, op := range v4.Operations {
				collectChanges(op.Changes)
			}
		}
	}

	res := make([]string, 0, len(keysMap))
	for k := range keysMap {
		res = append(res, k)
	}
	return res, nil
}

// collectContractIDsFromDiagnosticEvents returns unique contract IDs from diagnostic events (trace).
func collectContractIDsFromDiagnosticEvents(events []simulator.DiagnosticEvent) []string {
	seen := make(map[string]struct{})
	var ids []string
	for _, e := range events {
		if e.ContractID != nil && *e.ContractID != "" {
			if _, ok := seen[*e.ContractID]; !ok {
				seen[*e.ContractID] = struct{}{}
				ids = append(ids, *e.ContractID)
			}
		}
	}
	return ids
}

func printSimulationResult(network string, res *simulator.SimulationResponse) {
	// Section header
	sep := strings.Repeat("─", 60)
	fmt.Printf("\n%s\n", visualizer.Colorize("  "+sep, "dim"))
	fmt.Printf("  %s  %s\n",
		visualizer.Colorize("Result for", "bold"),
		visualizer.Colorize(network, "cyan"),
	)
	fmt.Printf("  %s\n\n", visualizer.Colorize(sep, "dim"))

	// Status line — green for success, red for failure
	statusColor := "green"
	statusIcon := visualizer.Success()
	if res.Status != "success" {
		statusColor = "red"
		statusIcon = visualizer.Error()
	}
	fmt.Printf("  %s  Status: %s\n", statusIcon, visualizer.Colorize(res.Status, statusColor))

	// Determine and display snapshot status
	hasOOM := res.BudgetUsage != nil && res.BudgetUsage.MemoryUsagePercent >= 99.0
	snapshotStatus := simtypes.DetermineSnapshotStatus(
		len(res.Events)+len(res.DiagnosticEvents),
		len(res.DiagnosticEvents),
		hasOOM,
	)
	snapshotColor := "green"
	if !snapshotStatus.IsHealthy() {
		snapshotColor = "yellow"
	}
	fmt.Printf("  %s  Snapshot: %s\n", visualizer.Info(), visualizer.Colorize(string(snapshotStatus), snapshotColor))
	if !snapshotStatus.IsHealthy() {
		fmt.Printf("       %s\n", visualizer.Colorize(snapshotStatus.StatusMessage(), "yellow"))
	}

	// Error message — always red
	if res.Error != "" {
		fmt.Printf("\n  %s  %s\n", visualizer.Error(), visualizer.Colorize(res.Error, "red"))
	}

	// Stack trace with resolved source locations
	if res.StackTrace != nil && len(res.StackTrace.Frames) > 0 {
		printWasmBacktrace(res.StackTrace)
	}

	// Top-level source location
	if res.SourceLocation != nil {
		fmt.Printf("  %s Location: %s:%d\n",
			visualizer.Symbol("location"),
			visualizer.Colorize(res.SourceLocation.File, "cyan"),
			res.SourceLocation.Line,
		)
		displaySourceLocation(res.SourceLocation)
	}

	// Budget / resource usage
	if res.BudgetUsage != nil {
		fmt.Printf("\n  %s  Resource Usage:\n", visualizer.Colorize("──", "bold"))

		cpuColor, cpuSuffix := budgetIndicator(res.BudgetUsage.CPUUsagePercent)
		fmt.Printf("    CPU Instructions: %s / %d  %s%s\n",
			visualizer.Colorize(fmt.Sprintf("%d", res.BudgetUsage.CPUInstructions), cpuColor),
			res.BudgetUsage.CPULimit,
			visualizer.Colorize(fmt.Sprintf("(%.2f%%)", res.BudgetUsage.CPUUsagePercent), cpuColor),
			cpuSuffix,
		)

		memColor, memSuffix := budgetIndicator(res.BudgetUsage.MemoryUsagePercent)
		fmt.Printf("    Memory Bytes:     %s / %d  %s%s\n",
			visualizer.Colorize(fmt.Sprintf("%d", res.BudgetUsage.MemoryBytes), memColor),
			res.BudgetUsage.MemoryLimit,
			visualizer.Colorize(fmt.Sprintf("(%.2f%%)", res.BudgetUsage.MemoryUsagePercent), memColor),
			memSuffix,
		)

		fmt.Printf("    Operations:       %d\n", res.BudgetUsage.OperationsCount)
	}

	// Diagnostic events
	if len(res.DiagnosticEvents) > 0 {
		fmt.Printf("\n  %s  Diagnostic Events: %s\n",
			visualizer.Colorize("──", "bold"),
			visualizer.Colorize(fmt.Sprintf("%d", len(res.DiagnosticEvents)), "cyan"),
		)
		for i, event := range res.DiagnosticEvents {
			if i >= 10 {
				fmt.Printf("    %s\n",
					visualizer.Colorize(fmt.Sprintf("… and %d more events", len(res.DiagnosticEvents)-10), "dim"),
				)
				break
			}
			eventTypeColor := "cyan"
			if strings.Contains(strings.ToLower(event.EventType), "error") ||
				strings.Contains(strings.ToLower(event.EventType), "fail") {
				eventTypeColor = "red"
			}
			fmt.Printf("    [%d] %s", i+1, visualizer.Colorize(event.EventType, eventTypeColor))
			if event.ContractID != nil {
				fmt.Printf("  %s", visualizer.Colorize(*event.ContractID, "dim"))
			}
			if deprecatedFn, ok := deprecatedHostFunctionInDiagnosticEvent(event); ok {
				fmt.Printf("  %s %s",
					visualizer.Warning(),
					visualizer.Colorize("deprecated host fn: "+deprecatedFn, "yellow"),
				)
			}
			fmt.Println()
			if len(event.Topics) > 0 {
				fmt.Printf("         Topics: %s\n", visualizer.Colorize(fmt.Sprintf("%v", event.Topics), "dim"))
			}
			if event.Data != "" && len(event.Data) < 100 {
				fmt.Printf("         Data:   %s\n", visualizer.Colorize(event.Data, "dim"))
			}
		}
	} else {
		fmt.Printf("\n  Events: %s\n",
			visualizer.Colorize(fmt.Sprintf("%d", len(res.Events)), "cyan"),
		)
	}

	// Logs
	if len(res.Logs) > 0 {
		fmt.Printf("\n  %s  Logs: %s\n",
			visualizer.Colorize("──", "bold"),
			visualizer.Colorize(fmt.Sprintf("%d", len(res.Logs)), "cyan"),
		)
		for i, logLine := range res.Logs {
			if i >= 5 {
				fmt.Printf("    %s\n",
					visualizer.Colorize(fmt.Sprintf("… and %d more logs", len(res.Logs)-5), "dim"),
				)
				break
			}
			fmt.Printf("    %s %s\n", visualizer.Colorize("·", "dim"), logLine)
		}
	}

	fmt.Printf("\n  %s\n",
		visualizer.Colorize(
			fmt.Sprintf("Events: %d  Logs: %d", len(res.Events), len(res.Logs)),
			"dim",
		),
	)
}

// budgetIndicator returns a color name and warning suffix for a budget usage percentage.
func budgetIndicator(pct float64) (color, suffix string) {
	switch {
	case pct >= 95.0:
		return "red", "  " + visualizer.Error() + "  " + visualizer.Colorize("CRITICAL", "red")
	case pct >= 80.0:
		return "yellow", "  " + visualizer.Warning() + "  " + visualizer.Colorize("WARNING", "yellow")
	default:
		return "green", ""
	}
}

func diffResults(res1, res2 *simulator.SimulationResponse, net1, net2 string) {
	sep := strings.Repeat("═", 64)
	fmt.Println()
	fmt.Println(visualizer.Colorize("╔"+sep+"╗", "cyan"))
	title := fmt.Sprintf("  COMPARISON: %s  vs  %s  ", net1, net2)
	pad := len(sep) - len(title)
	if pad < 0 {
		pad = 0
	}
	fmt.Printf(visualizer.Colorize("║", "cyan")+"%s"+strings.Repeat(" ", pad)+visualizer.Colorize("║", "cyan")+"\n", title)
	fmt.Println(visualizer.Colorize("╚"+sep+"╝", "cyan"))
	fmt.Println()

	// ── Status ────────────────────────────────────────────────────────────────
	fmt.Println(visualizer.Colorize("── Execution Status "+strings.Repeat("─", 44), "bold"))
	if res1.Status != res2.Status {
		fmt.Printf("  %s  Status mismatch:\n", visualizer.Error())
		fmt.Printf("    %-12s %s\n", visualizer.Colorize(net1+":", "dim"), visualizer.Colorize(res1.Status, "red"))
		fmt.Printf("    %-12s %s\n", visualizer.Colorize(net2+":", "dim"), visualizer.Colorize(res2.Status, "red"))
	} else {
		statusColor := "green"
		if res1.Status != "success" {
			statusColor = "red"
		}
		fmt.Printf("  %s  Status match: %s\n",
			visualizer.Success(),
			visualizer.Colorize(res1.Status, statusColor),
		)
	}

	// ── Diagnostic / Raw Events ───────────────────────────────────────────────
	fmt.Println()
	fmt.Println(visualizer.Colorize("── Event Counts "+strings.Repeat("─", 47), "bold"))
	if len(res1.DiagnosticEvents) > 0 || len(res2.DiagnosticEvents) > 0 {
		if len(res1.DiagnosticEvents) != len(res2.DiagnosticEvents) {
			fmt.Printf("  %s  Diagnostic events: %s (%s)  vs  %s (%s)\n",
				visualizer.Warning(),
				visualizer.Colorize(fmt.Sprintf("%d", len(res1.DiagnosticEvents)), "yellow"), net1,
				visualizer.Colorize(fmt.Sprintf("%d", len(res2.DiagnosticEvents)), "yellow"), net2,
			)
		} else {
			fmt.Printf("  %s  Diagnostic events: %s (both networks)\n",
				visualizer.Success(),
				visualizer.Colorize(fmt.Sprintf("%d", len(res1.DiagnosticEvents)), "green"),
			)
		}
	} else if len(res1.Events) != len(res2.Events) {
		fmt.Printf("  %s  Events: %s (%s)  vs  %s (%s)\n",
			visualizer.Warning(),
			visualizer.Colorize(fmt.Sprintf("%d", len(res1.Events)), "yellow"), net1,
			visualizer.Colorize(fmt.Sprintf("%d", len(res2.Events)), "yellow"), net2,
		)
	} else {
		fmt.Printf("  %s  Events: %s (both networks)\n",
			visualizer.Success(),
			visualizer.Colorize(fmt.Sprintf("%d", len(res1.Events)), "green"),
		)
	}

	// ── Budget ────────────────────────────────────────────────────────────────
	if res1.BudgetUsage != nil && res2.BudgetUsage != nil {
		fmt.Println()
		fmt.Println(visualizer.Colorize("── Resource Usage "+strings.Repeat("─", 45), "bold"))

		printBudgetComparison("CPU Instructions",
			int64(res1.BudgetUsage.CPUInstructions), int64(res2.BudgetUsage.CPUInstructions),
			net1, net2)
		printBudgetComparison("Memory Bytes",
			int64(res1.BudgetUsage.MemoryBytes), int64(res2.BudgetUsage.MemoryBytes),
			net1, net2)
		printBudgetComparison("Operations",
			int64(res1.BudgetUsage.OperationsCount), int64(res2.BudgetUsage.OperationsCount),
			net1, net2)

		gas1, err1 := res1.BudgetUsage.ToGasEstimation()
		gas2, err2 := res2.BudgetUsage.ToGasEstimation()
		if err1 != nil || err2 != nil {
			fmt.Printf("%s Could not estimate fees: %v; %v\n", visualizer.Warning(), err1, err2)
		} else {
			printBudgetComparison("Estimated Fee lower bound (stroops)",
				gas1.EstimatedFeeLowerBound, gas2.EstimatedFeeLowerBound, net1, net2)
			printBudgetComparison("Estimated Fee upper bound (stroops)",
				gas1.EstimatedFeeUpperBound, gas2.EstimatedFeeUpperBound, net1, net2)
			fmt.Println("  Fee values are estimates derived from simulated CPU and memory usage, not charged network fees.")
		}
	}

	// ── Event-by-event diff ───────────────────────────────────────────────────
	maxEvents := len(res1.Events)
	if len(res2.Events) > maxEvents {
		maxEvents = len(res2.Events)
	}
	if maxEvents > 0 {
		fmt.Println()
		fmt.Println(visualizer.Colorize("── Event Diff "+strings.Repeat("─", 49), "bold"))
		hasMismatch := false
		for i := 0; i < maxEvents; i++ {
			inRes1 := i < len(res1.Events)
			inRes2 := i < len(res2.Events)

			var ev1Raw, ev2Raw string         // raw event strings for comparison
			var ev1Display, ev2Display string // display strings (may be colored)

			if inRes1 {
				ev1Raw = res1.Events[i]
				ev1Display = visualizer.Colorize(ev1Raw, "red")
			} else {
				ev1Raw = ""
				ev1Display = visualizer.Colorize("<missing>", "red")
			}
			if inRes2 {
				ev2Raw = res2.Events[i]
				ev2Display = visualizer.Colorize(ev2Raw, "green")
			} else {
				ev2Raw = ""
				ev2Display = visualizer.Colorize("<missing>", "red")
			}

			if !inRes1 || !inRes2 || ev1Raw != ev2Raw {
				hasMismatch = true
				fmt.Printf("  %s  [%d] %s\n",
					visualizer.Error(),
					i,
					visualizer.Colorize("MISMATCH", "red"),
				)
				fmt.Printf("    %-12s %s\n", visualizer.Colorize(net1+":", "dim"), ev1Display)
				fmt.Printf("    %-12s %s\n", visualizer.Colorize(net2+":", "dim"), ev2Display)
			}
		}
		if !hasMismatch {
			fmt.Printf("  %s  All %s events match\n",
				visualizer.Success(),
				visualizer.Colorize(fmt.Sprintf("%d", maxEvents), "green"),
			)
		}
	}
	fmt.Println()
}

// printBudgetComparison prints a single budget metric comparison row with color.
func printBudgetComparison(label string, v1, v2 int64, net1, net2 string) {
	if v1 != v2 {
		delta := v2 - v1
		sign := "+"
		deltaColor := "yellow"
		if delta < 0 {
			sign = ""
			deltaColor = "green"
		}
		fmt.Printf("  %s  %-20s %s (%s)  vs  %s (%s)  delta: %s\n",
			visualizer.Warning(),
			label+":",
			visualizer.Colorize(fmt.Sprintf("%d", v1), "dim"), net1,
			visualizer.Colorize(fmt.Sprintf("%d", v2), "dim"), net2,
			visualizer.Colorize(fmt.Sprintf("%s%d", sign, delta), deltaColor),
		)
	} else {
		fmt.Printf("  %s  %-20s %s\n",
			visualizer.Success(),
			label+":",
			visualizer.Colorize(fmt.Sprintf("%d (match)", v1), "green"),
		)
	}
}

// collectVisibleSections returns the names of output sections that contained
// data during the last simulation run.
func collectVisibleSections(resp *simulator.SimulationResponse, findings []security.Finding, hasTokenFlows bool) []string {
	var sections []string
	if resp.BudgetUsage != nil {
		sections = append(sections, "budget")
	}
	if len(resp.DiagnosticEvents) > 0 {
		sections = append(sections, "events")
	}
	if len(resp.Logs) > 0 {
		sections = append(sections, "logs")
	}
	if len(findings) > 0 {
		sections = append(sections, "security")
	}
	if hasTokenFlows {
		sections = append(sections, "tokenflow")
	}
	return sections
}

func applySimulationFeeMocks(req *simulator.SimulationRequest) {
	if req == nil {
		return
	}

	if mockBaseFeeFlag > 0 {
		baseFee := mockBaseFeeFlag
		req.MockBaseFee = &baseFee
	}
	if mockGasPriceFlag > 0 {
		gasPrice := mockGasPriceFlag
		req.MockGasPrice = &gasPrice
	}
}

func parseProtocolDiff(value string) ([]uint32, error) {
	parts := strings.Split(value, ",")
	if len(parts) != 2 {
		return nil, fmt.Errorf("protocol diff must contain exactly two comma-separated versions, for example 29,30")
	}

	versions := make([]uint32, len(parts))
	for i, part := range parts {
		parsed, err := strconv.ParseUint(strings.TrimSpace(part), 10, 32)
		if err != nil || parsed == 0 {
			return nil, fmt.Errorf("invalid protocol version %q in --protocol-diff", part)
		}
		versions[i] = uint32(parsed)
		if err := simulator.Validate(versions[i]); err != nil {
			return nil, fmt.Errorf("unsupported protocol version %d in --protocol-diff: %w", versions[i], err)
		}
	}
	if versions[0] == versions[1] {
		return nil, fmt.Errorf("--protocol-diff requires two different protocol versions")
	}
	return versions, nil
}

func selectProtocolRunner(
	defaultRunner *simulator.Runner,
	protocol uint32,
	network string,
) (*simulator.Runner, *uint32, bool) {
	selected, available := defaultRunner.ForProtocol(protocol)
	if !available {
		version := runnerHostProtocol(defaultRunner)
		fmt.Printf("%s No protocol-%d simulator binary is available for %s; falling back to default host protocol %d.\n",
			visualizer.Warning(), protocol, network, version)
		return defaultRunner, &version, false
	}
	version := protocol
	if selected != defaultRunner {
		fmt.Printf("Using protocol-%d simulator for %s.\n", protocol, network)
	}
	return selected, &version, true
}

func runnerHostProtocol(runner *simulator.Runner) uint32 {
	if runner != nil && runner.ProtocolVersion > 0 {
		return runner.ProtocolVersion
	}
	return simulator.HostProtocolVersion
}

func applyStateArchivalSettings(req *simulator.SimulationRequest, settings *rpc.StateArchivalSettings) {
	if req == nil || settings == nil {
		return
	}

	minTempEntryTTL := settings.MinTempEntryTTL
	minPersistentEntryTTL := settings.MinPersistentEntryTTL
	maxEntryTTL := settings.MaxEntryTTL
	req.MinTempEntryTTL = &minTempEntryTTL
	req.MinPersistentEntryTTL = &minPersistentEntryTTL
	req.MaxEntryTTL = &maxEntryTTL
}

var deprecatedSorobanHostFunctions = []string{
	"bytes_copy_from_linear_memory",
	"bytes_copy_to_linear_memory",
	"bytes_new_from_linear_memory",
	"map_new_from_linear_memory",
	"map_unpack_to_linear_memory",
	"symbol_new_from_linear_memory",
	"string_new_from_linear_memory",
	"vec_new_from_linear_memory",
	"vec_unpack_to_linear_memory",
}

func deprecatedHostFunctionInDiagnosticEvent(event simulator.DiagnosticEvent) (string, bool) {
	if name, ok := findDeprecatedHostFunction(strings.Join(event.Topics, " ")); ok {
		return name, true
	}
	return findDeprecatedHostFunction(event.Data)
}

func findDeprecatedHostFunction(input string) (string, bool) {
	lower := strings.ToLower(input)
	for _, fn := range deprecatedSorobanHostFunctions {
		if strings.Contains(lower, strings.ToLower(fn)) {
			return fn, true
		}
	}
	return "", false
}

// runFromRegistry replays a saved time-travel session from a snapshot registry
// file without any network connectivity.
func runFromRegistry(ctx context.Context, path string) error {
	reg, err := debug.LoadFromFile(path)
	if err != nil {
		return fmt.Errorf("failed to load snapshot registry: %w", err)
	}

	if len(reg.Entries) == 0 {
		return errors.WrapValidationError("snapshot registry contains no entries")
	}

	for _, w := range reg.VerifyIntegrity() {
		fmt.Fprintf(os.Stderr, "Warning: integrity check failed: %s\n", w.Error())
	}

	fmt.Printf("Offline replay: %s\n", reg.TxHash)
	fmt.Printf("Network: %s | Created: %s | Entries: %d\n",
		reg.Network, reg.CreatedAt.Format(time.RFC3339), len(reg.Entries))

	runner, err := simulator.NewRunnerWithMockTime("", tracingEnabled, mockTimeFlag)
	if err != nil {
		return errors.WrapSimulatorNotFound(err.Error())
	}
	defer runner.Close()

	for _, entry := range reg.Entries {
		if len(reg.Entries) > 1 {
			fmt.Printf("\n--- Simulating at Timestamp: %d ---\n", entry.Timestamp)
		}

		simReq := &simulator.SimulationRequest{
			EnvelopeXdr:   reg.EnvelopeXdr,
			ResultMetaXdr: reg.ResultMetaXdr,
			LedgerEntries: entry.Snapshot.ToMap(),
			Timestamp:     entry.Timestamp,
		}
		applySimulationFeeMocks(simReq)

		simResp, err := runner.Run(ctx, simReq)
		if err != nil {
			return errors.WrapSimulationFailed(err, "")
		}
		printSimulationResult(reg.Network, simResp)
	}

	return nil
}

func pluralIes(n int) string {
	if n == 1 {
		return "y"
	}
	return "ies"
}

func init() {
	debugCmd.Flags().StringVarP(&networkFlag, "network", "n", "mainnet", "Stellar network (auto-detected when omitted; testnet, mainnet, futurenet)")
	debugCmd.Flags().StringVar(&rpcURLFlag, "rpc-url", "", "Custom RPC URL")
	debugCmd.Flags().StringVar(&rpcTokenFlag, "rpc-token", "", "RPC authentication token (can also use ERST_RPC_TOKEN env var)")
	debugCmd.Flags().BoolVar(&tracingEnabled, "tracing", false, "Enable tracing")
	debugCmd.Flags().StringVar(&otlpExporterURL, "otlp-url", "http://localhost:4318", "OTLP URL")
	debugCmd.Flags().BoolVar(&generateTrace, "generate-trace", false, "Generate trace file")
	debugCmd.Flags().StringVar(&traceOutputFile, "trace-output", "", "Trace output file")
	debugCmd.Flags().StringVar(&snapshotFlag, "snapshot", "", "Load state from JSON snapshot file")
	debugCmd.Flags().StringVar(&compareNetworkFlag, "compare-network", "", "Network to compare against (testnet, mainnet, futurenet)")
	debugCmd.Flags().BoolVarP(&verbose, "verbose", "v", false, "Enable verbose output")
	debugCmd.Flags().StringVar(&wasmPath, "wasm", "", "Path to local WASM file for local replay (no network required)")
	debugCmd.Flags().StringVar(&wasmFunctionFlag, "function", "", "Contract function to call with --wasm (optional when the contract has one function)")
	debugCmd.Flags().StringArrayVar(&args, "args", []string{}, "Argument for the --wasm call, typed from the contract spec; repeat for each argument (vectors as JSON arrays)")
	debugCmd.Flags().StringSliceVar(&mockLedgerEntryFlags, "mock-ledger-entry", []string{}, "Override ledger entries before simulation using key:value; repeatable")
	debugCmd.Flags().StringVar(&mockLedgerManifest, "mock-ledger-manifest", "", "Path to a JSON manifest containing ledger_entries for override state")
	debugCmd.Flags().BoolVar(&noCacheFlag, "no-cache", false, "Disable local ledger state caching")
	debugCmd.Flags().BoolVar(&demoMode, "demo", false, "Print sample output (no network) - for testing color detection")
	debugCmd.Flags().BoolVar(&watchFlag, "watch", false, "Poll for transaction on-chain before debugging")
	debugCmd.Flags().IntVar(&watchTimeoutFlag, "watch-timeout", 30, "Timeout in seconds for watch mode")
	debugCmd.Flags().BoolVar(&hotReloadFlag, "hot-reload", false, "Hot reload local WASM changes during debug session (requires --wasm)")
	debugCmd.Flags().DurationVar(&hotReloadInterval, "hot-reload-interval", 500*time.Millisecond, "Polling interval fallback for hot reload (e.g. 500ms)")
	debugCmd.Flags().BoolVar(&snapshotsFlag, "snapshots", false, "Enable simulator snapshot capture (default: disabled)")
	debugCmd.Flags().BoolVar(&keepArtifactsFlag, "keep-artifacts", false, "Keep temporary snapshot artifacts")
	debugCmd.Flags().Uint32Var(&mockBaseFeeFlag, "mock-base-fee", 0, "Override base fee (stroops) for local fee sufficiency checks")
	debugCmd.Flags().Uint64Var(&mockGasPriceFlag, "mock-gas-price", 0, "Override gas price multiplier for local fee sufficiency checks")
	debugCmd.Flags().StringVar(&themeFlag, "theme", "", "Color theme override (dark, light, none)")
	debugCmd.Flags().Int64Var(&mockTimeFlag, "mock-time", 0, "Override ledger timestamp for simulation (Unix seconds)")
	debugCmd.Flags().Uint32Var(&protocolVersionFlag, "protocol-version", 0, "Override protocol version for simulation")
	debugCmd.Flags().StringVar(&protocolDiffFlag, "protocol-diff", "", "Replay under two host protocols, e.g. 29,30")
	debugCmd.Flags().StringVar(&exportSVGFlag, "export-svg", "", "Export call graph as SVG to specified file")
	debugCmd.Flags().StringVar(&loadSnapshotsFlag, "load-snapshots", "", "Load simulation from a snapshot registry")
	debugCmd.Flags().StringVar(&saveSnapshotsFlag, "save-snapshots", "", "Save simulation results to a snapshot registry")
	debugCmd.Flags().BoolVar(&assetSafetyFlag, "asset-safety", true, "Enable Move-level Asset Safety tracing (on by default for debug)")
	debugCmd.Flags().IntVar(&stepBackFlag, "step-back", 0, "Step back N steps from the end of execution trace (time-travel)")
	rootCmd.AddCommand(debugCmd)
}

func printWasmBacktrace(trace *simulator.WasmStackTrace) {
	fmt.Printf("\nBacktrace (%d frames):\n", len(trace.Frames))
	for _, frame := range trace.Frames {
		name := "<unknown>"
		if frame.FuncName != nil {
			name = *frame.FuncName
		} else if frame.FuncIndex != nil {
			name = fmt.Sprintf("func[%d]", *frame.FuncIndex)
		}

		location := ""
		if frame.SourceLocation != nil {
			if frame.SourceLocation.Column > 0 {
				location = fmt.Sprintf(" %s:%d:%d", frame.SourceLocation.File, frame.SourceLocation.Line, frame.SourceLocation.Column)
			} else {
				location = fmt.Sprintf(" %s:%d", frame.SourceLocation.File, frame.SourceLocation.Line)
			}
		} else if frame.WasmOffset != nil {
			location = fmt.Sprintf(" @ 0x%x", *frame.WasmOffset)
		}

		fmt.Printf("  #%d %s%s\n", frame.Index, name, location)
	}

	// Show inline source context for the trap-site frame (index 0).
	if len(trace.Frames) > 0 && trace.Frames[0].SourceLocation != nil {
		displaySourceLocation(trace.Frames[0].SourceLocation)
	}

	fmt.Println()
}

// checkLTOWarning searches the directory tree around a WASM file for
// Cargo.toml files with LTO settings and prints a warning if found.
// It searches the WASM file's parent directory and up to two levels up
// to find the project root.
func checkLTOWarning(wasmFilePath string) {
	dir := filepath.Dir(wasmFilePath)

	// Walk up to 3 levels to find Cargo.toml files
	for i := 0; i < 3; i++ {
		results, err := lto.CheckProjectDir(dir)
		if err != nil {
			logger.Logger.Debug("LTO check failed", "dir", dir, "error", err)
			break
		}
		if lto.HasLTO(results) {
			fmt.Fprintf(os.Stderr, "\n%s\n", lto.FormatWarnings(results))
			return
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
}
func displaySourceLocation(loc *simulator.SourceLocation) {
	fmt.Printf("%s Location: %s:%d:%d\n", visualizer.Symbol("location"), loc.File, loc.Line, loc.Column)

	// Try to find the file
	content, err := os.ReadFile(loc.File)
	if err != nil {
		// Try to find in current directory or src
		if c, err := os.ReadFile(filepath.Join("src", loc.File)); err == nil {
			content = c
		} else {
			return
		}
	}

	lines := strings.Split(string(content), "\n")
	if int(loc.Line) > len(lines) {
		return
	}

	// Show context
	start := int(loc.Line) - 3
	if start < 0 {
		start = 0
	}
	end := int(loc.Line) + 2
	if end > len(lines) {
		end = len(lines)
	}

	fmt.Println()
	for i := start; i < end; i++ {
		lineNum := i + 1
		prefix := "  "
		if lineNum == int(loc.Line) {
			prefix = "> "
		}

		fmt.Printf("%s %4d | %s\n", prefix, lineNum, lines[i])

		// Highlight the token if this is the failing line
		if lineNum == int(loc.Line) {
			// Calculate exact indentation to line up with the printed line
			// prefix (2) + lineNum (4) + pipe (3) = 9 spaces
			markerIndent := strings.Repeat(" ", 9)
			offset := int(loc.Column) - 1
			if offset < 0 {
				offset = 0
			}

			highlightLen := 1
			if loc.ColumnEnd != nil && *loc.ColumnEnd > loc.Column {
				highlightLen = int(*loc.ColumnEnd - loc.Column)
			}

			// Don't exceed line length
			if offset < len(lines[i]) {
				if offset+highlightLen > len(lines[i]) {
					highlightLen = len(lines[i]) - offset
				}
				marker := strings.Repeat(" ", offset) + strings.Repeat("^", highlightLen)
				fmt.Printf("      | %s%s\n", markerIndent[:2], marker)
			}
		}
	}
	fmt.Println()
}
