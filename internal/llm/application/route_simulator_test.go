package application

import (
	"context"
	"testing"

	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/identity"
)

type stubAuth struct {
	allow bool
}

func (a stubAuth) Authorize(_ context.Context, p identity.Principal, roles string, more ...string) (identity.Principal, error) {
	if !a.allow {
		return identity.Principal{}, d.ErrInvalid
	}
	return p, nil
}

type stubRepo struct{ d.CatalogRepository }
type stubUoW struct{}

func (stubUoW) Within(ctx context.Context, fn func(context.Context) error) error { return fn(ctx) }

type stubSecrets struct{ d.SecretMetadataPort }

type stubSimulator struct {
	gotTenant string
	gotInput  d.RouteSimulateInput
}

func (s *stubSimulator) SimulateRoute(_ context.Context, tenantID string, input d.RouteSimulateInput) (d.RouteSimulateResult, error) {
	s.gotTenant = tenantID
	s.gotInput = input
	return d.RouteSimulateResult{
		TaskKey:    input.TaskKey,
		Candidates: []d.RouteCandidateView{{ChannelName: "ch-1", Eligible: true}},
	}, nil
}

func TestCatalog_SimulateRouteAndGetRouteBreakers(t *testing.T) {
	sim := &stubSimulator{}
	cat, err := NewCatalog(CatalogOptions{
		Repository:     stubRepo{},
		UoW:            stubUoW{},
		Identity:       stubAuth{allow: true},
		Secrets:        stubSecrets{},
		OnMutation:     func(context.Context, Mutation) error { return nil },
		RouteSimulator: sim,
		BreakerSource: func() []d.ChannelBreakerSnapshot {
			return []d.ChannelBreakerSnapshot{{Channel: "ch-1", Keys: 2, OpenKeys: 1, TripsTotal: 3}}
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	p := identity.Principal{
		TenantID: "11111111-1111-4111-8111-111111111111",
		UserID:   "22222222-2222-4222-8222-222222222222",
		Audience: "admin",
		Roles:    []string{"auditor"},
	}

	res, err := cat.SimulateRoute(context.Background(), p, d.RouteSimulateInput{TaskKey: "chapter_draft"})
	if err != nil {
		t.Fatalf("SimulateRoute failed: %v", err)
	}
	if sim.gotTenant != p.TenantID || res.TaskKey != "chapter_draft" || len(res.Candidates) != 1 {
		t.Fatalf("unexpected simulation result: %+v", res)
	}

	snaps, err := cat.GetRouteBreakers(context.Background(), p)
	if err != nil || len(snaps) != 1 || snaps[0].TripsTotal != 3 {
		t.Fatalf("GetRouteBreakers failed: snaps=%+v err=%v", snaps, err)
	}
}
