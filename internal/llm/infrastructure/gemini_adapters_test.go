package infrastructure

import (
	"encoding/json"
	"strings"
	"testing"

	"InkLore/internal/llm/domain"
)

func TestToGeminiRequest_GroupsToolsAndSanitizesSchemas(t *testing.T) {
	req := nativeTextRequest{
		Model:        "gemini-4-hydrogen",
		SystemPrompt: "You are a worldbuilding archivist.",
		Messages: []domain.ChatMessage{
			{Role: domain.ChatMessageRoleUser, Content: "Check worldview characters."},
		},
		Tools: []domain.Tool{
			{
				Type: "function",
				Function: domain.ToolFunction{
					Name:        "novel_worldview",
					Description: "Query and upsert worldview entities",
					Parameters: json.RawMessage(`{
						"type": "object",
						"additionalProperties": false,
						"properties": {
							"action": {"type": "string", "enum": ["query", "upsert_character"]},
							"name": {"type": "string", "minLength": 1, "maxLength": 120},
							"limit": {"type": "integer", "minimum": 1, "maximum": 50},
							"aliases": {"type": "array", "maxItems": 20, "items": {"type": "string", "maxLength": 80}},
							"profile": {"type": "object"}
						},
						"required": ["action", "nonexistent_field"]
					}`),
				},
			},
			{
				Type: "function",
				Function: domain.ToolFunction{
					Name:        "novel_outline",
					Description: "Query outline",
					Parameters: json.RawMessage(`{
						"type": "object",
						"additionalProperties": false,
						"properties": {
							"level": {"type": "string", "enum": ["volume", "chapter", ""]}
						},
						"required": ["level"]
					}`),
				},
			},
		},
	}

	payload, err := toGeminiRequest(req)
	if err != nil {
		t.Fatalf("toGeminiRequest failed: %v", err)
	}
	if len(payload.Tools) != 1 {
		t.Fatalf("expected 1 grouped tools entry, got %d", len(payload.Tools))
	}
	if len(payload.Tools[0].FunctionDeclarations) != 2 {
		t.Fatalf("expected 2 function declarations, got %d", len(payload.Tools[0].FunctionDeclarations))
	}

	rawJSON, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("json.Marshal failed: %v", err)
	}
	text := string(rawJSON)
	for _, forbidden := range []string{"additionalProperties", "minLength", "maxLength", "nonexistent_field", "function_declarations"} {
		if strings.Contains(text, forbidden) {
			t.Fatalf("unexpected forbidden JSON key %q in Gemini payload: %s", forbidden, text)
		}
	}
	if !strings.Contains(text, `"functionDeclarations"`) {
		t.Fatalf("expected camelCase functionDeclarations in payload: %s", text)
	}

	firstParams, ok := payload.Tools[0].FunctionDeclarations[0].Parameters.(map[string]any)
	if !ok {
		t.Fatalf("expected map parameters, got %T", payload.Tools[0].FunctionDeclarations[0].Parameters)
	}
	props, ok := firstParams["properties"].(map[string]any)
	if !ok {
		t.Fatalf("expected properties map, got %T", firstParams["properties"])
	}
	profile, ok := props["profile"].(map[string]any)
	if !ok {
		t.Fatalf("expected profile object schema, got %T", props["profile"])
	}
	profileProps, ok := profile["properties"].(map[string]any)
	if !ok || len(profileProps) == 0 {
		t.Fatalf("expected non-empty fallback properties on nested empty object, got %+v", profile)
	}
	limitSchema, ok := props["limit"].(map[string]any)
	if !ok || limitSchema["minimum"] == nil || limitSchema["maximum"] == nil {
		t.Fatalf("expected numeric minimum/maximum preserved on integer schema, got %+v", props["limit"])
	}
	aliasesSchema, ok := props["aliases"].(map[string]any)
	if !ok || aliasesSchema["maxItems"] == nil {
		t.Fatalf("expected maxItems preserved on array schema, got %+v", props["aliases"])
	}

	secondParams := payload.Tools[0].FunctionDeclarations[1].Parameters.(map[string]any)
	secondProps := secondParams["properties"].(map[string]any)
	levelSchema := secondProps["level"].(map[string]any)
	levelEnum, ok := levelSchema["enum"].([]string)
	if !ok || len(levelEnum) != 2 || levelEnum[0] != "volume" || levelEnum[1] != "chapter" {
		t.Fatalf("expected empty enum entry stripped, got %+v", levelSchema["enum"])
	}
}

func TestToGeminiRequest_ZeroArgToolOmitsEmptyParameters(t *testing.T) {
	req := nativeTextRequest{
		Model: "gemini-4-hydrogen",
		Messages: []domain.ChatMessage{
			{Role: domain.ChatMessageRoleUser, Content: "Run ping tool"},
		},
		Tools: []domain.Tool{
			{
				Type: "function",
				Function: domain.ToolFunction{
					Name:        "ping_tool",
					Description: "Ping",
					Parameters:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{}}`),
				},
			},
		},
	}

	payload, err := toGeminiRequest(req)
	if err != nil {
		t.Fatalf("toGeminiRequest failed: %v", err)
	}
	if len(payload.Tools) != 1 || len(payload.Tools[0].FunctionDeclarations) != 1 {
		t.Fatalf("unexpected tools structure: %+v", payload.Tools)
	}
	if payload.Tools[0].FunctionDeclarations[0].Parameters != nil {
		t.Fatalf("expected nil parameters for zero-arg tool, got %+v", payload.Tools[0].FunctionDeclarations[0].Parameters)
	}
}

func TestToGeminiRequest_SanitizesResponseSchema(t *testing.T) {
	req := nativeTextRequest{
		Model: "gemini-4-hydrogen",
		Messages: []domain.ChatMessage{
			{Role: domain.ChatMessageRoleUser, Content: "Analyze inspiration"},
		},
		ResponseFormat: domain.NewJSONSchemaResponseFormat("inspiration_report", true, map[string]any{
			"type":                 "object",
			"additionalProperties": false,
			"properties": map[string]any{
				"summary": map[string]any{"type": "string", "minLength": 1},
				"style_metrics": map[string]any{
					"type": []any{"object", "null"},
				},
			},
			"required": []any{"summary"},
		}),
	}

	payload, err := toGeminiRequest(req)
	if err != nil {
		t.Fatalf("toGeminiRequest failed: %v", err)
	}
	if payload.GenerationConfig.ResponseMimeType != "application/json" {
		t.Fatalf("unexpected responseMimeType: %q", payload.GenerationConfig.ResponseMimeType)
	}
	schema, ok := payload.GenerationConfig.ResponseSchema.(map[string]any)
	if !ok {
		t.Fatalf("expected sanitized responseSchema map, got %T", payload.GenerationConfig.ResponseSchema)
	}
	if _, exists := schema["additionalProperties"]; exists {
		t.Fatalf("additionalProperties must be stripped from responseSchema: %+v", schema)
	}
	props := schema["properties"].(map[string]any)
	styleMetrics := props["style_metrics"].(map[string]any)
	if styleMetrics["type"] != "object" || styleMetrics["nullable"] != true {
		t.Fatalf("expected type=object and nullable=true on style_metrics, got %+v", styleMetrics)
	}
	if styleProps, ok := styleMetrics["properties"].(map[string]any); !ok || len(styleProps) == 0 {
		t.Fatalf("expected non-empty properties on nested object style_metrics, got %+v", styleMetrics)
	}
}

func TestGeminiAdapters_OmitSamplingParamsWhenThinkingEnabled(t *testing.T) {
	thinkingOn := true
	thinkingOff := false

	t.Run("generateContent omits temperature and topP when thinking enabled", func(t *testing.T) {
		payload, err := toGeminiRequest(nativeTextRequest{
			Model:                    "gemini-4-hydrogen",
			Messages:                 []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hello"}},
			Temperature:              0.7,
			TopP:                     0.9,
			ThinkingEnabled:          &thinkingOn,
			ReasoningEffort:          "high",
			SupportedThinkingEfforts: []string{"low", "medium", "high"},
			Metadata:                 map[string]any{"gemini_thinking_mode": "level"},
		})
		if err != nil {
			t.Fatalf("toGeminiRequest failed: %v", err)
		}
		if payload.GenerationConfig.ThinkingConfig == nil {
			t.Fatalf("expected thinkingConfig when thinking enabled")
		}
		if payload.GenerationConfig.Temperature != 0 || payload.GenerationConfig.TopP != 0 {
			t.Fatalf("expected temperature and topP omitted when thinking enabled, got temp=%v topP=%v", payload.GenerationConfig.Temperature, payload.GenerationConfig.TopP)
		}
	})

	t.Run("generateContent preserves temperature and topP when thinking off", func(t *testing.T) {
		payload, err := toGeminiRequest(nativeTextRequest{
			Model:           "gemini-4-hydrogen",
			Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hello"}},
			Temperature:     0.7,
			TopP:            0.9,
			ThinkingEnabled: &thinkingOff,
		})
		if err != nil {
			t.Fatalf("toGeminiRequest failed: %v", err)
		}
		if payload.GenerationConfig.ThinkingConfig != nil {
			t.Fatalf("expected nil thinkingConfig when thinking off")
		}
		if payload.GenerationConfig.Temperature != 0.7 || payload.GenerationConfig.TopP != 0.9 {
			t.Fatalf("expected temperature=0.7 topP=0.9 preserved, got temp=%v topP=%v", payload.GenerationConfig.Temperature, payload.GenerationConfig.TopP)
		}
	})

	t.Run("interactions omits temperature and topP when thinking enabled", func(t *testing.T) {
		payload, err := buildGeminiInteractionsRequest(nativeTextRequest{
			Model:                    "gemini-4-hydrogen",
			Messages:                 []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hello"}},
			Temperature:              0.8,
			TopP:                     0.95,
			ThinkingEnabled:          &thinkingOn,
			ReasoningEffort:          "medium",
			SupportedThinkingEfforts: []string{"low", "medium", "high"},
			Metadata:                 map[string]any{"gemini_thinking_mode": "level"},
		}, false)
		if err != nil {
			t.Fatalf("buildGeminiInteractionsRequest failed: %v", err)
		}
		if payload.GenerationConfig == nil || payload.GenerationConfig.ThinkingLevel != "medium" {
			t.Fatalf("expected generationConfig with thinkingLevel=medium, got %+v", payload.GenerationConfig)
		}
		if payload.GenerationConfig.Temperature != 0 || payload.GenerationConfig.TopP != 0 {
			t.Fatalf("expected temperature and topP omitted in interactions, got temp=%v topP=%v", payload.GenerationConfig.Temperature, payload.GenerationConfig.TopP)
		}
	})

	t.Run("interactions preserves temperature and topP when thinking off", func(t *testing.T) {
		payload, err := buildGeminiInteractionsRequest(nativeTextRequest{
			Model:           "gemini-4-hydrogen",
			Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hello"}},
			Temperature:     0.8,
			TopP:            0.95,
			ThinkingEnabled: &thinkingOff,
		}, false)
		if err != nil {
			t.Fatalf("buildGeminiInteractionsRequest failed: %v", err)
		}
		if payload.GenerationConfig == nil || payload.GenerationConfig.Temperature != 0.8 || payload.GenerationConfig.TopP != 0.95 {
			t.Fatalf("expected temperature=0.8 topP=0.95 preserved in interactions, got %+v", payload.GenerationConfig)
		}
	})
}

func TestGeminiAdapters_OmitSamplingParamsViaMetadata(t *testing.T) {
	thinkingOff := false
	req := nativeTextRequest{
		Model:           "gemini-4-hydrogen",
		Messages:        []domain.ChatMessage{{Role: domain.ChatMessageRoleUser, Content: "hello"}},
		Temperature:     0.7,
		TopP:            0.9,
		ThinkingEnabled: &thinkingOff,
		Metadata:        map[string]any{"omit_sampling_params": true},
	}

	payload, err := toGeminiRequest(req)
	if err != nil {
		t.Fatalf("toGeminiRequest failed: %v", err)
	}
	if payload.GenerationConfig.Temperature != 0 || payload.GenerationConfig.TopP != 0 {
		t.Fatalf("expected temperature and topP omitted via metadata, got temp=%v topP=%v", payload.GenerationConfig.Temperature, payload.GenerationConfig.TopP)
	}

	interReq := req
	interReq.Metadata = map[string]any{"gemini_omit_sampling_params": true}
	interPayload, err := buildGeminiInteractionsRequest(interReq, false)
	if err != nil {
		t.Fatalf("buildGeminiInteractionsRequest failed: %v", err)
	}
	if interPayload.GenerationConfig != nil && (interPayload.GenerationConfig.Temperature != 0 || interPayload.GenerationConfig.TopP != 0) {
		t.Fatalf("expected interactions temperature and topP omitted via metadata, got %+v", interPayload.GenerationConfig)
	}
}
