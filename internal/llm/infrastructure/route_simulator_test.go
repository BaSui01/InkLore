package infrastructure

import (
	"errors"
	"net/http"
	"testing"
)

type fakeStatusError int

func (e fakeStatusError) Error() string           { return "upstream error" }
func (e fakeStatusError) ProviderHTTPStatus() int { return int(e) }

func TestProviderRouter_BreakerSnapshotAndReset(t *testing.T) {
	router := NewProviderRouter()
	target := upstreamTarget{
		channel:     "primary-openai",
		channelUUID: "11111111-1111-4111-8111-111111111111",
		keyUUID:     "22222222-2222-4222-8222-222222222222",
	}

	// Two 500s do not trip threshold (3).
	router.recordUpstream(target, fakeStatusError(http.StatusInternalServerError))
	router.recordUpstream(target, fakeStatusError(http.StatusTooManyRequests))
	snaps := router.BreakerSnapshot()
	if len(snaps) != 1 || snaps[0].OpenKeys != 0 || snaps[0].TripsTotal != 0 {
		t.Fatalf("expected breaker still closed after 2 errors, got %+v", snaps)
	}

	// Third failure trips breaker.
	router.recordUpstream(target, fakeStatusError(http.StatusBadGateway))
	snaps = router.BreakerSnapshot()
	if len(snaps) != 1 || snaps[0].Keys != 1 || snaps[0].OpenKeys != 1 || snaps[0].TripsTotal != 1 {
		t.Fatalf("expected breaker open with 1 trip after 3 errors, got %+v", snaps)
	}

	// Non-breaker error does not trip secondary key.
	target2 := upstreamTarget{
		channel:     "primary-openai",
		channelUUID: "11111111-1111-4111-8111-111111111111",
		keyUUID:     "33333333-3333-4333-8333-333333333333",
	}
	router.recordUpstream(target2, errors.New("client bad request"))
	snaps = router.BreakerSnapshot()
	if snaps[0].OpenKeys != 1 || snaps[0].Keys != 2 {
		t.Fatalf("expected second key closed, got %+v", snaps[0])
	}

	// Success resets first key while preserving cumulative TripsTotal.
	router.recordUpstream(target, nil)
	snaps = router.BreakerSnapshot()
	if snaps[0].OpenKeys != 0 || snaps[0].TripsTotal != 1 {
		t.Fatalf("expected open keys reset to 0 with TripsTotal preserved, got %+v", snaps[0])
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
