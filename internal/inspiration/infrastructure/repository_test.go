package infrastructure

import (
	"testing"

	d "InkLore/internal/inspiration/domain"
)

func TestMarshalReportPayloadsNormalizesNilCollections(t *testing.T) {
	findings, patterns, styleMetrics, ideas, err := marshalReportPayloads(d.Report{
		Summary: "ideas ready",
	})
	if err != nil {
		t.Fatalf("marshalReportPayloads failed: %v", err)
	}
	if findings != "[]" || patterns != "[]" || ideas != "[]" {
		t.Fatalf("expected empty JSON arrays, got findings=%s patterns=%s ideas=%s", findings, patterns, ideas)
	}
	if styleMetrics != nil {
		t.Fatalf("expected nil styleMetrics, got %v", styleMetrics)
	}

	findings, patterns, styleMetrics, ideas, err = marshalReportPayloads(d.Report{
		StyleMetrics: &d.StyleMetrics{
			MeanSentenceLength: 18.5,
			DialogueRatio:      0.35,
			SensoryBias:        "visual",
			Instructions:       "short punchy sentences",
		},
	})
	if err != nil {
		t.Fatalf("marshalReportPayloads with styleMetrics failed: %v", err)
	}
	expected := `{"mean_sentence_length":18.5,"dialogue_ratio":0.35,"sensory_bias":"visual","instructions":"short punchy sentences"}`
	if styleMetrics != expected {
		t.Fatalf("expected JSON object string %s, got %v", expected, styleMetrics)
	}
}

func TestMarshalCardEvidenceNormalizesNil(t *testing.T) {
	ev, err := marshalCardEvidence(nil)
	if err != nil {
		t.Fatalf("marshalCardEvidence(nil) failed: %v", err)
	}
	if ev != "[]" {
		t.Fatalf("expected empty JSON array for nil card evidence, got %q", ev)
	}
}
