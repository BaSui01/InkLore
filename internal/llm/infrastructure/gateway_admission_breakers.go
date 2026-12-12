package infrastructure

import (
	"context"
	"strconv"
	"strings"
	"time"

	d "InkLore/internal/llm/domain"
)

// SnapshotBreakers reads live circuit-breaker state from Redis across tenants,
// exposing unified mck / key / baseurl breaker telemetry to Admin & RouteSimulator.
func (a *RedisAdmission) SnapshotBreakers(ctx context.Context) []d.ChannelBreakerSnapshot {
	if a == nil || a.client == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	scanCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	var keys []string
	var cursor uint64
	for {
		batch, next, err := a.client.Scan(scanCtx, cursor, "inklore:r1:llm:*:state", 200).Result()
		if err != nil {
			break
		}
		keys = append(keys, batch...)
		cursor = next
		if cursor == 0 || len(keys) >= 2000 {
			break
		}
	}
	if len(keys) == 0 {
		return []d.ChannelBreakerSnapshot{}
	}

	nowMs := time.Now().UnixMilli()
	type aggKey struct {
		tenantID string
		channel  string
		baseURL  string
	}
	agg := make(map[aggKey]*d.ChannelBreakerSnapshot)
	getOrNew := func(tenantID, channel, baseURL string) *d.ChannelBreakerSnapshot {
		k := aggKey{tenantID: tenantID, channel: channel, baseURL: baseURL}
		if s, ok := agg[k]; ok {
			return s
		}
		s := &d.ChannelBreakerSnapshot{
			TenantID: tenantID,
			Channel:  channel,
			BaseURL:  baseURL,
			Scope:    "closed",
		}
		agg[k] = s
		return s
	}

	for _, rkey := range keys {
		tenantID, kind, parts := parseBreakerRedisKey(rkey)
		if tenantID == "" || kind == "" {
			continue
		}
		fields, err := a.client.HGetAll(scanCtx, rkey).Result()
		if err != nil || len(fields) == 0 {
			continue
		}
		untilMs, _ := strconv.ParseInt(fields["until"], 10, 64)
		failures, _ := strconv.ParseUint(fields["failures"], 10, 64)
		isOpen := fields["invalid"] == "1" || fields["mode"] == "open" || untilMs > nowMs

		switch kind {
		case "mck":
			// parts: [modelID, channelID, keyID, verDigest]
			if len(parts) < 3 {
				continue
			}
			snap := getOrNew(tenantID, parts[1], "")
			snap.Keys++
			snap.TripsTotal += failures
			if isOpen {
				snap.OpenModels++
				if snap.Scope == "closed" {
					snap.Scope = string(d.BreakerScopeModelKey)
				} else if snap.Scope != string(d.BreakerScopeModelKey) {
					snap.Scope = "mixed"
				}
			}
		case "key":
			// parts: [keyID, verDigest]
			if len(parts) < 1 {
				continue
			}
			snap := getOrNew(tenantID, "key:"+parts[0], "")
			snap.Keys++
			snap.TripsTotal += failures
			if isOpen {
				snap.OpenKeys++
				snap.Scope = string(d.BreakerScopeKey)
			}
		case "baseurl":
			// parts: [baseHash]
			if len(parts) < 1 {
				continue
			}
			snap := getOrNew(tenantID, "", parts[0])
			snap.TripsTotal += failures
			if isOpen {
				snap.BaseURLOpen = true
				snap.Scope = string(d.BreakerScopeBaseURL)
			}
		}
	}

	out := make([]d.ChannelBreakerSnapshot, 0, len(agg))
	for _, s := range agg {
		out = append(out, *s)
	}
	return out
}

// IsCandidateBreakerOpenForTenant checks live Redis breaker keys for an exact (model, channel, key, baseURL) candidate.
func (a *RedisAdmission) IsCandidateBreakerOpenForTenant(tenantID, modelID, _ /* upstreamModel */, channelID, keyID, baseURL string) bool {
	if a == nil || a.client == nil || !gatewayID(tenantID) {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	nowMs := time.Now().UnixMilli()
	prefix := gatewayPrefix(tenantID)

	isHashOpen := func(rkey string) bool {
		fields, err := a.client.HGetAll(ctx, rkey).Result()
		if err != nil || len(fields) == 0 {
			return false
		}
		if fields["invalid"] == "1" || fields["mode"] == "open" {
			return true
		}
		if untilMs, _ := strconv.ParseInt(fields["until"], 10, 64); untilMs > nowMs {
			return true
		}
		return false
	}

	if _, hash := gatewayBaseURLKey(baseURL); hash != "" {
		if isHashOpen(prefix + "baseurl:" + hash + ":state") {
			return true
		}
	}
	for _, pattern := range []string{
		prefix + "key:" + keyID + ":*:state",
		prefix + "mck:" + modelID + ":" + channelID + ":" + keyID + ":*:state",
	} {
		if strings.Contains(pattern, "::") {
			continue
		}
		var cursor uint64
		for {
			batch, next, err := a.client.Scan(ctx, cursor, pattern, 20).Result()
			if err != nil {
				break
			}
			for _, k := range batch {
				if isHashOpen(k) {
					return true
				}
			}
			cursor = next
			if cursor == 0 {
				break
			}
		}
	}
	return false
}

func parseBreakerRedisKey(rkey string) (tenantID, kind string, parts []string) {
	const head = "inklore:r1:llm:{"
	if !strings.HasPrefix(rkey, head) || !strings.HasSuffix(rkey, ":state") {
		return "", "", nil
	}
	rest := strings.TrimPrefix(rkey, head)
	idx := strings.Index(rest, "}:")
	if idx <= 0 {
		return "", "", nil
	}
	tenantID = rest[:idx]
	body := strings.TrimSuffix(rest[idx+2:], ":state")
	segments := strings.Split(body, ":")
	if len(segments) < 2 {
		return "", "", nil
	}
	return tenantID, segments[0], segments[1:]
}
