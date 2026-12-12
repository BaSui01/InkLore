package application

import (
	"context"
	"strings"
	"testing"
	"time"

	d "InkLore/internal/inspiration/domain"
	"InkLore/internal/platform/scope"

	"github.com/google/uuid"
)

type stubAdoptionScope struct {
	ScopePort
	captured scope.Resource
	calls    int
}

func (s *stubAdoptionScope) AssertResourceRevision(_ context.Context, _ scope.Principal, r scope.Resource, rev int64, hash string) (scope.SnapshotProof, error) {
	s.captured = r
	s.calls++
	return scope.SnapshotProof{
		ResourceID:   r.ID,
		ResourceKind: r.Kind,
		Revision:     rev,
		ContentHash:  hash,
	}, nil
}

type stubAdoptionRepo struct {
	d.Repository
	card d.Card
}

func (r *stubAdoptionRepo) GetCard(context.Context, string, string, bool) (d.Card, error) {
	return r.card, nil
}

func (r *stubAdoptionRepo) CreateAdoption(context.Context, d.Adoption, int64) error {
	return nil
}

func TestRecordAdoptionMapsTargetDomainToScopeResourceKind(t *testing.T) {
	tenantID := uuid.NewString()
	actorID := uuid.NewString()
	cardID := uuid.NewString()
	targetID := uuid.NewString()
	targetHash := strings.Repeat("a", 64)

	p := scope.Principal{TenantID: tenantID, ActorID: actorID}
	card := d.Card{
		ID:          cardID,
		TenantID:    tenantID,
		OwnerUserID: actorID,
		State:       d.CardStateSuggested,
		Revision:    1,
	}

	for _, tc := range []struct {
		name         string
		targetDomain string
		wantKind     string
	}{
		{name: "content maps to chapter", targetDomain: d.AdoptionDomainContent, wantKind: "chapter"},
		{name: "outline maps to outline_node", targetDomain: d.AdoptionDomainOutline, wantKind: "outline_node"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sc := &stubAdoptionScope{}
			svc, err := NewService(Options{
				Repository: &stubAdoptionRepo{card: card},
				UoW:        stubInspUoW{},
				Scope:      sc,
				Now:        func() time.Time { return time.Unix(1700000000, 0).UTC() },
			})
			if err != nil {
				t.Fatalf("NewService: %v", err)
			}

			got, err := svc.RecordAdoption(context.Background(), p, cardID, d.AdoptionCreate{
				ExpectedRevision: 1,
				TargetDomain:     tc.targetDomain,
				TargetID:         targetID,
				TargetRevision:   2,
				TargetHash:       targetHash,
			})
			if err != nil {
				t.Fatalf("RecordAdoption: %v", err)
			}
			if sc.calls != 1 {
				t.Fatalf("expected 1 AssertResourceRevision call, got %d", sc.calls)
			}
			if sc.captured.Kind != tc.wantKind || sc.captured.ID != targetID {
				t.Fatalf("AssertResourceRevision resource = %+v, want kind=%q id=%q", sc.captured, tc.wantKind, targetID)
			}
			if got.TargetDomain != tc.targetDomain {
				t.Fatalf("persisted adoption TargetDomain = %q, want %q", got.TargetDomain, tc.targetDomain)
			}
		})
	}
}
