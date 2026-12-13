package identity

import (
	"context"
	"encoding/json"
	"log/slog"
	"reflect"
	"slices"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	authCacheTTL           = 60 * time.Second
	authCacheMaxEntries    = 10000
	authCacheRedisTimeout  = 500 * time.Millisecond
	authCacheSessionPrefix = "inklore:auth:sess:"
	authCacheRevokedPrefix = "inklore:auth:revoked:"
)

type authCacheEntry struct {
	Principal Principal `json:"principal"`
	ExpiresAt time.Time `json:"expires_at"`
}

type authCache struct {
	mu      sync.RWMutex
	entries map[string]authCacheEntry
	revoked map[string]time.Time
	client  redis.UniversalClient
}

func isNilRedisClient(client redis.UniversalClient) bool {
	if client == nil {
		return true
	}
	v := reflect.ValueOf(client)
	switch v.Kind() {
	case reflect.Ptr, reflect.Interface, reflect.Slice, reflect.Map, reflect.Func, reflect.Chan:
		return v.IsNil()
	default:
		return false
	}
}

func newAuthCache(client redis.UniversalClient) *authCache {
	if isNilRedisClient(client) {
		client = nil
	}
	return &authCache{
		entries: make(map[string]authCacheEntry),
		revoked: make(map[string]time.Time),
		client:  client,
	}
}

func clonePrincipal(p Principal) Principal {
	if p.Roles != nil {
		p.Roles = slices.Clone(p.Roles)
	}
	if p.GlobalRoles != nil {
		p.GlobalRoles = slices.Clone(p.GlobalRoles)
	}
	return p
}

func (c *authCache) getLocal(sessionID string, now time.Time) (authCacheEntry, bool, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if revExp, ok := c.revoked[sessionID]; ok && !revExp.Before(now) {
		return authCacheEntry{}, false, true
	}
	if entry, ok := c.entries[sessionID]; ok && !entry.ExpiresAt.Before(now) {
		return authCacheEntry{
			Principal: clonePrincipal(entry.Principal),
			ExpiresAt: entry.ExpiresAt,
		}, true, false
	}
	return authCacheEntry{}, false, false
}

func (c *authCache) pruneEntriesLocked(now time.Time) {
	for k, entry := range c.entries {
		if entry.ExpiresAt.Before(now) {
			delete(c.entries, k)
		}
	}
	for len(c.entries) >= authCacheMaxEntries {
		for k := range c.entries {
			delete(c.entries, k)
			break
		}
	}
}

func (c *authCache) pruneRevokedLocked(now time.Time) {
	for k, exp := range c.revoked {
		if exp.Before(now) {
			delete(c.revoked, k)
		}
	}
	for len(c.revoked) >= authCacheMaxEntries {
		for k := range c.revoked {
			delete(c.revoked, k)
			break
		}
	}
}

func (c *authCache) setLocal(sessionID string, entry authCacheEntry, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if revExp, ok := c.revoked[sessionID]; ok && !revExp.Before(now) {
		return false
	}
	if _, exists := c.entries[sessionID]; !exists && len(c.entries) >= authCacheMaxEntries {
		c.pruneEntriesLocked(now)
	}
	c.entries[sessionID] = authCacheEntry{
		Principal: clonePrincipal(entry.Principal),
		ExpiresAt: entry.ExpiresAt,
	}
	return true
}

func (c *authCache) markRevokedLocal(sessionID string, until, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.entries, sessionID)
	if _, exists := c.revoked[sessionID]; !exists && len(c.revoked) >= authCacheMaxEntries {
		c.pruneRevokedLocked(now)
	}
	c.revoked[sessionID] = until
}

func (c *authCache) evictLocal(sessionID string) {
	c.mu.Lock()
	delete(c.entries, sessionID)
	c.mu.Unlock()
}

func (c *authCache) invalidateUserLocal(tenantID, userID string, until, now time.Time) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	var sids []string
	for sid, entry := range c.entries {
		if entry.Principal.UserID == userID && (tenantID == "" || entry.Principal.TenantID == tenantID) {
			sids = append(sids, sid)
			delete(c.entries, sid)
			if _, exists := c.revoked[sid]; !exists && len(c.revoked) >= authCacheMaxEntries {
				c.pruneRevokedLocked(now)
			}
			c.revoked[sid] = until
		}
	}
	return sids
}

func (c *authCache) get(ctx context.Context, sessionID, audience string, now time.Time) (Principal, bool, bool) {
	if c == nil || sessionID == "" {
		return Principal{}, false, false
	}
	if entry, hit, revoked := c.getLocal(sessionID, now); revoked {
		return Principal{}, false, true
	} else if hit && entry.Principal.Audience == audience {
		return entry.Principal, true, false
	}
	if c.client == nil {
		return Principal{}, false, false
	}
	rctx, cancel := context.WithTimeout(ctx, authCacheRedisTimeout)
	defer cancel()
	vals, err := c.client.MGet(rctx, authCacheRevokedPrefix+sessionID, authCacheSessionPrefix+sessionID).Result()
	if err != nil || len(vals) != 2 {
		return Principal{}, false, false
	}
	if vals[0] != nil {
		c.markRevokedLocal(sessionID, now.Add(AccessLifetime), now)
		return Principal{}, false, true
	}
	raw, ok := vals[1].(string)
	if !ok || raw == "" {
		return Principal{}, false, false
	}
	var entry authCacheEntry
	if json.Unmarshal([]byte(raw), &entry) != nil {
		return Principal{}, false, false
	}
	if entry.ExpiresAt.Before(now) || entry.Principal.Audience != audience || entry.Principal.SessionID != sessionID {
		return Principal{}, false, false
	}
	if !c.setLocal(sessionID, entry, now) {
		return Principal{}, false, true
	}
	return clonePrincipal(entry.Principal), true, false
}

func (c *authCache) set(ctx context.Context, p Principal, expiresAt, now time.Time) {
	if c == nil || p.SessionID == "" || expiresAt.Before(now) {
		return
	}
	entry := authCacheEntry{
		Principal: clonePrincipal(p),
		ExpiresAt: expiresAt,
	}
	if !c.setLocal(p.SessionID, entry, now) {
		return
	}
	if c.client == nil {
		return
	}
	ttl := expiresAt.Sub(now)
	if ttl <= 0 {
		return
	}
	payload, err := json.Marshal(entry)
	if err != nil {
		return
	}
	rctx, cancel := context.WithTimeout(ctx, authCacheRedisTimeout)
	defer cancel()
	_ = c.client.Set(rctx, authCacheSessionPrefix+p.SessionID, payload, ttl).Err()
}

func (c *authCache) evictSession(ctx context.Context, sessionID string) {
	if c == nil || sessionID == "" {
		return
	}
	c.evictLocal(sessionID)
	if c.client == nil {
		return
	}
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), authCacheRedisTimeout)
	defer cancel()
	_ = c.client.Del(rctx, authCacheSessionPrefix+sessionID).Err()
}

func (c *authCache) invalidateSessions(ctx context.Context, sessionIDs []string) {
	if c == nil || len(sessionIDs) == 0 {
		return
	}
	now := time.Now()
	until := now.Add(AccessLifetime)
	unique := make([]string, 0, len(sessionIDs))
	seen := make(map[string]struct{}, len(sessionIDs))
	for _, sid := range sessionIDs {
		if sid == "" {
			continue
		}
		if _, ok := seen[sid]; ok {
			continue
		}
		seen[sid] = struct{}{}
		unique = append(unique, sid)
		c.markRevokedLocal(sid, until, now)
	}
	if len(unique) == 0 || c.client == nil {
		return
	}
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), authCacheRedisTimeout)
	defer cancel()
	pipe := c.client.Pipeline()
	for _, sid := range unique {
		pipe.Del(rctx, authCacheSessionPrefix+sid)
		pipe.Set(rctx, authCacheRevokedPrefix+sid, "1", AccessLifetime)
	}
	if _, err := pipe.Exec(rctx); err != nil {
		slog.ErrorContext(ctx, "authCache redis session revocation failed", "count", len(unique), "error", err)
	}
}

func (c *authCache) invalidateUser(ctx context.Context, tenantID, userID string) {
	if c == nil || userID == "" {
		return
	}
	now := time.Now()
	until := now.Add(AccessLifetime)
	sids := c.invalidateUserLocal(tenantID, userID, until, now)
	if len(sids) == 0 || c.client == nil {
		return
	}
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), authCacheRedisTimeout)
	defer cancel()
	pipe := c.client.Pipeline()
	for _, sid := range sids {
		pipe.Del(rctx, authCacheSessionPrefix+sid)
		pipe.Set(rctx, authCacheRevokedPrefix+sid, "1", AccessLifetime)
	}
	if _, err := pipe.Exec(rctx); err != nil {
		slog.ErrorContext(ctx, "authCache redis user session invalidation failed", "tenant_id", tenantID, "count", len(sids), "error", err)
	}
}

func (s *Service) invalidateSession(ctx context.Context, sessionID string) {
	if s != nil && s.cache != nil && sessionID != "" {
		s.cache.invalidateSessions(ctx, []string{sessionID})
	}
}

func (s *Service) evictSession(ctx context.Context, sessionID string) {
	if s != nil && s.cache != nil && sessionID != "" {
		s.cache.evictSession(ctx, sessionID)
	}
}

func (s *Service) invalidateSessions(ctx context.Context, sessionIDs []string) {
	if s != nil && s.cache != nil && len(sessionIDs) > 0 {
		s.cache.invalidateSessions(ctx, sessionIDs)
	}
}

func (s *Service) invalidateUser(ctx context.Context, tenantID, userID string) {
	if s != nil && s.cache != nil && userID != "" {
		s.cache.invalidateUser(ctx, tenantID, userID)
	}
}

// InvalidateSession revokes a single session from the principal/revocation cache.
func (s *Service) InvalidateSession(ctx context.Context, sessionID string) {
	s.invalidateSession(ctx, sessionID)
}

// InvalidateSessions revokes multiple sessions from the principal/revocation cache.
func (s *Service) InvalidateSessions(ctx context.Context, sessionIDs []string) {
	s.invalidateSessions(ctx, sessionIDs)
}

// InvalidateUser revokes cached sessions for the user (scoped to tenantID if non-empty).
func (s *Service) InvalidateUser(ctx context.Context, tenantID, userID string) {
	s.invalidateUser(ctx, tenantID, userID)
}
