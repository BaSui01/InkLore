package authdomain

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestSignAndParseTokenBoundaries(t *testing.T) {
	t.Parallel()

	secret := "unit-test-hmac-secret-at-least-32b"
	tok, err := SignToken(Claims{
		Subject:  "user-1",
		TenantID: "tenant-1",
		Roles:    []string{"creator"},
	}, secret)
	if err != nil {
		t.Fatalf("SignToken failed: %v", err)
	}

	claims, err := ParseToken(tok, secret)
	if err != nil {
		t.Fatalf("ParseToken valid failed: %v", err)
	}
	if claims.Subject != "user-1" || claims.TenantID != "tenant-1" || claims.Issuer != TokenIssuer {
		t.Fatalf("unexpected claims: %#v", claims)
	}

	if _, err := ParseToken(tok, ""); !errors.Is(err, ErrTokenSecretMissing) {
		t.Fatalf("expected ErrTokenSecretMissing, got %v", err)
	}
	if _, err := ParseToken("bad.token", secret); !errors.Is(err, ErrTokenMalformed) {
		t.Fatalf("expected ErrTokenMalformed, got %v", err)
	}
	parts := strings.Split(tok, ".")
	sigFlip := "A"
	if strings.HasPrefix(parts[2], "A") {
		sigFlip = "B"
	}
	tampered := parts[0] + "." + parts[1] + "." + sigFlip + parts[2][1:]
	if _, err := ParseToken(tampered, secret); !errors.Is(err, ErrTokenSignature) {
		t.Fatalf("expected ErrTokenSignature, got %v", err)
	}

	// Reject alg=none
	noneHeader := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","typ":"JWT"}`))
	noneBody := base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"user-1","iat":1,"exp":9999999999}`))
	if _, err := ParseToken(noneHeader+"."+noneBody+".sig", secret); !errors.Is(err, ErrTokenAlgorithm) {
		t.Fatalf("expected ErrTokenAlgorithm for alg=none, got %v", err)
	}

	// Reject exp<=0 manually signed tokens (must never bypass expiration)
	for _, badExp := range []int64{0, -100, time.Now().UTC().Add(-time.Minute).Unix()} {
		hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
		pl, _ := json.Marshal(Claims{Subject: "user-1", IssuedAt: 100, ExpiresAt: badExp})
		signingInput := hdr + "." + base64.RawURLEncoding.EncodeToString(pl)
		badTok := signingInput + "." + sign(signingInput, secret)
		if _, err := ParseToken(badTok, secret); !errors.Is(err, ErrTokenExpired) {
			t.Fatalf("exp=%d should fail with ErrTokenExpired, got %v", badExp, err)
		}
	}
}
