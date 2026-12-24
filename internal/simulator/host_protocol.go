// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"fmt"
	"regexp"
	"strconv"

	"github.com/dotandev/hintents/internal/errors"
	"github.com/dotandev/hintents/internal/ipc"
)

// HostProtocolVersion is the Soroban ledger protocol the bundled erst-sim
// runs. It must match the major version of soroban-env-host pinned in
// simulator/Cargo.toml: a host runs exactly its own ledger protocol and any
// contract built for that protocol or an older one.
const HostProtocolVersion uint32 = 30

// contractTooNewPattern matches the host's diagnostic for a contract built
// for a newer protocol than it supports. The diagnostic data carries the
// contract's protocol right after the message, e.g.
// ["contract protocol number is newer than host", 31].
var contractTooNewPattern = regexp.MustCompile(`contract protocol number is newer than host(?:\\*"?\s*,\s*(\d+))?`)

// contractProtocolTooNew reports whether a simulator error is the host
// refusing a contract built for a newer protocol, and which protocol that
// contract needs (0 if the diagnostic did not say).
func contractProtocolTooNew(message string) (uint32, bool) {
	m := contractTooNewPattern.FindStringSubmatch(message)
	if m == nil {
		return 0, false
	}
	if m[1] == "" {
		return 0, true
	}
	v, err := strconv.ParseUint(m[1], 10, 32)
	if err != nil {
		return 0, true
	}
	return uint32(v), true
}

// classifySimulatorError turns a simulator error payload into an ErstError,
// replacing the host's terse "contract protocol number is newer than host"
// with what the user has to do about it. When the simulator sent a structured
// `host_error` block, classification uses it instead of matching the text.
func classifySimulatorError(
	code, message string,
	hostErr ...*errors.HostError,
) *errors.ErstError {
	if needed, ok := contractProtocolTooNew(message); ok {
		need := "a newer protocol"
		if needed > 0 {
			need = fmt.Sprintf("Soroban protocol %d", needed)
		}
		return errors.NewSimError(errors.CodeSimProtoUnsup, fmt.Errorf(
			"the contract was built for %s, but this erst-sim runs soroban-env-host %d "+
				"(protocol %d) and cannot execute it; upgrade erst-sim to a build on a "+
				"soroban-env-host that supports it (point ERST_SIM_PATH at it): %s",
			need, HostProtocolVersion, HostProtocolVersion, message,
		))
	}
	classified := (&ipc.Error{Code: code, Message: message}).ToErstError()
	if len(hostErr) > 0 && hostErr[0] != nil {
		classified.Code = hostErr[0].Classify()
	}
	return classified
}
