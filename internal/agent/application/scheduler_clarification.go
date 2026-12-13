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

var (
	clarificationASCIIKeyPattern = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,160}$`)
	clarificationSubIDPattern    = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,64}$`)
)

type rawClarificationOption struct {
	Value    string `json:"value"`
	LabelKey string `json:"label_key"`
	Label    string `json:"label"`
}

func applyDefaultAllowCustom(s *d.QuestionResponseSchema) {
	if s == nil {
		return
	}
	if s.Type == "object" {
		for i := range s.Questions {
			applyDefaultAllowCustom(&s.Questions[i].ResponseSchema)
		}
		return
	}
	isChoice := s.Type == "array" || (s.Type == "string" && len(s.Enum) > 0)
	if isChoice && s.AllowCustom == nil {
		v := true
		s.AllowCustom = &v
	}
}

// normalizeClarificationArguments safely normalizes common LLM presentation
// mistakes in ask_user arguments while strictly enforcing DecodeQuestion's
// security, schema, and PostgreSQL CHECK constraints.
func normalizeClarificationArguments(raw json.RawMessage) (d.AskQuestionInput, error) {
	if direct, err := d.DecodeQuestion(raw); err == nil {
		applyDefaultAllowCustom(&direct.ResponseSchema)
		return direct, nil
	}
	if len(raw) == 0 || len(raw) > 24576 || !utf8.Valid(raw) {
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
		case "title_key", "help_key", "context_summary", "prompt", "question", "response_schema", "options", "allow_custom", "questions":
		default:
			return d.AskQuestionInput{}, fmt.Errorf("json: unknown field %q", k)
		}
	}

	var titleKey, helpKey, contextSummary, topPrompt, topQuestion string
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
	if rawVal, ok := top["prompt"]; ok {
		if err := json.Unmarshal(rawVal, &topPrompt); err != nil {
			return d.AskQuestionInput{}, err
		}
	}
	if rawVal, ok := top["question"]; ok {
		if err := json.Unmarshal(rawVal, &topQuestion); err != nil {
			return d.AskQuestionInput{}, err
		}
	}
	if strings.ContainsRune(titleKey, 0) || strings.ContainsRune(helpKey, 0) || strings.ContainsRune(contextSummary, 0) || strings.ContainsRune(topPrompt, 0) || strings.ContainsRune(topQuestion, 0) {
		return d.AskQuestionInput{}, errors.New("invalid question presentation")
	}

	var topAllowCustom *bool
	if rawVal, ok := top["allow_custom"]; ok && !bytes.Equal(bytes.TrimSpace(rawVal), []byte("null")) {
		var val bool
		if err := json.Unmarshal(rawVal, &val); err != nil {
			return d.AskQuestionInput{}, err
		}
		topAllowCustom = &val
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
	if p := strings.TrimSpace(topPrompt); p != "" {
		prefixParts = append(prefixParts, p)
	}
	if q := strings.TrimSpace(topQuestion); q != "" {
		prefixParts = append(prefixParts, q)
	}
	contextSummary = mergeClarificationContext(prefixParts, contextSummary, 2000)

	if rawQuestions, hasQuestions := top["questions"]; hasQuestions && !bytes.Equal(bytes.TrimSpace(rawQuestions), []byte("null")) {
		var items []json.RawMessage
		if err := json.Unmarshal(rawQuestions, &items); err != nil {
			return d.AskQuestionInput{}, err
		}
		if len(items) < 1 || len(items) > 6 {
			return d.AskQuestionInput{}, errors.New("questions must contain 1 to 6 items")
		}
		subs := make([]d.SubQuestionSpec, 0, len(items))
		seenIDs := make(map[string]bool, len(items))
		for i, itemRaw := range items {
			sub, err := normalizeSubQuestionItem(i, itemRaw, topAllowCustom, seenIDs)
			if err != nil {
				return d.AskQuestionInput{}, err
			}
			subs = append(subs, sub)
		}
		if len(subs) == 1 {
			single := subs[0]
			mergedCtx := mergeClarificationContext([]string{contextSummary}, single.Prompt, 2000)
			return validateNormalizedInput(titleKey, helpKey, mergedCtx, single.ResponseSchema, single.Options)
		}
		batchSchema := d.QuestionResponseSchema{
			Type:      "object",
			Questions: subs,
		}
		return validateNormalizedInput(titleKey, helpKey, contextSummary, batchSchema, []d.QuestionOption{})
	}

	options, err := parseClarificationOptions(top["options"])
	if err != nil {
		return d.AskQuestionInput{}, err
	}
	schema, normalizedOptions, err := normalizeScalarOrArraySchema(top["response_schema"], options, topAllowCustom)
	if err != nil {
		return d.AskQuestionInput{}, err
	}
	return validateNormalizedInput(titleKey, helpKey, contextSummary, schema, normalizedOptions)
}

func normalizeSubQuestionItem(idx int, raw json.RawMessage, fallbackAllowCustom *bool, seenIDs map[string]bool) (d.SubQuestionSpec, error) {
	var subMap map[string]json.RawMessage
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&subMap); err != nil {
		return d.SubQuestionSpec{}, err
	}
	if dec.Decode(new(any)) != io.EOF {
		return d.SubQuestionSpec{}, errors.New("trailing sub-question input")
	}
	for k := range subMap {
		switch k {
		case "id", "tab_label", "prompt", "question", "title", "response_schema", "options", "allow_custom":
		default:
			return d.SubQuestionSpec{}, fmt.Errorf("json: unknown sub-question field %q", k)
		}
	}

	var id, tabLabel, prompt, questionAlias, titleAlias string
	if v, ok := subMap["id"]; ok {
		if err := json.Unmarshal(v, &id); err != nil {
			return d.SubQuestionSpec{}, err
		}
	}
	if v, ok := subMap["tab_label"]; ok {
		if err := json.Unmarshal(v, &tabLabel); err != nil {
			return d.SubQuestionSpec{}, err
		}
	}
	if v, ok := subMap["prompt"]; ok {
		if err := json.Unmarshal(v, &prompt); err != nil {
			return d.SubQuestionSpec{}, err
		}
	}
	if v, ok := subMap["question"]; ok {
		if err := json.Unmarshal(v, &questionAlias); err != nil {
			return d.SubQuestionSpec{}, err
		}
	}
	if v, ok := subMap["title"]; ok {
		if err := json.Unmarshal(v, &titleAlias); err != nil {
			return d.SubQuestionSpec{}, err
		}
	}
	if strings.ContainsRune(id, 0) || strings.ContainsRune(tabLabel, 0) || strings.ContainsRune(prompt, 0) || strings.ContainsRune(questionAlias, 0) || strings.ContainsRune(titleAlias, 0) {
		return d.SubQuestionSpec{}, errors.New("invalid sub-question presentation")
	}

	prompt = strings.TrimSpace(prompt)
	if prompt == "" {
		prompt = strings.TrimSpace(questionAlias)
	}
	if prompt == "" {
		prompt = strings.TrimSpace(titleAlias)
	}
	if prompt == "" {
		return d.SubQuestionSpec{}, errors.New("missing sub-question prompt")
	}
	if utf8.RuneCountInString(prompt) > 1000 {
		runes := []rune(prompt)
		prompt = string(runes[:1000])
	}

	id = strings.TrimSpace(id)
	if !clarificationSubIDPattern.MatchString(id) || seenIDs[id] {
		id = fmt.Sprintf("q%d", idx+1)
		for seenIDs[id] {
			id += "_1"
		}
	}
	seenIDs[id] = true

	tabLabel = strings.TrimSpace(tabLabel)
	if tabLabel == "" {
		tabLabel = strings.TrimSpace(titleAlias)
	}
	if tabLabel == "" {
		tabLabel = fmt.Sprintf("问题 %d", idx+1)
	}
	if utf8.RuneCountInString(tabLabel) > 40 {
		runes := []rune(tabLabel)
		tabLabel = string(runes[:40])
	}

	subAllowCustom := fallbackAllowCustom
	if v, ok := subMap["allow_custom"]; ok && !bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
		var val bool
		if err := json.Unmarshal(v, &val); err != nil {
			return d.SubQuestionSpec{}, err
		}
		subAllowCustom = &val
	}

	options, err := parseClarificationOptions(subMap["options"])
	if err != nil {
		return d.SubQuestionSpec{}, err
	}
	schema, normalizedOptions, err := normalizeScalarOrArraySchema(subMap["response_schema"], options, subAllowCustom)
	if err != nil {
		return d.SubQuestionSpec{}, err
	}
	return d.SubQuestionSpec{
		ID:             id,
		TabLabel:       tabLabel,
		Prompt:         prompt,
		ResponseSchema: schema,
		Options:        normalizedOptions,
	}, nil
}

func normalizeScalarOrArraySchema(rawSchema json.RawMessage, options []d.QuestionOption, allowCustom *bool) (d.QuestionResponseSchema, []d.QuestionOption, error) {
	if len(rawSchema) == 0 || bytes.Equal(bytes.TrimSpace(rawSchema), []byte("null")) {
		return d.QuestionResponseSchema{}, nil, errors.New("missing response_schema")
	}
	var schemaMap map[string]any
	if err := json.Unmarshal(rawSchema, &schemaMap); err != nil || schemaMap == nil {
		return d.QuestionResponseSchema{}, nil, errors.New("invalid response_schema")
	}
	// Strip only harmless JSON Schema annotation keys; never drop $ref/$schema/properties/etc.
	delete(schemaMap, "title")
	delete(schemaMap, "description")
	if itemsMap, ok := schemaMap["items"].(map[string]any); ok {
		delete(itemsMap, "title")
		delete(itemsMap, "description")
	}
	if rawAllow, ok := schemaMap["allow_custom"]; ok {
		if b, isBool := rawAllow.(bool); isBool && allowCustom == nil {
			allowCustom = &b
		}
		delete(schemaMap, "allow_custom")
	}

	schemaType, _ := schemaMap["type"].(string)
	isChoice := false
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
			isChoice = true
		} else if hasEnum && len(enumVals) > 0 {
			delete(schemaMap, "minLength")
			delete(schemaMap, "maxLength")
			if len(options) == 0 && len(enumVals) >= 2 && len(enumVals) <= 20 {
				options = buildOptionsFromEnum(enumVals)
			}
			isChoice = true
		} else if len(options) == 0 {
			if _, ok := schemaMap["maxLength"]; !ok {
				schemaMap["maxLength"] = 2000
			}
		}
	case "array":
		itemsMap, hasItemsMap := schemaMap["items"].(map[string]any)
		if !hasItemsMap || itemsMap == nil {
			itemsMap = map[string]any{"type": "string"}
		}
		itemType, _ := itemsMap["type"].(string)
		if itemType == "" {
			itemType = "string"
			itemsMap["type"] = "string"
		}
		enumVals, hasEnum := extractStringSlice(itemsMap["enum"])
		if (!hasEnum || len(enumVals) == 0) && itemType == "string" && len(options) >= 2 && len(options) <= 20 && hasUniqueOptionValues(options) {
			enumList := make([]string, len(options))
			for i, opt := range options {
				enumList[i] = opt.Value
			}
			itemsMap["enum"] = enumList
			schemaMap["items"] = itemsMap
			enumVals = enumList
			hasEnum = true
		}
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
			isChoice = true
		}
	}

	if isChoice {
		if allowCustom != nil {
			schemaMap["allow_custom"] = *allowCustom
		} else {
			schemaMap["allow_custom"] = true
		}
	}
	if options == nil {
		options = []d.QuestionOption{}
	}

	normalizedSchemaRaw, err := json.Marshal(schemaMap)
	if err != nil {
		return d.QuestionResponseSchema{}, nil, err
	}
	var out d.QuestionResponseSchema
	dec := json.NewDecoder(bytes.NewReader(normalizedSchemaRaw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&out); err != nil {
		return d.QuestionResponseSchema{}, nil, err
	}
	return out, options, nil
}

func validateNormalizedInput(titleKey, helpKey, contextSummary string, schema d.QuestionResponseSchema, options []d.QuestionOption) (d.AskQuestionInput, error) {
	if options == nil {
		options = []d.QuestionOption{}
	}
	payload := struct {
		TitleKey       string                   `json:"title_key"`
		HelpKey        string                   `json:"help_key"`
		ContextSummary string                   `json:"context_summary"`
		ResponseSchema d.QuestionResponseSchema `json:"response_schema"`
		Options        []d.QuestionOption       `json:"options"`
	}{
		TitleKey:       titleKey,
		HelpKey:        helpKey,
		ContextSummary: contextSummary,
		ResponseSchema: schema,
		Options:        options,
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return d.AskQuestionInput{}, err
	}
	return d.DecodeQuestion(encoded)
}

func mergeClarificationContext(prefixParts []string, base string, maxRunes int) string {
	base = strings.TrimSpace(base)
	var parts []string
	seen := make(map[string]bool)
	for _, p := range prefixParts {
		p = strings.TrimSpace(p)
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
	merged := strings.Join(parts, "\n\n")
	if utf8.RuneCountInString(merged) > maxRunes {
		runes := []rune(merged)
		merged = string(runes[:maxRunes])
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
		trimmed := bytes.TrimSpace(itemRaw)
		if len(trimmed) > 0 && trimmed[0] == '"' {
			var strVal string
			if err := json.Unmarshal(trimmed, &strVal); err != nil {
				return nil, err
			}
			strVal = strings.TrimSpace(strVal)
			if strings.ContainsRune(strVal, 0) || strVal == "" {
				return nil, errors.New("invalid question option")
			}
			opts = append(opts, d.QuestionOption{
				Value:    strVal,
				LabelKey: fmt.Sprintf("option_%d", i+1),
			})
			continue
		}
		var rawOpt rawClarificationOption
		dec := json.NewDecoder(bytes.NewReader(itemRaw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&rawOpt); err != nil {
			return nil, err
		}
		if dec.Decode(new(any)) != io.EOF {
			return nil, errors.New("trailing option input")
		}
		if strings.ContainsRune(rawOpt.Value, 0) || strings.ContainsRune(rawOpt.LabelKey, 0) || strings.ContainsRune(rawOpt.Label, 0) {
			return nil, errors.New("invalid question option")
		}
		opt := d.QuestionOption{
			Value:    strings.TrimSpace(rawOpt.Value),
			LabelKey: strings.TrimSpace(rawOpt.LabelKey),
		}
		if opt.Value == "" {
			if strings.TrimSpace(rawOpt.Label) != "" {
				opt.Value = strings.TrimSpace(rawOpt.Label)
			} else if opt.LabelKey != "" {
				opt.Value = opt.LabelKey
			}
		}
		if !clarificationASCIIKeyPattern.MatchString(opt.LabelKey) {
			opt.LabelKey = fmt.Sprintf("option_%d", i+1)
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
		"For a single question pass title_key/help_key (ASCII ^[a-zA-Z0-9_.-]{1,160}$, e.g. \"agentQuestion.title\"), context_summary (<=2000 chars), options, and response_schema " +
		"({\"type\":\"string\",\"minLength\":1,\"maxLength\":2000} with options:[], or {\"type\":\"string\",\"enum\":[...]} with matching options, or {\"type\":\"array\",\"uniqueItems\":true,\"items\":{\"type\":\"string\",\"enum\":[...]},\"maxItems\":N}); " +
		"OR for 2-6 questions in one turn pass context_summary plus questions:[{\"id\":\"q1\",\"tab_label\":\"短标题\",\"prompt\":\"问题描述\",\"response_schema\":...,\"options\":[...]}]. " +
		"Do NOT add a dummy \"其他/自定义\" option; the UI provides custom input automatically for choices. Please fix and retry."
}
