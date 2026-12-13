package domain

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	ClarificationToolKey           = "ask_user"
	MaxRunQuestions                = 8
	QuestionWaitLimit              = 15 * time.Minute
	MaxQuestionTextAnswerRunes     = 8000
	MaxQuestionCustomOptionRunes   = 4000
	MaxQuestionSingleAnswerBytes   = 32768
	MaxQuestionBatchAnswerBytes    = 65536
	ClarificationLegacyInputSchema = `{"type":"object","additionalProperties":false,"properties":{"title_key":{"type":"string","maxLength":160},"help_key":{"type":"string","maxLength":160},"context_summary":{"type":"string","maxLength":1000},"response_schema":{"type":"object"},"options":{"type":"array","maxItems":20,"items":{"type":"object","additionalProperties":false,"properties":{"value":{"type":"string","maxLength":200},"label_key":{"type":"string","maxLength":160}},"required":["value","label_key"]}}},"required":["title_key","help_key","context_summary","response_schema","options"]}`
	// Clarification is a scheduler control capability, registered and frozen like other tools.
	ClarificationInputSchema  = `{"type":"object","additionalProperties":false,"properties":{"title_key":{"type":"string","maxLength":160},"help_key":{"type":"string","maxLength":160},"context_summary":{"type":"string","maxLength":2000},"response_schema":{"type":"object"},"options":{"type":"array","maxItems":20,"items":{"type":"object","additionalProperties":false,"properties":{"value":{"type":"string","maxLength":200},"label_key":{"type":"string","maxLength":160}},"required":["value","label_key"]}},"allow_custom":{"type":"boolean"},"questions":{"type":"array","minItems":1,"maxItems":6,"items":{"type":"object","additionalProperties":false,"properties":{"id":{"type":"string","maxLength":64},"tab_label":{"type":"string","maxLength":40},"prompt":{"type":"string","maxLength":1000},"response_schema":{"type":"object"},"options":{"type":"array","maxItems":20,"items":{"type":"object","additionalProperties":false,"properties":{"value":{"type":"string","maxLength":200},"label_key":{"type":"string","maxLength":160}},"required":["value","label_key"]}},"allow_custom":{"type":"boolean"}},"required":["prompt","response_schema"]}}}}`
	ClarificationOutputSchema = `{"type":"object","additionalProperties":false,"properties":{"question_id":{"type":"string","format":"uuid"}},"required":["question_id"]}`
)

type QuestionOption struct {
	Value    string `json:"value"`
	LabelKey string `json:"label_key"`
}
type SubQuestionSpec struct {
	ID             string                 `json:"id"`
	TabLabel       string                 `json:"tab_label"`
	Prompt         string                 `json:"prompt"`
	ResponseSchema QuestionResponseSchema `json:"response_schema"`
	Options        []QuestionOption       `json:"options"`
}
type QuestionResponseSchema struct {
	Type        string                  `json:"type"`
	Enum        []string                `json:"enum,omitempty"`
	UniqueItems *bool                   `json:"uniqueItems,omitempty"`
	Items       *QuestionResponseSchema `json:"items,omitempty"`
	MinItems    *int                    `json:"minItems,omitempty"`
	MaxItems    *int                    `json:"maxItems,omitempty"`
	MinLength   *int                    `json:"minLength,omitempty"`
	MaxLength   *int                    `json:"maxLength,omitempty"`
	AllowCustom *bool                   `json:"allow_custom,omitempty"`
	Questions   []SubQuestionSpec       `json:"questions,omitempty"`
}
type AskQuestionInput struct {
	TitleKey       string                 `json:"title_key"`
	HelpKey        string                 `json:"help_key"`
	ContextSummary string                 `json:"context_summary"`
	ResponseSchema QuestionResponseSchema `json:"response_schema"`
	Options        []QuestionOption       `json:"options"`
}
type Question struct {
	ID              string `json:"id"`
	Revision        int64  `json:"revision"`
	QuestionVersion int    `json:"question_version"`
	RunID           string `json:"run_id"`
	NodeID          string `json:"node_id"`
	Status          string `json:"status"`
	AskQuestionInput
	SourceRevision int64      `json:"source_revision"`
	SourceHash     string     `json:"source_hash"`
	ExpiresAt      time.Time  `json:"expires_at"`
	AnswerHash     *string    `json:"answer_hash"`
	AnsweredAt     *time.Time `json:"answered_at"`
	// Internal bindings and raw answers are never projected to HTTP or SSE.
	TenantID            string          `json:"-"`
	OwnerUserID         string          `json:"-"`
	PolicyVersionID     string          `json:"-"`
	DefinitionVersionID string          `json:"-"`
	CreatedAt           time.Time       `json:"-"`
	Answer              json.RawMessage `json:"-"`
}

// AnsweredQuestionView projects a resolved clarification question with its author answer for owner-authorized RunView replay.
type AnsweredQuestionView struct {
	ID     string `json:"id"`
	RunID  string `json:"run_id"`
	NodeID string `json:"node_id"`
	Status string `json:"status"`
	AskQuestionInput
	AnsweredAt *time.Time      `json:"answered_at"`
	Answer     json.RawMessage `json:"answer"`
}
type QuestionAnswerInput struct {
	ExpectedRevision int64           `json:"expected_revision"`
	QuestionVersion  int             `json:"question_version"`
	Answer           json.RawMessage `json:"answer"`
}

var (
	questionKeyPattern   = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,160}$`)
	subQuestionIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,64}$`)
)

func validateScalarOrArraySchema(s QuestionResponseSchema, options []QuestionOption) error {
	if s.Questions != nil {
		return errors.New("nested questions not allowed")
	}
	values := s.Enum
	switch s.Type {
	case "string":
		if s.Items != nil || s.UniqueItems != nil || s.MinItems != nil || s.MaxItems != nil {
			return errors.New("invalid string schema")
		}
		if s.Enum != nil {
			if s.MinLength != nil || s.MaxLength != nil {
				return errors.New("mixed string schema")
			}
		} else {
			if s.AllowCustom != nil {
				return errors.New("text question cannot set allow_custom")
			}
			if s.MaxLength == nil || *s.MaxLength < 1 || *s.MaxLength > MaxQuestionTextAnswerRunes || (s.MinLength != nil && (*s.MinLength < 0 || *s.MinLength > *s.MaxLength)) {
				return errors.New("unbounded text schema")
			}
		}
	case "array":
		if s.Enum != nil || s.MinLength != nil || s.MaxLength != nil || s.UniqueItems == nil || !*s.UniqueItems || s.Items == nil || s.MaxItems == nil || *s.MaxItems < 1 || *s.MaxItems > 20 || (s.MinItems != nil && (*s.MinItems < 0 || *s.MinItems > *s.MaxItems)) {
			return errors.New("invalid multiselect schema")
		}
		item := s.Items
		if item.Type != "string" || item.Enum == nil || item.Items != nil || item.UniqueItems != nil || item.MinItems != nil || item.MaxItems != nil || item.MinLength != nil || item.MaxLength != nil || item.AllowCustom != nil || item.Questions != nil {
			return errors.New("invalid option schema")
		}
		values = item.Enum
	default:
		return errors.New("unsupported question schema")
	}
	if values != nil {
		if s.Type == "array" && s.MinItems != nil && *s.MinItems > len(values) && (s.AllowCustom == nil || !*s.AllowCustom) {
			return errors.New("multiselect minimum exceeds available options")
		}
		if len(values) < 2 || len(values) > 20 || len(options) != len(values) {
			return errors.New("invalid question options")
		}
		seen := map[string]bool{}
		for i, v := range values {
			if v == "" || strings.ContainsRune(v, 0) || utf8.RuneCountInString(v) > 200 || seen[v] || options[i].Value != v || !questionKeyPattern.MatchString(options[i].LabelKey) {
				return errors.New("invalid question option")
			}
			seen[v] = true
		}
	} else if len(options) != 0 {
		return errors.New("text question cannot have options")
	}
	return nil
}

// DecodeQuestion accepts only the small, local schema vocabulary. No model-supplied
// identity, policy, tool scope, references, executable markup or schema extensions.
func DecodeQuestion(raw []byte) (AskQuestionInput, error) {
	var in AskQuestionInput
	if len(raw) == 0 || len(raw) > 24576 || !utf8.Valid(raw) {
		return in, errors.New("invalid question size")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return in, err
	}
	if dec.Decode(new(any)) != io.EOF {
		return in, errors.New("trailing question input")
	}
	if !questionKeyPattern.MatchString(in.TitleKey) || !questionKeyPattern.MatchString(in.HelpKey) || utf8.RuneCountInString(in.ContextSummary) > 2000 || strings.ContainsRune(in.ContextSummary, 0) || in.Options == nil || len(in.Options) > 20 {
		return in, errors.New("invalid question presentation")
	}
	s := in.ResponseSchema
	if s.Type == "object" {
		if s.Enum != nil || s.Items != nil || s.UniqueItems != nil || s.MinItems != nil || s.MaxItems != nil || s.MinLength != nil || s.MaxLength != nil || s.AllowCustom != nil || len(in.Options) != 0 {
			return in, errors.New("invalid batch question schema")
		}
		if len(s.Questions) < 2 || len(s.Questions) > 6 {
			return in, errors.New("batch questions require 2 to 6 sub-questions")
		}
		seenIDs := make(map[string]bool, len(s.Questions))
		for _, sub := range s.Questions {
			if !subQuestionIDPattern.MatchString(sub.ID) || seenIDs[sub.ID] {
				return in, errors.New("invalid sub-question id")
			}
			seenIDs[sub.ID] = true
			if strings.TrimSpace(sub.TabLabel) == "" || utf8.RuneCountInString(sub.TabLabel) > 40 || strings.ContainsRune(sub.TabLabel, 0) {
				return in, errors.New("invalid sub-question tab_label")
			}
			if strings.TrimSpace(sub.Prompt) == "" || utf8.RuneCountInString(sub.Prompt) > 1000 || strings.ContainsRune(sub.Prompt, 0) {
				return in, errors.New("invalid sub-question prompt")
			}
			if sub.Options == nil || len(sub.Options) > 20 {
				return in, errors.New("invalid sub-question options")
			}
			if sub.ResponseSchema.Type != "string" && sub.ResponseSchema.Type != "array" {
				return in, errors.New("invalid sub-question schema type")
			}
			if err := validateScalarOrArraySchema(sub.ResponseSchema, sub.Options); err != nil {
				return in, err
			}
		}
		return in, nil
	}
	if err := validateScalarOrArraySchema(s, in.Options); err != nil {
		return in, err
	}
	return in, nil
}

// ValidateAnswer returns a canonical scalar/array/object; raw values never change any
// permission or source field. PostgreSQL's byte bound applies as well as rune bounds.
func (q Question) ValidateAnswer(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 || len(raw) > MaxQuestionBatchAnswerBytes || !utf8.Valid(raw) {
		return nil, ErrValidationFailed(nil)
	}
	s := q.ResponseSchema
	allowCustom := s.AllowCustom != nil && *s.AllowCustom
	var answer any
	if s.Type == "string" {
		if len(raw) > MaxQuestionSingleAnswerBytes {
			return nil, ErrValidationFailed(nil)
		}
		var text string
		if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) || json.Unmarshal(raw, &text) != nil || strings.ContainsRune(text, 0) {
			return nil, ErrValidationFailed(nil)
		}
		if s.Enum != nil {
			found := false
			for _, v := range s.Enum {
				found = found || v == text
			}
			if !found {
				if !allowCustom || strings.TrimSpace(text) == "" || utf8.RuneCountInString(text) > MaxQuestionCustomOptionRunes {
					return nil, ErrValidationFailed(nil)
				}
			}
		} else {
			if s.MaxLength == nil {
				return nil, ErrValidationFailed(nil)
			}
			effectiveMax := *s.MaxLength
			if effectiveMax < MaxQuestionTextAnswerRunes {
				effectiveMax = MaxQuestionTextAnswerRunes
			}
			if effectiveMax > MaxQuestionTextAnswerRunes {
				effectiveMax = MaxQuestionTextAnswerRunes
			}
			runeCount := utf8.RuneCountInString(text)
			if runeCount > effectiveMax || (s.MinLength != nil && runeCount < *s.MinLength) {
				return nil, ErrValidationFailed(nil)
			}
		}
		answer = text
	} else if s.Type == "array" && s.Items != nil && s.MaxItems != nil {
		if len(raw) > MaxQuestionSingleAnswerBytes {
			return nil, ErrValidationFailed(nil)
		}
		var items []string
		if json.Unmarshal(raw, &items) != nil || items == nil || len(items) > *s.MaxItems || len(items) > 20 || (s.MinItems != nil && len(items) < *s.MinItems) {
			return nil, ErrValidationFailed(nil)
		}
		seen := map[string]bool{}
		enumSet := make(map[string]bool, len(s.Items.Enum))
		for _, v := range s.Items.Enum {
			enumSet[v] = true
		}
		customItems := make([]string, 0)
		for _, item := range items {
			if seen[item] || strings.ContainsRune(item, 0) {
				return nil, ErrValidationFailed(nil)
			}
			if !enumSet[item] {
				if !allowCustom || strings.TrimSpace(item) == "" || utf8.RuneCountInString(item) > MaxQuestionCustomOptionRunes {
					return nil, ErrValidationFailed(nil)
				}
				customItems = append(customItems, item)
			}
			seen[item] = true
		}
		// Selection order is not semantic; normalize preset items to frozen option order, then append custom items.
		normalized := make([]string, 0, len(items))
		for _, v := range s.Items.Enum {
			if seen[v] {
				normalized = append(normalized, v)
			}
		}
		normalized = append(normalized, customItems...)
		answer = normalized
	} else if s.Type == "object" && len(s.Questions) >= 2 {
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) == 0 || trimmed[0] != '{' {
			return nil, ErrValidationFailed(nil)
		}
		var rawMap map[string]json.RawMessage
		dec := json.NewDecoder(bytes.NewReader(trimmed))
		if dec.Decode(&rawMap) != nil || rawMap == nil || dec.Decode(new(any)) != io.EOF {
			return nil, ErrValidationFailed(nil)
		}
		if len(rawMap) != len(s.Questions) {
			return nil, ErrValidationFailed(nil)
		}
		outMap := make(map[string]json.RawMessage, len(s.Questions))
		for _, sub := range s.Questions {
			subRaw, ok := rawMap[sub.ID]
			if !ok {
				return nil, ErrValidationFailed(nil)
			}
			subValidated, err := (Question{AskQuestionInput: AskQuestionInput{
				ResponseSchema: sub.ResponseSchema,
				Options:        sub.Options,
			}}).ValidateAnswer(subRaw)
			if err != nil {
				return nil, err
			}
			outMap[sub.ID] = subValidated
		}
		encoded, err := json.Marshal(outMap)
		// jsonb renders spaces after ':' and ',' in object text; verify conservative margin <= MaxQuestionBatchAnswerBytes.
		if err != nil || len(encoded)+len(outMap)*3 > MaxQuestionBatchAnswerBytes {
			return nil, ErrValidationFailed(nil)
		}
		return encoded, nil
	} else {
		return nil, ErrValidationFailed(nil)
	}
	encoded, err := json.Marshal(answer)
	// jsonb renders one space after each array comma; enforce the DB's bound too.
	storageBytes := len(encoded)
	if items, ok := answer.([]string); ok && len(items) > 1 {
		storageBytes += len(items) - 1
	}
	if err != nil || storageBytes > MaxQuestionSingleAnswerBytes {
		return nil, ErrValidationFailed(nil)
	}
	return encoded, nil
}

// SSE projections deliberately omit raw answers and internal permission bindings.
type QuestionRequiredPayload struct {
	QuestionID      string `json:"question_id"`
	QuestionVersion int    `json:"question_version"`
	NodeID          string `json:"node_id"`
	AskQuestionInput
	SourceRevision int64     `json:"source_revision"`
	SourceHash     string    `json:"source_hash"`
	ExpiresAt      time.Time `json:"expires_at"`
}
type QuestionAnsweredPayload struct {
	QuestionID      string    `json:"question_id"`
	QuestionVersion int       `json:"question_version"`
	AnswerHash      string    `json:"answer_hash"`
	ActorID         string    `json:"actor_id"`
	AnsweredAt      time.Time `json:"answered_at"`
}
