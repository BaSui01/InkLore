package infrastructure

import (
	"testing"

	d "InkLore/internal/llm/domain"
)

func TestGatewayCandidatesSupportsSingleChannelMultiProtocolWithoutDuplicateKeys(t *testing.T) {
	chID := "11111111-1111-4111-8111-111111111111"
	keyOpenAI := "22222222-2222-4222-8222-222222222222"
	keyResponses := "33333333-3333-4333-8333-333333333333"
	in := d.AdmissionRequest{
		TenantID:     "44444444-4444-4444-8444-444444444444",
		InvocationID: "55555555-5555-4555-8555-555555555555",
		ModelID:      "66666666-6666-4666-8666-666666666666",
		Attempt:      1,
		Candidates: []d.Selection{
			{
				ChannelID:          chID,
				KeyID:              keyOpenAI,
				Protocol:           d.ProtocolOpenAI,
				ChannelPriority:    1,
				ChannelWeight:      50,
				KeyWeight:          100,
				ChannelRPM:         600,
				KeyRPM:             300,
				ChannelConcurrency: 20,
				KeyConcurrency:     10,
			},
			{
				ChannelID:          chID,
				KeyID:              keyResponses,
				Protocol:           d.ProtocolResponses,
				ChannelPriority:    0,
				ChannelWeight:      100,
				KeyWeight:          100,
				ChannelRPM:         600,
				KeyRPM:             300,
				ChannelConcurrency: 20,
				KeyConcurrency:     10,
			},
		},
		KeyVersions: map[string]string{
			keyOpenAI:    "v1",
			keyResponses: "v1",
		},
	}

	keys, groups, err := gatewayCandidates(in, "77777777-7777-4777-8777-777777777777")
	if err != nil {
		t.Fatalf("gatewayCandidates returned unexpected error: %v", err)
	}
	if len(groups) != 2 {
		t.Fatalf("got %d protocol groups, want 2", len(groups))
	}
	// Channel keys (state, rpm, leases) must appear only once in KEYS even across 2 protocol groups.
	seenRedisKeys := make(map[string]bool, len(keys))
	for _, k := range keys {
		if seenRedisKeys[k] {
			t.Fatalf("duplicate Redis key emitted: %s", k)
		}
		seenRedisKeys[k] = true
	}
	// Priority 0 (responses) must precede priority 1 (openai) and share identical channel key indices.
	if groups[0].Priority != 0 || groups[1].Priority != 1 {
		t.Fatalf("unexpected group ordering: %+v", groups)
	}
	if groups[0].State != groups[1].State || groups[0].RPMKey != groups[1].RPMKey || groups[0].LeaseKey != groups[1].LeaseKey {
		t.Fatalf("protocol groups on same channel should share channel Redis keys: %+v", groups)
	}
}
