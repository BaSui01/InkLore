package httpguard

import (
	"context"
	"net"
	"testing"
)

type staticResolver struct {
	ips []net.IP
}

func (r staticResolver) LookupIP(_ context.Context, _ string) ([]net.IP, error) {
	return r.ips, nil
}

func TestValidateURLBlocksReservedAndFakeIPByDefault(t *testing.T) {
	ctx := context.Background()
	for _, raw := range []string{"198.18.0.77", "127.0.0.1", "10.0.0.1", "169.254.169.254", "::1"} {
		if !IsBlockedIP(net.ParseIP(raw)) {
			t.Fatalf("expected IsBlockedIP(%s) = true", raw)
		}
	}

	if _, err := ValidateURL(ctx, "https://example.invalid/v1", Policy{
		Resolver: staticResolver{ips: []net.IP{net.ParseIP("198.18.0.77")}},
	}); err == nil {
		t.Fatal("expected default policy to block domain resolving to 198.18.0.77")
	}
}

func TestValidateURLAllowFakeIPPolicy(t *testing.T) {
	ctx := context.Background()
	policy := Policy{
		AllowFakeIP: true,
		Resolver:    staticResolver{ips: []net.IP{net.ParseIP("198.18.0.77")}},
	}

	if _, err := ValidateURL(ctx, "https://ai.basui.online/v1/systemone", policy); err != nil {
		t.Fatalf("expected AllowFakeIP domain to pass, got: %v", err)
	}

	if _, err := ValidateURL(ctx, "https://198.18.0.77/v1/systemone", policy); err == nil {
		t.Fatal("expected raw 198.18.0.77 literal to remain blocked even when AllowFakeIP is true")
	}

	for _, blocked := range []string{"127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1"} {
		p := Policy{
			AllowFakeIP: true,
			Resolver:    staticResolver{ips: []net.IP{net.ParseIP(blocked)}},
		}
		if _, err := ValidateURL(ctx, "https://ai.basui.online/v1", p); err == nil {
			t.Fatalf("expected AllowFakeIP to still block domain resolving to %s", blocked)
		}
	}
}
