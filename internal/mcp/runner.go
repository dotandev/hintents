// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package mcp

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"time"
)

// DefaultMaxOutputBytes caps how much of a command's output is returned to
// the client. Model context windows are finite; a full trace dump is rarely
// useful to an agent and can crowd out the rest of the conversation.
const DefaultMaxOutputBytes = 96 * 1024

// Output is what a tool invocation printed.
type Output struct {
	Stdout string
	Stderr string
}

// ExitError reports a command that ran but exited non-zero.
type ExitError struct {
	Code int
}

func (e *ExitError) Error() string { return fmt.Sprintf("exit status %d", e.Code) }

// Runner executes an erst subcommand.
type Runner interface {
	Run(ctx context.Context, args []string) (Output, error)
}

// ExecRunner runs erst subcommands as child processes of the given binary.
//
// Each tool call gets a fresh process. erst's commands keep their flag values
// in package-level variables, so re-entering them in-process would leak state
// from one call into the next; a child process is the only safe isolation.
type ExecRunner struct {
	// Binary is the erst executable to run.
	Binary string
	// Timeout bounds each invocation. Zero means no timeout.
	Timeout time.Duration
	// MaxOutputBytes caps stdout and stderr independently. Zero uses
	// DefaultMaxOutputBytes.
	MaxOutputBytes int
}

// Run implements Runner.
func (r *ExecRunner) Run(ctx context.Context, args []string) (Output, error) {
	if r.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, r.Timeout)
		defer cancel()
	}

	limit := r.MaxOutputBytes
	if limit <= 0 {
		limit = DefaultMaxOutputBytes
	}

	cmd := exec.CommandContext(ctx, r.Binary, args...)
	cmd.Stdin = nil
	// Plain output: no ANSI colour, no interactive prompts, no update banner.
	cmd.Env = append(os.Environ(),
		"NO_COLOR=1",
		"TERM=dumb",
		"CI=1",
		"ERST_MCP=1",
	)

	stdout := &cappedBuffer{limit: limit}
	stderr := &cappedBuffer{limit: limit}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	err := cmd.Run()
	out := Output{Stdout: stdout.String(), Stderr: stderr.String()}

	if ctx.Err() == context.DeadlineExceeded {
		return out, fmt.Errorf("erst timed out after %s", r.Timeout)
	}
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return out, &ExitError{Code: exitErr.ExitCode()}
		}
		return out, err
	}
	return out, nil
}

// cappedBuffer keeps the first limit bytes written to it and records whether
// anything was dropped.
type cappedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated int
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	room := c.limit - c.buf.Len()
	if room <= 0 {
		c.truncated += len(p)
		return len(p), nil
	}
	if len(p) > room {
		c.buf.Write(p[:room])
		c.truncated += len(p) - room
		return len(p), nil
	}
	c.buf.Write(p)
	return len(p), nil
}

func (c *cappedBuffer) String() string {
	if c.truncated == 0 {
		return c.buf.String()
	}
	return fmt.Sprintf("%s\n... [truncated %d bytes]", c.buf.String(), c.truncated)
}
