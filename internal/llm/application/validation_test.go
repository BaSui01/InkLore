package application

import (
	"errors"
	"strings"
	"testing"
)

func TestWithJSONInstructionAndCorrectiveInstructionUseXMLBoundaries(t *testing.T) {
	prompt := withJSONInstruction("<role>Audit</role>", map[string]any{
		"type": "object",
	})
	for _, needle := range []string{"<role>Audit</role>", "<output_contract>", "<json_schema>", "</output_contract>"} {
		if !strings.Contains(prompt, needle) {
			t.Fatalf("expected %q in withJSONInstruction output:\n%s", needle, prompt)
		}
	}

	corr := correctiveInstruction(errors.New("unexpected EOF"))
	if !strings.Contains(corr, "<correction_required>") || !strings.Contains(corr, "unexpected EOF") {
		t.Fatalf("unexpected correctiveInstruction: %s", corr)
	}
}
