package infrastructure

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"sync"
	"time"

	d "InkLore/internal/llm/domain"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

type GatewayRedisOptions struct {
	Client    redis.UniversalClient
	Recovery  d.RecoveryProbePort
	KeyHealth d.KeyHealthPort
}
type RedisAdmission struct {
	client   redis.UniversalClient
	recovery d.RecoveryProbePort
	health   d.KeyHealthPort
	mu       sync.Mutex
	dirty    map[string]bool
	known    map[string]bool
}

func NewRedisAdmission(o GatewayRedisOptions) (*RedisAdmission, error) {
	if o.Client == nil || o.Recovery == nil || o.KeyHealth == nil {
		return nil, errors.New("gateway admission dependencies required")
	}
	return &RedisAdmission{client: o.Client, recovery: o.Recovery, health: o.KeyHealth, dirty: map[string]bool{}, known: map[string]bool{}}, nil
}

var _ d.AdmissionPort = (*RedisAdmission)(nil)

func gatewayID(s string) bool {
	v, e := uuid.Parse(s)
	return e == nil && v.Version() == 4 && v.Variant() == uuid.RFC4122 && v.String() == s
}

// gatewayPrefix 是跨版本共享的准入协调命名空间：RPM 计数、并发租约、尝试标记与熔断状态
// 都按它隔离。前缀在滚动升级期间必须保持兼容——旧进程仍写旧键，改名会让新旧进程各持一套
// 计数器而突破供应商限流；改名需要配套的 drain-and-cutover 机制，见 ADR-0060 保留项。
func gatewayPrefix(tenant string) string { return "inklore:r1:llm:{" + tenant + "}:" }
func gatewayVersion(s string) string     { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }
func gatewayFailure(cause error, retry int64) error {
	if retry < 1 {
		retry = 1
	}
	if retry > 300 {
		retry = 300
	}
	return &d.AdmissionFailure{Cause: cause, RetryAfterSeconds: retry}
}

// A local connectivity observation only closes admission. It never grants quota
// or provides an in-memory fallback. The shared Redis guard and PG proof reopen it.
func (a *RedisAdmission) markFailed(tenant string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for t := range a.known {
		a.dirty[t] = true
	}
	a.dirty[tenant] = true
}
func (a *RedisAdmission) begin(ctx context.Context, tenant string) error {
	a.mu.Lock()
	needs := !a.known[tenant] || a.dirty[tenant]
	dirty := a.dirty[tenant]
	a.mu.Unlock()
	if !needs {
		return nil
	}
	if !dirty {
		ready, err := a.client.HGet(ctx, gatewayPrefix(tenant)+"guard", "ready").Result()
		if err != nil && !errors.Is(err, redis.Nil) {
			a.markFailed(tenant)
			return gatewayFailure(d.ErrCapacityUnavailable, 60)
		}
		if ready == "1" {
			a.mu.Lock()
			a.known[tenant] = true
			a.mu.Unlock()
			return nil
		}
		return a.ReconcileRecovery(ctx, tenant)
	}
	_, e := a.client.Eval(ctx, gatewayRecoveryLua, []string{gatewayPrefix(tenant) + "guard"}, "begin", "0", "0").Result()
	if e != nil {
		a.markFailed(tenant)
		return gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	a.mu.Lock()
	delete(a.dirty, tenant)
	a.mu.Unlock()
	return a.ReconcileRecovery(ctx, tenant)
}

// ReconcileRecovery requires a fresh PG reservation query on every attempted
// reopening. No driver or domain table is accessed by this Redis adapter.
func (a *RedisAdmission) ReconcileRecovery(ctx context.Context, tenant string) error {
	if !gatewayID(tenant) {
		return d.ErrInvalid
	}
	snapshot, e := a.recovery.AdmissionRecovery(ctx, tenant)
	if e != nil {
		return gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	inflight := "0"
	if snapshot.Inflight {
		inflight = "1"
	}
	deadline := snapshot.LatestDeadline.UnixMilli()
	if snapshot.LatestDeadline.IsZero() {
		deadline = 0
	}
	values, e := a.eval(ctx, tenant, gatewayRecoveryLua, []string{gatewayPrefix(tenant) + "guard"}, "check", inflight, deadline)
	if e != nil {
		return e
	}
	if values[0] != "ok" {
		return gatewayFailure(d.ErrCapacityUnavailable, gatewayRetry(values))
	}
	a.mu.Lock()
	a.known[tenant] = true
	delete(a.dirty, tenant)
	a.mu.Unlock()
	return nil
}

type gatewayKey struct {
	ID            string `json:"id"`
	Version       string `json:"version"`
	Weight        int    `json:"weight"`
	RPM           int    `json:"rpm"`
	Concurrency   int    `json:"concurrency"`
	State         int    `json:"state"`
	ModelKeyState int    `json:"model_key_state"`
	RPMKey        int    `json:"rpm_key"`
	LeaseKey      int    `json:"lease_key"`
}
type gatewayChannel struct {
	ID           string       `json:"id"`
	Protocol     string       `json:"protocol,omitempty"`
	BaseURL      string       `json:"base_url,omitempty"`
	BaseURLState int          `json:"base_url_state,omitempty"`
	Priority     int          `json:"priority"`
	Weight       int          `json:"weight"`
	RPM          int          `json:"rpm"`
	Concurrency  int          `json:"concurrency"`
	State        int          `json:"state"`
	RPMKey       int          `json:"rpm_key"`
	LeaseKey     int          `json:"lease_key"`
	Keys         []gatewayKey `json:"keys"`
}

func gatewayBaseURLKey(raw string) (string, string) {
	norm := d.NormalizeBreakerBaseURL(raw)
	if norm == "" {
		return "", ""
	}
	sum := sha256.Sum256([]byte(norm))
	return norm, hex.EncodeToString(sum[:12])
}

func gatewayLimits(weight, rpm, concurrency int) bool {
	return weight >= 1 && weight <= 1000 && rpm >= 1 && rpm <= 100000 && concurrency >= 1 && concurrency <= 1000
}
func gatewayCandidates(in d.AdmissionRequest, token string) ([]string, []gatewayChannel, error) {
	if !gatewayID(in.TenantID) || !gatewayID(in.InvocationID) || !gatewayID(in.ModelID) || in.Attempt < 1 || in.Attempt > 4 || len(in.Candidates) == 0 || len(in.Candidates) > 1000 {
		return nil, nil, d.ErrInvalid
	}
	prefix := gatewayPrefix(in.TenantID)
	keys := []string{prefix + "guard", prefix + "attempt:" + in.InvocationID + ":" + strconv.Itoa(in.Attempt), prefix + "lease:" + token}
	groups := map[string]*gatewayChannel{}
	seen := map[string]bool{}
	keyIndex := map[string]int{}
	addKey := func(name string) int {
		if idx, ok := keyIndex[name]; ok {
			return idx
		}
		keys = append(keys, name)
		idx := len(keys)
		keyIndex[name] = idx
		return idx
	}
	candidates := append([]d.Selection(nil), in.Candidates...)
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].ChannelPriority != candidates[j].ChannelPriority {
			return candidates[i].ChannelPriority < candidates[j].ChannelPriority
		}
		if candidates[i].ChannelID != candidates[j].ChannelID {
			return candidates[i].ChannelID < candidates[j].ChannelID
		}
		if candidates[i].Protocol != candidates[j].Protocol {
			return candidates[i].Protocol < candidates[j].Protocol
		}
		return candidates[i].KeyID < candidates[j].KeyID
	})
	ordered := []*gatewayChannel{}
	for _, c := range candidates {
		version := in.KeyVersions[c.KeyID]
		candidateKey := c.ChannelID + "|" + c.Protocol + "|" + c.KeyID
		if !gatewayID(c.ChannelID) || !gatewayID(c.KeyID) || c.ChannelPriority < 0 || c.ChannelPriority > 100 || !gatewayLimits(c.ChannelWeight, c.ChannelRPM, c.ChannelConcurrency) || !gatewayLimits(c.KeyWeight, c.KeyRPM, c.KeyConcurrency) || version == "" || len(version) > 256 || seen[candidateKey] {
			return nil, nil, d.ErrInvalid
		}
		seen[candidateKey] = true
		normBase, baseHash := gatewayBaseURLKey(c.BaseURL)
		groupKey := c.ChannelID + "|" + c.Protocol
		g := groups[groupKey]
		if g == nil {
			g = &gatewayChannel{
				ID:          c.ChannelID,
				Protocol:    c.Protocol,
				BaseURL:     normBase,
				Priority:    c.ChannelPriority,
				Weight:      c.ChannelWeight,
				RPM:         c.ChannelRPM,
				Concurrency: c.ChannelConcurrency,
				State:       addKey(prefix + "channel:" + c.ChannelID + ":state"),
				RPMKey:      addKey(prefix + "channel:" + c.ChannelID + ":rpm"),
				LeaseKey:    addKey(prefix + "channel:" + c.ChannelID + ":leases"),
				Keys:        []gatewayKey{},
			}
			if baseHash != "" {
				g.BaseURLState = addKey(prefix + "baseurl:" + baseHash + ":state")
			}
			groups[groupKey] = g
			ordered = append(ordered, g)
		} else if g.Priority != c.ChannelPriority || g.Weight != c.ChannelWeight || g.RPM != c.ChannelRPM || g.Concurrency != c.ChannelConcurrency || (normBase != "" && g.BaseURL != "" && g.BaseURL != normBase) {
			return nil, nil, d.ErrInvalid
		} else if g.BaseURL == "" && normBase != "" {
			g.BaseURL = normBase
			if baseHash != "" {
				g.BaseURLState = addKey(prefix + "baseurl:" + baseHash + ":state")
			}
		}
		verDigest := gatewayVersion(version)
		k := gatewayKey{
			ID:            c.KeyID,
			Version:       version,
			Weight:        c.KeyWeight,
			RPM:           c.KeyRPM,
			Concurrency:   c.KeyConcurrency,
			State:         addKey(prefix + "key:" + c.KeyID + ":" + verDigest + ":state"),
			ModelKeyState: addKey(prefix + "mck:" + in.ModelID + ":" + c.ChannelID + ":" + c.KeyID + ":" + verDigest + ":state"),
			RPMKey:        addKey(prefix + "key:" + c.KeyID + ":rpm"),
			LeaseKey:      addKey(prefix + "key:" + c.KeyID + ":leases"),
		}
		g.Keys = append(g.Keys, k)
	}
	out := make([]gatewayChannel, 0, len(ordered))
	for _, g := range ordered {
		out = append(out, *g)
	}
	return keys, out, nil
}
func (a *RedisAdmission) Acquire(ctx context.Context, in d.AdmissionRequest) (d.AdmissionLease, error) {
	token := uuid.NewString()
	keys, groups, e := gatewayCandidates(in, token)
	if e != nil {
		return d.AdmissionLease{}, e
	}
	if e = a.begin(ctx, in.TenantID); e != nil {
		return d.AdmissionLease{}, e
	}
	raw, e := json.Marshal(groups)
	if e != nil {
		return d.AdmissionLease{}, d.ErrInvalid
	}
	values, e := a.eval(ctx, in.TenantID, gatewayAcquireLua, keys, string(raw), token, in.InvocationID+"/"+strconv.Itoa(in.Attempt))
	if e != nil {
		// A lost Redis reply can still mean the Lua script committed. Only
		// the token generated by this not-yet-returned Acquire may retract it.
		// If reconciliation is unavailable, preserve PG reservation for recovery.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if recovered := a.reconcileAmbiguousAcquire(cleanup, in, keys, token); recovered != nil {
			return d.AdmissionLease{}, errors.Join(d.ErrOutcomeUnknown, e, recovered)
		}
		return d.AdmissionLease{}, e
	}
	if values[0] == "capacity" {
		return d.AdmissionLease{}, gatewayFailure(d.ErrCapacity, gatewayRetry(values))
	}
	if values[0] != "ok" {
		if values[0] == "unavailable" {
			if len(values) > 2 && values[2] == "missing" {
				if _, err := a.eval(ctx, in.TenantID, gatewayRecoveryLua, []string{gatewayPrefix(in.TenantID) + "guard"}, "begin", "0", "0"); err != nil {
					return d.AdmissionLease{}, err
				}
			}
			if recoveryErr := a.ReconcileRecovery(ctx, in.TenantID); recoveryErr != nil {
				return d.AdmissionLease{}, recoveryErr
			}
		}
		return d.AdmissionLease{}, gatewayFailure(d.ErrCapacityUnavailable, gatewayRetry(values))
	}
	if len(values) < 5 || len(values) > 7 {
		return d.AdmissionLease{}, gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	millis, e := strconv.ParseInt(values[4], 10, 64)
	if e != nil {
		return d.AdmissionLease{}, gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	baseURL := ""
	if len(values) >= 6 {
		baseURL = values[5]
	}
	protocol := ""
	if len(values) >= 7 {
		protocol = values[6]
	}
	return d.AdmissionLease{TenantID: in.TenantID, InvocationID: in.InvocationID, ModelID: in.ModelID, ChannelID: values[1], KeyID: values[2], Protocol: protocol, KeyVersion: values[3], BaseURL: baseURL, Token: token, Attempt: in.Attempt, ExpiresAt: time.UnixMilli(millis).UTC()}, nil
}

// The caller has never received this lease, so provider dispatch is impossible.
// Verify the attempt token and associated lease inside one Redis operation before
// retracting RPM/concurrency occupancy. Any missing proof remains fail-closed.
func (a *RedisAdmission) reconcileAmbiguousAcquire(ctx context.Context, in d.AdmissionRequest, keys []string, token string) error {
	values, err := a.eval(ctx, in.TenantID, gatewayAcquireRollbackLua, keys, token, in.InvocationID+"/"+strconv.Itoa(in.Attempt))
	if err != nil {
		return err
	}
	if len(values) != 1 || values[0] != "ok" {
		return d.ErrOutcomeUnknown
	}
	return nil
}

func gatewayLeaseKeys(l d.AdmissionLease) ([]string, string, error) {
	if !gatewayID(l.TenantID) || !gatewayID(l.InvocationID) || !gatewayID(l.ModelID) || !gatewayID(l.ChannelID) || !gatewayID(l.KeyID) || !gatewayID(l.Token) || l.KeyVersion == "" || l.Attempt < 1 || l.Attempt > 4 {
		return nil, "0", d.ErrInvalid
	}
	p := gatewayPrefix(l.TenantID)
	verDigest := gatewayVersion(l.KeyVersion)
	baseKey := p + "baseurl:none:state"
	hasBase := "0"
	if _, hash := gatewayBaseURLKey(l.BaseURL); hash != "" {
		baseKey = p + "baseurl:" + hash + ":state"
		hasBase = "1"
	}
	return []string{
		p + "guard",
		p + "lease:" + l.Token,
		p + "channel:" + l.ChannelID + ":leases",
		p + "key:" + l.KeyID + ":leases",
		p + "mck:" + l.ModelID + ":" + l.ChannelID + ":" + l.KeyID + ":" + verDigest + ":state",
		p + "key:" + l.KeyID + ":" + verDigest + ":state",
		baseKey,
	}, hasBase, nil
}
func (a *RedisAdmission) lease(ctx context.Context, l d.AdmissionLease, action string, outcome d.ProviderOutcome) error {
	keys, hasBase, e := gatewayLeaseKeys(l)
	if e != nil {
		return e
	}
	values, e := a.eval(ctx, l.TenantID, gatewayLeaseLua, keys, l.Token, action, outcome.Kind, outcome.RetryAfterSeconds, l.ChannelID, l.KeyID, l.KeyVersion, hasBase)
	if e != nil {
		return e
	}
	if values[0] != "ok" {
		if action == "release" {
			return nil
		}
		return gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	return nil
}
func (a *RedisAdmission) Renew(ctx context.Context, l d.AdmissionLease) error {
	if !gatewayID(l.TenantID) {
		return d.ErrInvalid
	}
	if e := a.begin(ctx, l.TenantID); e != nil {
		return e
	}
	return a.lease(ctx, l, "renew", d.ProviderOutcome{})
}
func (a *RedisAdmission) Release(ctx context.Context, l d.AdmissionLease) error {
	return a.lease(ctx, l, "release", d.ProviderOutcome{})
}

func (a *RedisAdmission) AbortUndispatched(ctx context.Context, l d.AdmissionLease) error {
	keys, hasBase, err := gatewayLeaseKeys(l)
	if err != nil {
		return err
	}
	prefix := gatewayPrefix(l.TenantID)
	keys = append(keys, prefix+"attempt:"+l.InvocationID+":"+strconv.Itoa(l.Attempt), prefix+"channel:"+l.ChannelID+":rpm", prefix+"key:"+l.KeyID+":rpm")
	values, err := a.eval(ctx, l.TenantID, gatewayAbortLua, keys, l.Token, l.ChannelID, l.KeyID, l.KeyVersion, l.InvocationID+"/"+strconv.Itoa(l.Attempt), hasBase)
	if err != nil {
		return err
	}
	if values[0] != "ok" {
		return gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	return nil
}

func (a *RedisAdmission) Report(ctx context.Context, l d.AdmissionLease, outcome d.ProviderOutcome) error {
	switch outcome.Kind {
	case d.OutcomeSuccess, d.OutcomeServiceFailure, d.OutcomeKeyUnavailable, d.OutcomeBaseURLUnavailable, d.OutcomeNeutral:
	case d.OutcomeRateLimited:
		if outcome.RetryAfterSeconds < 1 {
			outcome.RetryAfterSeconds = 1
		}
		if outcome.RetryAfterSeconds > 300 {
			outcome.RetryAfterSeconds = 300
		}
	case d.OutcomeCredentialInvalid:
		if _, _, e := gatewayLeaseKeys(l); e != nil {
			return e
		}

	default:
		return d.ErrInvalid
	}
	if e := a.lease(ctx, l, "report", outcome); e != nil {
		return e
	}
	if outcome.Kind == d.OutcomeCredentialInvalid {
		return a.health.InvalidateCredential(ctx, l.TenantID, l.KeyID, l.KeyVersion)
	}
	return nil
}
func (a *RedisAdmission) eval(ctx context.Context, tenant, script string, keys []string, args ...any) ([]string, error) {
	raw, e := a.client.Eval(ctx, script, keys, args...).Result()
	if e != nil {
		a.markFailed(tenant)
		return nil, gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	items, ok := raw.([]any)
	if !ok || len(items) == 0 {
		a.markFailed(tenant)
		return nil, gatewayFailure(d.ErrCapacityUnavailable, 30)
	}
	values := make([]string, len(items))
	for i, v := range items {
		s, ok := v.(string)
		if !ok {
			a.markFailed(tenant)
			return nil, gatewayFailure(d.ErrCapacityUnavailable, 30)
		}
		values[i] = s
	}
	return values, nil
}
func gatewayRetry(values []string) int64 {
	if len(values) < 2 {
		return 30
	}
	n, e := strconv.ParseInt(values[1], 10, 64)
	if e != nil {
		return 30
	}
	return n
}

const gatewayAcquireLua = `
local clock=redis.call('TIME')
local now=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000)
local guard=KEYS[1]
if redis.call('EXISTS',guard)==0 then return {'unavailable','30','missing'} end
if redis.call('HGET',guard,'ready')~='1' then return {'unavailable','30'} end
if redis.call('EXISTS',KEYS[2])==1 then return {'duplicate','30'} end
local groups=cjson.decode(ARGV[1])
local token=ARGV[2]
local rpmMember=ARGV[3]
local retry=300000
local function eligibleState(state)
 if redis.call('HGET',state,'invalid')=='1' then return false end
 local blocked=tonumber(redis.call('HGET',state,'until') or '0')
 if blocked>now then retry=math.min(retry,blocked-now);return false end
 if redis.call('HGET',state,'mode')=='open' then
  local probeUntil=tonumber(redis.call('HGET',state,'probe_until') or '0')
  if probeUntil>now then retry=math.min(retry,probeUntil-now);return false end
 end
 return true
end
local function eligibleCapacity(rpm,leases,rpmMax,conMax)
 redis.call('ZREMRANGEBYSCORE',rpm,'-inf',now-60000)
 redis.call('ZREMRANGEBYSCORE',leases,'-inf',now)
 if redis.call('ZCARD',rpm)>=rpmMax then
  local oldest=redis.call('ZRANGE',rpm,0,0,'WITHSCORES');retry=math.min(retry,tonumber(oldest[2])+60000-now);return false
 end
 if redis.call('ZCARD',leases)>=conMax then
  local oldest=redis.call('ZRANGE',leases,0,0,'WITHSCORES');retry=math.min(retry,tonumber(oldest[2])-now);return false
 end
 return true
end
local chosen=nil
local channelTotal=0
local priority=nil
for _,g in ipairs(groups) do
 if priority==nil or g.priority==priority then
  local baseOk=(g.base_url_state==nil or g.base_url_state==0 or eligibleState(KEYS[g.base_url_state]))
  if baseOk and eligibleCapacity(KEYS[g.rpm_key],KEYS[g.lease_key],g.rpm,g.concurrency) then
   g.available={}
   for _,k in ipairs(g.keys) do
    if eligibleState(KEYS[k.state]) and eligibleState(KEYS[k.model_key_state]) and eligibleCapacity(KEYS[k.rpm_key],KEYS[k.lease_key],k.rpm,k.concurrency) then
     table.insert(g.available,k)
    end
   end
   if #g.available>0 then
    priority=g.priority
    local current=tonumber(redis.call('HGET',KEYS[g.state],'current') or '0')+g.weight
    redis.call('HSET',KEYS[g.state],'current',current)
    channelTotal=channelTotal+g.weight
    if chosen==nil or current>chosen.current then g.current=current;chosen=g end
   end
  end
 end
end
if chosen==nil then return {'capacity',tostring(math.max(1,math.ceil(retry/1000)))} end
redis.call('HINCRBY',KEYS[chosen.state],'current',-channelTotal)
local selected=nil
local keyTotal=0
for _,k in ipairs(chosen.available) do
 local current=tonumber(redis.call('HGET',KEYS[k.state],'current') or '0')+k.weight
 redis.call('HSET',KEYS[k.state],'current',current)
 keyTotal=keyTotal+k.weight
 if selected==nil or current>selected.current then k.current=current;selected=k end
end
redis.call('HINCRBY',KEYS[selected.state],'current',-keyTotal)
local untilTime=now+30000
for _,node in ipairs({chosen,selected}) do
 redis.call('ZADD',KEYS[node.rpm_key],now,rpmMember)
 redis.call('PEXPIRE',KEYS[node.rpm_key],60001)
 redis.call('ZADD',KEYS[node.lease_key],untilTime,token)
 redis.call('PEXPIRE',KEYS[node.lease_key],30001)
end
local probeStates={KEYS[selected.model_key_state],KEYS[selected.state]}
if chosen.base_url_state and chosen.base_url_state>0 then table.insert(probeStates,KEYS[chosen.base_url_state]) end
for _,stateKey in ipairs(probeStates) do
 if redis.call('HGET',stateKey,'mode')=='open' then redis.call('HSET',stateKey,'probe',token,'probe_until',untilTime) end
end
redis.call('HSET',KEYS[3],'token',token,'channel',chosen.id,'key',selected.id,'version',selected.version,'base_url',chosen.base_url or '','protocol',chosen.protocol or '','until',untilTime)
redis.call('PEXPIRE',KEYS[3],30001)
redis.call('SET',KEYS[2],token,'EX',86400)
return {'ok',chosen.id,selected.id,selected.version,tostring(untilTime),chosen.base_url or '',chosen.protocol or ''}
`

const gatewayLeaseLua = `
local t=redis.call('TIME');local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local token=ARGV[1];local action=ARGV[2]
if redis.call('HGET',KEYS[2],'token')~=token or redis.call('HGET',KEYS[2],'channel')~=ARGV[5] or redis.call('HGET',KEYS[2],'key')~=ARGV[6] or redis.call('HGET',KEYS[2],'version')~=ARGV[7] then return {'lost'} end
local expires=tonumber(redis.call('HGET',KEYS[2],'until') or '0')
local hasBase=(ARGV[8]=='1')
local states={KEYS[5],KEYS[6]}
if hasBase then table.insert(states,KEYS[7]) end
if action=='renew' then
 if redis.call('HGET',KEYS[1],'ready')~='1' or expires<=now then return {'lost'} end
 if redis.call('ZSCORE',KEYS[3],token)==false or redis.call('ZSCORE',KEYS[4],token)==false then return {'lost'} end
 redis.call('ZADD',KEYS[3],now+30000,token);redis.call('ZADD',KEYS[4],now+30000,token)
 redis.call('PEXPIRE',KEYS[3],30001);redis.call('PEXPIRE',KEYS[4],30001)
 redis.call('HSET',KEYS[2],'until',now+30000);redis.call('PEXPIRE',KEYS[2],30001)
 for _,state in ipairs(states) do if redis.call('HGET',state,'probe')==token then redis.call('HSET',state,'probe_until',now+30000) end end
 return {'ok'}
end
if action=='release' then
 redis.call('ZREM',KEYS[3],token);redis.call('ZREM',KEYS[4],token);redis.call('DEL',KEYS[2])
 for _,state in ipairs(states) do if redis.call('HGET',state,'probe')==token then redis.call('HDEL',state,'probe','probe_until') end end
 return {'ok'}
end
if expires<=now then return {'lost'} end
if redis.call('HGET',KEYS[2],'reported')=='1' then return {'ok'} end
redis.call('HSET',KEYS[2],'reported',1)
local outcome=ARGV[3]
local retry=tonumber(ARGV[4])
local mckState=KEYS[5]
local keyState=KEYS[6]
local baseState=KEYS[7]
local function resetState(state)
 if redis.call('HGET',state,'mode')=='open' then
  if redis.call('HGET',state,'probe')==token then
   redis.call('HSET',state,'failures',0,'mode','closed','until',0,'cooldown',30000);redis.call('HDEL',state,'probe','probe_until')
  end
 else
  redis.call('HSET',state,'failures',0,'mode','closed','cooldown',30000)
 end
end
local function tripState(state,threshold,initialCooldown)
 local n=redis.call('HINCRBY',state,'failures',1)
 local probe=redis.call('HGET',state,'probe')==token
 if n>=threshold or probe then
  local cooldown=initialCooldown
  if probe then cooldown=math.min(300000,tonumber(redis.call('HGET',state,'cooldown') or tostring(initialCooldown))*2) end
  redis.call('HSET',state,'mode','open','until',now+cooldown,'cooldown',cooldown);redis.call('HDEL',state,'probe','probe_until')
 end
end
if outcome=='success' then
 resetState(mckState)
 resetState(keyState)
 if hasBase then resetState(baseState) end
elseif outcome=='service_failure' then
 tripState(mckState,5,30000)
elseif outcome=='rate_limited' then
 local deadline=math.max(tonumber(redis.call('HGET',mckState,'until') or '0'),now+retry*1000)
 redis.call('HSET',mckState,'until',deadline)
elseif outcome=='key_unavailable' then
 tripState(keyState,1,60000)
elseif outcome=='credential_invalid' then
 redis.call('HSET',keyState,'invalid',1)
elseif outcome=='base_url_unavailable' then
 if hasBase then tripState(baseState,3,30000) else tripState(mckState,3,30000) end
end
return {'ok'}
`

// Only the owner of the attempt marker may retract an undispatched admission.
// This action follows durable PG ReleasePrepared proof; normal Release never
// removes RPM or dedup. The token guard also fences a delayed abort after retry.
const gatewayAbortLua = `
local token=ARGV[1]
local owner=redis.call('GET',KEYS[8])
if owner==false then return {'ok'} end
if owner~=token then return {'lost'} end
if redis.call('EXISTS',KEYS[2])==1 then
 if redis.call('HGET',KEYS[2],'token')~=token or redis.call('HGET',KEYS[2],'channel')~=ARGV[2] or redis.call('HGET',KEYS[2],'key')~=ARGV[3] or redis.call('HGET',KEYS[2],'version')~=ARGV[4] then return {'lost'} end
end
redis.call('ZREM',KEYS[3],token);redis.call('ZREM',KEYS[4],token)
redis.call('ZREM',KEYS[9],ARGV[5]);redis.call('ZREM',KEYS[10],ARGV[5])
local states={KEYS[5],KEYS[6]}
if ARGV[6]=='1' then table.insert(states,KEYS[7]) end
for _,state in ipairs(states) do if redis.call('HGET',state,'probe')==token then redis.call('HDEL',state,'probe','probe_until') end end
redis.call('DEL',KEYS[2],KEYS[8])
return {'ok'}
`

const gatewayAcquireRollbackLua = `
local token=ARGV[1]
local owner=redis.call('GET',KEYS[2])
if owner==false then return {'ok'} end
if owner~=token then return {'lost'} end
local lease=KEYS[3]
if redis.call('HGET',lease,'token')~=token then return {'lost'} end
local channel=redis.call('HGET',lease,'channel')
local key=redis.call('HGET',lease,'key')
if not channel or not key then return {'lost'} end
local prefix=string.sub(KEYS[1],1,-6)
local channelLeases,keyLeases,channelRPM,keyRPM,channelState,keyState
local extraStates={}
for i=4,#KEYS do
 local item=KEYS[i]
 if item==prefix..'channel:'..channel..':leases' then channelLeases=item end
 if item==prefix..'key:'..key..':leases' then keyLeases=item end
 if item==prefix..'channel:'..channel..':rpm' then channelRPM=item end
 if item==prefix..'key:'..key..':rpm' then keyRPM=item end
 if item==prefix..'channel:'..channel..':state' then channelState=item end
 if string.sub(item,1,string.len(prefix..'key:'..key..':'))==prefix..'key:'..key..':' and string.sub(item,-6)==':state' then keyState=item end
 if (string.sub(item,1,string.len(prefix..'mck:'))==prefix..'mck:' or string.sub(item,1,string.len(prefix..'baseurl:'))==prefix..'baseurl:') and string.sub(item,-6)==':state' then table.insert(extraStates,item) end
end
if not channelLeases or not keyLeases or not channelRPM or not keyRPM or not channelState or not keyState then return {'lost'} end
redis.call('ZREM',channelLeases,token)
redis.call('ZREM',keyLeases,token)
redis.call('ZREM',channelRPM,ARGV[2])
redis.call('ZREM',keyRPM,ARGV[2])
if redis.call('HGET',channelState,'probe')==token then redis.call('HDEL',channelState,'probe','probe_until') end
if redis.call('HGET',keyState,'probe')==token then redis.call('HDEL',keyState,'probe','probe_until') end
for _,st in ipairs(extraStates) do
 if redis.call('HGET',st,'probe')==token then redis.call('HDEL',st,'probe','probe_until') end
end
redis.call('DEL',lease,KEYS[2])
return {'ok'}
`

const gatewayRecoveryLua = `
local t=redis.call('TIME');local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local mode=ARGV[1]
local exists=redis.call('EXISTS',KEYS[1])
local untilTime=tonumber(redis.call('HGET',KEYS[1],'until') or '0')
if mode=='begin' then
 untilTime=math.max(untilTime,now+60000)
 redis.call('HSET',KEYS[1],'ready',0,'until',untilTime)
elseif mode=='check' and exists==0 then
 untilTime=0
 redis.call('HSET',KEYS[1],'ready',1,'until',0)
end
if mode=='check' then
 if ARGV[2]=='1' then
  untilTime=math.max(untilTime,tonumber(ARGV[3]),now+30000)
  redis.call('HSET',KEYS[1],'ready',0,'until',untilTime)
 elseif now>=untilTime then redis.call('HSET',KEYS[1],'ready',1) end
end
if redis.call('HGET',KEYS[1],'ready')=='1' then return {'ok'} end
return {'unavailable',tostring(math.max(1,math.ceil((untilTime-now)/1000)))}
`
