package infrastructure

import (
	"errors"
	"net"
	"net/http"
	"testing"
)

type fakeStatusError struct {
	status int
	reason string
}

func (e fakeStatusError) Error() string {
	if e.reason != "" {
		return e.reason
	}
	return "upstream error"
}
func (e fakeStatusError) ProviderHTTPStatus() int     { return e.status }
func (e fakeStatusError) ProviderErrorCode() string   { return "" }
func (e fakeStatusError) ProviderErrorReason() string { return e.reason }

func TestProviderRouter_BreakerSnapshotAndReset(t *testing.T) {
	router := NewProviderRouter()
	ch1 := "11111111-1111-4111-8111-111111111111"
	ch2 := "44444444-4444-4444-8444-444444444444"
	key1 := "22222222-2222-4222-8222-222222222222"
	key2 := "33333333-3333-4333-8333-333333333333"
	targetModelA := upstreamTarget{
		channel:     "primary-openai",
		channelUUID: ch1,
		keyUUID:     key1,
		model:       "gpt-4o",
		baseURL:     "https://gw1.example.com/v1",
	}
	targetModelB := upstreamTarget{
		channel:     "primary-openai",
		channelUUID: ch1,
		keyUUID:     key1,
		model:       "claude-3-7-sonnet",
		baseURL:     "https://gw1.example.com/v1",
	}

	// 1. Two 500/429s do not trip threshold (3).
	router.recordUpstream(targetModelA, fakeStatusError{status: http.StatusInternalServerError})
	router.recordUpstream(targetModelA, fakeStatusError{status: http.StatusTooManyRequests})
	snaps := router.BreakerSnapshot()
	if len(snaps) != 1 || snaps[0].OpenKeys != 0 || snaps[0].OpenModels != 0 || snaps[0].TripsTotal != 0 {
		t.Fatalf("expected breaker still closed after 2 errors, got %+v", snaps)
	}

	// 2. Third failure on model A trips ONLY (modelA, ch1, key1), NOT key1 globally or modelB.
	router.recordUpstream(targetModelA, fakeStatusError{status: http.StatusBadGateway})
	snaps = router.BreakerSnapshot()
	if len(snaps) != 1 || snaps[0].Keys != 1 || snaps[0].OpenModels != 1 || snaps[0].OpenKeys != 0 || snaps[0].Scope != "model_key" || snaps[0].TripsTotal != 1 {
		t.Fatalf("expected model_key breaker open with OpenKeys=0 after 3 model errors, got %+v", snaps)
	}
	if !router.IsCandidateBreakerOpen("gpt-4o", "gpt-4o", ch1, key1, targetModelA.baseURL) {
		t.Fatal("expected gpt-4o candidate breaker open")
	}
	if router.IsCandidateBreakerOpen("claude-3-7-sonnet", "claude-3-7-sonnet", ch1, key1, targetModelB.baseURL) {
		t.Fatal("model-level failure must NOT trip other models on the same channel and key")
	}

	// 3. Non-breaker error does not trip secondary key.
	targetKey2 := upstreamTarget{
		channel:     "primary-openai",
		channelUUID: ch1,
		keyUUID:     key2,
		model:       "gpt-4o",
		baseURL:     "https://gw1.example.com/v1",
	}
	router.recordUpstream(targetKey2, errors.New("client bad request"))
	snaps = router.BreakerSnapshot()
	if snaps[0].OpenKeys != 0 || snaps[0].Keys != 2 || snaps[0].OpenModels != 1 {
		t.Fatalf("expected key2 closed and key-level OpenKeys=0, got %+v", snaps[0])
	}

	// 4. Success on model A resets model A breaker while preserving cumulative TripsTotal.
	router.recordUpstream(targetModelA, nil)
	snaps = router.BreakerSnapshot()
	if snaps[0].OpenModels != 0 || snaps[0].OpenKeys != 0 || snaps[0].TripsTotal != 1 {
		t.Fatalf("expected open models reset to 0 with TripsTotal preserved, got %+v", snaps[0])
	}

	// 5. Key exhaustion (402 / insufficient balance) immediately trips the entire key across ALL models,
	//    while leaving key2 on the same channel healthy.
	router.recordUpstream(targetModelA, fakeStatusError{status: http.StatusPaymentRequired, reason: "insufficient_balance"})
	if !router.IsCandidateBreakerOpen("gpt-4o", "gpt-4o", ch1, key1, targetModelA.baseURL) {
		t.Fatal("expected gpt-4o blocked when key1 exhausted")
	}
	if !router.IsCandidateBreakerOpen("claude-3-7-sonnet", "claude-3-7-sonnet", ch1, key1, targetModelB.baseURL) {
		t.Fatal("expected claude-3-7-sonnet also blocked when entire key1 is out of balance")
	}
	if router.IsCandidateBreakerOpen("gpt-4o", "gpt-4o", ch1, key2, targetKey2.baseURL) {
		t.Fatal("key1 exhaustion must not block key2")
	}
	snaps = router.BreakerSnapshot()
	if snaps[0].OpenKeys != 1 || snaps[0].Scope != "key" {
		t.Fatalf("expected OpenKeys=1 and scope=key, got %+v", snaps[0])
	}
	router.recordUpstream(targetModelA, nil)

	// 6. BaseURL transport outage (3 dial/connection refused failures) trips the entire BaseURL
	//    across sibling channels using the same BaseURL, while different BaseURL stays healthy.
	sharedPeer := upstreamTarget{
		channel:     "secondary-gw1",
		channelUUID: ch2,
		keyUUID:     key2,
		model:       "gemini-2.5-pro",
		baseURL:     "https://gw1.example.com/v1/",
	}
	dialErr := &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}
	for i := 0; i < 3; i++ {
		router.recordUpstream(targetModelA, dialErr)
	}
	if !router.IsCandidateBreakerOpen("gemini-2.5-pro", "gemini-2.5-pro", sharedPeer.channelUUID, sharedPeer.keyUUID, sharedPeer.baseURL) {
		t.Fatal("expected BaseURL outage to block sibling channel sharing the same normalized baseURL")
	}
	if router.IsCandidateBreakerOpen("gemini-2.5-pro", "gemini-2.5-pro", "55555555-5555-4555-8555-555555555555", key2, "https://gw2.example.com/v1") {
		t.Fatal("BaseURL outage must not block channels on a different BaseURL")
	}
	snaps = router.BreakerSnapshot()
	if !snaps[0].BaseURLOpen || snaps[0].Scope != "base_url" {
		t.Fatalf("expected BaseURLOpen=true and scope=base_url, got %+v", snaps[0])
	}
}

func TestEvaluateRouteSkipReason(t *testing.T) {
	trueVal := true
	falseVal := false

	cases := []struct {
		name        string
		policyOn    *bool
		modelOn     bool
		provOn      bool
		hasCaps     bool
		bindingOn   bool
		channelOn   bool
		protocol    string
		hasKey      bool
		keyOn       *bool
		keyHealth   string
		hasFP       bool
		breakerOpen bool
		want        string
	}{
		{"policy_disabled", &falseVal, true, true, true, true, true, "openai", true, &trueVal, "healthy", true, false, "policy_disabled"},
		{"provider_disabled", &trueVal, true, false, true, true, true, "openai", true, &trueVal, "healthy", true, false, "provider_disabled"},
		{"model_disabled", &trueVal, false, true, true, true, true, "openai", true, &trueVal, "healthy", true, false, "model_disabled"},
		{"missing_caps", &trueVal, true, true, false, true, true, "openai", true, &trueVal, "healthy", true, false, "missing_required_capabilities"},
		{"binding_disabled", &trueVal, true, true, true, false, true, "openai", true, &trueVal, "healthy", true, false, "channel_model_disabled"},
		{"channel_disabled", &trueVal, true, true, true, true, false, "openai", true, &trueVal, "healthy", true, false, "channel_disabled"},
		{"invalid_protocol", &trueVal, true, true, true, true, true, "ollama", true, &trueVal, "healthy", true, false, "invalid_channel_protocol"},
		{"no_key", &trueVal, true, true, true, true, true, "openai", false, nil, "", false, false, "no_channel_key"},
		{"key_disabled", &trueVal, true, true, true, true, true, "openai", true, &falseVal, "healthy", true, false, "key_disabled"},
		{"missing_fp", &trueVal, true, true, true, true, true, "openai", true, &trueVal, "healthy", false, false, "key_missing_fingerprint"},
		{"key_invalid", &trueVal, true, true, true, true, true, "openai", true, &trueVal, "invalid", true, false, "key_invalid"},
		{"breaker_open", &trueVal, true, true, true, true, true, "openai", true, &trueVal, "healthy", true, true, "channel_breaker_open"},
		{"eligible", &trueVal, true, true, true, true, true, "anthropic", true, &trueVal, "healthy", true, false, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := evaluateRouteSkipReason(tc.policyOn, tc.modelOn, tc.provOn, tc.hasCaps, tc.bindingOn, tc.channelOn, tc.protocol, tc.hasKey, tc.keyOn, tc.keyHealth, tc.hasFP, tc.breakerOpen)
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}
