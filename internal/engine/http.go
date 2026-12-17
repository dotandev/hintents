// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package engine

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

// HTTPConfig configures the engine API handler.
type HTTPConfig struct {
	// AllowedOrigins for CORS. "*" allows any origin; empty allows none.
	AllowedOrigins []string
	// RatePerMinute is the per-client request budget for replays (cache hits included).
	RatePerMinute int
	// TrustProxy reads the client IP from X-Forwarded-For (behind a load balancer).
	TrustProxy bool
	// RequestTimeout bounds one replay request.
	RequestTimeout time.Duration
	// Version is reported by /v1/health.
	Version string
}

// Handler serves the engine API:
//
//	GET /v1/health
//	GET /v1/replay/{network}/{hash}
func Handler(e *Engine, cfg HTTPConfig) http.Handler {
	if cfg.RequestTimeout <= 0 {
		cfg.RequestTimeout = 90 * time.Second
	}
	lim := newLimiter(cfg.RatePerMinute)
	mux := http.NewServeMux()

	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, r *http.Request) {
		nets := e.Networks()
		sort.Strings(nets)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": cfg.Version, "networks": nets})
	})

	mux.HandleFunc("GET /v1/replay/{network}/{hash}", func(w http.ResponseWriter, r *http.Request) {
		if !lim.allow(clientIP(r, cfg.TrustProxy)) {
			w.Header().Set("Retry-After", "60")
			writeJSON(w, http.StatusTooManyRequests, apiError{Status: "rate_limited", Message: "Too many requests; retry in a minute."})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), cfg.RequestTimeout)
		defer cancel()
		res, err := e.Replay(ctx, r.PathValue("network"), r.PathValue("hash"))
		switch {
		case err == nil:
			// A confirmed transaction's replay never changes.
			w.Header().Set("Cache-Control", "public, max-age=86400, immutable")
			writeJSON(w, http.StatusOK, res)
		case errors.Is(err, ErrBadRequest):
			writeJSON(w, http.StatusBadRequest, apiError{Status: "invalid_request", Message: err.Error()})
		case errors.Is(err, ErrNotFound):
			writeJSON(w, http.StatusNotFound, apiError{Status: "not_found", Message: "The RPC does not hold this transaction: the hash is unknown, or older than the RPC's retention window."})
		case errors.Is(err, context.DeadlineExceeded):
			writeJSON(w, http.StatusGatewayTimeout, apiError{Status: "timeout", Message: "The replay took too long."})
		default:
			writeJSON(w, http.StatusBadGateway, apiError{Status: "upstream_error", Message: err.Error()})
		}
	})

	return cors(cfg.AllowedOrigins, mux)
}

type apiError struct {
	Status  string `json:"status"`
	Message string `json:"message"`
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func cors(origins []string, next http.Handler) http.Handler {
	any := false
	allowed := map[string]bool{}
	for _, o := range origins {
		o = strings.TrimSpace(o)
		if o == "*" {
			any = true
		} else if o != "" {
			allowed[o] = true
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && (any || allowed[origin]) {
			if any {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			} else {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Add("Vary", "Origin")
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func clientIP(r *http.Request, trustProxy bool) string {
	if trustProxy {
		if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
			parts := strings.Split(fwd, ",")
			return strings.TrimSpace(parts[len(parts)-1])
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// limiter is a fixed one-minute window per client. It is a speed bump for a
// single process, not a quota.
type limiter struct {
	perMinute int
	mu        sync.Mutex
	window    time.Time
	counts    map[string]int
}

func newLimiter(perMinute int) *limiter {
	return &limiter{perMinute: perMinute, counts: map[string]int{}}
}

func (l *limiter) allow(key string) bool {
	if l.perMinute <= 0 {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now().Truncate(time.Minute)
	if !now.Equal(l.window) {
		l.window = now
		l.counts = map[string]int{}
	}
	l.counts[key]++
	return l.counts[key] <= l.perMinute
}
