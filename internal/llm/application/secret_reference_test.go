package application

import (
	"encoding/json"
	"os"
	"testing"

	d "InkLore/internal/llm/domain"
)

func TestSecretReferenceInputContractRejectsPlain(t *testing.T) {
	common, err := os.ReadFile("../../../docs/system-design/api/common.json")
	if err != nil {
		t.Fatal(err)
	}
	schema, err := os.ReadFile("../../../docs/system-design/api/llm-schemas.json")
	if err != nil {
		t.Fatal(err)
	}
	validate, err := NewInputValidator(common, schema)
	if err != nil {
		t.Fatal(err)
	}
	in := d.KeyInput{ChannelID: "11111111-1111-4111-8111-111111111111", Protocols: []string{d.ProtocolOpenAI}, Title: "Reference", SecretRef: d.SecretRef{Kind: "env", Locator: "TEST_API_KEY", Version: "v1"}, Weight: 1, RPM: 1, Concurrency: 1, Enabled: true}
	raw, _ := json.Marshal(in)
	if err := validate(d.Keys, raw); err != nil {
		t.Fatal(err)
	}
	in.SecretRef.Kind = "plain"
	raw, _ = json.Marshal(in)
	if err := validate(d.Keys, raw); err == nil {
		t.Fatal("KeyInput still advertises writable plain credentials")
	}
}

func TestMultiProtocolSchemaContracts(t *testing.T) {
	common, err := os.ReadFile("../../../docs/system-design/api/common.json")
	if err != nil {
		t.Fatal(err)
	}
	schema, err := os.ReadFile("../../../docs/system-design/api/llm-schemas.json")
	if err != nil {
		t.Fatal(err)
	}
	validate, err := NewInputValidator(common, schema)
	if err != nil {
		t.Fatal(err)
	}

	// 1. KeyInput requires protocols (M:N) and supports model_ids; legacy protocol field must be rejected.
	keyIn := d.KeyInput{
		ChannelID:   "11111111-1111-4111-8111-111111111111",
		Protocols:   []string{d.ProtocolOpenAI, d.ProtocolGemini, d.ProtocolTypeSafe},
		ModelIDs:    []string{"22222222-2222-4222-8222-222222222222"},
		Title:       "Model-scoped multi-protocol key",
		SecretRef:   d.SecretRef{Kind: "env", Locator: "TEST_API_KEY", Version: "v1"},
		Weight:      100,
		RPM:         600,
		Concurrency: 20,
		Enabled:     true,
	}
	rawKey, _ := json.Marshal(keyIn)
	if err := validate(d.Keys, rawKey); err != nil {
		t.Fatalf("KeyInput with protocols + model_ids failed validation: %v", err)
	}
	legacyKey := map[string]any{
		"channel_id":  "11111111-1111-4111-8111-111111111111",
		"protocol":    d.ProtocolOpenAI,
		"title":       "Legacy single protocol",
		"secret_ref":  d.SecretRef{Kind: "env", Locator: "TEST_API_KEY", Version: "v1"},
		"weight":      100,
		"rpm":         600,
		"concurrency": 20,
		"enabled":     true,
	}
	rawLegacyKey, _ := json.Marshal(legacyKey)
	if err := validate(d.Keys, rawLegacyKey); err == nil {
		t.Fatal("KeyInput still accepts legacy single-protocol payload")
	}

	// 2. ChannelInput supports per-binding protocol.
	chIn := d.ChannelInput{
		ProviderID:  "11111111-1111-4111-8111-111111111111",
		Protocol:    d.ProtocolOpenAI,
		Title:       "Multi-proto channel",
		BaseURL:     "https://api.example.com",
		Priority:    0,
		Weight:      100,
		RPM:         600,
		Concurrency: 20,
		Enabled:     true,
		Models: []d.ChannelModelBindingInput{
			{ModelID: "22222222-2222-4222-8222-222222222222", Protocol: d.ProtocolResponses},
			{ModelID: "33333333-3333-4333-8333-333333333333", Protocol: d.ProtocolAnthropic},
		},
	}
	rawCh, _ := json.Marshal(chIn)
	if err := validate(d.Channels, rawCh); err != nil {
		t.Fatalf("ChannelInput with per-binding protocol failed validation: %v", err)
	}

	// 3. PricingInput supports optional channel_id + protocol.
	chID := "11111111-1111-4111-8111-111111111111"
	proto := d.ProtocolResponses
	priceIn := d.PricingInput{
		ModelID:     "22222222-2222-4222-8222-222222222222",
		ChannelID:   &chID,
		Protocol:    &proto,
		Currency:    "USD",
		ExprSource:  `v1:tier("default", p*1 + c*2)`,
		EffectiveAt: "2026-12-08T00:00:00Z",
	}
	rawPrice, _ := json.Marshal(priceIn)
	if err := validate(d.Prices, rawPrice); err != nil {
		t.Fatalf("PricingInput with channel_id + protocol failed validation: %v", err)
	}

	// 4. Domain protocol compatibility helpers.
	if got := d.ProviderProtocolForChannel(d.ProtocolResponses); got != d.ProtocolOpenAI {
		t.Fatalf("ProviderProtocolForChannel(responses)=%q, want openai", got)
	}
	if !d.ValidateChannelModelType(d.ProtocolAnthropic, d.ModelTypeLLM) ||
		d.ValidateChannelModelType(d.ProtocolAnthropic, d.ModelTypeDecision) {
		t.Fatalf("unexpected anthropic channel model type validation")
	}
	if !d.ValidateChannelModelType(d.ProtocolTypeSafe, d.ModelTypeDecision) ||
		d.ValidateChannelModelType(d.ProtocolTypeSafe, d.ModelTypeLLM) {
		t.Fatalf("unexpected typesafe channel model type validation")
	}
}
