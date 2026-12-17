// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/dotandev/hintents/internal/engine"
	"github.com/dotandev/hintents/internal/rpc"
	"github.com/dotandev/hintents/internal/simulator"
	"github.com/dotandev/hintents/internal/version"
	"github.com/spf13/cobra"
)

var (
	serveAddr          string
	serveNetworks      string
	serveMainnetRPC    string
	serveTestnetRPC    string
	serveFuturenetRPC  string
	serveMaxConcurrent int
	serveCacheSize     int
	serveOrigins       string
	serveRatePerMinute int
	serveTrustProxy    bool
)

var serveCmd = &cobra.Command{
	Use:     "serve",
	GroupID: "utility",
	Short:   "Run the Erstt engine API: replay confirmed transactions over HTTP",
	Long: `Run the Erstt engine API, the deep path of the Erstt SDK.

It replays a confirmed transaction in erst-sim exactly as 'erst debug' does
and returns the result as JSON: the replay outcome, diagnostic events, budget,
and the source location of a trap when the contract carries debug info.

Endpoints:
  GET /v1/health
  GET /v1/replay/{network}/{hash}

Results are cached in memory: a confirmed transaction's replay never changes.`,
	Example: `  erst serve --addr :8080
  erst serve --networks mainnet --mainnet-rpc https://rpc.example.com --allowed-origins https://guard.erstt.xyz`,
	Args: cobra.NoArgs,
	RunE: runServe,
}

func runServe(cmd *cobra.Command, _ []string) error {
	clients := map[string]engine.TxFetcher{}
	urls := map[string]string{"mainnet": serveMainnetRPC, "testnet": serveTestnetRPC, "futurenet": serveFuturenetRPC}
	for _, name := range strings.Split(serveNetworks, ",") {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if _, known := urls[name]; !known {
			return fmt.Errorf("unknown network %q (use mainnet, testnet or futurenet)", name)
		}
		opts := []rpc.ClientOption{rpc.WithNetwork(rpc.Network(name))}
		if urls[name] != "" {
			opts = append(opts, rpc.WithSorobanURL(urls[name]))
		}
		c, err := rpc.NewClient(opts...)
		if err != nil {
			return fmt.Errorf("%s client: %w", name, err)
		}
		clients[name] = c
	}

	runner, err := simulator.NewRunner("", false)
	if err != nil {
		return err
	}
	defer runner.Close()

	eng, err := engine.New(engine.Config{Clients: clients, Runner: runner, MaxConcurrent: serveMaxConcurrent, CacheSize: serveCacheSize})
	if err != nil {
		return err
	}

	addr := serveAddr
	if addr == "" {
		addr = ":8080"
		if p := os.Getenv("PORT"); p != "" {
			addr = ":" + p
		}
	}
	srv := &http.Server{
		Addr: addr,
		Handler: engine.Handler(eng, engine.HTTPConfig{
			AllowedOrigins: strings.Split(serveOrigins, ","),
			RatePerMinute:  serveRatePerMinute,
			TrustProxy:     serveTrustProxy,
			Version:        version.Version,
		}),
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      120 * time.Second,
	}

	ctx, stop := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	fmt.Fprintf(cmd.ErrOrStderr(), "Erstt engine API listening on %s (networks: %s)\n", addr, serveNetworks)

	select {
	case err := <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return srv.Shutdown(shutdown)
	}
}

func init() {
	serveCmd.Flags().StringVar(&serveAddr, "addr", "", "Listen address (default :8080, or :$PORT when set)")
	serveCmd.Flags().StringVar(&serveNetworks, "networks", "mainnet,testnet", "Networks to serve, comma-separated")
	serveCmd.Flags().StringVar(&serveMainnetRPC, "mainnet-rpc", "", "Soroban RPC URL for mainnet (default: the built-in endpoint)")
	serveCmd.Flags().StringVar(&serveTestnetRPC, "testnet-rpc", "", "Soroban RPC URL for testnet")
	serveCmd.Flags().StringVar(&serveFuturenetRPC, "futurenet-rpc", "", "Soroban RPC URL for futurenet")
	serveCmd.Flags().IntVar(&serveMaxConcurrent, "max-concurrent", 2, "Replays run at the same time (each runs erst-sim)")
	serveCmd.Flags().IntVar(&serveCacheSize, "cache-size", 512, "Replays kept in memory")
	serveCmd.Flags().StringVar(&serveOrigins, "allowed-origins", "*", "CORS origins, comma-separated; * allows any")
	serveCmd.Flags().IntVar(&serveRatePerMinute, "rate-limit", 30, "Requests per client per minute; 0 disables")
	serveCmd.Flags().BoolVar(&serveTrustProxy, "trust-proxy", false, "Read the client IP from X-Forwarded-For (behind a load balancer)")
	rootCmd.AddCommand(serveCmd)
}
