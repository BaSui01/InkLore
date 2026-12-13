package billingexpr

import (
	"fmt"
	"strings"
)

// ProtocolModeForProtocol maps a canonical InkLore channel/provider protocol
// to its token-accounting mode. Unknown protocols fail closed.
func ProtocolModeForProtocol(protocol string) (ProtocolMode, error) {
	switch strings.ToLower(strings.TrimSpace(protocol)) {
	case "openai", "responses", "gemini", "interactions", "typesafe":
		return ProtocolModeInclusive, nil
	case "anthropic":
		return ProtocolModeExclusive, nil
	default:
		return "", fmt.Errorf("billingexpr: unsupported protocol %q", protocol)
	}
}

// Normalize converts raw provider usage into normalized expression variables
// according to the protocol mode and the expression's AST-referenced variables.
func Normalize(raw RawUsage, mode ProtocolMode, refs ReferencedVars) (NormalizedVars, error) {
	if err := validateRawUsage(raw); err != nil {
		return NormalizedVars{}, err
	}

	var out NormalizedVars
	out.ImageCount = raw.ImageCount

	// Output tokens are normalized uniformly: deduct only sub-items explicitly referenced.
	var outDeduct int64
	if refs.ImgO {
		outDeduct += raw.ImageOutputTokens
		out.ImgO = float64(raw.ImageOutputTokens) / TokensPerMillion
	}
	if refs.Ao {
		outDeduct += raw.AudioOutputTokens
		out.Ao = float64(raw.AudioOutputTokens) / TokensPerMillion
	}
	cTokens := max(int64(0), raw.OutputTokens-outDeduct)
	out.C = float64(cTokens) / TokensPerMillion

	switch mode {
	case ProtocolModeInclusive:
		out.Len = raw.InputTokens
		var inDeduct int64
		if refs.Cr {
			inDeduct += raw.CachedReadTokens
			out.Cr = float64(raw.CachedReadTokens) / TokensPerMillion
		}
		if refs.Img {
			inDeduct += raw.ImageInputTokens
			out.Img = float64(raw.ImageInputTokens) / TokensPerMillion
		}
		if refs.ImgCr {
			inDeduct += raw.ImageCachedReadTokens
			out.ImgCr = float64(raw.ImageCachedReadTokens) / TokensPerMillion
		}
		if refs.Ai {
			inDeduct += raw.AudioInputTokens
			out.Ai = float64(raw.AudioInputTokens) / TokensPerMillion
		}
		if refs.Cc {
			out.Cc = float64(raw.CacheCreation5mTokens) / TokensPerMillion
		}
		if refs.Cc1h {
			out.Cc1h = float64(raw.CacheCreation1hTokens) / TokensPerMillion
		}
		if refs.Cc12h {
			out.Cc12h = float64(raw.CacheCreation12hTokens) / TokensPerMillion
		}
		pTokens := max(int64(0), raw.InputTokens-inDeduct)
		out.P = float64(pTokens) / TokensPerMillion

	case ProtocolModeExclusive:
		out.Len = raw.InputTokens + raw.CachedReadTokens + raw.CacheCreation5mTokens + raw.CacheCreation1hTokens + raw.CacheCreation12hTokens
		pTokens := raw.InputTokens
		if refs.Cr {
			out.Cr = float64(raw.CachedReadTokens) / TokensPerMillion
		} else {
			pTokens += raw.CachedReadTokens
		}
		if refs.Cc {
			out.Cc = float64(raw.CacheCreation5mTokens) / TokensPerMillion
		} else {
			pTokens += raw.CacheCreation5mTokens
		}
		if refs.Cc1h {
			out.Cc1h = float64(raw.CacheCreation1hTokens) / TokensPerMillion
		} else {
			pTokens += raw.CacheCreation1hTokens
		}
		if refs.Cc12h {
			out.Cc12h = float64(raw.CacheCreation12hTokens) / TokensPerMillion
		} else {
			pTokens += raw.CacheCreation12hTokens
		}
		// In Anthropic messages, image/audio input tokens (when reported separately)
		// are included in input_tokens, so deduct only if explicitly referenced.
		var mediaDeduct int64
		if refs.Img {
			mediaDeduct += raw.ImageInputTokens
			out.Img = float64(raw.ImageInputTokens) / TokensPerMillion
		}
		if refs.ImgCr {
			mediaDeduct += raw.ImageCachedReadTokens
			out.ImgCr = float64(raw.ImageCachedReadTokens) / TokensPerMillion
		}
		if refs.Ai {
			mediaDeduct += raw.AudioInputTokens
			out.Ai = float64(raw.AudioInputTokens) / TokensPerMillion
		}
		pTokens = max(int64(0), pTokens-mediaDeduct)
		out.P = float64(pTokens) / TokensPerMillion

	default:
		return NormalizedVars{}, fmt.Errorf("billingexpr: invalid protocol mode %q", mode)
	}

	return out, nil
}

func validateRawUsage(raw RawUsage) error {
	fields := []struct {
		name string
		val  int64
	}{
		{"input_tokens", raw.InputTokens},
		{"output_tokens", raw.OutputTokens},
		{"cached_read_tokens", raw.CachedReadTokens},
		{"cache_creation_5m_tokens", raw.CacheCreation5mTokens},
		{"cache_creation_1h_tokens", raw.CacheCreation1hTokens},
		{"cache_creation_12h_tokens", raw.CacheCreation12hTokens},
		{"reasoning_tokens", raw.ReasoningTokens},
		{"image_input_tokens", raw.ImageInputTokens},
		{"image_cached_read_tokens", raw.ImageCachedReadTokens},
		{"audio_input_tokens", raw.AudioInputTokens},
		{"image_output_tokens", raw.ImageOutputTokens},
		{"audio_output_tokens", raw.AudioOutputTokens},
		{"image_count", raw.ImageCount},
	}
	for _, f := range fields {
		if f.val < 0 {
			return fmt.Errorf("billingexpr: %s cannot be negative (%d)", f.name, f.val)
		}
	}
	return nil
}
