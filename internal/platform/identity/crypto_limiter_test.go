package identity

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"

	apperrors "InkLore/internal/platform/errors"
	"InkLore/internal/platform/uow"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

func testKey(seed byte) []byte {
	return bytes.Repeat([]byte{seed}, 32)
}

func newTestCryptoService(t *testing.T) *Service {
	t.Helper()
	return &Service{
		jwtKey:  testKey('j'),
		csrfKey: testKey('c'),
		memory:  newMemoryLimiter(),
	}
}

func TestNewServiceKeyValidation(t *testing.T) {
	t.Parallel()

	mgr := &uow.Manager{}
	if _, err := New(nil, Options{JWTKey: testKey('a'), CSRFKey: testKey('b')}); err == nil {
		t.Fatalf("expected error for nil uow manager")
	}
	if _, err := New(mgr, Options{JWTKey: make([]byte, 31), CSRFKey: testKey('b')}); err == nil {
		t.Fatalf("expected error for short JWT key")
	}
	if _, err := New(mgr, Options{JWTKey: testKey('a'), CSRFKey: make([]byte, 31)}); err == nil {
		t.Fatalf("expected error for short CSRF key")
	}
	same := testKey('x')
	if _, err := New(mgr, Options{JWTKey: same, CSRFKey: same}); err == nil {
		t.Fatalf("expected error when JWT and CSRF keys are identical")
	}
}

func TestPasswordValidationAndHashing(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name    string
		pw      string
		wantErr bool
	}{
		{"empty", "", true},
		{"too_short", "12345", true},
		{"min_valid", "123456", false},
		{"utf8_chinese_valid", "密码测试123", false},
		{"max_72_bytes", strings.Repeat("a", 72), false},
		{"over_72_bytes", strings.Repeat("a", 73), true},
		{"invalid_utf8", string([]byte{0xff, 0xfe, 'a', 'b', 'c', 'd'}), true},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			err := ValidatePassword(tc.pw)
			if tc.wantErr {
				var appErr *apperrors.AppError
				if !errors.As(err, &appErr) || appErr.HTTPStatus != 400 || appErr.Code != "platform.validation_failed" {
					t.Fatalf("expected 400 platform.validation_failed, got %v", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected validation error: %v", err)
			}
		})
	}

	hash, err := HashPassword("Secret#123")
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte("Secret#123")) != nil {
		t.Fatalf("bcrypt verification failed")
	}
	if _, err := HashPassword("123"); err == nil {
		t.Fatalf("expected HashPassword to reject invalid password")
	}
}

func TestJWTSignAndVerify(t *testing.T) {
	t.Parallel()

	svc := newTestCryptoService(t)
	now := time.Now().UTC()
	principal := Principal{
		UserID:    uuid.NewString(),
		TenantID:  uuid.NewString(),
		Audience:  "creator",
		Roles:     []string{"creator"},
		SessionID: uuid.NewString(),
	}

	token, err := svc.sign(principal, now)
	if err != nil {
		t.Fatalf("sign failed: %v", err)
	}
	verified, err := svc.verify(token)
	if err != nil {
		t.Fatalf("verify valid token failed: %v", err)
	}
	if verified.Subject != principal.UserID || verified.TenantID != principal.TenantID || verified.Audience != "creator" || verified.SessionID != principal.SessionID {
		t.Fatalf("unexpected verified claims: %#v", verified)
	}

	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("expected 3 JWT parts, got %d", len(parts))
	}

	signCustom := func(headerJSON string, claimsPayload string, key []byte) string {
		body := base64.RawURLEncoding.EncodeToString([]byte(headerJSON)) + "." + base64.RawURLEncoding.EncodeToString([]byte(claimsPayload))
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(body))
		return body + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	}

	rawPayloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode payload failed: %v", err)
	}
	validPayload := string(rawPayloadBytes)

	invalidTokens := map[string]string{
		"empty":          "",
		"two_parts":      parts[0] + "." + parts[1],
		"oversized":      strings.Repeat("a", 8193),
		"tampered_sig":   parts[0] + "." + parts[1] + "." + parts[2] + "x",
		"wrong_key":      signCustom(`{"alg":"HS256","typ":"JWT"}`, validPayload, testKey('z')),
		"alg_none":       signCustom(`{"alg":"none","typ":"JWT"}`, validPayload, svc.jwtKey),
		"unknown_header": signCustom(`{"alg":"HS256","typ":"JWT","kid":"x"}`, validPayload, svc.jwtKey),
		"bad_audience": func() string {
			p := principal
			p.Audience = "guest"
			tok, _ := svc.sign(p, now)
			return tok
		}(),
		"empty_roles": func() string {
			p := principal
			p.Roles = nil
			tok, _ := svc.sign(p, now)
			return tok
		}(),
		"bad_subject_uuid": func() string {
			p := principal
			p.UserID = "not-a-uuid"
			tok, _ := svc.sign(p, now)
			return tok
		}(),
		"expired": func() string {
			tok, _ := svc.sign(principal, now.Add(-AccessLifetime-time.Minute))
			return tok
		}(),
		"beyond_max_lifetime": func() string {
			tok, _ := svc.sign(principal, now.Add(time.Minute))
			return tok
		}(),
	}

	for name, badToken := range invalidTokens {
		badToken := badToken
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			_, err := svc.verify(badToken)
			var appErr *apperrors.AppError
			if !errors.As(err, &appErr) || appErr.HTTPStatus != 401 || appErr.Code != "auth.unauthenticated" {
				t.Fatalf("%s: expected 401 auth.unauthenticated, got %v", name, err)
			}
		})
	}
}

func TestCSRFAndRefreshTokenHelpers(t *testing.T) {
	t.Parallel()

	svc := newTestCryptoService(t)
	ts := time.Date(2026, 6, 1, 12, 0, 0, 123, time.UTC)
	c1 := svc.csrf("sess-1", "creator", ts)
	c2 := svc.csrf("sess-1", "creator", ts)
	if c1 == "" || c1 != c2 {
		t.Fatalf("expected deterministic CSRF token, got %q vs %q", c1, c2)
	}
	if svc.csrf("sess-1", "admin", ts) == c1 || svc.csrf("sess-2", "creator", ts) == c1 {
		t.Fatalf("CSRF token must change across session and audience")
	}

	tok, err := randomToken()
	if err != nil {
		t.Fatalf("randomToken: %v", err)
	}
	if !validToken(tok) {
		t.Fatalf("expected validToken=true for %q", tok)
	}
	if validToken("short") || validToken(tok+"=") || validToken(strings.Repeat("+", 43)) {
		t.Fatalf("invalid tokens must be rejected by validToken")
	}
	digest := tokenHash(tok)
	if len(digest) != 64 || digest != tokenHash(tok) {
		t.Fatalf("unexpected tokenHash: %q", digest)
	}
}

func TestAllowedAudienceMatrix(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		p    Principal
		want bool
	}{
		{"creator_in_creator", Principal{Audience: "creator", Roles: []string{"creator"}}, true},
		{"creator_in_admin", Principal{Audience: "admin", Roles: []string{"creator"}}, false},
		{"operator_in_admin", Principal{Audience: "admin", Roles: []string{"operator"}}, true},
		{"auditor_in_admin", Principal{Audience: "admin", Roles: []string{"auditor"}}, true},
		{"operator_in_creator", Principal{Audience: "creator", Roles: []string{"operator"}}, false},
		{"super_admin_in_admin", Principal{Audience: "admin", GlobalRoles: []string{"super_admin"}}, true},
		{"super_admin_in_creator_without_role", Principal{Audience: "creator", GlobalRoles: []string{"super_admin"}}, false},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := allowedAudience(tc.p); got != tc.want {
				t.Fatalf("allowedAudience(%#v) = %v, want %v", tc.p, got, tc.want)
			}
		})
	}
}

func TestMemoryLimiterSlidingBudget(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	lim := newMemoryLimiter()
	for i := 0; i < 5; i++ {
		ok, err := lim.Allow(ctx, "k1")
		if err != nil || !ok {
			t.Fatalf("attempt %d should be allowed", i+1)
		}
	}
	if ok, _ := lim.Allow(ctx, "k1"); ok {
		t.Fatalf("6th attempt within 1m must be rate limited")
	}
	if ok, _ := lim.Allow(ctx, "k2"); !ok {
		t.Fatalf("separate key must retain its own budget")
	}

	svc := newTestCryptoService(t)
	for i := 0; i < 20; i++ {
		if !svc.allowAccount(ctx, "acct-1") {
			t.Fatalf("account attempt %d should be allowed", i+1)
		}
	}
	if svc.allowAccount(ctx, "acct-1") {
		t.Fatalf("21st account attempt must be blocked")
	}
}
