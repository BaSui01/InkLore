package adapters

import "testing"

func TestNormalizeClueStatusAlias(t *testing.T) {
	cases := []struct {
		raw     string
		current string
		want    string
	}{
		{raw: "hinted", current: "planned", want: "planted"},
		{raw: "hinted", current: "planted", want: "planted"},
		{raw: "hinted", current: "developing", want: "developing"},
		{raw: "active", current: "planted", want: "developing"},
		{raw: "progressing", current: "planted", want: "developing"},
		{raw: "resolved", current: "developing", want: "revealed"},
		{raw: "completed", current: "revealed", want: "closed"},
		{raw: "cancelled", current: "developing", want: "abandoned"},
		{raw: "planted", current: "planned", want: "planted"},
	}
	for _, tc := range cases {
		if got := normalizeClueStatusAlias(tc.raw, tc.current); got != tc.want {
			t.Errorf("normalizeClueStatusAlias(%q, %q) = %q, want %q", tc.raw, tc.current, got, tc.want)
		}
	}
}
