package strictjson

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestDecodeStrictBoundaries(t *testing.T) {
	t.Parallel()

	val, err := Decode([]byte(`{"num":9007199254740993,"nested":[{"ok":true}]}`), 1024, 4)
	if err != nil {
		t.Fatalf("Decode valid payload failed: %v", err)
	}
	obj, ok := val.(map[string]any)
	if !ok {
		t.Fatalf("expected map[string]any, got %T", val)
	}
	num, ok := obj["num"].(json.Number)
	if !ok || num.String() != "9007199254740993" {
		t.Fatalf("expected json.Number 9007199254740993, got %T (%v)", obj["num"], obj["num"])
	}

	cases := []struct {
		name    string
		raw     []byte
		limit   int
		depth   int
		wantErr error
	}{
		{"negative_limit", []byte(`{}`), -1, 4, ErrTooLarge},
		{"exceeds_limit", []byte(`{"a":1}`), 6, 4, ErrTooLarge},
		{"depth_zero", []byte(`1`), 64, 0, ErrInvalid},
		{"depth_exceeded_obj", []byte(`{"a":{"b":1}}`), 64, 1, ErrDepthExceeded},
		{"depth_exceeded_arr", []byte(`[[1]]`), 64, 1, ErrDepthExceeded},
		{"invalid_utf8", []byte{'"', 0xff, '"'}, 64, 4, ErrInvalid},
		{"dup_key_root", []byte(`{"a":1,"a":2}`), 64, 4, ErrInvalid},
		{"dup_key_nested", []byte(`{"x":{"k":1,"k":2}}`), 64, 4, ErrInvalid},
		{"trailing_json", []byte(`{"a":1}{"b":2}`), 64, 4, ErrInvalid},
		{"truncated", []byte(`{"a":`), 64, 4, ErrInvalid},
		{"empty_input", []byte(``), 64, 4, ErrInvalid},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := Decode(tc.raw, tc.limit, tc.depth)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("expected %v, got %v", tc.wantErr, err)
			}
		})
	}
}
