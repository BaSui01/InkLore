package infrastructure

import (
	"errors"
	"testing"

	d "InkLore/internal/llm/domain"
)

func TestResolveTenantChannelRowSchemePolicy(t *testing.T) {
	t.Setenv("LLM_SECRET_PEPPER", "0123456789abcdef0123456789abcdef")
	cipher, _, err := EncryptKeySecret("prov-test", "sk-test-placeholder")
	if err != nil {
		t.Fatalf("EncryptKeySecret: %v", err)
	}

	baseRow := func(baseURL string) tenantChannelRow {
		return tenantChannelRow{
			ChannelID:           "ch-1",
			KeyID:               "key-1",
			BaseURL:             baseURL,
			ProviderID:          "prov-test",
			UpstreamModel:       "gpt-test",
			ModelName:           "gpt-test",
			Protocol:            "openai",
			ModelType:           "llm",
			CapabilitiesJSON:    `["text"]`,
			ThinkingEffortsJSON: `["off"]`,
			MetadataJSON:        `{}`,
			SecretKind:          "secret_store",
			EncryptedSecret:     cipher,
		}
	}

	for _, allowed := range []string{
		"https://api.example.com/v1",
		"http://127.0.0.1:8080/v1",
		"http://localhost:18080/ok/v1",
		"http://[::1]:8080/v1",
	} {
		target, err := resolveTenantChannelRow(baseRow(allowed))
		if err != nil {
			t.Fatalf("expected %q to succeed, got err=%v", allowed, err)
		}
		if target.BaseURL != allowed {
			t.Fatalf("target.BaseURL = %q, want %q", target.BaseURL, allowed)
		}
	}

	for _, blocked := range []string{
		"http://api.example.com/v1",
		"http://10.0.0.1/v1",
		"http://192.168.1.10:8080/v1",
		"http://169.254.169.254/v1",
		"ftp://127.0.0.1/v1",
	} {
		_, err := resolveTenantChannelRow(baseRow(blocked))
		if !errors.Is(err, d.ErrPolicy) {
			t.Fatalf("expected %q to be rejected with ErrPolicy, got %v", blocked, err)
		}
	}
}
