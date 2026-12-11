package domain

import (
	"bufio"
	"context"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"testing"
)

type stubHTTPStatusErr struct {
	status int
	code   string
	reason string
}

func (e stubHTTPStatusErr) Error() string               { return e.reason }
func (e stubHTTPStatusErr) ProviderHTTPStatus() int     { return e.status }
func (e stubHTTPStatusErr) ProviderErrorCode() string   { return e.code }
func (e stubHTTPStatusErr) ProviderErrorReason() string { return e.reason }

func TestClassifyUpstreamBreakerError_Scopes(t *testing.T) {
	cases := []struct {
		name        string
		err         error
		wantScope   BreakerScope
		wantOutcome string
	}{
		{
			name:        "nil_error",
			err:         nil,
			wantScope:   BreakerScopeNone,
			wantOutcome: OutcomeNeutral,
		},
		{
			name:        "caller_canceled",
			err:         context.Canceled,
			wantScope:   BreakerScopeNone,
			wantOutcome: OutcomeNeutral,
		},
		{
			name:        "server_500_scopes_to_model_channel_key",
			err:         stubHTTPStatusErr{status: http.StatusInternalServerError, reason: "upstream model error"},
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeServiceFailure,
		},
		{
			name:        "rate_limit_429_scopes_to_model_channel_key",
			err:         stubHTTPStatusErr{status: http.StatusTooManyRequests, code: "rate_limit_exceeded", reason: "too many requests"},
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeRateLimited,
		},
		{
			name:        "usage_missing_scopes_to_model_channel_key",
			err:         ErrUsageMissing,
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeServiceFailure,
		},
		{
			name:        "deadline_exceeded_scopes_to_model_channel_key",
			err:         context.DeadlineExceeded,
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeServiceFailure,
		},
		{
			name:        "payment_required_402_scopes_to_key",
			err:         stubHTTPStatusErr{status: http.StatusPaymentRequired, reason: "payment required"},
			wantScope:   BreakerScopeKey,
			wantOutcome: OutcomeKeyUnavailable,
		},
		{
			name:        "insufficient_quota_429_scopes_to_key",
			err:         stubHTTPStatusErr{status: http.StatusTooManyRequests, code: "insufficient_quota", reason: "You exceeded your current quota"},
			wantScope:   BreakerScopeKey,
			wantOutcome: OutcomeKeyUnavailable,
		},
		{
			name:        "insufficient_balance_chinese_scopes_to_key",
			err:         stubHTTPStatusErr{status: http.StatusForbidden, reason: "当前密钥余额不足，请充值"},
			wantScope:   BreakerScopeKey,
			wantOutcome: OutcomeKeyUnavailable,
		},
		{
			name:        "unauthorized_401_scopes_to_key",
			err:         stubHTTPStatusErr{status: http.StatusUnauthorized, reason: "invalid api key"},
			wantScope:   BreakerScopeKey,
			wantOutcome: OutcomeCredentialInvalid,
		},
		{
			name:        "forbidden_403_scopes_to_key",
			err:         stubHTTPStatusErr{status: http.StatusForbidden, reason: "access denied"},
			wantScope:   BreakerScopeKey,
			wantOutcome: OutcomeCredentialInvalid,
		},
		{
			name:        "dns_error_scopes_to_base_url",
			err:         &net.DNSError{Err: "no such host", Name: "gateway.example.com", IsNotFound: true},
			wantScope:   BreakerScopeBaseURL,
			wantOutcome: OutcomeBaseURLUnavailable,
		},
		{
			name:        "dial_connection_refused_scopes_to_base_url",
			err:         &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")},
			wantScope:   BreakerScopeBaseURL,
			wantOutcome: OutcomeBaseURLUnavailable,
		},
		{
			name:        "tls_unknown_authority_scopes_to_base_url",
			err:         x509.UnknownAuthorityError{},
			wantScope:   BreakerScopeBaseURL,
			wantOutcome: OutcomeBaseURLUnavailable,
		},
		{
			name:        "cloudflare_origin_522_scopes_to_base_url",
			err:         stubHTTPStatusErr{status: 522, reason: "connection timed out"},
			wantScope:   BreakerScopeBaseURL,
			wantOutcome: OutcomeBaseURLUnavailable,
		},
		{
			name:        "forbidden_403_model_permission_does_not_kill_key",
			err:         stubHTTPStatusErr{status: http.StatusForbidden, reason: "Your key does not have permission for model o3"},
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeServiceFailure,
		},
		{
			name:        "gemini_per_model_429_quota_exceeded_scopes_to_model_key",
			err:         stubHTTPStatusErr{status: http.StatusTooManyRequests, code: "RESOURCE_EXHAUSTED", reason: "Quota exceeded for quota metric 'GenerateContent requests'"},
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeRateLimited,
		},
		{
			name:        "bad_request_400_is_neutral_client_rejected",
			err:         stubHTTPStatusErr{status: http.StatusBadRequest, reason: "invalid temperature"},
			wantScope:   BreakerScopeNone,
			wantOutcome: OutcomeNeutral,
		},
		{
			name:        "unexpected_eof_scopes_to_model_channel_key",
			err:         io.ErrUnexpectedEOF,
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeServiceFailure,
		},
		{
			name:        "bufio_too_long_scopes_to_model_channel_key",
			err:         bufio.ErrTooLong,
			wantScope:   BreakerScopeModelKey,
			wantOutcome: OutcomeServiceFailure,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ClassifyUpstreamBreakerError(tc.err)
			if got.Scope != tc.wantScope || got.OutcomeKind != tc.wantOutcome {
				t.Fatalf("got (%s, %s), want (%s, %s)", got.Scope, got.OutcomeKind, tc.wantScope, tc.wantOutcome)
			}
			if tc.name == "bad_request_400_is_neutral_client_rejected" && !got.ClientRejected {
				t.Fatalf("expected ClientRejected=true for 400 bad request")
			}
		})
	}
}

func TestNormalizeBreakerBaseURL(t *testing.T) {
	if got := NormalizeBreakerBaseURL(" https://AI.Basui.ONLINE/v1/?key=secret#frag "); got != "https://ai.basui.online/v1" {
		t.Fatalf("unexpected normalized base url: %q", got)
	}
	if got := NormalizeBreakerBaseURL("https://api.openai.com:443/v1"); got != "https://api.openai.com/v1" {
		t.Fatalf("expected default port :443 to be stripped, got %q", got)
	}
	if got := NormalizeBreakerBaseURL("  "); got != "" {
		t.Fatalf("expected empty normalized base url, got %q", got)
	}
}
