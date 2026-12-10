package http

import (
	"encoding/json"
	"testing"

	d "InkLore/internal/agent/domain"
	"github.com/google/uuid"
)

func TestValidateCreatorPolicySelectionAllowsModelAndAgentOverrides(t *testing.T) {
	policyVerID := uuid.NewString()
	modelID := uuid.NewString()
	subModelID := uuid.NewString()
	defID := uuid.NewString()
	novelID := uuid.NewString()

	in := d.CreateRunInput{
		TaskPolicyVersionID: policyVerID,
		TaskKind:            "chapter_draft",
		Resource: &d.ResourceRef{
			ResourceID:     novelID,
			ResourceType:   "novel",
			SourceRevision: 1,
			NovelID:        &novelID,
		},
		Instruction:     "起草第一章开篇冲突",
		DefinitionID:    defID,
		ModelID:         &modelID,
		ReasoningEffort: "high",
		ServiceTier:     "fast",
		AgentOverrides: map[string]d.AgentModelOverride{
			defID: {
				ModelID:         &subModelID,
				ReasoningEffort: "low",
				ServiceTier:     "standard",
			},
		},
	}
	raw, err := json.Marshal(in)
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	if err := validateCreatorPolicySelection(in, raw); err != nil {
		t.Fatalf("expected valid CreateRunInput with model_id and agent_overrides to pass, got %v", err)
	}
}

func TestValidateCreatorPolicySelectionRejectsInvalidFields(t *testing.T) {
	policyVerID := uuid.NewString()
	defID := uuid.NewString()
	validModelID := uuid.NewString()
	badModelID := "not-a-uuid"

	cases := []struct {
		name string
		raw  string
		in   d.CreateRunInput
	}{
		{
			name: "reject_model_key",
			raw:  `{"task_policy_version_id":"` + policyVerID + `","task_kind":"chapter_draft","instruction":"x","definition_id":"` + defID + `","model_key":"gpt-4o"}`,
			in: d.CreateRunInput{
				TaskPolicyVersionID: policyVerID,
				TaskKind:            "chapter_draft",
				Instruction:         "x",
				DefinitionID:        defID,
				ModelKey:            &badModelID,
			},
		},
		{
			name: "reject_invalid_model_id_uuid",
			raw:  `{"task_policy_version_id":"` + policyVerID + `","task_kind":"chapter_draft","instruction":"x","definition_id":"` + defID + `","model_id":"not-a-uuid"}`,
			in: d.CreateRunInput{
				TaskPolicyVersionID: policyVerID,
				TaskKind:            "chapter_draft",
				Instruction:         "x",
				DefinitionID:        defID,
				ModelID:             &badModelID,
			},
		},
		{
			name: "reject_invalid_reasoning_effort",
			raw:  `{"task_policy_version_id":"` + policyVerID + `","task_kind":"chapter_draft","instruction":"x","definition_id":"` + defID + `","model_id":"` + validModelID + `","reasoning_effort":"ultra"}`,
			in: d.CreateRunInput{
				TaskPolicyVersionID: policyVerID,
				TaskKind:            "chapter_draft",
				Instruction:         "x",
				DefinitionID:        defID,
				ModelID:             &validModelID,
				ReasoningEffort:     "ultra",
			},
		},
		{
			name: "reject_unknown_field",
			raw:  `{"task_policy_version_id":"` + policyVerID + `","task_kind":"chapter_draft","instruction":"x","definition_id":"` + defID + `","extra_flag":true}`,
			in: d.CreateRunInput{
				TaskPolicyVersionID: policyVerID,
				TaskKind:            "chapter_draft",
				Instruction:         "x",
				DefinitionID:        defID,
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := validateCreatorPolicySelection(tc.in, []byte(tc.raw)); err == nil {
				t.Fatalf("expected validation error for %s", tc.name)
			}
		})
	}
}
