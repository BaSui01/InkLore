package domain

import (
	"bufio"
	"context"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
)

// BreakerScope 描述一次上游失败应触发的熔断作用域。
type BreakerScope string

const (
	BreakerScopeNone     BreakerScope = ""
	BreakerScopeModelKey BreakerScope = "model_key"
	BreakerScopeKey      BreakerScope = "key"
	BreakerScopeBaseURL  BreakerScope = "base_url"
)

// UpstreamDetailCarrier 携带上游状态码及脱敏后的错误码/摘要。
type UpstreamDetailCarrier interface {
	HTTPStatusError
	ProviderErrorCode() string
	ProviderErrorReason() string
}

// UpstreamBreakerDecision 描述上游错误的归一化熔断裁决。
type UpstreamBreakerDecision struct {
	Scope             BreakerScope
	OutcomeKind       string
	RetryAfterSeconds int64
	ImmediateOpen     bool
	ClientRejected    bool
}

// NormalizeBreakerBaseURL 将渠道 BaseURL 归一化为稳定的熔断分组键（去掉认证信息、查询串、锚点与末尾斜杠）。
func NormalizeBreakerBaseURL(raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return strings.ToLower(trimmed)
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Host)
	if port := parsed.Port(); (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		hn := strings.ToLower(parsed.Hostname())
		if strings.Contains(hn, ":") {
			host = "[" + hn + "]"
		} else {
			host = hn
		}
	}
	path := strings.TrimRight(parsed.EscapedPath(), "/")
	return scheme + "://" + host + path
}

// ClassifyUpstreamBreakerError 统一裁决上游错误的熔断级别：
//   - 默认（5xx/429限流/超时/MissingUsage）仅熔断（模型+渠道+密钥）；
//   - 密钥欠费/余额不足/配额耗尽/401/402/403 拒绝访问才触发整把密钥熔断或失效；
//   - BaseURL 级网络/DNS/TCP/TLS 不可达或边缘源站不可达（521-526/530）才触发整个 BaseURL 熔断。
func ClassifyUpstreamBreakerError(err error) UpstreamBreakerDecision {
	if err == nil || errors.Is(err, context.Canceled) {
		return UpstreamBreakerDecision{Scope: BreakerScopeNone, OutcomeKind: OutcomeNeutral}
	}
	if errors.Is(err, ErrOutcomeUnknown) ||
		errors.Is(err, ErrSecret) || errors.Is(err, ErrPolicy) || errors.Is(err, ErrCapability) ||
		errors.Is(err, ErrVisionNotSupported) || errors.Is(err, ErrOutputTokensExceeded) ||
		errors.Is(err, ErrInputTokensExceeded) || errors.Is(err, ErrInvalid) ||
		errors.Is(err, ErrProviderNotConfigured) || errors.Is(err, ErrChannelUnavailable) {
		return UpstreamBreakerDecision{Scope: BreakerScopeNone, OutcomeKind: OutcomeNeutral}
	}
	if errors.Is(err, ErrUsageMissing) {
		return UpstreamBreakerDecision{Scope: BreakerScopeModelKey, OutcomeKind: OutcomeServiceFailure}
	}

	var detailCarrier UpstreamDetailCarrier
	var statusCarrier HTTPStatusError
	if errors.As(err, &statusCarrier) {
		code := statusCarrier.ProviderHTTPStatus()
		detail := strings.ToLower(err.Error())
		if errors.As(err, &detailCarrier) {
			if carrierDetail := strings.ToLower(strings.TrimSpace(detailCarrier.ProviderErrorCode() + " " + detailCarrier.ProviderErrorReason())); carrierDetail != "" {
				detail = carrierDetail
			}
		}
		if hasKeyBillingOrQuotaError(detail) {
			return UpstreamBreakerDecision{
				Scope:          BreakerScopeKey,
				OutcomeKind:    OutcomeKeyUnavailable,
				ImmediateOpen:  true,
				ClientRejected: true,
			}
		}
		switch code {
		case http.StatusUnauthorized:
			return UpstreamBreakerDecision{
				Scope:          BreakerScopeKey,
				OutcomeKind:    OutcomeCredentialInvalid,
				ImmediateOpen:  true,
				ClientRejected: true,
			}
		case http.StatusPaymentRequired:
			return UpstreamBreakerDecision{
				Scope:          BreakerScopeKey,
				OutcomeKind:    OutcomeKeyUnavailable,
				ImmediateOpen:  true,
				ClientRejected: true,
			}
		case http.StatusForbidden:
			if isGatewayOriginBlockMessage(detail) {
				return UpstreamBreakerDecision{
					Scope:       BreakerScopeBaseURL,
					OutcomeKind: OutcomeBaseURLUnavailable,
				}
			}
			if isModelPermissionError(detail) {
				return UpstreamBreakerDecision{
					Scope:          BreakerScopeModelKey,
					OutcomeKind:    OutcomeServiceFailure,
					ClientRejected: true,
				}
			}
			return UpstreamBreakerDecision{
				Scope:          BreakerScopeKey,
				OutcomeKind:    OutcomeCredentialInvalid,
				ImmediateOpen:  true,
				ClientRejected: true,
			}
		case http.StatusTooManyRequests:
			return UpstreamBreakerDecision{
				Scope:             BreakerScopeModelKey,
				OutcomeKind:       OutcomeRateLimited,
				RetryAfterSeconds: 30,
				ClientRejected:    true,
			}
		default:
			if hasKeyInvalidAuthError(detail) {
				return UpstreamBreakerDecision{
					Scope:          BreakerScopeKey,
					OutcomeKind:    OutcomeCredentialInvalid,
					ImmediateOpen:  true,
					ClientRejected: true,
				}
			}
			if hasBaseURLOriginStatus(code) {
				return UpstreamBreakerDecision{
					Scope:       BreakerScopeBaseURL,
					OutcomeKind: OutcomeBaseURLUnavailable,
				}
			}
			if code >= http.StatusInternalServerError {
				return UpstreamBreakerDecision{
					Scope:       BreakerScopeModelKey,
					OutcomeKind: OutcomeServiceFailure,
				}
			}
			// 其余 4xx（例如特定模型参数的 400 / 404 / 422）不扩大到整把 Key 或 BaseURL，
			// 且属上游明确拒绝的客户端请求：不触发熔断，也不按未知结果全额扣费。
			return UpstreamBreakerDecision{
				Scope:          BreakerScopeNone,
				OutcomeKind:    OutcomeNeutral,
				ClientRejected: true,
			}
		}
	}

	if isBaseURLTransportError(err) {
		return UpstreamBreakerDecision{
			Scope:       BreakerScopeBaseURL,
			OutcomeKind: OutcomeBaseURLUnavailable,
		}
	}

	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || errors.As(err, &netErr) ||
		errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, bufio.ErrTooLong) ||
		strings.Contains(err.Error(), "llm_call_failed") {
		return UpstreamBreakerDecision{
			Scope:       BreakerScopeModelKey,
			OutcomeKind: OutcomeServiceFailure,
		}
	}

	return UpstreamBreakerDecision{Scope: BreakerScopeNone, OutcomeKind: OutcomeNeutral}
}

func hasKeyBillingOrQuotaError(detail string) bool {
	if detail == "" {
		return false
	}
	keywords := []string{
		"insufficient_quota",
		"insufficient quota",
		"insufficient_balance",
		"insufficient balance",
		"insufficient_user_quota",
		"credit balance is too low",
		"credit balance",
		"quota_exhausted",
		"billing_hard_limit",
		"billing_not_active",
		"account_deactivated",
		"payment_required",
		"remain_quota",
		"余额不足",
		"欠费",
		"额度不足",
		"额度用尽",
		"arrearage",
	}
	for _, kw := range keywords {
		if strings.Contains(detail, kw) {
			return true
		}
	}
	return false
}

func isModelPermissionError(detail string) bool {
	if detail == "" {
		return false
	}
	keywords := []string{
		"does not have access",
		"does not have permission",
		"permission for model",
		"not allowed to access model",
		"model_not_found",
		"unsupported_country",
		"region not supported",
	}
	for _, kw := range keywords {
		if strings.Contains(detail, kw) {
			return true
		}
	}
	return false
}

func hasKeyInvalidAuthError(detail string) bool {
	if detail == "" {
		return false
	}
	keywords := []string{
		"invalid_api_key",
		"incorrect api key",
		"api key not valid",
		"api_key_invalid",
		"authentication_error",
		"invalid token",
		"token is expired",
		"key expired",
		"api key expired",
	}
	for _, kw := range keywords {
		if strings.Contains(detail, kw) {
			return true
		}
	}
	return false
}

func hasBaseURLOriginStatus(code int) bool {
	switch code {
	case 521, 522, 523, 525, 526, 530:
		return true
	default:
		return false
	}
}

func isGatewayOriginBlockMessage(detail string) bool {
	if detail == "" {
		return false
	}
	return strings.Contains(detail, "error 1020") ||
		strings.Contains(detail, "origin is unreachable") ||
		strings.Contains(detail, "dns resolution error")
}

func isBaseURLTransportError(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) {
		return false
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return true
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) && (opErr.Op == "dial" || opErr.Op == "connect") {
		return true
	}
	var certInvalid x509.CertificateInvalidError
	var unknownAuth x509.UnknownAuthorityError
	var hostErr x509.HostnameError
	if errors.As(err, &certInvalid) || errors.As(err, &unknownAuth) || errors.As(err, &hostErr) {
		return true
	}
	msg := strings.ToLower(err.Error())
	transportSignals := []string{
		"no such host",
		"connection refused",
		"dial tcp",
		"dial udp",
		"network is unreachable",
		"host is unreachable",
		"no route to host",
		"tls handshake timeout",
		"remote error: tls:",
		"x509:",
		"http: server gave http response to https client",
		"malformed http response",
		"server misbehaving",
		"dial tcp: lookup ",
	}
	for _, sig := range transportSignals {
		if strings.Contains(msg, sig) {
			return true
		}
	}
	return false
}
