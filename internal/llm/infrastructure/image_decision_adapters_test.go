package infrastructure

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"InkLore/internal/llm/domain"
)

func newTestImageDecisionRouter(server *httptest.Server, target TenantChannelTarget) *ProviderRouter {
	router := &ProviderRouter{
		client:    server.Client(),
		isLiveAPI: true,
	}
	router.SetTenantDispatchResolver(func(_ context.Context, _ domain.TextGenerationRequest) (TenantChannelTarget, error) {
		t := target
		if t.BaseURL == "" {
			t.BaseURL = server.URL
		}
		if t.APIKey == "" {
			t.APIKey = "test-secret-key"
		}
		return t, nil
	})
	return router
}

func TestImageOpenAIGenerateGoldenPayload(t *testing.T) {
	var gotPath, gotAuth string
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Fatalf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"created": 1760000000,
			"data": [
				{"b64_json": "aGVsbG8=", "revised_prompt": "refined prompt"}
			],
			"usage": {
				"input_tokens": 120,
				"output_tokens": 4096,
				"total_tokens": 4216,
				"input_tokens_details": {"text_tokens": 20, "image_tokens": 100}
			}
		}`))
	}))
	defer server.Close()

	router := newTestImageDecisionRouter(server, TenantChannelTarget{
		Protocol:      domain.ProtocolOpenAI,
		UpstreamModel: "gpt-image-2.5",
		ModelType:     domain.ModelTypeImage,
		Capabilities:  []string{"image"},
		Metadata:      map[string]any{"image_api_mode": "openai_images"},
	})

	resp, err := router.GenerateImage(context.Background(), domain.ImageGenerationRequest{
		TenantID:     "t-1",
		ModelID:      "m-1",
		Model:        "gpt-image-2.5",
		Prompt:       "a misty mountain ink painting",
		N:            1,
		Size:         "1024x1024",
		Quality:      "xhigh", // must NOT be silently rewritten to "high"
		OutputFormat: "webp",
		Background:   "transparent",
	})
	if err != nil {
		t.Fatalf("GenerateImage failed: %v", err)
	}

	if gotPath != "/v1/images/generations" {
		t.Fatalf("path = %q, want /v1/images/generations", gotPath)
	}
	if gotAuth != "Bearer test-secret-key" {
		t.Fatalf("auth = %q", gotAuth)
	}
	if gotBody["model"] != "gpt-image-2.5" || gotBody["quality"] != "xhigh" || gotBody["output_format"] != "webp" || gotBody["background"] != "transparent" {
		t.Fatalf("unexpected request payload: %#v", gotBody)
	}
	if len(resp.Images) != 1 || resp.Images[0].B64JSON != "aGVsbG8=" || resp.Images[0].MimeType != "image/webp" || resp.Images[0].RevisedPrompt != "refined prompt" {
		t.Fatalf("unexpected images: %+v", resp.Images)
	}
	if resp.Usage == nil || resp.Usage.InputTokens != 120 || resp.Usage.OutputTokens != 4096 || resp.Usage.ImageInputTokens != 100 || resp.Usage.ImageOutputTokens != 4096 {
		t.Fatalf("unexpected usage: %+v", resp.Usage)
	}
}

func TestImageOpenAIMultipartEditGoldenPayload(t *testing.T) {
	var gotPath string
	var gotForm map[string]string
	var gotFiles [][]byte

	pngBytes := []byte("fake-png-bytes")
	b64PNG := base64.StdEncoding.EncodeToString(pngBytes)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Fatalf("ParseMultipartForm: %v", err)
		}
		gotForm = make(map[string]string)
		for k, vals := range r.MultipartForm.Value {
			if len(vals) > 0 {
				gotForm[k] = vals[0]
			}
		}
		for _, fh := range r.MultipartForm.File["image[]"] {
			f, err := fh.Open()
			if err != nil {
				t.Fatalf("open uploaded file: %v", err)
			}
			raw, _ := io.ReadAll(f)
			_ = f.Close()
			gotFiles = append(gotFiles, raw)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"data": [{"b64_json": "ZWRpdGVk"}],
			"usage": {
				"input_tokens": 300,
				"output_tokens": 1024,
				"input_tokens_details": {"text_tokens": 50, "image_tokens": 250}
			}
		}`))
	}))
	defer server.Close()

	router := newTestImageDecisionRouter(server, TenantChannelTarget{
		Protocol:      domain.ProtocolOpenAI,
		UpstreamModel: "gpt-image-2",
		ModelType:     domain.ModelTypeImage,
		Capabilities:  []string{"image", "vision"},
		Metadata:      map[string]any{"image_api_mode": "openai_images"},
	})

	resp, err := router.GenerateImage(context.Background(), domain.ImageGenerationRequest{
		TenantID: "t-1",
		ModelID:  "m-1",
		Model:    "gpt-image-2",
		Prompt:   "add red seal stamp",
		ReferenceMedia: []domain.BinaryMedia{
			{MimeType: "image/png", Data: b64PNG},
		},
		ReferenceImages: []string{"data:image/webp;base64," + b64PNG},
		InputFidelity:   "high",
		OutputFormat:    "png",
		Quality:         "high",
	})
	if err != nil {
		t.Fatalf("GenerateImage edit failed: %v", err)
	}
	if gotPath != "/v1/images/edits" {
		t.Fatalf("path = %q, want /v1/images/edits", gotPath)
	}
	if gotForm["input_fidelity"] != "high" || gotForm["model"] != "gpt-image-2" || gotForm["output_format"] != "png" {
		t.Fatalf("unexpected form fields: %#v", gotForm)
	}
	if len(gotFiles) != 2 || string(gotFiles[0]) != string(pngBytes) || string(gotFiles[1]) != string(pngBytes) {
		t.Fatalf("expected 2 uploaded image[] parts, got %d", len(gotFiles))
	}
	if resp.Usage == nil || resp.Usage.ImageInputTokens != 250 || resp.Usage.ImageOutputTokens != 1024 {
		t.Fatalf("unexpected edit usage: %+v", resp.Usage)
	}
}

func TestImageResponsesToolGoldenPayload(t *testing.T) {
	var gotPath string
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Fatalf("decode body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id": "resp_123",
			"model": "gpt-5.4",
			"output": [
				{
					"type": "image_generation_call",
					"status": "completed",
					"result": "cmVzcG9uc2VfaW1n",
					"revised_prompt": "ink landscape"
				}
			],
			"usage": {
				"input_tokens": 45,
				"output_tokens": 500,
				"total_tokens": 545,
				"output_tokens_details": {"image_tokens": 480}
			}
		}`))
	}))
	defer server.Close()

	router := newTestImageDecisionRouter(server, TenantChannelTarget{
		Protocol:      domain.ProtocolOpenAI,
		UpstreamModel: "gpt-5.4",
		ModelType:     domain.ModelTypeImage,
		Capabilities:  []string{"image"},
		Metadata:      map[string]any{"image_api_mode": "responses_tool"},
	})

	resp, err := router.GenerateImage(context.Background(), domain.ImageGenerationRequest{
		TenantID:     "t-1",
		ModelID:      "m-1",
		Model:        "gpt-5.4",
		Prompt:       "draw bamboo",
		OutputFormat: "png",
	})
	if err != nil {
		t.Fatalf("responses_tool failed: %v", err)
	}
	if gotPath != "/v1/responses" {
		t.Fatalf("path = %q, want /v1/responses", gotPath)
	}
	tools, _ := gotBody["tools"].([]any)
	if len(tools) != 1 || tools[0].(map[string]any)["type"] != "image_generation" {
		t.Fatalf("expected built-in image_generation tool, got %#v", gotBody["tools"])
	}
	if len(resp.Images) != 1 || resp.Images[0].B64JSON != "cmVzcG9uc2VfaW1n" {
		t.Fatalf("unexpected images: %+v", resp.Images)
	}
	if resp.Usage == nil || resp.Usage.ImageOutputTokens != 480 || resp.Usage.OutputTokens != 500 {
		t.Fatalf("unexpected usage: %+v", resp.Usage)
	}
}

func TestImageGeminiContentAndPredictGoldenPayload(t *testing.T) {
	t.Run("gemini_content", func(t *testing.T) {
		var gotPath, gotKey string
		var gotBody map[string]any

		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			gotKey = r.Header.Get("x-goog-api-key")
			if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
				t.Fatalf("decode body: %v", err)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"candidates": [{
					"content": {
						"parts": [
							{"text": "bamboo ink"},
							{"inlineData": {"mimeType": "image/png", "data": "Z2VtaW5pX2ltZw=="}}
						]
					},
					"finishReason": "STOP"
				}],
				"usageMetadata": {
					"promptTokenCount": 300,
					"candidatesTokenCount": 1290,
					"totalTokenCount": 1590,
					"promptTokensDetails": [{"modality": "IMAGE", "tokenCount": 258}],
					"candidatesTokensDetails": [{"modality": "IMAGE", "tokenCount": 1290}]
				}
			}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolGemini,
			BaseURL:       server.URL + "/v1beta",
			UpstreamModel: "gemini-3.1-flash-image-preview",
			ModelType:     domain.ModelTypeImage,
			Capabilities:  []string{"image", "vision"},
			Metadata:      map[string]any{"image_api_mode": "gemini_content"},
		})

		resp, err := router.GenerateImage(context.Background(), domain.ImageGenerationRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Model:    "gemini-3.1-flash-image-preview",
			Prompt:   "repaint in ink style",
			ReferenceMedia: []domain.BinaryMedia{
				{MimeType: "image/png", Data: "AAAA"},
			},
			OutputFormat: "png",
		})
		if err != nil {
			t.Fatalf("gemini_content failed: %v", err)
		}
		if gotPath != "/v1beta/models/gemini-3.1-flash-image-preview:generateContent" {
			t.Fatalf("path = %q", gotPath)
		}
		if gotKey != "test-secret-key" {
			t.Fatalf("x-goog-api-key = %q", gotKey)
		}
		genCfg := gotBody["generationConfig"].(map[string]any)
		mods := genCfg["responseModalities"].([]any)
		if len(mods) != 1 || mods[0] != "IMAGE" {
			t.Fatalf("unexpected responseModalities: %#v", mods)
		}
		if len(resp.Images) != 1 || resp.Images[0].B64JSON != "Z2VtaW5pX2ltZw==" {
			t.Fatalf("unexpected images: %+v", resp.Images)
		}
		if resp.Usage == nil || resp.Usage.InputTokens != 300 || resp.Usage.ImageInputTokens != 258 || resp.Usage.ImageOutputTokens != 1290 {
			t.Fatalf("unexpected usage: %+v", resp.Usage)
		}
	})

	t.Run("gemini_predict_per_image_without_usage", func(t *testing.T) {
		var gotPath string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"predictions": [
					{"bytesBase64Encoded": "aW1hZ2VuX291dA==", "mimeType": "image/jpeg"}
				]
			}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolGemini,
			UpstreamModel: "imagen-4.0-generate-001",
			ModelType:     domain.ModelTypeImage,
			Capabilities:  []string{"image"},
			Metadata:      map[string]any{"image_api_mode": "gemini_predict"},
		})

		resp, err := router.GenerateImage(context.Background(), domain.ImageGenerationRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Model:    "imagen-4.0-generate-001",
			Prompt:   "mountain",
		})
		if err != nil {
			t.Fatalf("gemini_predict failed: %v", err)
		}
		if gotPath != "/v1beta/models/imagen-4.0-generate-001:predict" {
			t.Fatalf("path = %q", gotPath)
		}
		if len(resp.Images) != 1 || resp.Images[0].B64JSON != "aW1hZ2VuX291dA==" || resp.Images[0].MimeType != "image/jpeg" {
			t.Fatalf("unexpected images: %+v", resp.Images)
		}
		if resp.Usage == nil || resp.Usage.InputTokens != 0 || resp.Usage.OutputTokens != 0 {
			t.Fatalf("expected non-nil zero Usage without fake tokens, got %+v", resp.Usage)
		}
	})
}

func TestImageVisionDenialAndFailClosedErrors(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("upstream should not be called on preflight denial: %s", r.URL.Path)
	}))
	defer server.Close()

	// Vision gate denial
	router := newTestImageDecisionRouter(server, TenantChannelTarget{
		Protocol:      domain.ProtocolOpenAI,
		UpstreamModel: "gpt-image-2",
		ModelType:     domain.ModelTypeImage,
		Capabilities:  []string{"image"}, // no "vision"
		Metadata:      map[string]any{"image_api_mode": "openai_images"},
	})
	_, err := router.GenerateImage(context.Background(), domain.ImageGenerationRequest{
		TenantID:       "t-1",
		ModelID:        "m-1",
		Model:          "gpt-image-2",
		Prompt:         "edit this",
		ReferenceMedia: []domain.BinaryMedia{{MimeType: "image/png", Data: "AAAA"}},
	})
	if !errors.Is(err, domain.ErrVisionNotSupported) {
		t.Fatalf("err = %v, want ErrVisionNotSupported", err)
	}

	// Unsupported protocol (e.g. anthropic) -> ErrCapability, zero fallback
	routerAnthropic := newTestImageDecisionRouter(server, TenantChannelTarget{
		Protocol:      domain.ProtocolAnthropic,
		UpstreamModel: "claude-sonnet-5",
		ModelType:     domain.ModelTypeImage,
		Capabilities:  []string{"image"},
	})
	_, err = routerAnthropic.GenerateImage(context.Background(), domain.ImageGenerationRequest{
		TenantID: "t-1",
		ModelID:  "m-1",
		Model:    "claude-sonnet-5",
		Prompt:   "draw",
	})
	if !errors.Is(err, domain.ErrCapability) {
		t.Fatalf("err = %v, want ErrCapability", err)
	}

	// Unconfigured resolver -> fail closed (ErrChannelUnavailable)
	noResolverRouter := &ProviderRouter{client: server.Client(), isLiveAPI: true}
	_, err = noResolverRouter.GenerateImage(context.Background(), domain.ImageGenerationRequest{
		Model:  "gpt-image-2",
		Prompt: "draw",
	})
	if !errors.Is(err, domain.ErrChannelUnavailable) {
		t.Fatalf("err = %v, want ErrChannelUnavailable", err)
	}
}

func TestDecisionGeminiOrderedScoreChoiceAndNoulGoldenPayload(t *testing.T) {
	var gotPath, gotKey, gotAuth string
	var rawReqBytes []byte

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotKey = r.Header.Get("x-goog-api-key")
		gotAuth = r.Header.Get("Authorization")
		rawReqBytes, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"model": "gemini-decision-1",
			"answers": {
				"is_coherent": {"type": "noul", "noul": 0.92, "confidence": 0.92},
				"tone_route": {"type": "choice", "choice": "dark", "probabilities": {"dark": 0.81, "light": 0.19}},
				"pacing_score": {"type": "score", "choice": "3: Good", "expected_score": 2.8, "probabilities": {"1: Poor": 0.05, "2: Fair": 0.15, "3: Good": 0.80}}
			},
			"usage": {
				"input_tokens": 512,
				"output_tokens": 99,
				"input_tokens_details": {"text_tokens": 254, "image_tokens": 258}
			}
		}`))
	}))
	defer server.Close()

	router := newTestImageDecisionRouter(server, TenantChannelTarget{
		Protocol:      domain.ProtocolGemini,
		BaseURL:       server.URL + "/v1beta",
		UpstreamModel: "gemini-decision-1",
		ModelType:     domain.ModelTypeDecision,
		Capabilities:  []string{"decision", "vision"},
	})

	res, err := router.Decide(context.Background(), domain.DecisionRequest{
		TenantID: "t-1",
		ModelID:  "m-1",
		Model:    "gemini-decision-1",
		Inputs: []domain.ContentBlock{
			{Type: domain.ContentBlockText, Text: "Chapter 12 draft"},
			{Type: domain.ContentBlockImageBase64, MimeType: "image/png", Data: "AAAA"},
		},
		Questions: []domain.DecisionQuestion{
			{Name: "is_coherent", Kind: domain.DecisionKindBoolean, Prompt: "Is the scene coherent?"},
			{
				Name:   "tone_route",
				Kind:   domain.DecisionKindChoice,
				Prompt: "Classify scene tone",
				Options: []domain.DecisionOption{
					{Key: "dark", Description: "Grim and tense"},
					{Key: "light", Description: "Warm and calm"},
				},
			},
			{
				Name:   "pacing_score",
				Kind:   domain.DecisionKindScore,
				Prompt: "Rate narrative pacing",
				Options: []domain.DecisionOption{
					{Key: "1", Description: "Poor"},
					{Key: "2", Description: "Fair"},
					{Key: "3", Description: "Good"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Decide gemini failed: %v", err)
	}

	if gotPath != "/v1beta/decisions" {
		t.Fatalf("path = %q, want /v1beta/decisions", gotPath)
	}
	if gotKey != "test-secret-key" || gotAuth != "" {
		t.Fatalf("unexpected headers: x-goog-api-key=%q Authorization=%q", gotKey, gotAuth)
	}

	var decodedReq struct {
		Model     string         `json:"model"`
		Questions map[string]any `json:"questions"`
	}
	if err := json.Unmarshal(rawReqBytes, &decodedReq); err != nil {
		t.Fatalf("unmarshal sent payload: %v", err)
	}
	if decodedReq.Model != "gemini-decision-1" {
		t.Fatalf("model = %q", decodedReq.Model)
	}

	noulQ := decodedReq.Questions["is_coherent"].(map[string]any)
	if noulQ["type"] != "noul" || noulQ["instructions"] != "Is the scene coherent?" {
		t.Fatalf("unexpected noul question: %#v", noulQ)
	}

	choiceQ := decodedReq.Questions["tone_route"].(map[string]any)
	choiceCriteria, ok := choiceQ["criteria"].(map[string]any)
	if !ok || choiceCriteria["dark"] != "Grim and tense" || choiceCriteria["light"] != "Warm and calm" {
		t.Fatalf("unexpected choice criteria: %#v", choiceQ)
	}

	scoreQ := decodedReq.Questions["pacing_score"].(map[string]any)
	scoreCriteria, ok := scoreQ["criteria"].([]any)
	if !ok {
		t.Fatalf("score criteria MUST be an ordered JSON array, got %T: %#v", scoreQ["criteria"], scoreQ["criteria"])
	}
	wantScoreOrder := []any{"1: Poor", "2: Fair", "3: Good"}
	if !reflect.DeepEqual(scoreCriteria, wantScoreOrder) {
		t.Fatalf("score criteria = %#v, want %#v", scoreCriteria, wantScoreOrder)
	}

	if res.Selected != "true" || res.Confidence != 0.92 {
		t.Fatalf("unexpected primary result: selected=%q confidence=%v", res.Selected, res.Confidence)
	}
	if res.Answers["tone_route"].SelectedKey != "dark" || res.Answers["pacing_score"].ExpectedScore != 2.8 {
		t.Fatalf("unexpected answers map: %+v", res.Answers)
	}
	if res.Usage == nil || res.Usage.InputTokens != 512 || res.Usage.OutputTokens != 0 || res.Usage.ImageInputTokens != 258 {
		t.Fatalf("unexpected usage (OutputTokens must be 0): %+v", res.Usage)
	}
}

func TestDecisionOpenAIAndTypeSafeGoldenPayload(t *testing.T) {
	t.Run("openai_decisions", func(t *testing.T) {
		var gotPath, gotAuth string
		var gotBody map[string]any

		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			gotAuth = r.Header.Get("Authorization")
			_ = json.NewDecoder(r.Body).Decode(&gotBody)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"model": "gpt-6-luna",
				"answers": [
					{"name": "route", "type": "choice", "selected_value": "action", "confidence": 0.87},
					{"name": "quality", "type": "score", "selected_label": "high", "expected_score": 3.0, "confidence": 0.91}
				],
				"usage": {"prompt_tokens": 210, "output_tokens": 5}
			}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolOpenAI,
			UpstreamModel: "gpt-6-luna",
			ModelType:     domain.ModelTypeDecision,
			Capabilities:  []string{"decision"},
		})

		res, err := router.Decide(context.Background(), domain.DecisionRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Model:    "gpt-6-luna",
			Context:  "Hero enters dungeon.",
			Questions: []domain.DecisionQuestion{
				{
					Name:   "route",
					Kind:   domain.DecisionKindChoice,
					Prompt: "Pick genre",
					Options: []domain.DecisionOption{
						{Key: "action", Description: "Combat focus"},
						{Key: "mystery", Description: "Clue focus"},
					},
				},
				{
					Name:   "quality",
					Kind:   domain.DecisionKindScore,
					Prompt: "Quality",
					Options: []domain.DecisionOption{
						{Key: "low", Description: "Weak"},
						{Key: "high", Description: "Strong"},
					},
				},
			},
		})
		if err != nil {
			t.Fatalf("Decide openai failed: %v", err)
		}
		if gotPath != "/v1/decisions" || gotAuth != "Bearer test-secret-key" {
			t.Fatalf("path=%q auth=%q", gotPath, gotAuth)
		}
		qs := gotBody["questions"].([]any)
		if len(qs) != 2 {
			t.Fatalf("expected 2 questions, got %d", len(qs))
		}
		q0 := qs[0].(map[string]any)
		if q0["type"] != "choice" || len(q0["choices"].([]any)) != 2 {
			t.Fatalf("unexpected openai choice question: %#v", q0)
		}
		q1 := qs[1].(map[string]any)
		if q1["type"] != "score" || len(q1["levels"].([]any)) != 2 {
			t.Fatalf("unexpected openai score question: %#v", q1)
		}
		if res.Selected != "action" || res.Confidence != 0.87 {
			t.Fatalf("unexpected primary result: %+v", res)
		}
		if res.Usage == nil || res.Usage.InputTokens != 210 || res.Usage.OutputTokens != 0 {
			t.Fatalf("OutputTokens must be forced to 0, got %+v", res.Usage)
		}
	})

	t.Run("typesafe_systemone_legacy_candidates_bridge", func(t *testing.T) {
		var gotPath string
		var gotBody map[string]any

		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			_ = json.NewDecoder(r.Body).Decode(&gotBody)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"model": "jev",
				"answers": {
					"decision": {"type": "choice", "choice": "worldview", "probabilities": {"worldview": 0.95, "draft": 0.05}}
				},
				"usage": {"input_tokens": 64}
			}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolTypeSafe,
			BaseURL:       server.URL + "/v1",
			UpstreamModel: "jev",
			ModelType:     domain.ModelTypeDecision,
			Capabilities:  []string{"decision"},
		})

		res, err := router.Decide(context.Background(), domain.DecisionRequest{
			TenantID:   "t-1",
			ModelID:    "m-1",
			Model:      "jev",
			Prompt:     "Which module handles this?",
			Context:    "Update faction lore",
			Candidates: []string{"worldview", "draft"},
		})
		if err != nil {
			t.Fatalf("Decide typesafe failed: %v", err)
		}
		if gotPath != "/v1/systemone" {
			t.Fatalf("path = %q, want /v1/systemone", gotPath)
		}
		if gotBody["state"] != "Update faction lore" {
			t.Fatalf("state = %#v", gotBody["state"])
		}
		if res.Selected != "worldview" || res.Confidence != 0.95 {
			t.Fatalf("unexpected legacy bridge result: %+v", res)
		}
		if res.Answers["decision"].SelectedKey != "worldview" || res.Usage.OutputTokens != 0 {
			t.Fatalf("unexpected answer/usage: %+v", res)
		}
	})
}

func TestDecisionVisionDenialMissingUsageAndZeroFallback(t *testing.T) {
	t.Run("vision_denial", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t.Fatalf("upstream should not be called")
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolGemini,
			UpstreamModel: "gemini-decision-1",
			ModelType:     domain.ModelTypeDecision,
			Capabilities:  []string{"decision"}, // no vision
		})
		_, err := router.Decide(context.Background(), domain.DecisionRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Model:    "gemini-decision-1",
			Prompt:   "Check image",
			Inputs:   []domain.ContentBlock{{Type: domain.ContentBlockImageURL, URL: "https://example.com/a.png"}},
		})
		if !errors.Is(err, domain.ErrVisionNotSupported) {
			t.Fatalf("err = %v, want ErrVisionNotSupported", err)
		}
	})

	t.Run("missing_usage_fails_closed", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"gpt-6-luna","answers":[{"name":"decision","type":"predicate","probability":0.8}]}`))
		}))
		defer server.Close()

		router := newTestImageDecisionRouter(server, TenantChannelTarget{
			Protocol:      domain.ProtocolOpenAI,
			UpstreamModel: "gpt-6-luna",
			ModelType:     domain.ModelTypeDecision,
			Capabilities:  []string{"decision"},
		})
		_, err := router.Decide(context.Background(), domain.DecisionRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Model:    "gpt-6-luna",
			Prompt:   "Is valid?",
		})
		if !errors.Is(err, domain.ErrUsageMissing) {
			t.Fatalf("err = %v, want ErrUsageMissing", err)
		}
	})

	t.Run("unsupported_protocol_zero_fallback", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t.Fatalf("must not fall back to chat completions: %s", r.URL.Path)
		}))
		defer server.Close()

		for _, proto := range []string{domain.ProtocolAnthropic, domain.ProtocolResponses, domain.ProtocolInteractions, "openai_decisions"} {
			router := newTestImageDecisionRouter(server, TenantChannelTarget{
				Protocol:      proto,
				UpstreamModel: "some-model",
				ModelType:     domain.ModelTypeDecision,
				Capabilities:  []string{"decision"},
			})
			_, err := router.Decide(context.Background(), domain.DecisionRequest{
				TenantID: "t-1",
				ModelID:  "m-1",
				Model:    "some-model",
				Prompt:   "Route?",
			})
			if !errors.Is(err, domain.ErrCapability) && !strings.Contains(err.Error(), "capability") {
				t.Fatalf("protocol %q: err = %v, want ErrCapability", proto, err)
			}
		}
	})
}

func TestDecisionGeminiRetriesWithBearerOnNonGoogleRelay401(t *testing.T) {
	if !isOfficialGoogleBaseURL("https://generativelanguage.googleapis.com/v1beta") {
		t.Fatalf("expected generativelanguage.googleapis.com to be recognized as official Google URL")
	}
	if isOfficialGoogleBaseURL("https://ai.basui.online") {
		t.Fatalf("expected custom relay not to be recognized as official Google URL")
	}

	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != "Bearer test-secret-key" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"Invalid token"}}`))
			return
		}
		if r.Header.Get("x-goog-api-key") != "test-secret-key" {
			t.Fatalf("expected x-goog-api-key preserved on retry, got %q", r.Header.Get("x-goog-api-key"))
		}
		_, _ = w.Write([]byte(`{
			"model": "gemini-decision-1",
			"answers": {
				"allow": {"type": "noul", "noul": 0.91, "confidence": 0.91, "reason": "ok"}
			},
			"usage": {"input_tokens": 64}
		}`))
	}))
	defer server.Close()

	router := newTestImageDecisionRouter(server, TenantChannelTarget{
		Protocol:      domain.ProtocolGemini,
		BaseURL:       server.URL,
		UpstreamModel: "gemini-decision-1",
		ModelType:     domain.ModelTypeDecision,
		Capabilities:  []string{"decision"},
	})
	res, err := router.Decide(context.Background(), domain.DecisionRequest{
		TenantID: "t-1",
		ModelID:  "m-1",
		Model:    "gemini-decision-1",
		Prompt:   "Approve read-only action?",
		Questions: []domain.DecisionQuestion{
			{Name: "allow", Kind: domain.DecisionKindBoolean, Prompt: "Should allow?"},
		},
	})
	if err != nil {
		t.Fatalf("expected relay 401 retry with Bearer to succeed, got %v", err)
	}
	if calls != 2 || res.Selected != "true" {
		t.Fatalf("unexpected calls=%d selected=%q", calls, res.Selected)
	}
}
