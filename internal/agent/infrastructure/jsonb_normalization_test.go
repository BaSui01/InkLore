package infrastructure

import (
	"encoding/json"
	"strings"
	"testing"

	d "InkLore/internal/agent/domain"
)

func TestAgentJSONBNilNormalization(t *testing.T) {
	t.Parallel()

	optRaw, err := marshalQuestionOptions(nil)
	if err != nil || string(optRaw) != "[]" {
		t.Fatalf("expected nil options to marshal as [], got %q (err=%v)", string(optRaw), err)
	}

	schemaRaw, err := marshalQuestionSchema(d.QuestionResponseSchema{
		Type: "object",
		Questions: []d.SubQuestionSpec{
			{ID: "q1", Prompt: "choose", ResponseSchema: d.QuestionResponseSchema{Type: "string"}, Options: nil},
		},
	})
	if err != nil {
		t.Fatalf("marshalQuestionSchema failed: %v", err)
	}
	if strings.Contains(string(schemaRaw), `"options":null`) {
		t.Fatalf("expected nil sub-question options normalized to [], got %s", string(schemaRaw))
	}
	var parsed map[string]any
	if err := json.Unmarshal(schemaRaw, &parsed); err != nil {
		t.Fatalf("schema JSON invalid: %v", err)
	}

	previewsRaw, err := marshalKeyPreviews(nil)
	if err != nil || string(previewsRaw) != "[]" {
		t.Fatalf("expected nil key previews to marshal as [], got %q (err=%v)", string(previewsRaw), err)
	}
	previewsSet, err := marshalKeyPreviews([]string{"sk-***123"})
	if err != nil || string(previewsSet) != `["sk-***123"]` {
		t.Fatalf("unexpected non-nil key previews marshal: %q (err=%v)", string(previewsSet), err)
	}
}
