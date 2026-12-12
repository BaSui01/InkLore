package domain

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

type Kind string

const (
	Providers Kind = "providers"
	Models    Kind = "models"
	Channels  Kind = "channels"
	Keys      Kind = "keys"
	Policies  Kind = "task-policies"
	Prices    Kind = "pricing"
	Usages    Kind = "usage"
)

type ListQuery struct {
	Limit                                                               int
	BeforeTime, BeforeID, ParentID, ChannelID, Status, DateFrom, DateTo string
}

// CatalogRepository never returns credential values. Mutations require UoW.
type CatalogRepository interface {
	LockCatalog(context.Context, string) error
	Get(context.Context, string, Kind, string) (json.RawMessage, error)
	List(context.Context, string, Kind, ListQuery) ([]json.RawMessage, error)
	Put(context.Context, string, Kind, string, int64, json.RawMessage) (json.RawMessage, error)
	Delete(context.Context, string, Kind, string, int64) error
	InUse(context.Context, string, Kind, string) (bool, error)
	Publish(context.Context, string, string, int64, PolicyInput) (Policy, error)
	Price(context.Context, string, PricingInput) (Pricing, error)
	CurrentPolicyVersion(context.Context, string, string) (string, error)
	ReadFrozenPolicy(context.Context, string, string) (FrozenPolicy, error)
	ResolveEnabledModel(context.Context, string, string) (EnabledModel, error)
	ResolveFirstEnabledModelByType(context.Context, string, string) (EnabledModel, error)
	CurrentPolicySnapshot(context.Context, string, string) (FrozenPolicy, error)
	RecordPolicyVersionReference(context.Context, string, string, string, string) error
	ReleasePolicyVersionReferences(context.Context, string, string, []string) error
}

type SecretMetadataPort interface {
	Fingerprint(context.Context, string, SecretRef) (string, error)
	ValidateEndpoint(string, string) error
}

// SecretSealer optionally encrypts raw API keys into database-stored secret_store ciphertext.
type SecretSealer interface {
	SealSecret(context.Context, string, string) (ciphertext string, fingerprint string, err error)
}

type ProviderInput struct {
	Code     string `json:"code"`
	Title    string `json:"title"`
	Protocol string `json:"protocol"`
	Enabled  bool   `json:"enabled"`
}

type Provider struct {
	ID        string `json:"id"`
	Revision  int64  `json:"revision"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
	Code      string `json:"code"`
	Title     string `json:"title"`
	Protocol  string `json:"protocol"`
	Enabled   bool   `json:"enabled"`
}

const (
	ModelTypeLLM       = "llm"
	ModelTypeImage     = "image"
	ModelTypeEmbedding = "embedding"
	ModelTypeRerank    = "rerank"
	ModelTypeDecision  = "decision"
)

const (
	ProtocolOpenAI       = "openai"
	ProtocolResponses    = "responses"
	ProtocolAnthropic    = "anthropic"
	ProtocolGemini       = "gemini"
	ProtocolInteractions = "interactions"
	ProtocolTypeSafe     = "typesafe"
)

func IsValidModelType(t string) bool {
	switch strings.TrimSpace(t) {
	case ModelTypeLLM, ModelTypeImage, ModelTypeEmbedding, ModelTypeRerank, ModelTypeDecision:
		return true
	default:
		return false
	}
}

func IsValidProviderProtocol(p string) bool {
	switch strings.ToLower(strings.TrimSpace(p)) {
	case ProtocolOpenAI, ProtocolAnthropic, ProtocolGemini, ProtocolTypeSafe:
		return true
	default:
		return false
	}
}

func IsValidChannelProtocol(p string) bool {
	switch strings.ToLower(strings.TrimSpace(p)) {
	case ProtocolOpenAI, ProtocolResponses, ProtocolAnthropic, ProtocolGemini, ProtocolInteractions, ProtocolTypeSafe:
		return true
	default:
		return false
	}
}

// ValidateProviderModelType enforces the Section 1.2 protocol x model_type compatibility matrix.
func ValidateProviderModelType(providerProtocol, modelType string) bool {
	proto := strings.ToLower(strings.TrimSpace(providerProtocol))
	mt := strings.TrimSpace(modelType)
	if !IsValidProviderProtocol(proto) || !IsValidModelType(mt) {
		return false
	}
	switch proto {
	case ProtocolOpenAI:
		return true
	case ProtocolAnthropic:
		return mt == ModelTypeLLM
	case ProtocolGemini:
		return mt == ModelTypeLLM || mt == ModelTypeImage || mt == ModelTypeDecision || mt == ModelTypeEmbedding
	case ProtocolTypeSafe:
		return mt == ModelTypeDecision
	default:
		return false
	}
}

// ProviderProtocolForChannel maps a channel protocol to its canonical provider protocol.
func ProviderProtocolForChannel(channelProtocol string) string {
	switch strings.ToLower(strings.TrimSpace(channelProtocol)) {
	case ProtocolOpenAI, ProtocolResponses:
		return ProtocolOpenAI
	case ProtocolAnthropic:
		return ProtocolAnthropic
	case ProtocolGemini, ProtocolInteractions:
		return ProtocolGemini
	case ProtocolTypeSafe:
		return ProtocolTypeSafe
	default:
		return ""
	}
}

// ValidateChannelModelType enforces supported model_type values per channel protocol.
func ValidateChannelModelType(channelProtocol, modelType string) bool {
	cp := strings.ToLower(strings.TrimSpace(channelProtocol))
	mt := strings.TrimSpace(modelType)
	if !IsValidChannelProtocol(cp) || !IsValidModelType(mt) {
		return false
	}
	switch cp {
	case ProtocolOpenAI:
		return true
	case ProtocolResponses, ProtocolInteractions:
		return mt == ModelTypeLLM || mt == ModelTypeImage
	case ProtocolAnthropic:
		return mt == ModelTypeLLM
	case ProtocolGemini:
		return mt == ModelTypeLLM || mt == ModelTypeImage || mt == ModelTypeDecision || mt == ModelTypeEmbedding
	case ProtocolTypeSafe:
		return mt == ModelTypeDecision
	default:
		return false
	}
}

// ValidateProviderChannelProtocol validates allowed channel transport modes for a provider protocol.
func ValidateProviderChannelProtocol(providerProtocol, channelProtocol string) bool {
	pp := strings.ToLower(strings.TrimSpace(providerProtocol))
	cp := strings.ToLower(strings.TrimSpace(channelProtocol))
	switch pp {
	case ProtocolOpenAI:
		return cp == ProtocolOpenAI || cp == ProtocolResponses
	case ProtocolAnthropic:
		return cp == ProtocolAnthropic
	case ProtocolGemini:
		return cp == ProtocolGemini || cp == ProtocolInteractions
	case ProtocolTypeSafe:
		return cp == ProtocolTypeSafe
	default:
		return false
	}
}

func IsValidThinkingEffort(v string) bool {
	switch strings.TrimSpace(v) {
	case "off", "minimal", "low", "medium", "high", "xhigh", "max":
		return true
	default:
		return false
	}
}

func IsValidServiceTier(v string) bool {
	switch strings.TrimSpace(v) {
	case "standard", "fast", "ultrafast":
		return true
	default:
		return false
	}
}

type ProtocolMeta struct {
	ID                     string            `json:"id"`
	ProviderProtocol       string            `json:"provider_protocol"`
	EndpointPath           string            `json:"endpoint_path"`
	EndpointsByModelType   map[string]string `json:"endpoints_by_model_type"`
	SupportsUpstreamModels bool              `json:"supports_upstream_models"`
	IsDecisionEndpoint     bool              `json:"is_decision_endpoint"`
	SupportsServiceTiers   bool              `json:"supports_service_tiers"`
	SupportedModelTypes    []string          `json:"supported_model_types"`
}

// EndpointFor returns the canonical upstream endpoint path for a (channelProtocol, modelType) pair.
// Returns "" when the combination is invalid or unsupported.
func EndpointFor(channelProtocol, modelType string) string {
	cp := strings.ToLower(strings.TrimSpace(channelProtocol))
	mt := strings.TrimSpace(modelType)
	if !ValidateChannelModelType(cp, mt) {
		return ""
	}
	switch cp {
	case ProtocolOpenAI:
		switch mt {
		case ModelTypeLLM:
			return "/v1/chat/completions"
		case ModelTypeImage:
			return "/v1/images/generations"
		case ModelTypeDecision:
			return "/v1/decisions"
		case ModelTypeEmbedding:
			return "/v1/embeddings"
		case ModelTypeRerank:
			return "/v1/rerank"
		}
	case ProtocolResponses:
		return "/v1/responses"
	case ProtocolAnthropic:
		return "/v1/messages"
	case ProtocolGemini:
		switch mt {
		case ModelTypeLLM, ModelTypeImage:
			return "/v1beta/models/{model}:generateContent"
		case ModelTypeDecision:
			return "/v1beta/decisions"
		case ModelTypeEmbedding:
			return "/v1beta/models/{model}:embedContent"
		}
	case ProtocolInteractions:
		return "/v1beta/interactions"
	case ProtocolTypeSafe:
		return "/v1/systemone"
	}
	return ""
}

type ModelTypeMeta struct {
	ID                   string   `json:"id"`
	ZeroOutputTokens     bool     `json:"zero_output_tokens"`
	SupportsVision       bool     `json:"supports_vision"`
	SupportsThinking     bool     `json:"supports_thinking"`
	SupportsServiceTiers bool     `json:"supports_service_tiers"`
	Capabilities         []string `json:"capabilities"`
}

type CatalogMetadata struct {
	ProviderProtocols []string        `json:"provider_protocols"`
	ChannelProtocols  []ProtocolMeta  `json:"channel_protocols"`
	ModelTypes        []ModelTypeMeta `json:"model_types"`
	ThinkingEfforts   []string        `json:"thinking_efforts"`
	ServiceTiers      []string        `json:"service_tiers"`
}

// SupportedCatalogMetadata returns the authoritative server-supported protocols,
// model types, capabilities, and transport constraints derived from domain validation.
func SupportedCatalogMetadata() CatalogMetadata {
	allModelTypes := []string{ModelTypeLLM, ModelTypeImage, ModelTypeDecision, ModelTypeEmbedding, ModelTypeRerank}
	supportedTypesFor := func(proto string) []string {
		out := make([]string, 0, len(allModelTypes))
		for _, mt := range allModelTypes {
			if ValidateChannelModelType(proto, mt) {
				out = append(out, mt)
			}
		}
		return out
	}

	channelSpecs := []struct {
		id           string
		endpoint     string
		upstream     bool
		decision     bool
		serviceTiers bool
	}{
		{ProtocolOpenAI, "/v1/chat/completions", true, false, false},
		{ProtocolResponses, "/v1/responses", true, false, true},
		{ProtocolAnthropic, "/v1/messages", true, false, false},
		{ProtocolGemini, "/v1beta/models/{model}:generateContent", true, false, false},
		{ProtocolInteractions, "/v1beta/interactions", true, false, false},
		{ProtocolTypeSafe, "/v1/systemone", false, true, false},
	}

	channelProtocols := make([]ProtocolMeta, 0, len(channelSpecs))
	for _, spec := range channelSpecs {
		supportedTypes := supportedTypesFor(spec.id)
		endpointsByType := make(map[string]string, len(supportedTypes))
		for _, mt := range supportedTypes {
			if ep := EndpointFor(spec.id, mt); ep != "" {
				endpointsByType[mt] = ep
			}
		}
		channelProtocols = append(channelProtocols, ProtocolMeta{
			ID:                     spec.id,
			ProviderProtocol:       ProviderProtocolForChannel(spec.id),
			EndpointPath:           spec.endpoint,
			EndpointsByModelType:   endpointsByType,
			SupportsUpstreamModels: spec.upstream,
			IsDecisionEndpoint:     spec.decision,
			SupportsServiceTiers:   spec.serviceTiers,
			SupportedModelTypes:    supportedTypes,
		})
	}

	return CatalogMetadata{
		ProviderProtocols: []string{ProtocolOpenAI, ProtocolAnthropic, ProtocolGemini, ProtocolTypeSafe},
		ChannelProtocols:  channelProtocols,
		ModelTypes: []ModelTypeMeta{
			{
				ID:                   ModelTypeLLM,
				ZeroOutputTokens:     false,
				SupportsVision:       true,
				SupportsThinking:     true,
				SupportsServiceTiers: false,
				Capabilities:         []string{"text", "vision", "tools", "structured", "reasoning"},
			},
			{
				ID:                   ModelTypeImage,
				ZeroOutputTokens:     false,
				SupportsVision:       true,
				SupportsThinking:     false,
				SupportsServiceTiers: false,
				Capabilities:         []string{"image", "vision"},
			},
			{
				ID:                   ModelTypeDecision,
				ZeroOutputTokens:     true,
				SupportsVision:       true,
				SupportsThinking:     false,
				SupportsServiceTiers: false,
				Capabilities:         []string{"decision", "vision"},
			},
			{
				ID:                   ModelTypeEmbedding,
				ZeroOutputTokens:     true,
				SupportsVision:       true,
				SupportsThinking:     false,
				SupportsServiceTiers: false,
				Capabilities:         []string{"embedding", "vision"},
			},
			{
				ID:                   ModelTypeRerank,
				ZeroOutputTokens:     true,
				SupportsVision:       false,
				SupportsThinking:     false,
				SupportsServiceTiers: false,
				Capabilities:         []string{"rerank"},
			},
		},
		ThinkingEfforts: []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"},
		ServiceTiers:    []string{"standard", "fast", "ultrafast"},
	}
}

type ModelInput struct {
	ProviderID               string         `json:"provider_id"`
	Vendor                   string         `json:"vendor,omitempty"`
	UpstreamName             string         `json:"upstream_name"`
	Title                    string         `json:"title"`
	Description              string         `json:"description,omitempty"`
	Tags                     []string       `json:"tags,omitempty"`
	Metadata                 map[string]any `json:"metadata,omitempty"`
	ModelType                string         `json:"model_type,omitempty"`
	Capabilities             []string       `json:"capabilities"`
	SupportedThinkingEfforts []string       `json:"supported_thinking_efforts,omitempty"`
	SupportedServiceTiers    []string       `json:"supported_service_tiers,omitempty"`
	DefaultThinkingEffort    string         `json:"default_thinking_effort,omitempty"`
	DefaultServiceTier       string         `json:"default_service_tier,omitempty"`
	ContextWindow            int64          `json:"context_window"`
	MaxOutputTokens          int64          `json:"max_output_tokens"`
	EmbeddingDimensions      *int64         `json:"embedding_dimensions"`
	Enabled                  bool           `json:"enabled"`
}

type Model struct {
	ID                       string         `json:"id"`
	Revision                 int64          `json:"revision"`
	CreatedAt                string         `json:"created_at"`
	UpdatedAt                string         `json:"updated_at"`
	ProviderID               string         `json:"provider_id"`
	Vendor                   string         `json:"vendor,omitempty"`
	UpstreamName             string         `json:"upstream_name"`
	Title                    string         `json:"title"`
	Description              string         `json:"description,omitempty"`
	Tags                     []string       `json:"tags,omitempty"`
	Metadata                 map[string]any `json:"metadata,omitempty"`
	ModelType                string         `json:"model_type,omitempty"`
	Protocol                 string         `json:"protocol,omitempty"`
	Capabilities             []string       `json:"capabilities"`
	SupportedThinkingEfforts []string       `json:"supported_thinking_efforts,omitempty"`
	SupportedServiceTiers    []string       `json:"supported_service_tiers,omitempty"`
	DefaultThinkingEffort    string         `json:"default_thinking_effort,omitempty"`
	DefaultServiceTier       string         `json:"default_service_tier,omitempty"`
	ContextWindow            int64          `json:"context_window"`
	MaxOutputTokens          int64          `json:"max_output_tokens"`
	MaxInputTokens           int64          `json:"max_input_tokens"`
	EmbeddingDimensions      *int64         `json:"embedding_dimensions"`
	SupportsVision           bool           `json:"supports_vision,omitempty"`
	Enabled                  bool           `json:"enabled"`
	ChannelCount             int64          `json:"channel_count,omitempty"`
	LatestPricing            *Pricing       `json:"latest_pricing,omitempty"`
}

func (m Model) HasCapability(cap string) bool {
	target := strings.ToLower(strings.TrimSpace(cap))
	if target == "" {
		return false
	}
	if target == "vision" && m.SupportsVision {
		return true
	}
	for _, c := range m.Capabilities {
		if strings.EqualFold(strings.TrimSpace(c), target) {
			return true
		}
	}
	return false
}

func (m Model) MetadataString(key string) string {
	return metadataString(m.Metadata, key)
}

func (m Model) MetadataBool(key string) (bool, bool) {
	return metadataBool(m.Metadata, key)
}

type ModelBatchItem struct {
	ProviderID               string         `json:"provider_id"`
	Vendor                   string         `json:"vendor"`
	UpstreamName             string         `json:"upstream_name"`
	Title                    string         `json:"title"`
	Description              string         `json:"description,omitempty"`
	Tags                     []string       `json:"tags,omitempty"`
	Metadata                 map[string]any `json:"metadata,omitempty"`
	ModelType                string         `json:"model_type"`
	Capabilities             []string       `json:"capabilities"`
	SupportedThinkingEfforts []string       `json:"supported_thinking_efforts,omitempty"`
	DefaultThinkingEffort    string         `json:"default_thinking_effort,omitempty"`
	SupportedServiceTiers    []string       `json:"supported_service_tiers,omitempty"`
	DefaultServiceTier       string         `json:"default_service_tier,omitempty"`
	ContextWindow            int64          `json:"context_window"`
	MaxOutputTokens          int64          `json:"max_output_tokens"`
	EmbeddingDimensions      *int64         `json:"embedding_dimensions,omitempty"`
	Enabled                  bool           `json:"enabled"`
	Currency                 string         `json:"currency,omitempty"`
	ExprSource               string         `json:"expr_source,omitempty"`
}

type ModelBatchInput struct {
	Items []ModelBatchItem `json:"items"`
}

type ModelBatchResult struct {
	Items        []Model `json:"items"`
	CreatedCount int64   `json:"created_count"`
}

func metadataString(meta map[string]any, key string) string {
	if len(meta) == 0 {
		return ""
	}
	v, ok := meta[key]
	if !ok || v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		return ""
	}
	return strings.TrimSpace(s)
}

func metadataBool(meta map[string]any, key string) (bool, bool) {
	if len(meta) == 0 {
		return false, false
	}
	v, ok := meta[key]
	if !ok || v == nil {
		return false, false
	}
	b, ok := v.(bool)
	return b, ok
}

type ChannelModelBindingInput struct {
	ModelID       string `json:"model_id"`
	Protocol      string `json:"protocol,omitempty"`
	UpstreamModel string `json:"upstream_model,omitempty"`
	Priority      *int64 `json:"priority,omitempty"`
	Weight        *int64 `json:"weight,omitempty"`
	Enabled       *bool  `json:"enabled,omitempty"`
}

type ChannelInput struct {
	ProviderID    string                     `json:"provider_id"`
	Protocol      string                     `json:"protocol,omitempty"`
	ModelID       string                     `json:"model_id,omitempty"`
	ModelIDs      []string                   `json:"model_ids,omitempty"`
	Models        []ChannelModelBindingInput `json:"models,omitempty"`
	Title         string                     `json:"title"`
	BaseURL       string                     `json:"base_url"`
	UpstreamModel string                     `json:"upstream_model,omitempty"`
	Priority      int64                      `json:"priority"`
	Weight        int64                      `json:"weight"`
	RPM           int64                      `json:"rpm"`
	Concurrency   int64                      `json:"concurrency"`
	Enabled       bool                       `json:"enabled"`
}

type UpstreamModelItem struct {
	ID                  string   `json:"id"`
	Name                string   `json:"name,omitempty"`
	Description         string   `json:"description,omitempty"`
	OwnedBy             string   `json:"owned_by,omitempty"`
	Vendor              string   `json:"vendor,omitempty"`
	ModelType           string   `json:"model_type,omitempty"`
	Capabilities        []string `json:"capabilities,omitempty"`
	SupportedProtocols  []string `json:"supported_protocols,omitempty"`
	ContextWindow       int64    `json:"context_window,omitempty"`
	MaxOutputTokens     int64    `json:"max_output_tokens,omitempty"`
	Tags                []string `json:"tags,omitempty"`
	SuggestedExprSource string   `json:"suggested_expr_source,omitempty"`
}

type UpstreamModelsQuery struct {
	Protocol string `json:"protocol"`
	BaseURL  string `json:"base_url"`
	APIKey   string `json:"api_key,omitempty"`
}

type ChannelTestInput struct {
	ChannelID string `json:"channel_id,omitempty"`
	Protocol  string `json:"protocol,omitempty"`
	BaseURL   string `json:"base_url,omitempty"`
	APIKey    string `json:"api_key,omitempty"`
	TestModel string `json:"test_model,omitempty"`
}

type ChannelTestUsage struct {
	InputTokens  int64 `json:"input_tokens,omitempty"`
	OutputTokens int64 `json:"output_tokens,omitempty"`
	TotalTokens  int64 `json:"total_tokens,omitempty"`
}

type ChannelTestResult struct {
	OK                bool              `json:"ok"`
	StatusCode        int               `json:"status_code"`
	LatencyMS         int64             `json:"latency_ms"`
	Endpoint          string            `json:"endpoint"`
	Method            string            `json:"method,omitempty"`
	Model             string            `json:"model,omitempty"`
	ModelType         string            `json:"model_type,omitempty"`
	Protocol          string            `json:"protocol,omitempty"`
	KeyTitle          string            `json:"key_title,omitempty"`
	KeySource         string            `json:"key_source,omitempty"`
	ResponseModel     string            `json:"response_model,omitempty"`
	ResponsePreview   string            `json:"response_preview,omitempty"`
	UpstreamRequestID string            `json:"upstream_request_id,omitempty"`
	Usage             *ChannelTestUsage `json:"usage,omitempty"`
	DiagnosticHint    string            `json:"diagnostic_hint,omitempty"`
	ErrorDetail       string            `json:"error_detail,omitempty"`
	Message           string            `json:"message"`
}

type ChannelTester interface {
	TestChannel(ctx context.Context, tenantID string, input ChannelTestInput) (ChannelTestResult, error)
}

type ChannelModelBinding struct {
	ID            string `json:"id"`
	ChannelID     string `json:"channel_id"`
	ModelID       string `json:"model_id"`
	Protocol      string `json:"protocol,omitempty"`
	UpstreamModel string `json:"upstream_model"`
	Priority      int64  `json:"priority"`
	Weight        int64  `json:"weight"`
	Enabled       bool   `json:"enabled"`
}

type Channel struct {
	CapacityObservedAt *string               `json:"capacity_observed_at"`
	ID                 string                `json:"id"`
	CreatedAt          string                `json:"created_at"`
	UpdatedAt          string                `json:"updated_at"`
	ProviderID         string                `json:"provider_id"`
	Protocol           string                `json:"protocol,omitempty"`
	ModelID            string                `json:"model_id,omitempty"`
	ModelIDs           []string              `json:"model_ids,omitempty"`
	Models             []ChannelModelBinding `json:"models,omitempty"`
	Title              string                `json:"title"`
	BaseURL            string                `json:"base_url"`
	UpstreamModel      string                `json:"upstream_model,omitempty"`
	BreakerState       string                `json:"breaker_state"`
	Revision           int64                 `json:"revision"`
	Priority           int64                 `json:"priority"`
	Weight             int64                 `json:"weight"`
	RPM                int64                 `json:"rpm"`
	Concurrency        int64                 `json:"concurrency"`
	Inflight           int64                 `json:"inflight"`
	RemainingRPM       int64                 `json:"remaining_rpm"`
	Enabled            bool                  `json:"enabled"`
	CapacityAvailable  bool                  `json:"capacity_available"`
}

type SecretRef struct {
	Kind    string `json:"kind"`
	Locator string `json:"locator"`
	Version string `json:"version"`
}

type KeyInput struct {
	ChannelID   string    `json:"channel_id"`
	Protocols   []string  `json:"protocols"`
	ModelIDs    []string  `json:"model_ids,omitempty"`
	Title       string    `json:"title"`
	SecretRef   SecretRef `json:"secret_ref"`
	APIKey      string    `json:"api_key,omitempty"`
	Weight      int64     `json:"weight"`
	RPM         int64     `json:"rpm"`
	Concurrency int64     `json:"concurrency"`
	Enabled     bool      `json:"enabled"`
}

type Key struct {
	ID          string    `json:"id"`
	Revision    int64     `json:"revision"`
	CreatedAt   string    `json:"created_at"`
	UpdatedAt   string    `json:"updated_at"`
	ChannelID   string    `json:"channel_id"`
	Protocols   []string  `json:"protocols"`
	ModelIDs    []string  `json:"model_ids,omitempty"`
	Title       string    `json:"title"`
	SecretRef   SecretRef `json:"secret_ref"`
	Weight      int64     `json:"weight"`
	RPM         int64     `json:"rpm"`
	Concurrency int64     `json:"concurrency"`
	Enabled     bool      `json:"enabled"`
	Fingerprint *string   `json:"fingerprint"`
	Health      string    `json:"health"`
}

// EnabledModel identifies the selected model without relying on a potentially ambiguous upstream name.
type EnabledModel struct {
	ID              string         `json:"id"`
	Name            string         `json:"name"`
	ModelType       string         `json:"model_type,omitempty"`
	Protocol        string         `json:"protocol,omitempty"`
	Capabilities    []string       `json:"capabilities,omitempty"`
	Metadata        map[string]any `json:"metadata,omitempty"`
	ContextWindow   int64          `json:"context_window,omitempty"`
	MaxOutputTokens int64          `json:"max_output_tokens"`
	MaxInputTokens  int64          `json:"max_input_tokens,omitempty"`
	SupportsVision  bool           `json:"supports_vision,omitempty"`
}

func (m EnabledModel) HasCapability(cap string) bool {
	target := strings.ToLower(strings.TrimSpace(cap))
	if target == "" {
		return false
	}
	if target == "vision" && m.SupportsVision {
		return true
	}
	for _, c := range m.Capabilities {
		if strings.EqualFold(strings.TrimSpace(c), target) {
			return true
		}
	}
	return false
}

func (m EnabledModel) MetadataString(key string) string {
	return metadataString(m.Metadata, key)
}

func (m EnabledModel) MetadataBool(key string) (bool, bool) {
	return metadataBool(m.Metadata, key)
}

// FrozenPolicy is the immutable model configuration used by an existing Agent run.
type FrozenPolicy struct {
	VersionID       string
	TaskKey         string
	ModelID         string
	ModelName       string
	MaxOutputTokens int
	ContextWindow   int64
	MaxInputTokens  int64
	Temperature     float64
}

type PolicyInput struct {
	TaskKey              string   `json:"task_key"`
	TaskKinds            []string `json:"task_kinds"`
	Title                string   `json:"title"`
	Enabled              bool     `json:"enabled"`
	PrimaryModelID       string   `json:"primary_model_id"`
	FallbackModelIDS     []string `json:"fallback_model_ids"`
	MaxOutputTokens      int64    `json:"max_output_tokens"`
	Temperature          float64  `json:"temperature"`
	TimeoutSeconds       int64    `json:"timeout_seconds"`
	MaxRetries           int64    `json:"max_retries"`
	RequiredCapabilities []string `json:"required_capabilities"`
	OutputMode           string   `json:"output_mode"`
}

type Policy struct {
	ID                   string   `json:"id"`
	Revision             int64    `json:"revision"`
	CreatedAt            string   `json:"created_at"`
	UpdatedAt            string   `json:"updated_at"`
	TaskKey              string   `json:"task_key"`
	TaskKinds            []string `json:"task_kinds"`
	Title                string   `json:"title"`
	Enabled              bool     `json:"enabled"`
	PrimaryModelID       string   `json:"primary_model_id"`
	FallbackModelIDS     []string `json:"fallback_model_ids"`
	MaxOutputTokens      int64    `json:"max_output_tokens"`
	Temperature          float64  `json:"temperature"`
	TimeoutSeconds       int64    `json:"timeout_seconds"`
	MaxRetries           int64    `json:"max_retries"`
	RequiredCapabilities []string `json:"required_capabilities"`
	OutputMode           string   `json:"output_mode"`
	CurrentVersionID     string   `json:"current_version_id"`
	Version              int64    `json:"version"`
}

type PricingInput struct {
	ModelID                string  `json:"model_id"`
	ChannelID              *string `json:"channel_id,omitempty"`
	Protocol               *string `json:"protocol,omitempty"`
	Currency               string  `json:"currency"`
	ExprSource             string  `json:"expr_source"`
	InputMicrosPerMillion  int64   `json:"input_micros_per_million,omitempty"`
	OutputMicrosPerMillion int64   `json:"output_micros_per_million,omitempty"`
	CacheMicrosPerMillion  int64   `json:"cache_micros_per_million,omitempty"`
	EffectiveAt            string  `json:"effective_at"`
}

type Pricing struct {
	ID                     string  `json:"id"`
	CreatedAt              string  `json:"created_at"`
	UpdatedAt              string  `json:"updated_at"`
	ModelID                string  `json:"model_id"`
	ChannelID              *string `json:"channel_id,omitempty"`
	Protocol               *string `json:"protocol,omitempty"`
	Currency               string  `json:"currency"`
	ExprSource             string  `json:"expr_source"`
	CompiledASTHash        string  `json:"compiled_ast_hash"`
	InputMicrosPerMillion  int64   `json:"input_micros_per_million,omitempty"`
	OutputMicrosPerMillion int64   `json:"output_micros_per_million,omitempty"`
	CacheMicrosPerMillion  int64   `json:"cache_micros_per_million,omitempty"`
	EffectiveAt            string  `json:"effective_at"`
	Version                int64   `json:"version"`
}

type PricingPreviewRequest struct {
	ExprSource            string         `json:"expr_source"`
	Protocol              string         `json:"protocol,omitempty"`
	InputTokens           int64          `json:"input_tokens,omitempty"`
	OutputTokens          int64          `json:"output_tokens,omitempty"`
	CachedInputTokens     int64          `json:"cached_input_tokens,omitempty"`
	CacheCreation5mTokens int64          `json:"cache_creation_5m_tokens,omitempty"`
	CacheCreation1hTokens int64          `json:"cache_creation_1h_tokens,omitempty"`
	ImageInputTokens      int64          `json:"image_input_tokens,omitempty"`
	ImageOutputTokens     int64          `json:"image_output_tokens,omitempty"`
	ImageCount            int64          `json:"image_count,omitempty"`
	Params                map[string]any `json:"params,omitempty"`
	GroupRatio            *float64       `json:"group_ratio,omitempty"`
	USDToCNYRate          *float64       `json:"usd_to_cny_rate,omitempty"`
}

type PricingPreviewResponse struct {
	Valid             bool               `json:"valid"`
	CompiledASTHash   string             `json:"compiled_ast_hash"`
	ReferencedVars    []string           `json:"referenced_vars"`
	NormalizedVars    map[string]float64 `json:"normalized_vars"`
	MatchedTier       string             `json:"matched_tier"`
	RequestMultiplier float64            `json:"request_multiplier"`
	GroupRatio        float64            `json:"group_ratio"`
	BaseNanoUSD       int64              `json:"base_nano_usd"`
	FinalNanoUSD      int64              `json:"final_nano_usd"`
	FinalUSD          float64            `json:"final_usd"`
	CostMicros        int64              `json:"cost_micros"`
}

type PriceSnapshot struct {
	InputMicrosPerMillion  int64 `json:"input_micros_per_million"`
	OutputMicrosPerMillion int64 `json:"output_micros_per_million"`
	CacheMicrosPerMillion  int64 `json:"cache_micros_per_million"`
}

type Budget struct {
	ID               string  `json:"id"`
	Revision         int64   `json:"revision"`
	CreatedAt        string  `json:"created_at"`
	UpdatedAt        string  `json:"updated_at"`
	DailyLimitMicros int64   `json:"daily_limit_micros"`
	BusinessDate     string  `json:"business_date"`
	SpentMicros      int64   `json:"spent_micros"`
	ReservedMicros   int64   `json:"reserved_micros"`
	RemainingMicros  int64   `json:"remaining_micros"`
	OverBudget       bool    `json:"over_budget"`
	Currency         string  `json:"currency"`
	USDToCNYRate     float64 `json:"usd_to_cny_rate,omitempty"`
}

type Usage struct {
	ReservationRevision   int64          `json:"-"`
	ID                    string         `json:"id"`
	CreatedAt             string         `json:"created_at"`
	UpdatedAt             string         `json:"updated_at"`
	InvocationID          string         `json:"invocation_id"`
	Attempt               int64          `json:"attempt"`
	ReservationID         string         `json:"reservation_id"`
	PolicyVersionID       string         `json:"policy_version_id"`
	ModelID               string         `json:"model_id"`
	ChannelID             *string        `json:"channel_id"`
	KeyID                 *string        `json:"key_id"`
	PricingRevisionID     string         `json:"pricing_revision_id"`
	BusinessDate          string         `json:"business_date"`
	InputTokens           int64          `json:"input_tokens"`
	OutputTokens          int64          `json:"output_tokens"`
	CachedInputTokens     int64          `json:"cached_input_tokens"`
	CacheCreation5mTokens int64          `json:"cache_creation_5m_tokens"`
	CacheCreation1hTokens int64          `json:"cache_creation_1h_tokens"`
	CostNanoUSD           int64          `json:"cost_nano_usd"`
	CostMicros            int64          `json:"cost_micros"`
	AdjustmentMicros      int64          `json:"adjustment_micros"`
	Currency              string         `json:"currency"`
	BillingTrace          map[string]any `json:"billing_trace,omitempty"`
	PriceSnapshot         PriceSnapshot  `json:"price_snapshot"`
	Estimated             bool           `json:"estimated"`
	EstimateReason        *string        `json:"estimate_reason"`
	Status                string         `json:"status"`
	ErrorCode             *string        `json:"error_code"`
	DurationMs            int64          `json:"duration_ms"`
	TraceID               string         `json:"trace_id"`
}

// 创作任务标识（INK-066）。
const (
	TaskKeyOutline   = "outline"   // 大纲与细纲生成
	TaskKeyDraft     = "draft"     // 正文创作与续写
	TaskKeyReview    = "review"    // 审校与一致性检查
	TaskKeySummary   = "summary"   // 章节/分卷摘要
	TaskKeyNaming    = "naming"    // 命名与专有名词
	TaskKeyDeAI      = "deai"      // 去 AI 味与润色
	TaskKeyEmbedding = "embedding" // 向量化（走 embeddings 接口，占位以便统一策略面）
)

// TaskKeys 是全部可配置任务（顺序固定，便于控制台稳定展示）。
var TaskKeys = []string{
	TaskKeyOutline, TaskKeyDraft, TaskKeyReview, TaskKeySummary, TaskKeyNaming, TaskKeyDeAI, TaskKeyEmbedding,
}

// IsValidTaskKey 校验任务标识；未知任务直接拒绝，避免写出永远不会被读到的策略。
func IsValidTaskKey(taskKey string) bool {
	trimmed := strings.TrimSpace(taskKey)
	for _, candidate := range TaskKeys {
		if candidate == trimmed {
			return true
		}
	}
	return false
}

// TaskPolicy 是一个创作任务的模型与参数策略。
type TaskPolicy struct {
	ID             string    `json:"id"`
	TaskKey        string    `json:"task_key"`
	ModelKey       string    `json:"model_key"`
	Temperature    float64   `json:"temperature"`
	MaxTokens      int       `json:"max_tokens"`
	TimeoutSeconds int       `json:"timeout_seconds"`
	MaxRetries     int       `json:"max_retries"`
	Enabled        bool      `json:"enabled"`
	Note           string    `json:"note"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

// TaskPolicyInput 是策略的写入入参（按任务 upsert）。
type TaskPolicyInput struct {
	ModelKey       string
	Temperature    float64
	MaxTokens      int
	TimeoutSeconds int
	MaxRetries     int
	Enabled        bool
	Note           string
}

// TaskPolicyRepository 是任务策略的唯一持久化入口。
type TaskPolicyRepository interface {
	List(ctx context.Context) ([]*TaskPolicy, error)
	GetByTaskKey(ctx context.Context, taskKey string) (*TaskPolicy, error)
	Upsert(ctx context.Context, taskKey string, input TaskPolicyInput) (*TaskPolicy, error)
	Delete(ctx context.Context, taskKey string) error
}

// RouteSimulateInput describes a dry-run routing policy simulation query.
type RouteSimulateInput struct {
	TaskKey              string   `json:"task_key,omitempty"`
	ModelID              string   `json:"model_id,omitempty"`
	PolicyVersionID      string   `json:"policy_version_id,omitempty"`
	RequiredCapabilities []string `json:"required_capabilities,omitempty"`
}

// RouteCandidateView describes one candidate channel+key route evaluated during dry-run.
type RouteCandidateView struct {
	ModelID       string `json:"model_id"`
	ModelName     string `json:"model_name"`
	Role          string `json:"role"` // "primary", "fallback", or "direct"
	ChannelID     string `json:"channel_id"`
	ChannelName   string `json:"channel_name"`
	Protocol      string `json:"protocol"`
	UpstreamModel string `json:"upstream_model"`
	Priority      int    `json:"priority"`
	Weight        int    `json:"weight"`
	KeyID         string `json:"key_id,omitempty"`
	KeyHealth     string `json:"key_health,omitempty"`
	KeyWeight     int    `json:"key_weight,omitempty"`
	RPM           int    `json:"rpm,omitempty"`
	Concurrency   int    `json:"concurrency,omitempty"`
	BreakerOpen   bool   `json:"breaker_open"`
	Eligible      bool   `json:"eligible"`
	SkipReason    string `json:"skip_reason,omitempty"`
}

// RouteSimulateResult returns the simulated primary/fallback selection and candidate diagnostics.
type RouteSimulateResult struct {
	TaskKey              string               `json:"task_key,omitempty"`
	PolicyID             string               `json:"policy_id,omitempty"`
	PolicyVersionID      string               `json:"policy_version_id,omitempty"`
	PolicyEnabled        *bool                `json:"policy_enabled,omitempty"`
	PrimaryModelID       string               `json:"primary_model_id,omitempty"`
	FallbackModelIDs     []string             `json:"fallback_model_ids,omitempty"`
	RequiredCapabilities []string             `json:"required_capabilities,omitempty"`
	SelectedRoute        *RouteCandidateView  `json:"selected_route,omitempty"`
	Candidates           []RouteCandidateView `json:"candidates"`
	Warnings             []string             `json:"warnings,omitempty"`
}

// RouteSimulator simulates route selection against live database policy/channel/key metadata.
type RouteSimulator interface {
	SimulateRoute(ctx context.Context, tenantID string, input RouteSimulateInput) (RouteSimulateResult, error)
}
