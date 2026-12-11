package application

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"unicode/utf8"

	d "InkLore/internal/agent/domain"
)

var clarificationASCIIKeyPattern = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,160}$`)

// normalizeClarificationArguments safely normalizes common LLM presentation
// mistakes in ask_user arguments while strictly enforcing DecodeQuestion's
// security, schema, and PostgreSQL CHECK constraints.
func normalizeClarificationArguments(raw json.RawMessage) (d.AskQuestionInput, error) {
	if direct, err := d.DecodeQuestion(raw); err == nil {
		return direct, nil
	}
	if len(raw) == 0 || len(raw) > 4096 || !utf8.Valid(raw) {
		return d.AskQuestionInput{}, errors.New("invalid question size")
	}

	var top map[string]json.RawMessage
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&top); err != nil {
		return d.AskQuestionInput{}, err
	}
	if dec.Decode(new(any)) != io.EOF {
		return d.AskQuestionInput{}, errors.New("trailing question input")
	}
	for k := range top {
		switch k {
		case "title_key", "help_key", "context_summary", "response_schema", "options":
		default:
			return d.AskQuestionInput{}, fmt.Errorf("json: unknown field %q", k)
		}
	}

	var titleKey, helpKey, contextSummary string
	if rawVal, ok := top["title_key"]; ok {
		if err := json.Unmarshal(rawVal, &titleKey); err != nil {
			return d.AskQuestionInput{}, err
		}
	}
	if rawVal, ok := top["help_key"]; ok {
		if err := json.Unmarshal(rawVal, &helpKey); err != nil {
			return d.AskQuestionInput{}, err
		}
	}
	if rawVal, ok := top["context_summary"]; ok {
		if err := json.Unmarshal(rawVal, &contextSummary); err != nil {
			return d.AskQuestionInput{}, err
		}
	}
	if strings.ContainsRune(titleKey, 0) || strings.ContainsRune(helpKey, 0) || strings.ContainsRune(contextSummary, 0) {
		return d.AskQuestionInput{}, errors.New("invalid question presentation")
	}

	var prefixParts []string
	if trimmed := strings.TrimSpace(titleKey); !clarificationASCIIKeyPattern.MatchString(trimmed) {
		if trimmed != "" {
			prefixParts = append(prefixParts, trimmed)
		}
		titleKey = "agentQuestion.title"
	} else {
		titleKey = trimmed
	}
	if trimmed := strings.TrimSpace(helpKey); !clarificationASCIIKeyPattern.MatchString(trimmed) {
		if trimmed != "" {
			prefixParts = append(prefixParts, trimmed)
		}
		helpKey = "agentQuestion.help"
	} else {
		helpKey = trimmed
	}
	contextSummary = mergeClarificationContext(prefixParts, contextSummary)

	options, err := parseClarificationOptions(top["options"])
	if err != nil {
		return d.AskQuestionInput{}, err
	}

	rawSchema, ok := top["response_schema"]
	if !ok {
		return d.AskQuestionInput{}, errors.New("missing response_schema")
	}
	var schemaMap map[string]any
	if err := json.Unmarshal(rawSchema, &schemaMap); err != nil || schemaMap == nil {
		return d.AskQuestionInput{}, errors.New("invalid response_schema")
	}
	// Strip only harmless JSON Schema annotation keys; never drop $ref/$schema/properties/etc.
	delete(schemaMap, "title")
	delete(schemaMap, "description")
	if itemsMap, ok := schemaMap["items"].(map[string]any); ok {
		delete(itemsMap, "title")
		delete(itemsMap, "description")
	}

	schemaType, _ := schemaMap["type"].(string)
	switch schemaType {
	case "string":
		enumVals, hasEnum := extractStringSlice(schemaMap["enum"])
		if (!hasEnum || len(enumVals) == 0) && len(options) >= 2 && len(options) <= 20 && hasUniqueOptionValues(options) {
			enumList := make([]string, len(options))
			for i, opt := range options {
				enumList[i] = opt.Value
			}
			schemaMap["enum"] = enumList
			delete(schemaMap, "minLength")
			delete(schemaMap, "maxLength")
		} else if hasEnum && len(enumVals) > 0 {
			delete(schemaMap, "minLength")
			delete(schemaMap, "maxLength")
			if len(options) == 0 && len(enumVals) >= 2 && len(enumVals) <= 20 {
				options = buildOptionsFromEnum(enumVals)
			}
		} else if len(options) == 0 {
			if _, ok := schemaMap["maxLength"]; !ok {
				schemaMap["maxLength"] = 2000
			}
		}
	case "array":
		if itemsMap, ok := schemaMap["items"].(map[string]any); ok {
			itemType, _ := itemsMap["type"].(string)
			enumVals, hasEnum := extractStringSlice(itemsMap["enum"])
			if itemType == "string" && hasEnum && len(enumVals) >= 2 && len(enumVals) <= 20 {
				if _, ok := schemaMap["uniqueItems"]; !ok {
					schemaMap["uniqueItems"] = true
				}
				if _, ok := schemaMap["maxItems"]; !ok {
					schemaMap["maxItems"] = len(enumVals)
				}
				if len(options) == 0 {
					options = buildOptionsFromEnum(enumVals)
				}
			}
		}
	}

	if options == nil {
		options = []d.QuestionOption{}
	}

	normalizedSchemaRaw, err := json.Marshal(schemaMap)
	if err != nil {
		return d.AskQuestionInput{}, err
	}
	payload := struct {
		TitleKey       string             `json:"title_key"`
		HelpKey        string             `json:"help_key"`
		ContextSummary string             `json:"context_summary"`
		ResponseSchema json.RawMessage    `json:"response_schema"`
		Options        []d.QuestionOption `json:"options"`
	}{
		TitleKey:       titleKey,
		HelpKey:        helpKey,
		ContextSummary: contextSummary,
		ResponseSchema: normalizedSchemaRaw,
		Options:        options,
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return d.AskQuestionInput{}, err
	}
	return d.DecodeQuestion(encoded)
}

func mergeClarificationContext(prefixParts []string, base string) string {
	base = strings.TrimSpace(base)
	var parts []string
	seen := make(map[string]bool)
	for _, p := range prefixParts {
		if p == "" || seen[p] {
			continue
		}
		if base != "" && strings.Contains(base, p) {
			continue
		}
		seen[p] = true
		parts = append(parts, p)
	}
	if base != "" {
		parts = append(parts, base)
	}
	merged := strings.Join(parts, "\n")
	if utf8.RuneCountInString(merged) > 1000 {
		runes := []rune(merged)
		merged = string(runes[:1000])
	}
	return merged
}

func parseClarificationOptions(raw json.RawMessage) ([]d.QuestionOption, error) {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return []d.QuestionOption{}, nil
	}
	var rawItems []json.RawMessage
	if err := json.Unmarshal(raw, &rawItems); err != nil {
		return nil, err
	}
	if len(rawItems) > 20 {
		return nil, errors.New("invalid question options")
	}
	opts := make([]d.QuestionOption, 0, len(rawItems))
	for i, itemRaw := range rawItems {
		var opt d.QuestionOption
		dec := json.NewDecoder(bytes.NewReader(itemRaw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&opt); err != nil {
			return nil, err
		}
		if dec.Decode(new(any)) != io.EOF {
			return nil, errors.New("trailing option input")
		}
		if strings.ContainsRune(opt.Value, 0) || strings.ContainsRune(opt.LabelKey, 0) {
			return nil, errors.New("invalid question option")
		}
		opt.Value = strings.TrimSpace(opt.Value)
		if opt.Value == "" && strings.TrimSpace(opt.LabelKey) != "" {
			opt.Value = strings.TrimSpace(opt.LabelKey)
		}
		if !clarificationASCIIKeyPattern.MatchString(strings.TrimSpace(opt.LabelKey)) {
			opt.LabelKey = fmt.Sprintf("option_%d", i+1)
		} else {
			opt.LabelKey = strings.TrimSpace(opt.LabelKey)
		}
		opts = append(opts, opt)
	}
	return opts, nil
}

func extractStringSlice(val any) ([]string, bool) {
	rawSlice, ok := val.([]any)
	if !ok {
		return nil, false
	}
	out := make([]string, 0, len(rawSlice))
	for _, item := range rawSlice {
		s, ok := item.(string)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}

func hasUniqueOptionValues(options []d.QuestionOption) bool {
	seen := make(map[string]bool, len(options))
	for _, opt := range options {
		if opt.Value == "" || seen[opt.Value] {
			return false
		}
		seen[opt.Value] = true
	}
	return true
}

func buildOptionsFromEnum(enumVals []string) []d.QuestionOption {
	opts := make([]d.QuestionOption, len(enumVals))
	for i, val := range enumVals {
		opts[i] = d.QuestionOption{
			Value:    val,
			LabelKey: fmt.Sprintf("option_%d", i+1),
		}
	}
	return opts
}

func buildClarificationRetryFeedback(toolCallCount int, err error) string {
	if toolCallCount != 1 {
		return "Tool call (ask_user) rejected: ask_user MUST be called alone in its own turn without combining any other tool calls. Please invoke only ask_user, or finish with a direct text response."
	}
	reason := "invalid arguments"
	if err != nil {
		reason = err.Error()
	}
	return "Tool call (ask_user) arguments rejected (" + reason + "). Required format: " +
		"title_key/help_key/options[].label_key MUST match ^[a-zA-Z0-9_.-]{1,160}$ (ASCII only, e.g. \"agentQuestion.title\", \"agentQuestion.help\", \"option_1\"); " +
		"put human-readable text in context_summary (<=1000 chars) and options[].value (<=200 chars); " +
		"response_schema must have NO extra keys (no description/title) and must be either " +
		"{\"type\":\"string\",\"minLength\":1,\"maxLength\":2000} with options:[], or " +
		"{\"type\":\"string\",\"enum\":[...]} with matching options, or " +
		"{\"type\":\"array\",\"uniqueItems\":true,\"items\":{\"type\":\"string\",\"enum\":[...]},\"maxItems\":N} with matching options. Please fix and retry."
}
