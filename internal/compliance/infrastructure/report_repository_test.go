package infrastructure

import "testing"

func TestMarshalRewriteSlicesNormalizeNil(t *testing.T) {
	selected, err := marshalStringSlice(nil)
	if err != nil {
		t.Fatalf("marshalStringSlice(nil) failed: %v", err)
	}
	if selected != "[]" {
		t.Fatalf("expected empty JSON array for nil SelectedIssueIDs, got %q", selected)
	}

	patches, err := marshalRewritePatches(nil)
	if err != nil {
		t.Fatalf("marshalRewritePatches(nil) failed: %v", err)
	}
	if patches != "[]" {
		t.Fatalf("expected empty JSON array for nil Patches, got %q", patches)
	}
}
