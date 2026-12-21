// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dotandev/hintents/internal/bridge"
	"github.com/dotandev/hintents/internal/config"
	"github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/logger"
	"github.com/dotandev/hintents/internal/metrics"
)

// Runner handles the execution of the Rust simulator binary
type Runner struct {
	BinaryPath      string
	Debug           bool
	ProtocolVersion uint32

	mu         sync.Mutex
	activeCmds map[*exec.Cmd]struct{}
	closed     bool
	MockTime   int64 // non-zero overrides Timestamp in every SimulationRequest
	Validator  *Validator
}

// Compile-time check to ensure Runner implements RunnerInterface
var _ RunnerInterface = (*Runner)(nil)

// NewRunner creates a new simulator runner.
// Search order:
// 1. --sim-path override
// 2. ENV var
// 3. Local directory
// 4. Dev target
// 5. Global PATH
func NewRunner(simPathOverride string, debug bool) (*Runner, error) {
	path, source, err := findSimBinary(simPathOverride)
	if err != nil {
		return nil, err
	}

	if debug {
		logger.Logger.Debug(
			"Simulator binary resolved",
			"path", path,
			"source", source,
		)
	}

	return &Runner{
		BinaryPath:      path,
		Debug:           debug,
		ProtocolVersion: protocolVersionFromBinaryPath(path),
		activeCmds:      make(map[*exec.Cmd]struct{}),
		Validator:       NewValidator(false),
	}, nil
}

// NewRunnerWithMockTime creates a Runner that overrides the ledger timestamp on
// every request with the provided Unix epoch value. Pass 0 to disable the override.
func NewRunnerWithMockTime(simPathOverride string, debug bool, mockTime int64) (*Runner, error) {
	r, err := NewRunner(simPathOverride, debug)
	if err != nil {
		return nil, err
	}
	r.MockTime = mockTime
	return r, nil
}

// -------------------- Binary Discovery --------------------

func findSimBinary(simPathOverride string, protocolVersion ...uint32) (string, string, error) {
	if len(protocolVersion) > 1 {
		return "", "", fmt.Errorf("at most one simulator protocol version can be requested")
	}
	if len(protocolVersion) == 1 && protocolVersion[0] != 0 {
		version := protocolVersion[0]
		if isExecutable(simPathOverride) && filepath.Base(simPathOverride) == protocolSimBinaryName(version) {
			return abs(simPathOverride), fmt.Sprintf("protocol %d simulator override", version), nil
		}

		defaultPath, source, err := findSimBinary(simPathOverride)
		if err != nil {
			return "", "", err
		}
		if versionPath, ok := simBinaryForProtocolIn(filepath.Dir(defaultPath), version); ok {
			return versionPath, fmt.Sprintf("protocol %d binary next to default simulator", version), nil
		}
		return defaultPath, source, nil
	}

	// 1. Flag override
	if simPathOverride != "" {
		if isExecutable(simPathOverride) {
			return abs(simPathOverride), "flag --sim-path", nil
		}
		return "", "", errors.WrapSimulatorNotFound(simPathOverride)
	}

	// 2. Environment variables. ERST_SIMULATOR_PATH is the name the config
	// loader and older docs use, so accept it as well.
	for _, name := range []string{"ERST_SIM_PATH", "ERST_SIMULATOR_PATH"} {
		if env := os.Getenv(name); env != "" && isExecutable(env) {
			return abs(env), "env " + name, nil
		}
	}

	// 2b. simulator_path from erst.toml (or another config file).
	if cfg, err := config.Load(); err == nil && cfg.SimulatorPath != "" && isExecutable(cfg.SimulatorPath) {
		return abs(cfg.SimulatorPath), "config simulator_path", nil
	}

	// 3. Next to the erst executable. Release archives and package managers
	// ship erst and erst-sim side by side, so an unpacked archive works
	// without being on PATH.
	if p, ok := SiblingBinary(); ok {
		return p, "next to erst executable", nil
	}

	// 4. Local directory
	cwd, err := os.Getwd()
	if err == nil {
		localCandidates := []string{
			filepath.Join(cwd, "erst-sim"),
			filepath.Join(cwd, "bin", "erst-sim"),
		}

		for _, p := range localCandidates {
			if isExecutable(p) {
				return abs(p), "local directory", nil
			}
		}
	}

	// 5. Dev target
	devCandidates := []string{
		filepath.Join("simulator", "target", "debug", "erst-sim"),
		filepath.Join("simulator", "target", "release", "erst-sim"),
	}

	for _, p := range devCandidates {
		if isExecutable(p) {
			return abs(p), "dev target", nil
		}
	}

	// 6. Global PATH
	if p, err := exec.LookPath("erst-sim"); err == nil {
		return p, "global PATH", nil
	}

	return "", "", errors.WrapSimulatorNotFound("erst-sim binary not found (use --sim-path or set ERST_SIM_PATH)")
}

// ForProtocol returns a runner for the requested host protocol when its
// versioned sibling binary is installed. It returns the existing runner when
// the default binary already matches, or when no matching binary is available.
// The boolean reports whether the returned runner is known to match protocol.
func (r *Runner) ForProtocol(protocol uint32) (*Runner, bool) {
	if r == nil || r.BinaryPath == "" {
		return r, false
	}

	path, _, err := findSimBinary(r.BinaryPath, protocol)
	if err != nil {
		return r, false
	}
	if filepath.Clean(path) == filepath.Clean(abs(r.BinaryPath)) {
		if filepath.Base(path) == protocolSimBinaryName(protocol) ||
			(protocol == HostProtocolVersion && filepath.Base(path) == defaultSimBinaryName()) {
			return r, true
		}
		return r, false
	}

	return &Runner{
		BinaryPath:      path,
		Debug:           r.Debug,
		ProtocolVersion: protocol,
		MockTime:        r.MockTime,
		Validator:       r.Validator,
		activeCmds:      make(map[*exec.Cmd]struct{}),
	}, true
}

// SiblingBinary looks for erst-sim in the directory of the running erst
// executable, following symlinks so a Homebrew-style bin/erst link resolves
// to the directory the real binary lives in. Release archives and install.sh
// put both binaries side by side.
func SiblingBinary() (string, bool) {
	exe, err := os.Executable()
	if err != nil {
		return "", false
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return simBinaryIn(filepath.Dir(exe))
}

// simBinaryIn reports the erst-sim executable in dir, if there is one.
func simBinaryIn(dir string) (string, bool) {
	name := defaultSimBinaryName()
	p := filepath.Join(dir, name)
	if isExecutable(p) {
		return p, true
	}
	return "", false
}

func simBinaryForProtocolIn(dir string, protocol uint32) (string, bool) {
	path := filepath.Join(dir, protocolSimBinaryName(protocol))
	if isExecutable(path) {
		return path, true
	}
	return "", false
}

func defaultSimBinaryName() string {
	name := "erst-sim"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return name
}

func protocolSimBinaryName(protocol uint32) string {
	name := fmt.Sprintf("erst-sim-p%d", protocol)
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return name
}

func protocolVersionFromBinaryPath(path string) uint32 {
	name := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	versionText := strings.TrimPrefix(name, "erst-sim-p")
	if versionText == name {
		return HostProtocolVersion
	}
	version, err := strconv.ParseUint(versionText, 10, 32)
	if err != nil || version == 0 {
		return HostProtocolVersion
	}
	return uint32(version)
}

func isExecutable(path string) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	if info.IsDir() {
		return false
	}
	if runtime.GOOS == "windows" {
		return true // On Windows, if it's a file and we can stat it, assume it's executable for now
	}
	return info.Mode()&0111 != 0
}

func abs(path string) string {
	if p, err := filepath.Abs(path); err == nil {
		return p
	}
	return path
}

// getSandboxNativeTokenCap returns the effective sandbox native token cap (stroops):
// request field if set, otherwise env ERST_SANDBOX_NATIVE_TOKEN_CAP_STROOPS.
func getSandboxNativeTokenCap(req *SimulationRequest) *uint64 {
	if req != nil && req.SandboxNativeTokenCapStroops != nil {
		return req.SandboxNativeTokenCapStroops
	}
	if v := os.Getenv("ERST_SANDBOX_NATIVE_TOKEN_CAP_STROOPS"); v != "" {
		if n, err := strconv.ParseUint(v, 10, 64); err == nil {
			return &n
		}
	}
	return nil
}

// getSimulatorMemoryLimit returns the effective simulator memory ceiling in bytes:
// request field if set, otherwise env ERST_SIM_MEMORY_LIMIT_BYTES.
func getSimulatorMemoryLimit(req *SimulationRequest) *uint64 {
	if req != nil && req.MemoryLimit != nil {
		return req.MemoryLimit
	}
	if v := os.Getenv("ERST_SIM_MEMORY_LIMIT_BYTES"); v != "" {
		if n, err := strconv.ParseUint(v, 10, 64); err == nil {
			return &n
		}
	}
	return nil
}

func getSimulatorCoverageLCOVPath(req *SimulationRequest) *string {
	if req != nil && req.CoverageLCOVPath != nil {
		return req.CoverageLCOVPath
	}
	if v := os.Getenv("ERST_SIM_COVERAGE_LCOV_PATH"); v != "" {
		return &v
	}
	return nil
}

// -------------------- Execution --------------------

func (r *Runner) Run(ctx context.Context, req *SimulationRequest) (*SimulationResponse, error) {
	success := false
	defer func() {
		// Record simulation execution metrics
		metrics.RecordSimulationExecution(success)
	}()

	if req == nil {
		return nil, errors.NewSimErrorMsg(errors.CodeValidationFailed, "simulation request cannot be nil")
	}

	if req.MemoryLimit == nil {
		req.MemoryLimit = getSimulatorMemoryLimit(req)
	}
	// Apply lazy paged memory allocation instead of eagerly zeroing full 64 MiB.
	applyPagedMemoryLimit(DefaultPagedMemoryConfig(), req)
	if req.CoverageLCOVPath == nil {
		req.CoverageLCOVPath = getSimulatorCoverageLCOVPath(req)
	}
	if req.CoverageLCOVPath != nil {
		req.EnableCoverage = true
	}
	// Enforce sandbox native token cap when set (local/sandbox economic constraint)
	if capStroops := getSandboxNativeTokenCap(req); capStroops != nil {
		if err := EnforceSandboxNativeTokenCap(req.EnvelopeXdr, *capStroops); err != nil {
			logger.Logger.Error("Sandbox native token cap exceeded", "error", err)
			return nil, err
		}
	}

	// Validate request before processing
	if r.Validator != nil {
		if err := r.Validator.ValidateRequest(req); err != nil {
			logger.Logger.Error("Request validation failed", "error", err)
			return nil, err
		}
	}
	proto := GetOrDefault(req.ProtocolVersion)
	if req.ProtocolVersion != nil {
		if err := Validate(*req.ProtocolVersion); err != nil {
			return nil, err
		}
	}

	if err := r.applyProtocolConfig(req, proto); err != nil {
		return nil, err
	}

	if r.MockTime != 0 {
		req.Timestamp = r.MockTime
	}

	inputBytes, err := json.Marshal(req)
	if err != nil {
		logger.Logger.Error("Failed to marshal simulation request", "error", err)
		return nil, errors.WrapMarshalFailed(err)
	}

	if req.ControlCommand == bridge.CommandRollbackAndResume {
		rewindStep := 0
		if req.RewindStep != nil {
			rewindStep = *req.RewindStep
		}

		inputBytes, err = bridge.WithRollbackAndResume(inputBytes, rewindStep, req.ForkParams, req.HarnessReset)
		if err != nil {
			logger.Logger.Error("Failed to apply rollback-and-resume bridge command", "error", err)
			return nil, errors.WrapMarshalFailed(err)
		}
	}

	inputBytes, err = bridge.CompressRequest(inputBytes)
	if err != nil {
		logger.Logger.Error("Failed to compress simulation request", "error", err)
		return nil, errors.WrapMarshalFailed(err)
	}

	cmd := exec.Command(r.BinaryPath)
	prepareCommand(cmd)
	cmd.Stdin = bytes.NewReader(inputBytes)
	cmd.Env = simulatorEnv()

	// Use limited-size buffers to prevent memory growth in daemon mode
	// Set reasonable limits (10MB stdout, 1MB stderr) for typical simulation responses
	stdout := limitedBuffer{Buffer: bytes.Buffer{}, limit: 10 * 1024 * 1024}
	stderr := limitedBuffer{Buffer: bytes.Buffer{}, limit: 1 * 1024 * 1024}
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Start(); err != nil {
		return nil, errors.WrapSimCrash(err, "failed to start simulator")
	}

	if err := r.trackCommand(cmd); err != nil {
		_ = terminateCommand(cmd, 100*time.Millisecond)
		_ = cmd.Wait()
		return nil, err
	}
	defer r.untrackCommand(cmd)

	waitCh := make(chan error, 1)
	go func() {
		waitCh <- cmd.Wait()
	}()

	select {
	case err := <-waitCh:
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}

			// The simulator reports what actually went wrong as a JSON payload
			// on stdout and only then exits non-zero. Reading stderr alone
			// leaves the caller with a bare "exit status 1" and a few log
			// lines, so the payload is preferred whenever it parsed.
			var resp SimulationResponse
			if unmarshalErr := json.Unmarshal(stdout.Bytes(), &resp); unmarshalErr == nil && resp.Error != "" {
				classified := classifySimulatorError(resp.ErrorCode, resp.Error, r.protocolVersion())
				logger.Logger.Error("Simulator exited with an error payload",
					"code", classified.Code,
					"original", classified.OrigErr,
				)
				return nil, classified
			}

			logger.Logger.Error("Simulator execution failed", "error", err, "stderr", stderr.String())
			return nil, errors.WrapSimCrash(err, strings.TrimSpace(stderr.String()+"\n"+stdout.String()))
		}
	case <-ctx.Done():
		_ = r.terminateProcessGroup(cmd, 1500*time.Millisecond)
		<-waitCh
		return nil, ctx.Err()
	}

	var resp SimulationResponse
	if err := json.Unmarshal(stdout.Bytes(), &resp); err != nil {
		logger.Logger.Error("Failed to unmarshal response", "error", err)
		return nil, errors.WrapUnmarshalFailed(err, stdout.String())
	}

	// If the simulator returned a logical error inside the response payload,
	// classify it into a unified ErstError before returning to the caller.
	if resp.Error != "" {
		classified := classifySimulatorError(resp.ErrorCode, resp.Error, r.protocolVersion())
		logger.Logger.Error("Simulator returned error",
			"code", classified.Code,
			"original", classified.OrigErr,
		)
		return nil, classified
	}

	resp.ProtocolVersion = &proto.Version
	success = true

	return &resp, nil
}

func (r *Runner) protocolVersion() uint32 {
	if r != nil && r.ProtocolVersion > 0 {
		return r.ProtocolVersion
	}
	return HostProtocolVersion
}

// limitedBuffer wraps bytes.Buffer with a size limit to prevent memory leaks
type limitedBuffer struct {
	bytes.Buffer
	limit int
}

func (lb *limitedBuffer) Write(p []byte) (n int, err error) {
	if lb.Len()+len(p) > lb.limit {
		// Buffer would exceed limit, discard the data
		return len(p), nil
	}
	return lb.Buffer.Write(p)
}

func (r *Runner) Close() error {

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true

	cmds := make([]*exec.Cmd, 0, len(r.activeCmds))
	for cmd := range r.activeCmds {
		cmds = append(cmds, cmd)
	}
	r.mu.Unlock()

	var firstErr error
	for _, cmd := range cmds {
		if err := r.terminateProcessGroup(cmd, 1500*time.Millisecond); err != nil && firstErr == nil {
			firstErr = err
		}
	}

	return firstErr
}

func (r *Runner) trackCommand(cmd *exec.Cmd) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return fmt.Errorf("runner is closed")
	}
	r.activeCmds[cmd] = struct{}{}
	return nil
}

func (r *Runner) untrackCommand(cmd *exec.Cmd) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.activeCmds, cmd)
}

func (r *Runner) terminateProcessGroup(cmd *exec.Cmd, graceTimeout time.Duration) error {
	if cmd == nil {
		return nil
	}
	err := terminateCommand(cmd, graceTimeout)
	if err != nil {
		logger.Logger.Error("Failed to terminate simulator process", "error", err)
		return err
	}
	return nil
}

func (r *Runner) applyProtocolConfig(req *SimulationRequest, proto *Protocol) error {
	if req.CustomAuthCfg == nil {
		req.CustomAuthCfg = make(map[string]interface{})
	}

	limits := make(map[string]interface{})
	for k, v := range proto.Features {
		switch k {
		case "max_contract_size", "max_contract_data_size", "max_instruction_limit":
			limits[k] = v
		}
	}

	if len(limits) > 0 {
		req.CustomAuthCfg["protocol_limits"] = limits
	}

	if opcodes, ok := proto.Features["supported_opcodes"].([]string); ok {
		req.CustomAuthCfg["supported_opcodes"] = opcodes
	}

	if calib, ok := proto.Features["resource_calibration"].(*ResourceCalibration); ok {
		req.ResourceCalibration = calib
	}

	return nil
}

// simulatorEnv builds the environment variable list for the simulator subprocess.
// It inherits the current process environment and ensures that RUST_LOG is set
// to match ERST_LOG_LEVEL so both the Go and Rust sides honour the same level.
func simulatorEnv() []string {
	env := os.Environ()

	erstLevel := os.Getenv("ERST_LOG_LEVEL")
	if erstLevel == "" {
		return env
	}

	rustFilter := logger.RustLogFilter(erstLevel)

	// Replace an existing RUST_LOG entry or append a new one.
	found := false
	for i, kv := range env {
		if len(kv) > 9 && kv[:9] == "RUST_LOG=" {
			env[i] = "RUST_LOG=" + rustFilter
			found = true
			break
		}
	}
	if !found {
		env = append(env, "RUST_LOG="+rustFilter)
	}

	return env
}
