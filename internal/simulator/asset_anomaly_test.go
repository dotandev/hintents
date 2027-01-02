// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

package simulator

import (
	"encoding/json"
	"testing"
)

func TestSimulationResponse_AssetAnomalyAmountBeyondInt64(t *testing.T) {
	const amount = "170141183460469231731687303715884105727"
	raw := `{"status":"success","asset_anomalies":[{"anomaly_type":"DoubleSpend","contract_id":"C","amount":"` + amount + `","message":"m"}]}`

	var resp SimulationResponse
	if err := json.Unmarshal([]byte(raw), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(resp.AssetAnomalies) != 1 || resp.AssetAnomalies[0].Amount != amount {
		t.Fatalf("unexpected anomalies: %+v", resp.AssetAnomalies)
	}
}
