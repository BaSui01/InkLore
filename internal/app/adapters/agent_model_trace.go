package adapters

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"sort"
	"strings"
	"time"

	agentdomain "InkLore/internal/agent/domain"
	llmdomain "InkLore/internal/llm/domain"
	pe "InkLore/internal/platform/errors"
)

// promptFingerprint hashes the model-facing static prompt (system instruction
// plus tool names and descriptions). Runs whose behaviour changed after a
// deploy can be correlated with prompt changes without logging any content.
func promptFingerprint(request llmdomain.TextGenerationRequest) string {
	h := sha256.New()
	h.Write([]byte(request.SystemPrompt))
	names := make([]string, 0, len(request.Tools))
	for _, tool := range request.Tools {
		names = append(names, tool.Function.Name+"\x00"+tool.Function.Description)
	}
	sort.Strings(names)
	for _, n := range names {
		h.Write([]byte{0x1f})
		h.Write([]byte(n))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// logAgentModelCall records one structured trace line per Agent model call:
// identity, latency, token usage, cost and prompt fingerprint. It never logs
// prompts, responses or tool arguments.
func logAgentModelCall(
	ctx context.Context,
	input agentdomain.ModelGenerateInput,
	request llmdomain.TextGenerationRequest,
	startedAt time.Time,
	usage *llmdomain.TokenUsage,
	receipt *llmdomain.Usage,
	toolCalls int,
	callErr error,
) {
	attrs := []any{
		"run_id", input.RunID,
		"node_key", input.NodeKey,
		"execution_key", input.ExecutionKey,
		"model", request.Model,
		"duration_ms", time.Since(startedAt).Milliseconds(),
		"prompt_fingerprint", promptFingerprint(request),
		"messages", len(request.Messages),
		"tools", len(request.Tools),
		"tool_calls", toolCalls,
	}
	if receipt != nil {
		attrs = append(attrs, "input_tokens", receipt.InputTokens, "output_tokens", receipt.OutputTokens,
			"cached_tokens", receipt.CachedInputTokens, "cost_micros", receipt.CostMicros)
	} else if usage != nil {
		attrs = append(attrs, "input_tokens", tokenInput(usage), "output_tokens", tokenOutput(usage))
	}
	if callErr != nil {
		code := "error"
		var appErr *pe.AppError
		if errors.As(callErr, &appErr) && strings.TrimSpace(appErr.Code) != "" {
			code = appErr.Code
		} else if errors.Is(callErr, context.DeadlineExceeded) {
			code = "context.deadline_exceeded"
		} else if errors.Is(callErr, context.Canceled) {
			code = "context.canceled"
		}
		attrs = append(attrs, "error_code", code)
		slog.WarnContext(ctx, "agent model call failed", attrs...)
		return
	}
	slog.InfoContext(ctx, "agent model call", attrs...)
}
