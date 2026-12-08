package domain

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"strings"
	"unicode"
)

const (
	// asciiCharTokenRatio is the empirical token-per-rune ratio for ASCII/Latin text.
	asciiCharTokenRatio = 0.35

	// OpenAIMaxImagePatches is the hard OpenAI Vision 32x32 patch cap per image.
	OpenAIMaxImagePatches int64 = 30000

	// OpenAILowDetailImageTokens is the fixed token cost for OpenAI detail="low".
	OpenAILowDetailImageTokens int64 = 85

	// GeminiTileImageTokens is the per-tile token cost for Gemini vision inputs.
	GeminiTileImageTokens int64 = 258

	chatRequestOverheadTokens = int64(3)
	chatMessageOverheadTokens = int64(4)
	toolCallOverheadTokens    = int64(8)
	toolDefOverheadTokens     = int64(12)
	schemaOverheadTokens      = int64(12)
	questionOverheadTokens    = int64(4)
	optionOverheadTokens      = int64(2)
)

// EstimateChatInputTokens estimates input tokens for a chat/responses/messages request,
// accounting for UTF-8 CJK/ASCII text weights, message/tool/schema framing, and
// protocol-specific vision image dimensions.
func EstimateChatInputTokens(protocol string, req TextGenerationRequest) (int64, error) {
	if err := validateOptionalProtocol(protocol); err != nil {
		return 0, err
	}

	total := chatRequestOverheadTokens

	if req.SystemPrompt != "" {
		total += chatMessageOverheadTokens + estimateTextTokens(req.SystemPrompt)
	}

	for _, msg := range req.Messages {
		total += chatMessageOverheadTokens
		if msg.Name != "" {
			total += estimateTextTokens(msg.Name)
		}
		if msg.Content != "" {
			total += estimateTextTokens(msg.Content)
		}
		for _, block := range msg.ContentBlocks {
			tokens, err := estimateContentBlockTokens(protocol, block)
			if err != nil {
				return 0, err
			}
			total += tokens
		}
		for _, tc := range msg.ToolCalls {
			total += toolCallOverheadTokens
			total += estimateTextTokens(tc.Function.Name)
			total += estimateTextTokens(tc.Function.Arguments)
		}
	}

	for _, tool := range req.Tools {
		total += toolDefOverheadTokens
		total += estimateTextTokens(tool.Function.Name)
		total += estimateTextTokens(tool.Function.Description)
		if tool.Function.Parameters != nil {
			raw, err := json.Marshal(tool.Function.Parameters)
			if err != nil {
				return 0, fmt.Errorf("%w: marshal tool parameters: %v", ErrInvalid, err)
			}
			total += estimateTextTokens(string(raw))
		}
	}

	if req.ResponseFormat != nil && req.ResponseFormat.JSONSchema != nil {
		total += schemaOverheadTokens + estimateTextTokens(req.ResponseFormat.JSONSchema.Name)
		if req.ResponseFormat.JSONSchema.Schema != nil {
			raw, err := json.Marshal(req.ResponseFormat.JSONSchema.Schema)
			if err != nil {
				return 0, fmt.Errorf("%w: marshal response schema: %v", ErrInvalid, err)
			}
			total += estimateTextTokens(string(raw))
		}
	}

	if req.ToolChoice != nil {
		raw, err := json.Marshal(req.ToolChoice)
		if err != nil {
			return 0, fmt.Errorf("%w: marshal tool_choice: %v", ErrInvalid, err)
		}
		total += estimateTextTokens(string(raw))
	}

	return total, nil
}

// EstimateImageInputTokens estimates input tokens for text-to-image and image-edit requests.
func EstimateImageInputTokens(protocol string, req ImageGenerationRequest) (int64, error) {
	if err := validateOptionalProtocol(protocol); err != nil {
		return 0, err
	}

	total := estimateTextTokens(req.Prompt)
	if req.NegativePrompt != "" {
		total += estimateTextTokens(req.NegativePrompt)
	}

	for _, media := range req.ReferenceMedia {
		tokens, err := estimateBinaryMediaTokens(protocol, media)
		if err != nil {
			return 0, err
		}
		total += tokens
	}

	for _, ref := range req.ReferenceImages {
		trimmed := strings.TrimSpace(ref)
		if trimmed == "" {
			return 0, fmt.Errorf("%w: empty reference image entry", ErrInvalid)
		}
		media := BinaryMedia{}
		if strings.HasPrefix(strings.ToLower(trimmed), "data:") ||
			strings.HasPrefix(strings.ToLower(trimmed), "http://") ||
			strings.HasPrefix(strings.ToLower(trimmed), "https://") {
			media.URL = trimmed
		} else {
			media.Data = trimmed
		}
		tokens, err := estimateBinaryMediaTokens(protocol, media)
		if err != nil {
			return 0, err
		}
		total += tokens
	}

	return total, nil
}

// EstimateDecisionInputTokens estimates input tokens for discriminative decision requests.
func EstimateDecisionInputTokens(protocol string, req DecisionRequest) (int64, error) {
	if err := validateOptionalProtocol(protocol); err != nil {
		return 0, err
	}

	total := chatRequestOverheadTokens
	if req.Prompt != "" {
		total += estimateTextTokens(req.Prompt)
	}
	if req.Context != "" {
		total += estimateTextTokens(req.Context)
	}
	for _, c := range req.Candidates {
		total += optionOverheadTokens + estimateTextTokens(c)
	}

	for _, block := range req.Inputs {
		tokens, err := estimateContentBlockTokens(protocol, block)
		if err != nil {
			return 0, err
		}
		total += tokens
	}

	for _, q := range req.Questions {
		total += questionOverheadTokens
		total += estimateTextTokens(q.Name)
		total += estimateTextTokens(string(q.Kind))
		total += estimateTextTokens(q.Prompt)
		for _, opt := range q.Options {
			total += optionOverheadTokens
			total += estimateTextTokens(opt.Key)
			total += estimateTextTokens(opt.Description)
		}
	}

	return total, nil
}

// EstimateEmbeddingInputTokens estimates input tokens for text and multimodal embedding requests.
func EstimateEmbeddingInputTokens(protocol string, req EmbeddingRequest) (int64, error) {
	if err := validateOptionalProtocol(protocol); err != nil {
		return 0, err
	}

	var total int64
	for _, text := range req.Inputs {
		total += estimateTextTokens(text)
	}
	for _, block := range req.MultimodalInputs {
		tokens, err := estimateContentBlockTokens(protocol, block)
		if err != nil {
			return 0, err
		}
		total += tokens
	}
	return total, nil
}

// EstimateRerankInputTokens estimates input tokens for rerank requests across query and all documents.
func EstimateRerankInputTokens(req RerankRequest) (int64, error) {
	total := estimateTextTokens(req.Query)
	for _, doc := range req.Documents {
		total += estimateTextTokens(doc)
	}
	return total, nil
}

// EstimateImageTokens computes protocol-accurate visual tokens from decoded image dimensions.
func EstimateImageTokens(protocol, detail string, width, height int) (int64, error) {
	if width <= 0 || height <= 0 {
		return 0, fmt.Errorf("%w: invalid image dimensions %dx%d", ErrInvalid, width, height)
	}

	proto := strings.ToLower(strings.TrimSpace(protocol))
	switch proto {
	case ProtocolOpenAI, ProtocolResponses:
		if strings.EqualFold(strings.TrimSpace(detail), "low") {
			return OpenAILowDetailImageTokens, nil
		}
		patchesW := (int64(width) + 31) / 32
		patchesH := (int64(height) + 31) / 32
		if patchesW > OpenAIMaxImagePatches || patchesH > OpenAIMaxImagePatches || patchesW*patchesH > OpenAIMaxImagePatches {
			return 0, fmt.Errorf("llm.input_tokens_exceeded: %w: image patches %dx%d exceed %d", ErrInvalid, patchesW, patchesH, OpenAIMaxImagePatches)
		}
		return patchesW * patchesH, nil

	case ProtocolAnthropic:
		tilesW := (int64(width) + 27) / 28
		tilesH := (int64(height) + 27) / 28
		if tilesH > 0 && tilesW > math.MaxInt64/tilesH {
			return 0, fmt.Errorf("%w: image dimensions overflow", ErrInvalid)
		}
		return tilesW * tilesH, nil

	case ProtocolGemini, ProtocolInteractions:
		if width <= 384 && height <= 384 {
			return GeminiTileImageTokens, nil
		}
		tilesW := (int64(width) + 767) / 768
		tilesH := (int64(height) + 767) / 768
		if tilesH > 0 && tilesW > math.MaxInt64/tilesH {
			return 0, fmt.Errorf("%w: image dimensions overflow", ErrInvalid)
		}
		tiles := tilesW * tilesH
		if tiles > math.MaxInt64/GeminiTileImageTokens {
			return 0, fmt.Errorf("%w: image token count overflow", ErrInvalid)
		}
		return tiles * GeminiTileImageTokens, nil

	default:
		return 0, fmt.Errorf("%w: unsupported vision protocol %q", ErrInvalid, protocol)
	}
}

// DecodeImageDimensions inspects PNG, JPEG, GIF, and WebP headers to return width and height.
func DecodeImageDimensions(raw []byte) (int, int, error) {
	if len(raw) == 0 {
		return 0, 0, fmt.Errorf("%w: empty image payload", ErrInvalid)
	}
	if cfg, _, err := image.DecodeConfig(bytes.NewReader(raw)); err == nil && cfg.Width > 0 && cfg.Height > 0 {
		return cfg.Width, cfg.Height, nil
	}
	if w, h, err := decodeWebPDimensions(raw); err == nil && w > 0 && h > 0 {
		return w, h, nil
	}
	return 0, 0, fmt.Errorf("%w: unrecognized or corrupt image payload", ErrInvalid)
}

func validateOptionalProtocol(protocol string) error {
	trimmed := strings.TrimSpace(protocol)
	if trimmed == "" {
		return nil
	}
	if !IsValidChannelProtocol(trimmed) {
		return fmt.Errorf("%w: unsupported channel protocol %q", ErrInvalid, protocol)
	}
	return nil
}

func estimateContentBlockTokens(protocol string, block ContentBlock) (int64, error) {
	switch block.Type {
	case ContentBlockText:
		return estimateTextTokens(block.Text), nil
	case ContentBlockImageBase64, ContentBlockImageURL:
		return estimateBinaryMediaTokens(protocol, BinaryMedia{
			MimeType: block.MimeType,
			Data:     block.Data,
			URL:      block.URL,
			Detail:   block.Detail,
		})
	default:
		return 0, fmt.Errorf("%w: unsupported content block type %q", ErrInvalid, block.Type)
	}
}

func estimateBinaryMediaTokens(protocol string, media BinaryMedia) (int64, error) {
	raw, err := decodeMediaBytes(media.Data, media.URL)
	if err != nil {
		return 0, err
	}
	w, h, err := DecodeImageDimensions(raw)
	if err != nil {
		return 0, err
	}
	return EstimateImageTokens(protocol, media.Detail, w, h)
}

func decodeMediaBytes(data, url string) ([]byte, error) {
	b64 := strings.TrimSpace(data)
	if b64 != "" {
		if strings.HasPrefix(strings.ToLower(b64), "data:") {
			return decodeDataURI(b64)
		}
		return decodeBase64Payload(b64)
	}
	trimmedURL := strings.TrimSpace(url)
	if strings.HasPrefix(strings.ToLower(trimmedURL), "data:") {
		return decodeDataURI(trimmedURL)
	}
	return nil, fmt.Errorf("%w: image dimensions unavailable without base64/binary payload", ErrInvalid)
}

func decodeDataURI(uri string) ([]byte, error) {
	comma := strings.IndexByte(uri, ',')
	if comma < 0 {
		return nil, fmt.Errorf("%w: malformed image data URI", ErrInvalid)
	}
	header := strings.ToLower(uri[:comma])
	if !strings.Contains(header, ";base64") {
		return nil, fmt.Errorf("%w: image data URI must be base64-encoded", ErrInvalid)
	}
	return decodeBase64Payload(uri[comma+1:])
}

func decodeBase64Payload(encoded string) ([]byte, error) {
	cleaned := strings.TrimSpace(encoded)
	if cleaned == "" {
		return nil, fmt.Errorf("%w: empty base64 image payload", ErrInvalid)
	}
	if raw, err := base64.StdEncoding.DecodeString(cleaned); err == nil && len(raw) > 0 {
		return raw, nil
	}
	if raw, err := base64.RawStdEncoding.DecodeString(cleaned); err == nil && len(raw) > 0 {
		return raw, nil
	}
	return nil, fmt.Errorf("%w: invalid base64 image payload", ErrInvalid)
}

func estimateTextTokens(text string) int64 {
	if text == "" {
		return 0
	}
	var sum float64
	for _, r := range text {
		if isCJKRune(r) {
			sum += ChineseCharTokenRatio
		} else {
			sum += asciiCharTokenRatio
		}
	}
	if sum <= 0 {
		return 0
	}
	return int64(math.Ceil(sum))
}

func isCJKRune(r rune) bool {
	if unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul) {
		return true
	}
	// CJK Symbols and Punctuation (U+3000..U+303F) & Halfwidth/Fullwidth Forms (U+FF00..U+FFEF)
	return (r >= 0x3000 && r <= 0x303F) || (r >= 0xFF00 && r <= 0xFFEF)
}

// decodeWebPDimensions parses RIFF/WEBP VP8, VP8L, and VP8X chunk headers in pure Go.
func decodeWebPDimensions(raw []byte) (int, int, error) {
	if len(raw) < 20 || string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
		return 0, 0, fmt.Errorf("%w: not a WebP container", ErrInvalid)
	}

	offset := 12
	for offset+8 <= len(raw) {
		chunkID := string(raw[offset : offset+4])
		chunkSize := int(binary.LittleEndian.Uint32(raw[offset+4 : offset+8]))
		payloadStart := offset + 8
		if chunkSize < 0 || payloadStart+chunkSize > len(raw) {
			return 0, 0, fmt.Errorf("%w: truncated WebP chunk", ErrInvalid)
		}
		payload := raw[payloadStart : payloadStart+chunkSize]

		switch chunkID {
		case "VP8 ":
			if len(payload) < 10 {
				return 0, 0, fmt.Errorf("%w: truncated VP8 header", ErrInvalid)
			}
			// Keyframe check: bit 0 of frame tag == 0, start code 0x9d 0x01 0x2a at bytes 3..5.
			if payload[0]&0x01 != 0 || payload[3] != 0x9d || payload[4] != 0x01 || payload[5] != 0x2a {
				return 0, 0, fmt.Errorf("%w: invalid VP8 keyframe", ErrInvalid)
			}
			w := int(binary.LittleEndian.Uint16(payload[6:8]) & 0x3FFF)
			h := int(binary.LittleEndian.Uint16(payload[8:10]) & 0x3FFF)
			if w <= 0 || h <= 0 {
				return 0, 0, fmt.Errorf("%w: zero VP8 dimensions", ErrInvalid)
			}
			return w, h, nil

		case "VP8L":
			if len(payload) < 5 || payload[0] != 0x2f {
				return 0, 0, fmt.Errorf("%w: invalid VP8L header", ErrInvalid)
			}
			bits := binary.LittleEndian.Uint32(payload[1:5])
			w := int(bits&0x3FFF) + 1
			h := int((bits>>14)&0x3FFF) + 1
			return w, h, nil

		case "VP8X":
			if len(payload) < 10 {
				return 0, 0, fmt.Errorf("%w: truncated VP8X header", ErrInvalid)
			}
			w := 1 + (int(payload[4]) | (int(payload[5]) << 8) | (int(payload[6]) << 16))
			h := 1 + (int(payload[7]) | (int(payload[8]) << 8) | (int(payload[9]) << 16))
			return w, h, nil
		}

		// RIFF chunks are padded to even byte boundaries.
		advance := chunkSize
		if advance%2 == 1 {
			advance++
		}
		offset = payloadStart + advance
	}

	return 0, 0, fmt.Errorf("%w: missing WebP dimension chunk", ErrInvalid)
}
