// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"fmt"

	"github.com/dotandev/hintents/internal/errors"
)

// SimulationRequestBuilder provides a fluent interface for building SimulationRequest objects.
// It uses the builder pattern to make request construction more readable and less error-prone.
//
// Example usage:
//
//	req, err := NewSimulationRequestBuilder().
//		WithEnvelopeXDR("AAAAAgAAAA...").
//		WithResultMetaXDR("AAAAAQAAA...").
//		WithLedgerEntry("a2V5MQ==", "dmFsdWUx").
//		Build()
type SimulationRequestBuilder struct {
	envelopeXdr               string
	resultMetaXdr             string
	ledgerEntries             map[string]string
	restorePreamble           map[string]interface{}
	mockBaseFee               *uint32
	resourceFeeConfig         *ResourceFeeConfig
	enableOptimizationAdvisor bool
	enableAssetSafety         bool
	errors                    []string
}

// NewSimulationRequestBuilder creates a new builder instance.
func NewSimulationRequestBuilder() *SimulationRequestBuilder {
	return &SimulationRequestBuilder{
		ledgerEntries: make(map[string]string),
		errors:        make([]string, 0),
	}
}

// WithEnvelopeXDR sets the XDR encoded TransactionEnvelope.
// This is a required field for simulation.
func (b *SimulationRequestBuilder) WithEnvelopeXDR(xdr string) *SimulationRequestBuilder {
	b.envelopeXdr = xdr
	return b
}

// WithResultMetaXDR sets the XDR encoded TransactionResultMeta.
// This contains historical data needed for replay.
func (b *SimulationRequestBuilder) WithResultMetaXDR(xdr string) *SimulationRequestBuilder {
	b.resultMetaXdr = xdr
	return b
}

// WithLedgerEntry adds a single ledger entry to the snapshot.
// The key and value should both be valid base64-encoded XDR strings.
// Malformed base64 entries are caught at build time rather than during simulation.
func (b *SimulationRequestBuilder) WithLedgerEntry(key, value string) *SimulationRequestBuilder {
	if key == "" {
		b.errors = append(b.errors, "ledger entry key cannot be empty")
		return b
	}
	if value == "" {
		b.errors = append(b.errors, fmt.Sprintf("ledger entry value for key '%s' cannot be empty", key))
		return b
	}
	if !isValidBase64(key) {
		b.errors = append(b.errors, fmt.Sprintf("ledger entry key '%s' is not valid base64", key))
		return b
	}
	if !isValidBase64(value) {
		b.errors = append(b.errors, fmt.Sprintf("ledger entry value for key '%s' is not valid base64", key))
		return b
	}
	b.ledgerEntries[key] = value
	return b
}

// WithLedgerEntries sets multiple ledger entries at once.
// This replaces any previously set ledger entries.
// Each key and value must be valid base64-encoded XDR.
func (b *SimulationRequestBuilder) WithLedgerEntries(entries map[string]string) *SimulationRequestBuilder {
	if entries == nil {
		b.ledgerEntries = make(map[string]string)
		return b
	}

	// Validate entries
	for key, value := range entries {
		if key == "" {
			b.errors = append(b.errors, "ledger entry key cannot be empty")
			continue
		}
		if value == "" {
			b.errors = append(b.errors, fmt.Sprintf("ledger entry value for key '%s' cannot be empty", key))
			continue
		}
		if !isValidBase64(key) {
			b.errors = append(b.errors, fmt.Sprintf("ledger entry key '%s' is not valid base64", key))
			continue
		}
		if !isValidBase64(value) {
			b.errors = append(b.errors, fmt.Sprintf("ledger entry value for key '%s' is not valid base64", key))
			continue
		}
	}

	b.ledgerEntries = entries
	return b
}

// WithRestorePreamble sets restore preamble data for state restoration operations.
func (b *SimulationRequestBuilder) WithRestorePreamble(preamble map[string]interface{}) *SimulationRequestBuilder {
	b.restorePreamble = preamble
	return b
}

// WithMockBaseFee sets a custom baseline inclusion fee (in stroops) used for local fee sufficiency checks.
func (b *SimulationRequestBuilder) WithMockBaseFee(baseFee uint32) *SimulationRequestBuilder {
	b.mockBaseFee = &baseFee
	return b
}

// WithResourceFeeConfig enables the Soroban resource fee check using the given
// network fee configuration (see NewResourceFeeConfig).
func (b *SimulationRequestBuilder) WithResourceFeeConfig(cfg *ResourceFeeConfig) *SimulationRequestBuilder {
	b.resourceFeeConfig = cfg
	return b
}

// WithOptimizationAdvisor enables the gas optimization advisor for the simulation.
func (b *SimulationRequestBuilder) WithOptimizationAdvisor(enable bool) *SimulationRequestBuilder {
	b.enableOptimizationAdvisor = enable
	return b
}

// WithAssetSafety enables Move-level asset tracking.
func (b *SimulationRequestBuilder) WithAssetSafety(enable bool) *SimulationRequestBuilder {
	b.enableAssetSafety = enable
	return b
}

// Build constructs and validates the final SimulationRequest.
// Returns an error if required fields are missing or validation fails.
func (b *SimulationRequestBuilder) Build() (req *SimulationRequest, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic in SimulationRequestBuilder.Build: %v", r)
		}
	}()

	// Check for any errors collected during building
	if len(b.errors) > 0 {
		return nil, errors.WrapValidationError(fmt.Sprintf("%v", b.errors))
	}

	// Validate required fields
	if b.envelopeXdr == "" {
		return nil, errors.WrapValidationError("envelope XDR is required")
	}

	if b.resultMetaXdr == "" {
		return nil, errors.WrapValidationError("result meta XDR is required")
	}

	// Build the request
	req = &SimulationRequest{
		EnvelopeXdr:   b.envelopeXdr,
		ResultMetaXdr: b.resultMetaXdr,
	}

	req.LedgerEntries = b.ledgerEntries

	// Only set restore preamble if present
	if b.restorePreamble != nil {
		req.RestorePreamble = b.restorePreamble
	}

	if b.mockBaseFee != nil {
		req.MockBaseFee = b.mockBaseFee
	}

	if b.resourceFeeConfig != nil {
		req.ResourceFeeConfig = b.resourceFeeConfig
	}

	req.EnableOptimizationAdvisor = b.enableOptimizationAdvisor
	req.EnableAssetSafety = b.enableAssetSafety

	return req, nil
}

// MustBuild is like Build but panics if there's an error.
// Use this only when you're certain the request is valid (e.g., in tests with known good data).
func (b *SimulationRequestBuilder) MustBuild() *SimulationRequest {
	req, err := b.Build()
	if err != nil {
		panic(fmt.Sprintf("failed to build simulation request: %v", err))
	}
	return req
}

// Reset clears all fields and errors, allowing the builder to be reused.
func (b *SimulationRequestBuilder) Reset() *SimulationRequestBuilder {
	b.envelopeXdr = ""
	b.resultMetaXdr = ""
	b.ledgerEntries = make(map[string]string)
	b.restorePreamble = nil
	b.mockBaseFee = nil
	b.resourceFeeConfig = nil
	b.enableOptimizationAdvisor = false
	b.errors = make([]string, 0)
	return b
}
