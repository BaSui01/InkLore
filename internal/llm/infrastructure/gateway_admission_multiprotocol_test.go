package infrastructure

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	d "InkLore/internal/llm/domain"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

type stubRecoveryProbe struct{}

func (stubRecoveryProbe) AdmissionRecovery(context.Context, string) (d.RecoverySnapshot, error) {
	return d.RecoverySnapshot{}, nil
}

type stubKeyHealth struct {
	invalidated []string
}

func (h *stubKeyHealth) InvalidateCredential(_ context.Context, _, keyID, _ string) error {
	h.invalidated = append(h.invalidated, keyID)
	return nil
}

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
				BaseURL:            "https://gw.example.com/v1/",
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
				BaseURL:            "https://gw.example.com/v1",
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
	// Channel & BaseURL keys must appear only once in KEYS even across 2 protocol groups.
	seenRedisKeys := make(map[string]bool, len(keys))
	for _, k := range keys {
		if seenRedisKeys[k] {
			t.Fatalf("duplicate Redis key emitted: %s", k)
		}
		seenRedisKeys[k] = true
	}
	// Priority 0 (responses) must precede priority 1 (openai) and share identical channel & base_url key indices.
	if groups[0].Priority != 0 || groups[1].Priority != 1 {
		t.Fatalf("unexpected group ordering: %+v", groups)
	}
	if groups[0].State != groups[1].State || groups[0].RPMKey != groups[1].RPMKey || groups[0].LeaseKey != groups[1].LeaseKey || groups[0].BaseURLState != groups[1].BaseURLState || groups[0].BaseURLState == 0 {
		t.Fatalf("protocol groups on same channel should share channel & base_url Redis keys: %+v", groups)
	}
}

func TestGatewayCandidatesSupportsSingleKeyBoundToMultipleProtocols(t *testing.T) {
	chID := "11111111-1111-4111-8111-111111111111"
	sharedKey := "22222222-2222-4222-8222-222222222222"
	in := d.AdmissionRequest{
		TenantID:     "44444444-4444-4444-8444-444444444444",
		InvocationID: "55555555-5555-4555-8555-555555555555",
		ModelID:      "66666666-6666-4666-8666-666666666666",
		Attempt:      1,
		Candidates: []d.Selection{
			{
				ChannelID:          chID,
				KeyID:              sharedKey,
				Protocol:           d.ProtocolOpenAI,
				BaseURL:            "",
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
				KeyID:              sharedKey,
				Protocol:           d.ProtocolResponses,
				BaseURL:            "https://gw.example.com/v1",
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
			sharedKey: "v1",
		},
	}

	_, groups, err := gatewayCandidates(in, "77777777-7777-4777-8777-777777777777")
	if err != nil {
		t.Fatalf("gatewayCandidates failed for single key bound to multiple protocols: %v", err)
	}
	if len(groups) != 2 || groups[0].Protocol != d.ProtocolResponses || groups[1].Protocol != d.ProtocolOpenAI {
		t.Fatalf("expected 2 protocol groups [responses, openai], got %+v", groups)
	}
	if groups[0].BaseURLState == 0 {
		t.Fatalf("expected BaseURLState to be populated for responses group")
	}
}

func TestRedisAdmission_ThreeTierBreakerIsolation(t *testing.T) {
	addr := os.Getenv("REDIS_ADDR")
	if addr == "" {
		addr = "127.0.0.1:6379"
	}
	client := redis.NewClient(&redis.Options{Addr: addr, MaxRetries: 0, DialTimeout: 500 * time.Millisecond})
	ctx := context.Background()
	if err := client.Ping(ctx).Err(); err != nil {
		t.Skipf("local redis unavailable at %s: %v", addr, err)
	}
	defer func() { _ = client.Close() }()

	tenantID := uuid.NewString()
	prefix := gatewayPrefix(tenantID)
	t.Cleanup(func() {
		var cursor uint64
		for {
			keys, next, err := client.Scan(ctx, cursor, prefix+"*", 200).Result()
			if err != nil {
				break
			}
			if len(keys) > 0 {
				_ = client.Del(ctx, keys...).Err()
			}
			cursor = next
			if cursor == 0 {
				break
			}
		}
	})

	health := &stubKeyHealth{}
	adm, err := NewRedisAdmission(GatewayRedisOptions{
		Client:    client,
		Recovery:  stubRecoveryProbe{},
		KeyHealth: health,
	})
	if err != nil {
		t.Fatal(err)
	}

	ch1 := uuid.NewString()
	ch2 := uuid.NewString()
	key1 := uuid.NewString()
	key2 := uuid.NewString()
	modelA := uuid.NewString()
	modelB := uuid.NewString()

	makeReq := func(modelID string, candidates ...d.Selection) d.AdmissionRequest {
		versions := make(map[string]string, len(candidates))
		for _, c := range candidates {
			versions[c.KeyID] = "v1"
		}
		return d.AdmissionRequest{
			TenantID:     tenantID,
			InvocationID: uuid.NewString(),
			ModelID:      modelID,
			Attempt:      1,
			Candidates:   candidates,
			KeyVersions:  versions,
		}
	}

	candCh1Key1 := d.Selection{
		ChannelID: ch1, KeyID: key1, Protocol: d.ProtocolOpenAI, BaseURL: "https://gw1.example.com/v1",
		ChannelPriority: 0, ChannelWeight: 100, KeyWeight: 100,
		ChannelRPM: 1000, KeyRPM: 1000, ChannelConcurrency: 100, KeyConcurrency: 100,
	}
	candCh1Key2 := d.Selection{
		ChannelID: ch1, KeyID: key2, Protocol: d.ProtocolOpenAI, BaseURL: "https://gw1.example.com/v1",
		ChannelPriority: 0, ChannelWeight: 100, KeyWeight: 100,
		ChannelRPM: 1000, KeyRPM: 1000, ChannelConcurrency: 100, KeyConcurrency: 100,
	}
	candCh2Key2 := d.Selection{
		ChannelID: ch2, KeyID: key2, Protocol: d.ProtocolOpenAI, BaseURL: "https://gw2.example.com/v1",
		ChannelPriority: 0, ChannelWeight: 100, KeyWeight: 100,
		ChannelRPM: 1000, KeyRPM: 1000, ChannelConcurrency: 100, KeyConcurrency: 100,
	}

	// 1. Default failure (5x OutcomeServiceFailure) on modelA trips ONLY (modelA, ch1, key1).
	for i := 0; i < 5; i++ {
		lease, err := adm.Acquire(ctx, makeReq(modelA, candCh1Key1))
		if err != nil {
			t.Fatalf("acquire attempt %d failed: %v", i+1, err)
		}
		if err := adm.Report(ctx, lease, d.ProviderOutcome{Kind: d.OutcomeServiceFailure}); err != nil {
			t.Fatal(err)
		}
		if err := adm.Release(ctx, lease); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := adm.Acquire(ctx, makeReq(modelA, candCh1Key1)); !errors.Is(err, d.ErrCapacity) {
		t.Fatalf("expected modelA open on (ch1, key1), got err=%v", err)
	}
	// Other model on the EXACT same channel, key, and base_url MUST still work.
	leaseB, err := adm.Acquire(ctx, makeReq(modelB, candCh1Key1))
	if err != nil {
		t.Fatalf("modelB should NOT be blocked when only modelA tripped: %v", err)
	}
	_ = adm.Report(ctx, leaseB, d.ProviderOutcome{Kind: d.OutcomeSuccess})
	_ = adm.Release(ctx, leaseB)

	// 2. Rate-limit (429) on modelA blocks only modelA, not modelB (after clearing or distinct key/model).
	leaseB2, err := adm.Acquire(ctx, makeReq(modelB, candCh1Key2))
	if err != nil {
		t.Fatalf("modelB acquire on key2 failed: %v", err)
	}
	if err := adm.Report(ctx, leaseB2, d.ProviderOutcome{Kind: d.OutcomeRateLimited, RetryAfterSeconds: 30}); err != nil {
		t.Fatal(err)
	}
	_ = adm.Release(ctx, leaseB2)
	if _, err := adm.Acquire(ctx, makeReq(modelB, candCh1Key2)); !errors.Is(err, d.ErrCapacity) {
		t.Fatalf("expected modelB rate-limited on (ch1, key2), got err=%v", err)
	}
	leaseAKey2, err := adm.Acquire(ctx, makeReq(modelA, candCh1Key2))
	if err != nil {
		t.Fatalf("modelA on key2 must NOT be blocked by modelB rate limit: %v", err)
	}
	_ = adm.Report(ctx, leaseAKey2, d.ProviderOutcome{Kind: d.OutcomeSuccess})
	_ = adm.Release(ctx, leaseAKey2)

	// 3. Key exhaustion (OutcomeKeyUnavailable) on (modelB, ch1, key1) trips the ENTIRE key1 across ALL models,
	//    while key2 on ch1 stays open.
	leaseKey1, err := adm.Acquire(ctx, makeReq(modelB, candCh1Key1))
	if err != nil {
		t.Fatalf("expected key1 initially open for modelB: %v", err)
	}
	if err := adm.Report(ctx, leaseKey1, d.ProviderOutcome{Kind: d.OutcomeKeyUnavailable}); err != nil {
		t.Fatal(err)
	}
	_ = adm.Release(ctx, leaseKey1)
	if _, err := adm.Acquire(ctx, makeReq(modelB, candCh1Key1)); !errors.Is(err, d.ErrCapacity) {
		t.Fatalf("expected entire key1 blocked after OutcomeKeyUnavailable, got err=%v", err)
	}
	if leaseOk, err := adm.Acquire(ctx, makeReq(modelA, candCh1Key2)); err != nil {
		t.Fatalf("expected key2 still eligible after key1 exhaustion: %v", err)
	} else {
		_ = adm.Report(ctx, leaseOk, d.ProviderOutcome{Kind: d.OutcomeSuccess})
		_ = adm.Release(ctx, leaseOk)
	}

	// 4. BaseURL outage (3x OutcomeBaseURLUnavailable on gw1) trips ALL channels sharing gw1,
	//    while ch2 on gw2 remains eligible.
	for i := 0; i < 3; i++ {
		lease, err := adm.Acquire(ctx, makeReq(modelA, candCh1Key2))
		if err != nil {
			t.Fatalf("acquire gw1 attempt %d failed: %v", i+1, err)
		}
		if err := adm.Report(ctx, lease, d.ProviderOutcome{Kind: d.OutcomeBaseURLUnavailable}); err != nil {
			t.Fatal(err)
		}
		_ = adm.Release(ctx, lease)
	}
	if _, err := adm.Acquire(ctx, makeReq(modelA, candCh1Key2)); !errors.Is(err, d.ErrCapacity) {
		t.Fatalf("expected gw1 BaseURL open across channels/models, got err=%v", err)
	}
	leaseCh2, err := adm.Acquire(ctx, makeReq(modelB, candCh2Key2))
	if err != nil {
		t.Fatalf("channel with distinct BaseURL gw2 must remain eligible: %v", err)
	}
	_ = adm.Report(ctx, leaseCh2, d.ProviderOutcome{Kind: d.OutcomeSuccess})
	_ = adm.Release(ctx, leaseCh2)
}
