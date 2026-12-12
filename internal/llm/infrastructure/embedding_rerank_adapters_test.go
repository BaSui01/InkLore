package infrastructure

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"InkLore/internal/llm/domain"
)

func testPNGImageBase64(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func int64Ptr(v int64) *int64 {
	return &v
}

func newTenantDispatchRouter(server *httptest.Server, target TenantChannelTarget) *ProviderRouter {
	target.BaseURL = server.URL
	if target.APIKey == "" {
		target.APIKey = "test-secret-key"
	}
	r := &ProviderRouter{
		client:    server.Client(),
		isLiveAPI: true,
	}
	r.SetTenantDispatchResolver(func(_ context.Context, _ domain.TextGenerationRequest) (TenantChannelTarget, error) {
		return target, nil
	})
	return r
}

func TestEmbeddingsOpenAIWireAndDimensionFallback(t *testing.T) {
	var seenPath, seenAuth string
	var payload map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.Path
		seenAuth = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Fatalf("decode request: %v", err)
		}
		vec0 := make([]float32, 128)
		vec1 := make([]float32, 128)
		vec0[0] = 0.5
		vec1[1] = 0.75
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "text-embedding-3-large",
			"data": []map[string]any{
				{"index": 1, "embedding": vec1},
				{"index": 0, "embedding": vec0},
			},
			"usage": map[string]any{
				"prompt_tokens": 12,
				"total_tokens":  12,
			},
		})
	}))
	defer server.Close()

	router := newTenantDispatchRouter(server, TenantChannelTarget{
		UpstreamModel:       "text-embedding-3-large",
		Protocol:            "openai",
		ModelType:           domain.ModelTypeEmbedding,
		Capabilities:        []string{"embedding"},
		EmbeddingDimensions: int64Ptr(128),
	})
	recorder := &chatUsageRecorder{}
	router.SetUsageRecorder(recorder)

	res, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
		TenantID:        "tenant-1",
		ModelID:         "model-1",
		PolicyVersionID: "pv-1",
		TaskKey:         domain.TaskKeyEmbedding,
		Inputs:          []string{"hello world", "second chunk"},
	})
	if err != nil {
		t.Fatalf("Embeddings failed: %v", err)
	}
	if seenPath != "/v1/embeddings" {
		t.Fatalf("path = %q, want /v1/embeddings", seenPath)
	}
	if seenAuth != "Bearer test-secret-key" {
		t.Fatalf("Authorization = %q", seenAuth)
	}
	if payload["model"] != "text-embedding-3-large" {
		t.Fatalf("model = %v", payload["model"])
	}
	if payload["dimensions"] != float64(128) {
		t.Fatalf("dimensions = %v, want 128", payload["dimensions"])
	}
	if payload["encoding_format"] != "float" {
		t.Fatalf("encoding_format = %v, want float", payload["encoding_format"])
	}
	if len(res.Vectors) != 2 || len(res.Vectors[0]) != 128 || res.Vectors[0][0] != 0.5 || res.Vectors[1][1] != 0.75 {
		t.Fatalf("unexpected vectors ordering or dimensions: %+v", len(res.Vectors))
	}
	if len(recorder.records) != 1 || recorder.records[0].InputTokens != 12 || recorder.records[0].OutputTokens != 0 {
		t.Fatalf("unexpected usage records: %+v", recorder.records)
	}
}

func TestEmbeddingsTenantResolverFallbackWhenDispatchResolverNil(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		vec := make([]float32, 64)
		vec[0] = 1
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "voyage-3.5",
			"data":  []map[string]any{{"index": 0, "embedding": vec}},
			"usage": map[string]any{"prompt_tokens": 5, "total_tokens": 5},
		})
	}))
	defer server.Close()

	router := &ProviderRouter{client: server.Client()}
	router.SetTenantResolver(func(_ context.Context, tenantID, modelID string) (TenantChannelTarget, error) {
		if tenantID != "t-1" || modelID != "m-1" {
			return TenantChannelTarget{}, fmt.Errorf("unexpected args %s/%s", tenantID, modelID)
		}
		return TenantChannelTarget{
			BaseURL:             server.URL + "/v1",
			APIKey:              "voyage-key",
			UpstreamModel:       "voyage-3.5",
			Protocol:            "openai",
			ModelType:           domain.ModelTypeEmbedding,
			EmbeddingDimensions: int64Ptr(64),
		}, nil
	})

	res, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
		TenantID: "t-1",
		ModelID:  "m-1",
		Inputs:   []string{"hello"},
	})
	if err != nil {
		t.Fatalf("Embeddings via tenantResolver failed: %v", err)
	}
	if res.Model != "voyage-3.5" || len(res.Vectors) != 1 || len(res.Vectors[0]) != 64 {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestEmbeddingsGeminiSingleMultimodalAndTaskTypeGating(t *testing.T) {
	t.Run("task_type omitted when supports_task_type absent and L2 normalized below 3072", func(t *testing.T) {
		var seenPath, seenKey string
		var payload map[string]any
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seenPath = r.URL.Path
			seenKey = r.Header.Get("x-goog-api-key")
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatalf("decode request: %v", err)
			}
			vec := make([]float32, 128)
			vec[0] = 3.0
			vec[1] = 4.0
			_ = json.NewEncoder(w).Encode(map[string]any{
				"embedding": map[string]any{"values": vec},
				// Omit usageMetadata to verify local tokenizer estimation fallback for Gemini.
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel:       "gemini-embedding-2",
			Protocol:            "gemini",
			ModelType:           domain.ModelTypeEmbedding,
			Capabilities:        []string{"embedding", "vision"},
			EmbeddingDimensions: int64Ptr(128),
			Metadata: map[string]any{
				"requires_l2_norm": true,
			},
		})
		recorder := &chatUsageRecorder{}
		router.SetUsageRecorder(recorder)

		imgB64 := testPNGImageBase64(t, 64, 64)
		res, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Inputs:   []string{"character portrait"},
			MultimodalInputs: []domain.ContentBlock{
				{Type: domain.ContentBlockImageBase64, MimeType: "image/png", Data: imgB64},
			},
			TaskType: "RETRIEVAL_DOCUMENT",
		})
		if err != nil {
			t.Fatalf("Embeddings failed: %v", err)
		}
		if seenPath != "/v1beta/models/gemini-embedding-2:embedContent" {
			t.Fatalf("path = %q", seenPath)
		}
		if seenKey != "test-secret-key" {
			t.Fatalf("x-goog-api-key = %q", seenKey)
		}
		if _, hasTaskType := payload["taskType"]; hasTaskType {
			t.Fatalf("expected taskType to be omitted when supports_task_type is false/absent, got %v", payload["taskType"])
		}
		if payload["outputDimensionality"] != float64(128) {
			t.Fatalf("outputDimensionality = %v, want 128", payload["outputDimensionality"])
		}
		if len(res.Vectors) != 1 || len(res.Vectors[0]) != 128 {
			t.Fatalf("unexpected vectors shape")
		}
		var normSq float64
		for _, v := range res.Vectors[0] {
			normSq += float64(v) * float64(v)
		}
		if math.Abs(math.Sqrt(normSq)-1.0) > 1e-5 {
			t.Fatalf("expected unit L2 norm, got %v", math.Sqrt(normSq))
		}
		if math.Abs(float64(res.Vectors[0][0])-0.6) > 1e-5 || math.Abs(float64(res.Vectors[0][1])-0.8) > 1e-5 {
			t.Fatalf("unexpected normalized values: [%v, %v]", res.Vectors[0][0], res.Vectors[0][1])
		}
		if len(recorder.records) != 1 || recorder.records[0].InputTokens <= 0 {
			t.Fatalf("expected positive estimated input tokens recorded, got %+v", recorder.records)
		}
	})

	t.Run("batchEmbedContents includes taskType when supports_task_type=true and skips L2 norm at 3072", func(t *testing.T) {
		var seenPath string
		var payload struct {
			Requests []map[string]any `json:"requests"`
		}
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seenPath = r.URL.Path
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatalf("decode request: %v", err)
			}
			v1 := make([]float32, 3072)
			v2 := make([]float32, 3072)
			v1[0] = 2.0
			v2[1] = 5.0
			_ = json.NewEncoder(w).Encode(map[string]any{
				"embeddings": []map[string]any{
					{"values": v1},
					{"values": v2},
				},
				"usageMetadata": map[string]any{
					"promptTokenCount": 9,
					"totalTokenCount":  9,
				},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel:       "gemini-embedding-001",
			Protocol:            "gemini",
			ModelType:           domain.ModelTypeEmbedding,
			Capabilities:        []string{"embedding"},
			EmbeddingDimensions: int64Ptr(3072),
			Metadata: map[string]any{
				"supports_task_type": true,
				"requires_l2_norm":   true,
			},
		})

		res, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Inputs:   []string{"first", "second"},
			TaskType: "SEMANTIC_SIMILARITY",
		})
		if err != nil {
			t.Fatalf("Embeddings batch failed: %v", err)
		}
		if seenPath != "/v1beta/models/gemini-embedding-001:batchEmbedContents" {
			t.Fatalf("path = %q", seenPath)
		}
		if len(payload.Requests) != 2 {
			t.Fatalf("expected 2 batch requests, got %d", len(payload.Requests))
		}
		for i, reqItem := range payload.Requests {
			if reqItem["taskType"] != "SEMANTIC_SIMILARITY" {
				t.Fatalf("request[%d].taskType = %v", i, reqItem["taskType"])
			}
			if reqItem["model"] != "models/gemini-embedding-001" {
				t.Fatalf("request[%d].model = %v", i, reqItem["model"])
			}
		}
		if res.Vectors[0][0] != 2.0 || res.Vectors[1][1] != 5.0 {
			t.Fatalf("expected 3072-dim vectors not to be renormalized, got %v / %v", res.Vectors[0][0], res.Vectors[1][1])
		}
	})

	t.Run("gemini missing usageMetadata fails with ErrUsageMissing when require_upstream_usage=true", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			vec := make([]float32, 64)
			vec[0] = 1
			_ = json.NewEncoder(w).Encode(map[string]any{
				"embedding": map[string]any{"values": vec},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel:       "gemini-embedding-2",
			Protocol:            "gemini",
			ModelType:           domain.ModelTypeEmbedding,
			EmbeddingDimensions: int64Ptr(64),
			Metadata: map[string]any{
				"require_upstream_usage": true,
			},
		})

		_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Inputs:   []string{"hello"},
		})
		if !errors.Is(err, domain.ErrUsageMissing) {
			t.Fatalf("expected ErrUsageMissing, got %v", err)
		}
	})
}

func TestEmbeddingsRejectsErrorsFailClosed(t *testing.T) {
	t.Run("rejects empty inputs", func(t *testing.T) {
		router := &ProviderRouter{isLiveAPI: true}
		for _, inputs := range [][]string{nil, {}, {"   "}} {
			_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{Inputs: inputs})
			if !errors.Is(err, domain.ErrInvalid) {
				t.Fatalf("expected ErrInvalid for %v, got %v", inputs, err)
			}
		}
	})

	t.Run("never falls back to global resolveUpstream", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			t.Fatal("global pool must never be called")
		}))
		defer server.Close()

		router := &ProviderRouter{
			client:    server.Client(),
			apiKey:    "legacy-global-key",
			baseURL:   server.URL,
			protocol:  "openai",
			isLiveAPI: true,
		}
		_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			Model:  "text-embedding-3-small",
			Inputs: []string{"hello"},
		})
		if !errors.Is(err, domain.ErrProviderNotConfigured) {
			t.Fatalf("expected ErrProviderNotConfigured without tenant resolver, got %v", err)
		}
	})

	t.Run("rejects missing model", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			t.Fatal("upstream must not be called when model is missing")
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel: "",
			Protocol:      "openai",
		})
		_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Inputs:   []string{"hello"},
		})
		if !errors.Is(err, domain.ErrInvalid) {
			t.Fatalf("expected ErrInvalid for missing model, got %v", err)
		}
	})

	t.Run("rejects vision input without vision capability", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			t.Fatal("upstream must not be called without vision capability")
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel: "gemini-embedding-2",
			Protocol:      "gemini",
			Capabilities:  []string{"embedding"},
		})
		_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			MultimodalInputs: []domain.ContentBlock{
				{Type: domain.ContentBlockImageBase64, MimeType: "image/png", Data: testPNGImageBase64(t, 16, 16)},
			},
		})
		if !errors.Is(err, domain.ErrVisionNotSupported) {
			t.Fatalf("expected ErrVisionNotSupported, got %v", err)
		}
	})

	t.Run("rejects requested dimension mismatch against model dimensions", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			t.Fatal("upstream must not be called on dimension mismatch")
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel:       "text-embedding-3-large",
			Protocol:            "openai",
			EmbeddingDimensions: int64Ptr(1536),
		})
		_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID:   "t-1",
			ModelID:    "m-1",
			Inputs:     []string{"hello"},
			Dimensions: 512,
		})
		if !errors.Is(err, domain.ErrCapability) {
			t.Fatalf("expected ErrCapability, got %v", err)
		}
	})

	t.Run("rejects upstream vector dimension mismatch", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "text-embedding-3-large",
				"data":  []map[string]any{{"index": 0, "embedding": make([]float32, 64)}},
				"usage": map[string]any{"prompt_tokens": 2, "total_tokens": 2},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel:       "text-embedding-3-large",
			Protocol:            "openai",
			EmbeddingDimensions: int64Ptr(128),
		})
		_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Inputs:   []string{"hello"},
		})
		var httpErr domain.HTTPStatusError
		if errors.Is(err, domain.ErrInvalid) || !errors.As(err, &httpErr) || !strings.Contains(err.Error(), "dimension mismatch") {
			t.Fatalf("expected upstream HTTPStatusError dimension mismatch (not ErrInvalid), got %v", err)
		}
	})

	t.Run("rejects openai missing usage", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "text-embedding-3-large",
				"data":  []map[string]any{{"index": 0, "embedding": make([]float32, 64)}},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel:       "text-embedding-3-large",
			Protocol:            "openai",
			EmbeddingDimensions: int64Ptr(64),
		})
		_, err := router.Embeddings(context.Background(), domain.EmbeddingRequest{
			TenantID: "t-1",
			ModelID:  "m-1",
			Inputs:   []string{"hello"},
		})
		if !errors.Is(err, domain.ErrUsageMissing) {
			t.Fatalf("expected ErrUsageMissing, got %v", err)
		}
	})
}

func TestRerankAllWireFormats(t *testing.T) {
	t.Run("cohere_v2", func(t *testing.T) {
		var seenPath string
		var payload map[string]any
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seenPath = r.URL.Path
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatalf("decode: %v", err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "rerank-1",
				"results": []map[string]any{
					{"index": 0, "relevance_score": 0.25, "document": map[string]string{"text": "doc0"}},
					{"index": 2, "relevance_score": 0.92, "document": map[string]string{"text": "doc2"}},
				},
				"meta": map[string]any{
					"billed_units": map[string]any{"search_units": 1, "input_tokens": 42},
				},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel: "rerank-v3.5",
			Protocol:      "openai",
			ModelType:     domain.ModelTypeRerank,
			Metadata:      map[string]any{"rerank_wire_format": "cohere_v2"},
		})
		res, err := router.Rerank(context.Background(), domain.RerankRequest{
			TenantID:        "t-1",
			ModelID:         "m-1",
			Query:           "magic sword",
			Documents:       []string{"doc0", "doc1", "doc2"},
			TopN:            2,
			ReturnDocuments: true,
		})
		if err != nil {
			t.Fatalf("Rerank cohere_v2 failed: %v", err)
		}
		if seenPath != "/v2/rerank" {
			t.Fatalf("path = %q, want /v2/rerank", seenPath)
		}
		if payload["top_n"] != float64(2) || payload["return_documents"] != true {
			t.Fatalf("unexpected payload: %+v", payload)
		}
		if len(res.Results) != 2 || res.Results[0].Index != 2 || res.Results[0].Document != "doc2" {
			t.Fatalf("results not sorted descending: %+v", res.Results)
		}
		if res.Usage == nil || res.Usage.InputTokens != 42 || res.Usage.OutputTokens != 0 {
			t.Fatalf("unexpected usage: %+v", res.Usage)
		}
	})

	t.Run("voyage_v1", func(t *testing.T) {
		var seenPath string
		var payload map[string]any
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seenPath = r.URL.Path
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatalf("decode: %v", err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "rerank-2",
				"data": []map[string]any{
					{"index": 1, "relevance_score": 0.4, "document": "doc1"},
					{"index": 0, "relevance_score": 0.85, "document": "doc0"},
				},
				"usage": map[string]any{"total_tokens": 88},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel: "rerank-2",
			Protocol:      "openai",
			ModelType:     domain.ModelTypeRerank,
			Metadata:      map[string]any{"rerank_wire_format": "voyage_v1"},
		})
		res, err := router.Rerank(context.Background(), domain.RerankRequest{
			TenantID:        "t-1",
			ModelID:         "m-1",
			Query:           "dragon",
			Documents:       []string{"doc0", "doc1"},
			ReturnDocuments: true,
		})
		if err != nil {
			t.Fatalf("Rerank voyage_v1 failed: %v", err)
		}
		if seenPath != "/v1/rerank" {
			t.Fatalf("path = %q, want /v1/rerank", seenPath)
		}
		if payload["top_k"] != float64(2) {
			t.Fatalf("expected top_k=2, got %v", payload["top_k"])
		}
		if len(res.Results) != 2 || res.Results[0].Index != 0 || res.Results[0].Document != "doc0" {
			t.Fatalf("unexpected results: %+v", res.Results)
		}
		if res.Usage == nil || res.Usage.InputTokens != 88 || res.Usage.TotalTokens != 88 || res.Usage.OutputTokens != 0 {
			t.Fatalf("unexpected usage: %+v", res.Usage)
		}
	})

	t.Run("openai_v1", func(t *testing.T) {
		var seenPath string
		var payload map[string]any
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seenPath = r.URL.Path
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatalf("decode: %v", err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "bge-reranker-v2-m3",
				"results": []map[string]any{
					{"index": 0, "relevance_score": 0.12},
					{"index": 1, "relevance_score": 0.99},
				},
				"usage": map[string]any{"prompt_tokens": 60, "total_tokens": 60},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel: "bge-reranker-v2-m3",
			Protocol:      "openai",
			ModelType:     domain.ModelTypeRerank,
			Metadata:      map[string]any{"rerank_wire_format": "openai_v1"},
		})
		res, err := router.Rerank(context.Background(), domain.RerankRequest{
			TenantID:  "t-1",
			ModelID:   "m-1",
			Query:     "alchemy",
			Documents: []string{"d0", "d1"},
			TopN:      1,
		})
		if err != nil {
			t.Fatalf("Rerank openai_v1 failed: %v", err)
		}
		if seenPath != "/v1/rerank" {
			t.Fatalf("path = %q, want /v1/rerank", seenPath)
		}
		if payload["top_n"] != float64(1) {
			t.Fatalf("top_n = %v, want 1", payload["top_n"])
		}
		if len(res.Results) != 1 || res.Results[0].Index != 1 {
			t.Fatalf("expected top 1 result index 1, got %+v", res.Results)
		}
		if res.Usage == nil || res.Usage.InputTokens != 60 || res.Usage.OutputTokens != 0 {
			t.Fatalf("unexpected usage: %+v", res.Usage)
		}
	})
}

func TestRerankValidationAndErrors(t *testing.T) {
	t.Run("missing query, empty documents, top_n out of range", func(t *testing.T) {
		router := &ProviderRouter{isLiveAPI: true}
		cases := []domain.RerankRequest{
			{Query: "", Documents: []string{"a"}},
			{Query: "q", Documents: nil},
			{Query: "q", Documents: []string{"a"}, TopN: 2},
			{Query: "q", Documents: []string{"a"}, TopN: -1},
		}
		for i, tc := range cases {
			if _, err := router.Rerank(context.Background(), tc); !errors.Is(err, domain.ErrInvalid) {
				t.Fatalf("case %d: expected ErrInvalid, got %v", i, err)
			}
		}
	})

	t.Run("rejects vision capability, wrong protocol, and missing wire format", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			t.Fatal("upstream must not be called")
		}))
		defer server.Close()

		targets := []TenantChannelTarget{
			{UpstreamModel: "r", Protocol: "openai", Capabilities: []string{"vision"}, Metadata: map[string]any{"rerank_wire_format": "cohere_v2"}},
			{UpstreamModel: "r", Protocol: "gemini", Metadata: map[string]any{"rerank_wire_format": "cohere_v2"}},
			{UpstreamModel: "r", Protocol: "openai", Metadata: nil},
			{UpstreamModel: "r", Protocol: "openai", Metadata: map[string]any{"rerank_wire_format": "unknown"}},
		}
		for i, target := range targets {
			router := newTenantDispatchRouter(server, target)
			_, err := router.Rerank(context.Background(), domain.RerankRequest{
				TenantID:  "t-1",
				ModelID:   "m-1",
				Query:     "q",
				Documents: []string{"a"},
			})
			if !errors.Is(err, domain.ErrCapability) {
				t.Fatalf("case %d: expected ErrCapability, got %v", i, err)
			}
		}
	})

	t.Run("rejects missing usage across wire formats", func(t *testing.T) {
		for _, wf := range []string{"cohere_v2", "voyage_v1", "openai_v1"} {
			t.Run(wf, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					switch wf {
					case "cohere_v2", "openai_v1":
						_ = json.NewEncoder(w).Encode(map[string]any{
							"results": []map[string]any{{"index": 0, "relevance_score": 0.9}},
						})
					case "voyage_v1":
						_ = json.NewEncoder(w).Encode(map[string]any{
							"data": []map[string]any{{"index": 0, "relevance_score": 0.9}},
						})
					}
				}))
				defer server.Close()

				router := newTenantDispatchRouter(server, TenantChannelTarget{
					UpstreamModel: "r",
					Protocol:      "openai",
					Metadata:      map[string]any{"rerank_wire_format": wf},
				})
				_, err := router.Rerank(context.Background(), domain.RerankRequest{
					TenantID:  "t-1",
					ModelID:   "m-1",
					Query:     "q",
					Documents: []string{"a"},
				})
				if !errors.Is(err, domain.ErrUsageMissing) {
					t.Fatalf("expected ErrUsageMissing for %s, got %v", wf, err)
				}
			})
		}
	})

	t.Run("rejects out of bounds index", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"results": []map[string]any{{"index": 3, "relevance_score": 0.9}},
				"usage":   map[string]any{"prompt_tokens": 10, "total_tokens": 10},
			})
		}))
		defer server.Close()

		router := newTenantDispatchRouter(server, TenantChannelTarget{
			UpstreamModel: "r",
			Protocol:      "openai",
			Metadata:      map[string]any{"rerank_wire_format": "openai_v1"},
		})
		_, err := router.Rerank(context.Background(), domain.RerankRequest{
			TenantID:  "t-1",
			ModelID:   "m-1",
			Query:     "q",
			Documents: []string{"a", "b"},
		})
		var httpErr domain.HTTPStatusError
		if errors.Is(err, domain.ErrInvalid) || !errors.As(err, &httpErr) {
			t.Fatalf("expected upstream HTTPStatusError for out of bounds index (not ErrInvalid), got %v", err)
		}
	})
}
