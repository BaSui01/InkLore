package infrastructure

import (
	"net/http"
	"testing"
)

func TestEmbeddingClientDefaultHasBoundedTimeout(t *testing.T) {
	t.Parallel()

	var nilRouter *ProviderRouter
	if client := nilRouter.httpClient(); client == nil || client == http.DefaultClient || client.Timeout <= 0 {
		t.Fatalf("nil router should return bounded non-default http client, got %#v", client)
	}

	router := &ProviderRouter{}
	client := router.httpClient()
	if client == nil || client == http.DefaultClient || client.Timeout <= 0 {
		t.Fatalf("router with nil client should return bounded non-default http client, got %#v", client)
	}
}
