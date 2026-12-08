package domain

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"strings"
	"testing"
)

func encodeSyntheticPNG(t *testing.T, w, h int) string {
	t.Helper()
	var buf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func encodeSyntheticJPEG(t *testing.T, w, h int) string {
	t.Helper()
	var buf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 50}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func encodeSyntheticGIF(t *testing.T, w, h int) string {
	t.Helper()
	var buf bytes.Buffer
	pal := image.NewPaletted(image.Rect(0, 0, w, h), color.Palette{
		color.RGBA{0, 0, 0, 255},
		color.RGBA{255, 255, 255, 255},
	})
	if err := gif.Encode(&buf, pal, nil); err != nil {
		t.Fatalf("encode gif: %v", err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func makeSyntheticWebPVP8(w, h int) []byte {
	payload := make([]byte, 10)
	payload[0] = 0x10 // keyframe bit 0 == 0
	payload[3] = 0x9d
	payload[4] = 0x01
	payload[5] = 0x2a
	binary.LittleEndian.PutUint16(payload[6:8], uint16(w)&0x3FFF)
	binary.LittleEndian.PutUint16(payload[8:10], uint16(h)&0x3FFF)
	return wrapRIFFWebP("VP8 ", payload)
}

func makeSyntheticWebPVP8L(w, h int) []byte {
	payload := make([]byte, 5)
	payload[0] = 0x2f
	bits := uint32((w-1)&0x3FFF) | (uint32((h-1)&0x3FFF) << 14)
	binary.LittleEndian.PutUint32(payload[1:5], bits)
	return wrapRIFFWebP("VP8L", payload)
}

func makeSyntheticWebPVP8X(w, h int) []byte {
	payload := make([]byte, 10)
	wm1 := uint32(w - 1)
	hm1 := uint32(h - 1)
	payload[4] = byte(wm1)
	payload[5] = byte(wm1 >> 8)
	payload[6] = byte(wm1 >> 16)
	payload[7] = byte(hm1)
	payload[8] = byte(hm1 >> 8)
	payload[9] = byte(hm1 >> 16)
	return wrapRIFFWebP("VP8X", payload)
}

func wrapRIFFWebP(chunkID string, payload []byte) []byte {
	var buf bytes.Buffer
	buf.WriteString("RIFF")
	totalSize := uint32(4 + 8 + len(payload))
	if len(payload)%2 == 1 {
		totalSize++
	}
	_ = binary.Write(&buf, binary.LittleEndian, totalSize)
	buf.WriteString("WEBP")
	buf.WriteString(chunkID)
	_ = binary.Write(&buf, binary.LittleEndian, uint32(len(payload)))
	buf.Write(payload)
	if len(payload)%2 == 1 {
		buf.WriteByte(0)
	}
	return buf.Bytes()
}

func TestDecodeImageDimensions_PNGJPEGGIFWebP(t *testing.T) {
	pngRaw, _ := base64.StdEncoding.DecodeString(encodeSyntheticPNG(t, 120, 80))
	if w, h, err := DecodeImageDimensions(pngRaw); err != nil || w != 120 || h != 80 {
		t.Fatalf("PNG dimensions = (%d,%d, %v), want (120,80,nil)", w, h, err)
	}

	jpegRaw, _ := base64.StdEncoding.DecodeString(encodeSyntheticJPEG(t, 64, 48))
	if w, h, err := DecodeImageDimensions(jpegRaw); err != nil || w != 64 || h != 48 {
		t.Fatalf("JPEG dimensions = (%d,%d, %v), want (64,48,nil)", w, h, err)
	}

	gifRaw, _ := base64.StdEncoding.DecodeString(encodeSyntheticGIF(t, 32, 24))
	if w, h, err := DecodeImageDimensions(gifRaw); err != nil || w != 32 || h != 24 {
		t.Fatalf("GIF dimensions = (%d,%d, %v), want (32,24,nil)", w, h, err)
	}

	if w, h, err := DecodeImageDimensions(makeSyntheticWebPVP8(512, 300)); err != nil || w != 512 || h != 300 {
		t.Fatalf("WebP VP8 dimensions = (%d,%d, %v), want (512,300,nil)", w, h, err)
	}
	if w, h, err := DecodeImageDimensions(makeSyntheticWebPVP8L(777, 444)); err != nil || w != 777 || h != 444 {
		t.Fatalf("WebP VP8L dimensions = (%d,%d, %v), want (777,444,nil)", w, h, err)
	}
	if w, h, err := DecodeImageDimensions(makeSyntheticWebPVP8X(1024, 512)); err != nil || w != 1024 || h != 512 {
		t.Fatalf("WebP VP8X dimensions = (%d,%d, %v), want (1024,512,nil)", w, h, err)
	}
}

func TestDecodeImageDimensions_FailClosed(t *testing.T) {
	for name, payload := range map[string][]byte{
		"empty":        nil,
		"garbage":      []byte("not-an-image"),
		"truncatedPNG": {0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a},
		"badWebP":      []byte("RIFF\x10\x00\x00\x00WEBPVP8 "),
	} {
		t.Run(name, func(t *testing.T) {
			if _, _, err := DecodeImageDimensions(payload); !errors.Is(err, ErrInvalid) {
				t.Fatalf("expected ErrInvalid for %s, got %v", name, err)
			}
		})
	}
}

func TestEstimateImageTokens_ProtocolsAndLimits(t *testing.T) {
	// OpenAI / Responses low detail -> fixed 85 tokens.
	for _, proto := range []string{ProtocolOpenAI, ProtocolResponses} {
		tok, err := EstimateImageTokens(proto, "low", 4096, 4096)
		if err != nil || tok != 85 {
			t.Fatalf("%s low detail = (%d, %v), want (85, nil)", proto, tok, err)
		}
		// High detail 100x100 -> ceil(100/32)*ceil(100/32) = 4*4 = 16 patches.
		tok, err = EstimateImageTokens(proto, "high", 100, 100)
		if err != nil || tok != 16 {
			t.Fatalf("%s 100x100 = (%d, %v), want (16, nil)", proto, tok, err)
		}
		// >30,000 patches -> reject! 10000x10000 -> 313*313 = 97969 > 30000.
		_, err = EstimateImageTokens(proto, "high", 10000, 10000)
		if !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "llm.input_tokens_exceeded") {
			t.Fatalf("%s >30000 patches err = %v, want llm.input_tokens_exceeded", proto, err)
		}
	}

	// Anthropic: ceil(w/28)*ceil(h/28).
	if tok, err := EstimateImageTokens(ProtocolAnthropic, "", 100, 100); err != nil || tok != 16 {
		t.Fatalf("anthropic 100x100 = (%d, %v), want (16, nil)", tok, err)
	}
	if tok, err := EstimateImageTokens(ProtocolAnthropic, "", 56, 29); err != nil || tok != 4 {
		t.Fatalf("anthropic 56x29 = (%d, %v), want (4, nil)", tok, err)
	}

	// Gemini / Interactions: <=384x384 -> 258; else ceil(w/768)*ceil(h/768)*258.
	for _, proto := range []string{ProtocolGemini, ProtocolInteractions} {
		if tok, err := EstimateImageTokens(proto, "", 384, 384); err != nil || tok != 258 {
			t.Fatalf("%s 384x384 = (%d, %v), want (258, nil)", proto, tok, err)
		}
		if tok, err := EstimateImageTokens(proto, "", 769, 768); err != nil || tok != 516 {
			t.Fatalf("%s 769x768 = (%d, %v), want (516, nil)", proto, tok, err)
		}
	}

	// Unsupported protocol -> fail-closed.
	if _, err := EstimateImageTokens(ProtocolTypeSafe, "", 64, 64); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected ErrInvalid for typesafe vision, got %v", err)
	}
}

func TestEstimateTextTokens_CJKvsEnglish(t *testing.T) {
	cjk := estimateTextTokens("你好世界") // 4 CJK runes * 1.5 = 6
	if cjk != 6 {
		t.Fatalf("cjk tokens = %d, want 6", cjk)
	}
	eng := estimateTextTokens("hello world!!") // 13 ASCII runes * 0.35 = 4.55 -> ceil 5
	if eng != 5 {
		t.Fatalf("eng tokens = %d, want 5", eng)
	}
	if cjk <= eng {
		t.Fatalf("expected CJK rune density (%d) > English (%d) for same rune scale", cjk, eng)
	}
}

func TestEstimateChatInputTokens_MultimodalAndToolsOverhead(t *testing.T) {
	pngB64 := encodeSyntheticPNG(t, 64, 64) // OpenAI: ceil(64/32)^2 = 4 tokens

	baseReq := TextGenerationRequest{
		SystemPrompt: "You are a helpful assistant.",
		Messages: []ChatMessage{
			{
				Role:    ChatMessageRoleUser,
				Content: "Describe this image.",
			},
		},
	}
	baseTokens, err := EstimateChatInputTokens(ProtocolOpenAI, baseReq)
	if err != nil {
		t.Fatalf("base EstimateChatInputTokens: %v", err)
	}

	withVision := baseReq
	withVision.Messages = []ChatMessage{
		{
			Role:    ChatMessageRoleUser,
			Content: "Describe this image.",
			ContentBlocks: []ContentBlock{
				{
					Type:     ContentBlockImageBase64,
					MimeType: "image/png",
					Data:     pngB64,
					Detail:   "high",
				},
			},
		},
	}
	if !withVision.HasVisionInput() {
		t.Fatalf("expected HasVisionInput() == true")
	}

	visionTokens, err := EstimateChatInputTokens(ProtocolOpenAI, withVision)
	if err != nil {
		t.Fatalf("vision EstimateChatInputTokens: %v", err)
	}
	// Must add exact 4 tokens, NOT len(base64)!
	if diff := visionTokens - baseTokens; diff != 4 {
		t.Fatalf("vision delta = %d, want 4 (base=%d, vision=%d)", diff, baseTokens, visionTokens)
	}

	withTools := baseReq
	withTools.Tools = []Tool{
		{
			Type: "function",
			Function: ToolFunction{
				Name:        "search_worldview",
				Description: "Search lore entries by keyword",
				Parameters: map[string]any{
					"type": "object",
					"properties": map[string]any{
						"query": map[string]any{"type": "string"},
					},
				},
			},
		},
	}
	withTools.ResponseFormat = NewJSONSchemaResponseFormat("result", true, map[string]any{
		"type":     "object",
		"required": []string{"summary"},
	})
	toolTokens, err := EstimateChatInputTokens(ProtocolOpenAI, withTools)
	if err != nil {
		t.Fatalf("tool EstimateChatInputTokens: %v", err)
	}
	if toolTokens <= baseTokens+24 {
		t.Fatalf("expected significant tools + schema overhead: toolTokens=%d, baseTokens=%d", toolTokens, baseTokens)
	}

	// Remote URL without binary payload must fail-closed.
	remoteReq := TextGenerationRequest{
		Messages: []ChatMessage{{
			Role: ChatMessageRoleUser,
			ContentBlocks: []ContentBlock{{
				Type: ContentBlockImageURL,
				URL:  "https://example.com/pic.png",
			}},
		}},
	}
	if _, err := EstimateChatInputTokens(ProtocolOpenAI, remoteReq); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected fail-closed ErrInvalid for remote URL without dimensions, got %v", err)
	}

	// Data URI image_url should succeed.
	dataURIReq := TextGenerationRequest{
		Messages: []ChatMessage{{
			Role: ChatMessageRoleUser,
			ContentBlocks: []ContentBlock{{
				Type:   ContentBlockImageURL,
				URL:    "data:image/png;base64," + pngB64,
				Detail: "low",
			}},
		}},
	}
	dataURITokens, err := EstimateChatInputTokens(ProtocolOpenAI, dataURIReq)
	if err != nil || dataURITokens < 85 {
		t.Fatalf("data URI low detail tokens = (%d, %v), want >= 85", dataURITokens, err)
	}
}

func TestEstimateSpecializedModelInputTokens(t *testing.T) {
	webpB64 := base64.StdEncoding.EncodeToString(makeSyntheticWebPVP8L(500, 500))

	imgTok, err := EstimateImageInputTokens(ProtocolGemini, ImageGenerationRequest{
		Prompt: "draw a mountain",
		ReferenceMedia: []BinaryMedia{{
			MimeType: "image/webp",
			Data:     webpB64,
		}},
	})
	if err != nil || imgTok <= 258 {
		t.Fatalf("EstimateImageInputTokens = (%d, %v), want > 258", imgTok, err)
	}

	decTok, err := EstimateDecisionInputTokens(ProtocolTypeSafe, DecisionRequest{
		Inputs: []ContentBlock{{Type: ContentBlockText, Text: "判断这段对话是否包含剧透"}},
		Questions: []DecisionQuestion{{
			Name:   "has_spoiler",
			Kind:   DecisionKindBoolean,
			Prompt: "Contains spoiler?",
		}},
	})
	if err != nil || decTok <= 10 {
		t.Fatalf("EstimateDecisionInputTokens = (%d, %v), want > 10", decTok, err)
	}

	embTok, err := EstimateEmbeddingInputTokens(ProtocolGemini, EmbeddingRequest{
		Inputs: []string{"第一段文本", "second text"},
		MultimodalInputs: []ContentBlock{{
			Type:     ContentBlockImageBase64,
			MimeType: "image/webp",
			Data:     webpB64,
		}},
	})
	if err != nil || embTok <= 258 {
		t.Fatalf("EstimateEmbeddingInputTokens = (%d, %v), want > 258", embTok, err)
	}

	rerankTok, err := EstimateRerankInputTokens(RerankRequest{
		Query:     "主角的师父是谁",
		Documents: []string{"文档一：师父是玄冥真人", "文档二：无关内容"},
	})
	if err != nil || rerankTok <= 20 {
		t.Fatalf("EstimateRerankInputTokens = (%d, %v), want > 20", rerankTok, err)
	}
}

func TestCatalogProtocolAndCapabilityHelpers(t *testing.T) {
	if IsValidModelType("audio") || IsValidModelType("video") {
		t.Fatalf("audio/video model types must be invalid")
	}
	for _, mt := range []string{ModelTypeLLM, ModelTypeImage, ModelTypeEmbedding, ModelTypeRerank, ModelTypeDecision} {
		if !IsValidModelType(mt) {
			t.Fatalf("expected %q to be valid model type", mt)
		}
	}

	if !IsValidProviderProtocol("openai") || !IsValidProviderProtocol("typesafe") || IsValidProviderProtocol("responses") {
		t.Fatalf("provider protocol validation mismatch")
	}
	if !IsValidChannelProtocol("responses") || !IsValidChannelProtocol("interactions") || IsValidChannelProtocol("ollama") {
		t.Fatalf("channel protocol validation mismatch")
	}

	if !ValidateProviderModelType("anthropic", "llm") || ValidateProviderModelType("anthropic", "image") {
		t.Fatalf("anthropic model type matrix mismatch")
	}
	if !ValidateProviderModelType("gemini", "embedding") || ValidateProviderModelType("gemini", "rerank") {
		t.Fatalf("gemini model type matrix mismatch")
	}
	if !ValidateProviderModelType("typesafe", "decision") || ValidateProviderModelType("typesafe", "llm") {
		t.Fatalf("typesafe model type matrix mismatch")
	}

	m := Model{Capabilities: []string{"text", "vision"}}
	if !m.HasCapability("VISION") || m.HasCapability("tools") {
		t.Fatalf("Model.HasCapability mismatch")
	}

	if mode, err := NormalizeStructuredMode(""); err != nil || mode != StructuredModeJSONSchema {
		t.Fatalf("empty structured mode = (%q, %v), want (%q, nil)", mode, err, StructuredModeJSONSchema)
	}
	if _, err := NormalizeStructuredMode("auto"); err == nil {
		t.Fatalf("expected 'auto' structured mode to be rejected")
	}
}

func TestEndpointForAndSupportedCatalogMetadata(t *testing.T) {
	if got := EndpointFor(ProtocolOpenAI, ModelTypeDecision); got != "/v1/decisions" {
		t.Fatalf("EndpointFor(openai, decision) = %q, want /v1/decisions", got)
	}
	if got := EndpointFor(ProtocolGemini, ModelTypeDecision); got != "/v1beta/decisions" {
		t.Fatalf("EndpointFor(gemini, decision) = %q, want /v1beta/decisions", got)
	}
	if got := EndpointFor(ProtocolTypeSafe, ModelTypeDecision); got != "/v1/systemone" {
		t.Fatalf("EndpointFor(typesafe, decision) = %q, want /v1/systemone", got)
	}
	if got := EndpointFor(ProtocolTypeSafe, ModelTypeLLM); got != "" {
		t.Fatalf("EndpointFor(typesafe, llm) = %q, want empty", got)
	}

	meta := SupportedCatalogMetadata()
	for _, protoMeta := range meta.ChannelProtocols {
		for _, mt := range protoMeta.SupportedModelTypes {
			want := EndpointFor(protoMeta.ID, mt)
			if want == "" {
				t.Fatalf("missing EndpointFor for valid (%s, %s)", protoMeta.ID, mt)
			}
			if got := protoMeta.EndpointsByModelType[mt]; got != want {
				t.Fatalf("EndpointsByModelType[%s][%s] = %q, want %q", protoMeta.ID, mt, got, want)
			}
		}
		if len(protoMeta.EndpointsByModelType) != len(protoMeta.SupportedModelTypes) {
			t.Fatalf("protocol %s endpoint map size = %d, want %d", protoMeta.ID, len(protoMeta.EndpointsByModelType), len(protoMeta.SupportedModelTypes))
		}
	}
}
