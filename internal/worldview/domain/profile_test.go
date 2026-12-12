package domain

import (
	"encoding/json"
	"strings"
	"testing"
)

const testUUIDv4 = "11111111-1111-4111-8111-111111111111"

func TestCharacterAndLoreStrictJSONWithOptionalProfileAndPortrait(t *testing.T) {
	t.Run("CreateCharacter omits optional fields", func(t *testing.T) {
		raw := []byte(`{"name":"Lin","description":"Hero","aliases":[],"role_type":"protagonist"}`)
		var in CreateCharacter
		if err := json.Unmarshal(raw, &in); err != nil {
			t.Fatalf("unexpected unmarshal error: %v", err)
		}
		if err := in.Validate(); err != nil {
			t.Fatalf("unexpected validate error: %v", err)
		}
	})

	t.Run("CreateCharacter accepts portrait_file_id and profile", func(t *testing.T) {
		raw := []byte(`{"name":"Lin","description":"Hero","aliases":["A"],"role_type":"protagonist","portrait_file_id":"` + testUUIDv4 + `","profile":{"age":18,"traits":["calm"]}}`)
		var in CreateCharacter
		if err := json.Unmarshal(raw, &in); err != nil {
			t.Fatalf("unexpected unmarshal error: %v", err)
		}
		if in.PortraitFileID == nil || *in.PortraitFileID != testUUIDv4 {
			t.Fatalf("expected portrait_file_id=%s, got %v", testUUIDv4, in.PortraitFileID)
		}
		if in.Profile["age"] != float64(18) {
			t.Fatalf("unexpected profile: %#v", in.Profile)
		}
		if err := in.Validate(); err != nil {
			t.Fatalf("unexpected validate error: %v", err)
		}
	})

	t.Run("CreateCharacter rejects unknown field", func(t *testing.T) {
		raw := []byte(`{"name":"Lin","description":"Hero","aliases":[],"role_type":"protagonist","extra":"bad"}`)
		var in CreateCharacter
		if err := json.Unmarshal(raw, &in); err == nil {
			t.Fatal("expected error for unknown field")
		}
	})

	t.Run("UpdateCharacter accepts null optional fields and empty portrait", func(t *testing.T) {
		raw := []byte(`{"expected_revision":1,"name":"Lin","description":"Hero","aliases":[],"role_type":"protagonist","status":"active","portrait_file_id":"","profile":null}`)
		var in UpdateCharacter
		if err := json.Unmarshal(raw, &in); err != nil {
			t.Fatalf("unexpected unmarshal error: %v", err)
		}
		if err := in.Validate(); err != nil {
			t.Fatalf("unexpected validate error: %v", err)
		}
	})

	t.Run("CreateLore and UpdateLore accept optional portrait and profile", func(t *testing.T) {
		createRaw := []byte(`{"title":"Jade Sect","description":"Ancient","category":"faction","portrait_file_id":"` + testUUIDv4 + `","profile":{"tier":3}}`)
		var cIn CreateLore
		if err := json.Unmarshal(createRaw, &cIn); err != nil {
			t.Fatalf("unexpected create unmarshal error: %v", err)
		}
		if err := cIn.Validate(); err != nil {
			t.Fatalf("unexpected create validate error: %v", err)
		}

		updateRaw := []byte(`{"expected_revision":2,"title":"Jade Sect","description":"Ancient","category":"faction","status":"active"}`)
		var uIn UpdateLore
		if err := json.Unmarshal(updateRaw, &uIn); err != nil {
			t.Fatalf("unexpected update unmarshal error: %v", err)
		}
		if err := uIn.Validate(); err != nil {
			t.Fatalf("unexpected update validate error: %v", err)
		}
	})
}

func TestPortraitAndProfileValidationBounds(t *testing.T) {
	badID := "not-a-uuid"
	in := CreateCharacter{
		Name:           "Lin",
		Description:    "Hero",
		Aliases:        []string{},
		RoleType:       "protagonist",
		PortraitFileID: &badID,
	}
	if err := in.Validate(); err == nil {
		t.Fatal("expected validation error for invalid portrait_file_id")
	}

	oversized := CreateLore{
		Title:       "Atlas",
		Description: "Map",
		Category:    "place",
		Profile:     map[string]any{"blob": strings.Repeat("a", 16400)},
	}
	if err := oversized.Validate(); err == nil {
		t.Fatal("expected validation error for oversized profile")
	}

	exactLimit := CreateLore{
		Title:       "Atlas",
		Description: "Map",
		Category:    "place",
		Profile:     map[string]any{"k": strings.Repeat("a", 16370)},
	}
	if err := exactLimit.Validate(); err != nil {
		t.Fatalf("expected profile under 16384 bytes to pass, got %v", err)
	}
}

func TestEntityLoreCopiesPortraitAndProfile(t *testing.T) {
	pid := testUUIDv4
	e := Entity{
		Character: Character{
			ID:             testUUIDv4,
			NovelID:        testUUIDv4,
			Name:           "Elder Peak",
			Description:    "Mountain",
			Status:         "active",
			PortraitFileID: &pid,
			Profile:        map[string]any{"elevation": "9000m"},
		},
		Kind:     "lore",
		Category: "place",
	}
	lore := e.Lore()
	if lore.PortraitFileID == nil || *lore.PortraitFileID != testUUIDv4 {
		t.Fatalf("expected Lore portrait_file_id=%s, got %v", testUUIDv4, lore.PortraitFileID)
	}
	if lore.Profile["elevation"] != "9000m" {
		t.Fatalf("expected Lore profile copied, got %#v", lore.Profile)
	}
}
