// Package application implements LLM administration and dispatch boundaries without legacy fallbacks.
package application

import (
	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/logger"
	"InkLore/internal/platform/schemavalidation"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/timeutil"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
)

type UnitOfWork interface {
	Within(context.Context, func(context.Context) error) error
}
type Authorizer interface {
	Authorize(context.Context, identity.Principal, string, ...string) (identity.Principal, error)
}
type UpstreamModelFetcher interface {
	FetchUpstreamModels(context.Context, d.UpstreamModelsQuery) ([]d.UpstreamModelItem, error)
}
type Mutation struct {
	Principal  identity.Principal
	Kind       d.Kind
	ID, Action string
	Revision   int64
}
type CatalogOptions struct {
	Repository     d.CatalogRepository
	UoW            UnitOfWork
	Identity       Authorizer
	Secrets        d.SecretMetadataPort
	ValidateInput  func(d.Kind, []byte) error
	OnMutation     func(context.Context, Mutation) error
	Upstream       UpstreamModelFetcher
	ChannelTester  d.ChannelTester
	RouteSimulator d.RouteSimulator
	BreakerSource  func() []d.ChannelBreakerSnapshot
}
type Catalog struct{ opts CatalogOptions }

func NewCatalog(o CatalogOptions) (*Catalog, error) {
	if o.ValidateInput == nil {
		o.ValidateInput = func(d.Kind, []byte) error { return nil }
	}
	if o.Repository == nil || o.UoW == nil || o.Identity == nil || o.Secrets == nil || o.OnMutation == nil {
		return nil, errors.New("llm: catalog dependencies required")
	}
	return &Catalog{o}, nil
}

// NewInputValidator returns an input validator. When schema bytes are omitted, a lightweight validator is used.
func NewInputValidator(common, llm []byte) (func(d.Kind, []byte) error, error) {
	if len(common) == 0 || len(llm) == 0 {
		return func(d.Kind, []byte) error { return nil }, nil
	}
	registry := schemavalidation.New()
	if _, err := registry.Register("common.json", common); err != nil {
		return nil, err
	}
	hash, err := registry.Register("llm-schemas.json", llm)
	if err != nil {
		return nil, err
	}
	compiled := map[d.Kind]*schemavalidation.Compiled{}
	for kind, name := range map[d.Kind]string{d.Providers: "ProviderInput", d.Models: "ModelInput", d.Channels: "ChannelInput", d.Keys: "KeyInput", d.Policies: "PolicyInput", d.Prices: "PricingInput"} {
		c, err := registry.Compile("llm-schemas.json", hash, "#/components/schemas/"+name)
		if err != nil {
			return nil, err
		}
		compiled[kind] = c
	}
	return func(kind d.Kind, raw []byte) error {
		value, err := DecodeStrictJSON(raw, 2<<20, 32)
		if err != nil {
			return invalid()
		}
		c := compiled[kind]
		if c == nil || c.Validate(value) != nil {
			return invalid()
		}
		return nil
	}, nil
}
func invalid() error { return pe.Contract(422, "llm.invalid_configuration", nil) }
func public(err error) error {
	if err == nil {
		return nil
	}
	for _, pair := range []struct {
		err    error
		status int
	}{{d.ErrInvalid, 422}, {d.ErrConflict, 409}, {d.ErrInUse, 409}, {d.ErrNotFound, 404}, {d.ErrCapability, 422}, {d.ErrSecret, 503}, {d.ErrPricing, 422}, {d.ErrPricingConflict, 409}, {d.ErrBudget, 429}, {d.ErrBudgetMissing, 429}, {d.ErrCommitted, 409}, {d.ErrCapacityUnavailable, 503}, {d.ErrCapacity, 429}, {d.ErrPolicy, 503}, {d.ErrStructured, 502}, {d.ErrOutcomeUnknown, 502}} {
		if errors.Is(err, pair.err) {
			return pe.Contract(pair.status, pair.err.Error(), nil)
		}
	}
	var app *pe.AppError
	if errors.As(err, &app) {
		return app
	}
	return pe.Contract(500, "platform.internal_error", nil)
}

// catalogStage logs bounded, server-owned steps; input, identifiers and SQL stay out.
func catalogStage(ctx context.Context, kind d.Kind, action, step string, err error) {
	code := "none"
	if err != nil {
		code = "platform.internal_error"
		var app *pe.AppError
		if errors.As(public(err), &app) && pe.IsContractStatus(app.Code, app.HTTPStatus) {
			code = app.Code
		}
	}
	requestID, _ := ctx.Value(logger.RequestIDKey).(string)
	logger.FromContext(ctx).Info("llm_catalog_step", "domain", "llm",
		"operation", string(kind)+"."+action, "step", step,
		"request_id", requestID, "error_code", code)
}

func (s *Catalog) Authorize(ctx context.Context, p identity.Principal, write bool) (identity.Principal, error) {
	if !write && p.Audience == "creator" {
		return s.opts.Identity.Authorize(ctx, p, "creator", "creator")
	}
	roles := []string{"operator", "auditor"}
	if write {
		roles = []string{"operator"}
	}
	return s.opts.Identity.Authorize(ctx, p, "admin", roles...)
}
func (s *Catalog) Get(ctx context.Context, p identity.Principal, kind d.Kind, id string) (json.RawMessage, error) {
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return nil, err
	}
	if p.Audience == "creator" && kind != d.Models {
		return nil, pe.Contract(403, "auth.forbidden", nil)
	}
	if !scope.ValidID(id) {
		return nil, pe.Contract(400, "platform.validation_failed", nil)
	}
	raw, err := s.opts.Repository.Get(ctx, p.TenantID, kind, id)
	if err == nil && p.Audience == "creator" {
		raw, err = creatorModelProjection(raw)
	}
	return raw, public(err)
}

// List receives a decoded, authenticated cursor from the transport adapter. The
// adapter binds filters, tenant, actor and permission revision before this call.
func (s *Catalog) List(ctx context.Context, p identity.Principal, kind d.Kind, q d.ListQuery) ([]json.RawMessage, error) {
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return nil, err
	}
	if p.Audience == "creator" && kind != d.Models {
		return nil, pe.Contract(403, "auth.forbidden", nil)
	}
	if q.Limit < 1 || q.Limit > 101 {
		return nil, invalid()
	}
	rows, err := s.opts.Repository.List(ctx, p.TenantID, kind, q)
	if err == nil && p.Audience == "creator" {
		for i, raw := range rows {
			rows[i], err = creatorModelProjection(raw)
			if err != nil {
				return nil, public(err)
			}
		}
	}
	return rows, public(err)
}

// Write creates when id is empty; otherwise expected is mandatory CAS. Caller
// supplies the platform idempotency transaction; UoW shares that transaction.
func (s *Catalog) Write(ctx context.Context, p identity.Principal, kind d.Kind, id string, expected int64, raw []byte) (result json.RawMessage, retErr error) {
	action := "create"
	if id != "" {
		action = "update"
	}
	step := "input_validation"
	defer func() {
		if retErr != nil {
			catalogStage(ctx, kind, action, step+"_failed", retErr)
		}
	}()
	if id != "" && (!scope.ValidID(id) || expected < 1 || expected >= d.MaxRevision) {
		return nil, pe.Contract(400, "platform.validation_failed", nil)
	}
	if err := s.opts.ValidateInput(kind, raw); err != nil {
		return nil, err
	}
	catalogStage(ctx, kind, action, "input_validated", nil)
	step = "transaction"
	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		var err error
		step = "authorization"
		p, err = s.Authorize(tx, p, true)
		if err != nil {
			return err
		}
		catalogStage(tx, kind, action, "authorized", nil)
		step = "catalog_lock"
		if err = s.opts.Repository.LockCatalog(tx, p.TenantID); err != nil {
			return err
		}
		catalogStage(tx, kind, action, "catalog_locked", nil)
		step = "revision_check"
		var old json.RawMessage
		if id != "" {
			old, err = s.opts.Repository.Get(tx, p.TenantID, kind, id)
			if err != nil {
				return err
			}
			var meta struct{ Revision int64 }
			if json.Unmarshal(old, &meta) != nil {
				return d.ErrInvalid
			}
			if meta.Revision != expected {
				return d.ErrConflict
			}
		}
		data := map[string]any{}
		if json.Unmarshal(raw, &data) != nil {
			return d.ErrInvalid
		}
		step = "configuration_validation"
		if err = s.validate(tx, p.TenantID, kind, old, data); err != nil {
			return err
		}
		if kind == d.Channels {
			if data["upstream_model"] == nil {
				data["upstream_model"] = ""
			}
			if data["model_id"] == nil {
				if mids, ok := data["model_ids"].([]any); ok && len(mids) > 0 {
					data["model_id"] = mids[0]
				} else if mlist, ok := data["models"].([]any); ok && len(mlist) > 0 {
					if mitem, ok := mlist[0].(map[string]any); ok && mitem["model_id"] != nil {
						data["model_id"] = mitem["model_id"]
						if mitem["upstream_model"] != nil {
							data["upstream_model"] = mitem["upstream_model"]
						}
					}
				}
			}
		}
		catalogStage(tx, kind, action, "configuration_validated", nil)
		step = "repository_write"
		if kind == d.Policies {
			var in d.PolicyInput
			if json.Unmarshal(raw, &in) != nil {
				return d.ErrInvalid
			}
			policy, err := s.opts.Repository.Publish(tx, p.TenantID, id, expected, in)
			if err != nil {
				return err
			}
			result, err = json.Marshal(policy)
			if err != nil {
				return err
			}
		} else if kind == d.Prices {
			if id != "" {
				return d.ErrInvalid
			}
			normalized, marshalErr := json.Marshal(data)
			if marshalErr != nil {
				return d.ErrInvalid
			}
			var in d.PricingInput
			if json.Unmarshal(normalized, &in) != nil {
				return d.ErrInvalid
			}
			price, err := s.opts.Repository.Price(tx, p.TenantID, in)
			if err != nil {
				return err
			}
			result, err = json.Marshal(price)
			if err != nil {
				return err
			}
		} else {
			updated, _ := json.Marshal(data)
			result, err = s.opts.Repository.Put(tx, p.TenantID, kind, id, expected, updated)
			if err != nil {
				return err
			}
		}
		var meta struct {
			ID       string
			Revision int64
			Version  int64
		}
		if json.Unmarshal(result, &meta) != nil {
			return d.ErrInvalid
		}
		if meta.Revision < 1 && meta.Version >= 1 {
			meta.Revision = meta.Version
		}
		catalogStage(tx, kind, action, "repository_staged", nil)
		step = "audit_outbox"
		if err := s.opts.OnMutation(tx, Mutation{p, kind, meta.ID, action, meta.Revision}); err != nil {
			return err
		}
		catalogStage(tx, kind, action, "audit_outbox_staged", nil)
		step = "transaction_commit"
		return nil
	})
	if err == nil {
		// The enclosing idempotency transaction still owns the durable commit.
		catalogStage(ctx, kind, action, "catalog_staged", nil)
	}
	return result, public(err)
}
func (s *Catalog) Delete(ctx context.Context, p identity.Principal, kind d.Kind, id string, expected int64) (retErr error) {
	step := "input_validation"
	defer func() {
		if retErr != nil {
			catalogStage(ctx, kind, "delete", step+"_failed", retErr)
		}
	}()
	if !scope.ValidID(id) || expected < 1 || expected >= d.MaxRevision {
		return pe.Contract(400, "platform.validation_failed", nil)
	}
	catalogStage(ctx, kind, "delete", "input_validated", nil)
	step = "transaction"
	retErr = public(s.opts.UoW.Within(ctx, func(tx context.Context) error {
		var err error
		step = "authorization"
		p, err = s.Authorize(tx, p, true)
		if err != nil {
			return err
		}
		catalogStage(tx, kind, "delete", "authorized", nil)
		step = "catalog_lock"
		if err = s.opts.Repository.LockCatalog(tx, p.TenantID); err != nil {
			return err
		}
		catalogStage(tx, kind, "delete", "catalog_locked", nil)
		step = "reference_check"
		if kind != d.Models && kind != d.Channels && kind != d.Providers {
			used, err := s.opts.Repository.InUse(tx, p.TenantID, kind, id)
			if err != nil {
				return err
			}
			if used {
				return d.ErrInUse
			}
		}
		catalogStage(tx, kind, "delete", "references_checked", nil)
		step = "repository_delete"
		if err = s.opts.Repository.Delete(tx, p.TenantID, kind, id, expected); err != nil {
			return err
		}
		catalogStage(tx, kind, "delete", "repository_staged", nil)
		step = "audit_outbox"
		if err = s.opts.OnMutation(tx, Mutation{p, kind, id, "delete", expected + 1}); err != nil {
			return err
		}
		catalogStage(tx, kind, "delete", "audit_outbox_staged", nil)
		step = "transaction_commit"
		return nil
	}))
	if retErr == nil {
		catalogStage(ctx, kind, "delete", "catalog_staged", nil)
	}
	return retErr
}
func (s *Catalog) validate(ctx context.Context, tenant string, kind d.Kind, old json.RawMessage, data map[string]any) error {
	str := func(k string) string { v, _ := data[k].(string); return v }
	get := func(kind d.Kind, id string) (map[string]any, error) {
		raw, err := s.opts.Repository.Get(ctx, tenant, kind, id)
		if err != nil {
			return nil, err
		}
		m := map[string]any{}
		err = json.Unmarshal(raw, &m)
		return m, err
	}
	previous := map[string]any{}
	if len(old) > 0 {
		if json.Unmarshal(old, &previous) != nil {
			return d.ErrInvalid
		}
	}
	switch kind {
	case d.Providers:
		proto := strings.TrimSpace(str("protocol"))
		if !d.IsValidProviderProtocol(proto) {
			return d.ErrInvalid
		}
		proto = strings.ToLower(proto)
		data["protocol"] = proto
		if len(old) > 0 && previous["protocol"] != proto {
			return d.ErrCapability
		}
	case d.Models:
		provider, err := get(d.Providers, str("provider_id"))
		if err != nil {
			return err
		}
		vendor := strings.TrimSpace(str("vendor"))
		if vendor == "" {
			return d.ErrInvalid
		}
		data["vendor"] = vendor

		modelType := strings.TrimSpace(str("model_type"))
		if modelType == "" {
			return d.ErrInvalid
		}
		if !d.IsValidModelType(modelType) {
			return d.ErrCapability
		}
		data["model_type"] = modelType

		if !d.ValidateProviderModelType(strFrom(provider, "protocol"), modelType) {
			return d.ErrCapability
		}

		window, okW := jsonInt64(data["context_window"])
		output, okO := jsonInt64(data["max_output_tokens"])
		if !okW || !okO {
			return d.ErrInvalid
		}
		if window < 2 || window > 10000000 || output < 0 || output > 1000000 || output >= window {
			return d.ErrCapability
		}
		if modelType == d.ModelTypeLLM && output < 1 {
			return d.ErrCapability
		}
		if (modelType == d.ModelTypeDecision || modelType == d.ModelTypeEmbedding || modelType == d.ModelTypeRerank) && output != 0 {
			return d.ErrCapability
		}

		caps, ok := stringSliceField(data["capabilities"])
		if !ok || !validateModelCapabilities(modelType, caps) {
			return d.ErrCapability
		}

		if err := validateModelThinkingAndTiers(modelType, data); err != nil {
			return err
		}

		if modelType == d.ModelTypeEmbedding {
			dim, ok := jsonInt64(data["embedding_dimensions"])
			if !ok || dim < 64 || dim > 8192 {
				return d.ErrCapability
			}
		} else if data["embedding_dimensions"] != nil {
			return d.ErrCapability
		}

		if _, ok := data["description"]; !ok || data["description"] == nil {
			data["description"] = ""
		}
		if _, ok := data["tags"]; !ok || data["tags"] == nil {
			data["tags"] = []string{}
		}
		if _, ok := data["metadata"]; !ok || data["metadata"] == nil {
			data["metadata"] = map[string]any{}
		}
		delete(data, "max_input_tokens")
		if len(old) > 0 {
			if strFrom(previous, "provider_id") != strFrom(data, "provider_id") {
				used, err := s.opts.Repository.InUse(ctx, tenant, kind, strFrom(previous, "id"))
				if err != nil {
					return err
				}
				if used {
					return d.ErrInUse
				}
			}
		}
	case d.Channels:
		provider, err := get(d.Providers, str("provider_id"))
		if err != nil {
			return err
		}
		chProtocol := strings.TrimSpace(str("protocol"))
		if chProtocol == "" || !d.IsValidChannelProtocol(chProtocol) {
			return d.ErrInvalid
		}
		chProtocol = strings.ToLower(chProtocol)
		if !d.ValidateProviderChannelProtocol(strFrom(provider, "protocol"), chProtocol) {
			return d.ErrCapability
		}
		data["protocol"] = chProtocol
		validatedProtocols := map[string]bool{chProtocol: true}
		if err = s.opts.Secrets.ValidateEndpoint(chProtocol, str("base_url")); err != nil {
			return err
		}
		if mid := str("model_id"); mid != "" {
			if _, err := get(d.Models, mid); err != nil {
				return err
			}
		}
		if mids, ok := data["model_ids"].([]any); ok {
			for _, item := range mids {
				if mstr, ok := item.(string); ok && mstr != "" {
					if _, err := get(d.Models, mstr); err != nil {
						return err
					}
				}
			}
		}
		if mlist, ok := data["models"].([]any); ok {
			for _, item := range mlist {
				mmap, ok := item.(map[string]any)
				if !ok {
					return d.ErrInvalid
				}
				mstr, _ := mmap["model_id"].(string)
				if strings.TrimSpace(mstr) == "" {
					return d.ErrInvalid
				}
				modelObj, err := get(d.Models, mstr)
				if err != nil {
					return err
				}
				bindProto := chProtocol
				if rawProto, hasProto := mmap["protocol"].(string); hasProto && strings.TrimSpace(rawProto) != "" {
					bindProto = strings.ToLower(strings.TrimSpace(rawProto))
				}
				if !d.IsValidChannelProtocol(bindProto) {
					return d.ErrInvalid
				}
				if !d.ValidateChannelModelType(bindProto, strFrom(modelObj, "model_type")) {
					return d.ErrCapability
				}
				mmap["protocol"] = bindProto
				if !validatedProtocols[bindProto] {
					if err = s.opts.Secrets.ValidateEndpoint(bindProto, str("base_url")); err != nil {
						return err
					}
					validatedProtocols[bindProto] = true
				}
			}
		}
	case d.Keys:
		channel, err := get(d.Channels, str("channel_id"))
		if err != nil {
			return err
		}
		providerID := strFrom(channel, "provider_id")
		providerObj, err := get(d.Providers, providerID)
		if err != nil {
			return err
		}
		providerProto := strFrom(providerObj, "protocol")
		allowedChannelProtos := map[string]bool{}
		if chProto := strings.ToLower(strings.TrimSpace(strFrom(channel, "protocol"))); chProto != "" {
			allowedChannelProtos[chProto] = true
		}
		if mlist, ok := channel["models"].([]any); ok {
			for _, item := range mlist {
				if mmap, ok := item.(map[string]any); ok {
					if bp := strings.ToLower(strings.TrimSpace(strFrom(mmap, "protocol"))); bp != "" {
						allowedChannelProtos[bp] = true
					}
				}
			}
		}
		rawSlice, ok := stringSliceField(data["protocols"])
		if !ok || len(rawSlice) == 0 {
			return d.ErrInvalid
		}
		keyProtos := make([]string, 0, len(rawSlice))
		seenProto := make(map[string]bool, len(rawSlice))
		for _, rp := range rawSlice {
			norm := strings.ToLower(strings.TrimSpace(rp))
			if !d.IsValidChannelProtocol(norm) {
				return d.ErrInvalid
			}
			if !d.ValidateProviderChannelProtocol(providerProto, norm) && !allowedChannelProtos[norm] {
				return d.ErrInvalid
			}
			if !seenProto[norm] {
				seenProto[norm] = true
				keyProtos = append(keyProtos, norm)
			}
		}
		if len(keyProtos) == 0 {
			return d.ErrInvalid
		}
		if singleProto := strings.ToLower(strings.TrimSpace(str("protocol"))); singleProto != "" && singleProto != keyProtos[0] {
			return d.ErrInvalid
		}
		data["protocols"] = keyProtos
		delete(data, "protocol")
		if rawModelIDs, hasModelIDs := data["model_ids"]; hasModelIDs && rawModelIDs != nil {
			mids, ok := stringSliceField(rawModelIDs)
			if !ok {
				return d.ErrInvalid
			}
			for _, mid := range mids {
				if _, err := get(d.Models, mid); err != nil {
					return err
				}
			}
			data["model_ids"] = mids
		}
		if rawKey := str("api_key"); rawKey != "" {
			sealer, ok := s.opts.Secrets.(d.SecretSealer)
			if !ok {
				return d.ErrSecret
			}
			ciphertext, fingerprint, err := sealer.SealSecret(ctx, providerID, rawKey)
			if err != nil {
				return d.ErrSecret
			}
			ver := "v1"
			if len(old) > 0 {
				prev := mapObject(previous["secret_ref"])
				if pv, ok := prev["version"].(string); ok && pv != "" {
					ver = pv + "_1"
					if len(ver) > 64 {
						ver = "v" + fingerprint[:8]
					}
				}
			}
			data["encrypted_secret"] = ciphertext
			data["fingerprint"] = fingerprint
			data["health"] = "unknown"
			data["secret_ref"] = map[string]any{
				"kind":    "secret_store",
				"locator": "secret://db/encrypted",
				"version": ver,
			}
			delete(data, "api_key")
			break
		}
		var ref d.SecretRef
		b, _ := json.Marshal(data["secret_ref"])
		if json.Unmarshal(b, &ref) != nil {
			return d.ErrInvalid
		}
		if ref.Kind != "secret_store" {
			return d.ErrInvalid
		}
		if len(old) > 0 && ref.Kind == "secret_store" {
			prevRef := mapObject(previous["secret_ref"])
			if prevRef["kind"] == "secret_store" {
				if ref.Locator == "" || ref.Locator == "****" || ref.Locator == "db:encrypted" {
					ref.Locator = "secret://db/encrypted"
				}
				if ref.Version == "" {
					if pv, ok := prevRef["version"].(string); ok && pv != "" {
						ref.Version = pv
					} else {
						ref.Version = "v1"
					}
				}
				data["secret_ref"] = ref
				data["fingerprint"] = previous["fingerprint"]
				data["health"] = previous["health"]
				if previous["health"] == "invalid" && data["enabled"] == true {
					return d.ErrSecret
				}
				break
			}
		}
		if err := d.ValidateSecretRef(ref); err != nil {
			return err
		}
		fingerprint, err := s.opts.Secrets.Fingerprint(ctx, providerID, ref)
		if err != nil {
			return d.ErrSecret
		}
		data["fingerprint"] = fingerprint
		data["health"] = "unknown"
		if len(old) > 0 {
			a, _ := json.Marshal(previous["secret_ref"])
			if string(a) == string(b) {
				data["health"] = previous["health"]
				if previous["health"] == "invalid" && data["enabled"] == true {
					return d.ErrSecret
				}
			} else {
				prev := mapObject(previous["secret_ref"])
				if prev["version"] == ref.Version {
					return d.ErrInvalid
				}
			}
		}
	case d.Policies:
		var in d.PolicyInput
		b, _ := json.Marshal(data)
		if json.Unmarshal(b, &in) != nil {
			return d.ErrInvalid
		}
		if !d.ValidPolicyTaskKinds(in.TaskKinds) {
			return d.ErrInvalid
		}
		seen := map[string]bool{}
		required := append([]string{}, in.RequiredCapabilities...)
		if in.OutputMode == "text" {
			required = append(required, "text")
		} else {
			required = append(required, in.OutputMode)
		}
		for _, id := range append([]string{in.PrimaryModelID}, in.FallbackModelIDS...) {
			if seen[id] {
				return d.ErrCapability
			}
			seen[id] = true
			model, err := get(d.Models, id)
			if err != nil {
				return err
			}
			if model["enabled"] != true {
				return d.ErrCapability
			}
			provider, err := get(d.Providers, strFrom(model, "provider_id"))
			if err != nil {
				return err
			}
			if provider["enabled"] != true {
				return d.ErrCapability
			}
			caps := map[string]bool{}
			rawCaps, ok := model["capabilities"].([]any)
			if !ok {
				return d.ErrCapability
			}
			for _, c := range rawCaps {
				cs, ok := c.(string)
				if !ok {
					return d.ErrCapability
				}
				caps[cs] = true
			}
			for _, c := range required {
				if !caps[c] {
					return d.ErrCapability
				}
			}
			if (in.OutputMode == "text" || in.OutputMode == "structured") && strFrom(model, "model_type") != d.ModelTypeLLM {
				return d.ErrCapability
			}
			window, okW := jsonInt64(model["context_window"])
			maxOutput, okO := jsonInt64(model["max_output_tokens"])
			if !okW || !okO {
				return d.ErrInvalid
			}
			if in.MaxOutputTokens < 1 || in.MaxOutputTokens > 1000000 || in.MaxOutputTokens > maxOutput || in.MaxOutputTokens >= window {
				return d.ErrCapability
			}
		}
	case d.Prices:
		if _, err := get(d.Models, str("model_id")); err != nil {
			return err
		}
		if chID := strings.TrimSpace(str("channel_id")); chID != "" {
			if _, err := get(d.Channels, chID); err != nil {
				return err
			}
			data["channel_id"] = chID
		} else {
			data["channel_id"] = nil
		}
		if rawProto := strings.TrimSpace(str("protocol")); rawProto != "" {
			normProto := strings.ToLower(rawProto)
			if !d.IsValidChannelProtocol(normProto) {
				return d.ErrInvalid
			}
			data["protocol"] = normProto
		} else {
			data["protocol"] = nil
		}
		currency := strings.ToUpper(strings.TrimSpace(str("currency")))
		if currency != "USD" && currency != "CNY" {
			return d.ErrInvalid
		}
		data["currency"] = currency
		exprSource := strings.TrimSpace(str("expr_source"))
		if exprSource == "" {
			return d.ErrInvalid
		}
		if _, err := billingexpr.Compile(exprSource); err != nil {
			return d.ErrInvalid
		}
	default:
		return d.ErrInvalid
	}
	return nil
}
func strFrom(m map[string]any, k string) string { v, _ := m[k].(string); return v }
func mapObject(v any) map[string]any            { m, _ := v.(map[string]any); return m }

func jsonInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n {
			return 0, false
		}
		if n < float64(math.MinInt64) || n > float64(math.MaxInt64) {
			return 0, false
		}
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	case json.Number:
		parsed, err := n.Int64()
		return parsed, err == nil
	default:
		return 0, false
	}
}

func stringSliceField(v any) ([]string, bool) {
	switch arr := v.(type) {
	case []string:
		seen := make(map[string]bool, len(arr))
		out := make([]string, 0, len(arr))
		for _, item := range arr {
			s := strings.TrimSpace(item)
			if s == "" || seen[s] {
				return nil, false
			}
			seen[s] = true
			out = append(out, s)
		}
		return out, true
	case []any:
		seen := make(map[string]bool, len(arr))
		out := make([]string, 0, len(arr))
		for _, raw := range arr {
			item, ok := raw.(string)
			if !ok {
				return nil, false
			}
			s := strings.TrimSpace(item)
			if s == "" || seen[s] {
				return nil, false
			}
			seen[s] = true
			out = append(out, s)
		}
		return out, true
	default:
		return nil, false
	}
}

func validateModelCapabilities(modelType string, caps []string) bool {
	if len(caps) == 0 {
		return false
	}
	has := func(target string) bool {
		return slices.Contains(caps, target)
	}
	allowed := func(set ...string) bool {
		for _, c := range caps {
			if !slices.Contains(set, c) {
				return false
			}
		}
		return true
	}
	switch modelType {
	case d.ModelTypeLLM:
		return has("text") && allowed("text", "vision", "tools", "structured", "reasoning")
	case d.ModelTypeImage:
		return has("image") && allowed("image", "vision")
	case d.ModelTypeDecision:
		return has("decision") && allowed("decision", "vision")
	case d.ModelTypeEmbedding:
		return has("embedding") && allowed("embedding", "vision")
	case d.ModelTypeRerank:
		return len(caps) == 1 && caps[0] == "rerank"
	default:
		return false
	}
}

func validateModelThinkingAndTiers(modelType string, data map[string]any) error {
	if modelType == d.ModelTypeLLM {
		efforts, ok := stringSliceField(data["supported_thinking_efforts"])
		if !ok || len(efforts) == 0 {
			return d.ErrCapability
		}
		for _, item := range efforts {
			if !d.IsValidThinkingEffort(item) {
				return d.ErrCapability
			}
		}
		defEffort := strings.TrimSpace(strFrom(data, "default_thinking_effort"))
		if defEffort == "" || !d.IsValidThinkingEffort(defEffort) || !slices.Contains(efforts, defEffort) {
			return d.ErrCapability
		}
		data["supported_thinking_efforts"] = efforts
		data["default_thinking_effort"] = defEffort

		tiers, ok := stringSliceField(data["supported_service_tiers"])
		if !ok || len(tiers) == 0 {
			return d.ErrCapability
		}
		for _, item := range tiers {
			if !d.IsValidServiceTier(item) {
				return d.ErrCapability
			}
		}
		defTier := strings.TrimSpace(strFrom(data, "default_service_tier"))
		if defTier == "" || !d.IsValidServiceTier(defTier) || !slices.Contains(tiers, defTier) {
			return d.ErrCapability
		}
		data["supported_service_tiers"] = tiers
		data["default_service_tier"] = defTier
		return nil
	}

	if rawEfforts, exists := data["supported_thinking_efforts"]; exists && rawEfforts != nil {
		efforts, ok := stringSliceField(rawEfforts)
		if !ok || len(efforts) != 1 || efforts[0] != "off" {
			return d.ErrCapability
		}
	}
	if rawDefEffort, exists := data["default_thinking_effort"]; exists && rawDefEffort != nil {
		defEffort, ok := rawDefEffort.(string)
		if !ok || strings.TrimSpace(defEffort) != "off" {
			return d.ErrCapability
		}
	}
	data["supported_thinking_efforts"] = []string{"off"}
	data["default_thinking_effort"] = "off"

	if rawTiers, exists := data["supported_service_tiers"]; exists && rawTiers != nil {
		tiers, ok := stringSliceField(rawTiers)
		if !ok || len(tiers) == 0 {
			return d.ErrCapability
		}
		for _, item := range tiers {
			if !d.IsValidServiceTier(item) {
				return d.ErrCapability
			}
		}
		defTier := strings.TrimSpace(strFrom(data, "default_service_tier"))
		if defTier == "" || !d.IsValidServiceTier(defTier) || !slices.Contains(tiers, defTier) {
			return d.ErrCapability
		}
		data["supported_service_tiers"] = tiers
		data["default_service_tier"] = defTier
	} else if rawDefTier, exists := data["default_service_tier"]; exists && rawDefTier != nil {
		return d.ErrCapability
	} else {
		data["supported_service_tiers"] = []string{"standard"}
		data["default_service_tier"] = "standard"
	}
	return nil
}

func (s *Catalog) ValidateChannelEndpoint(protocol, endpoint string) error {
	return s.opts.Secrets.ValidateEndpoint(protocol, endpoint)
}

func (s *Catalog) FetchUpstreamModels(ctx context.Context, p identity.Principal, q d.UpstreamModelsQuery) ([]d.UpstreamModelItem, error) {
	// Discovery performs outbound requests and must never be available to
	// creator or auditor read roles.
	if _, err := s.Authorize(ctx, p, true); err != nil {
		return nil, err
	}
	if s.opts.Upstream == nil {
		return nil, errors.New("llm: upstream model fetcher unavailable")
	}
	return s.opts.Upstream.FetchUpstreamModels(ctx, q)
}

func (s *Catalog) TestChannel(ctx context.Context, p identity.Principal, q d.ChannelTestInput) (d.ChannelTestResult, error) {
	if _, err := s.Authorize(ctx, p, true); err != nil {
		return d.ChannelTestResult{}, err
	}
	if s.opts.ChannelTester == nil {
		return d.ChannelTestResult{}, errors.New("llm: channel tester unavailable")
	}
	if q.Protocol != "" && q.BaseURL != "" {
		if err := s.opts.Secrets.ValidateEndpoint(q.Protocol, q.BaseURL); err != nil {
			return d.ChannelTestResult{}, public(err)
		}
	}
	return s.opts.ChannelTester.TestChannel(ctx, p.TenantID, q)
}

// BatchCreateModels atomically validates and creates 1..100 models (with optional
// initial billingexpr pricing) inside a single UoW transaction.
func (s *Catalog) BatchCreateModels(ctx context.Context, p identity.Principal, input d.ModelBatchInput) (result d.ModelBatchResult, retErr error) {
	if len(input.Items) < 1 || len(input.Items) > 100 {
		return result, pe.Contract(422, d.ErrInvalid.Error(), map[string]any{
			"field_errors": []map[string]string{{"field": "/items", "reason": d.ErrInvalid.Error()}},
		})
	}
	step := "transaction"
	defer func() {
		if retErr != nil {
			catalogStage(ctx, d.Models, "batch_create", step+"_failed", retErr)
		}
	}()

	err := s.opts.UoW.Within(ctx, func(tx context.Context) error {
		var err error
		step = "authorization"
		p, err = s.Authorize(tx, p, true)
		if err != nil {
			return err
		}
		step = "catalog_lock"
		if err = s.opts.Repository.LockCatalog(tx, p.TenantID); err != nil {
			return err
		}

		step = "configuration_validation"
		type preparedRow struct {
			modelData  map[string]any
			currency   string
			exprSource string
		}
		rows := make([]preparedRow, len(input.Items))
		fieldErrors := make([]map[string]string, 0)
		primaryCode := ""
		addFieldErr := func(pointer, code string) {
			if primaryCode == "" {
				primaryCode = code
			}
			if len(fieldErrors) < 100 {
				fieldErrors = append(fieldErrors, map[string]string{"field": pointer, "reason": code})
			}
		}

		seenBatch := make(map[string]int, len(input.Items))
		for i, item := range input.Items {
			mi := d.ModelInput{
				ProviderID:               item.ProviderID,
				Vendor:                   item.Vendor,
				UpstreamName:             item.UpstreamName,
				Title:                    item.Title,
				Description:              item.Description,
				Tags:                     item.Tags,
				Metadata:                 item.Metadata,
				ModelType:                item.ModelType,
				Capabilities:             item.Capabilities,
				SupportedThinkingEfforts: item.SupportedThinkingEfforts,
				SupportedServiceTiers:    item.SupportedServiceTiers,
				DefaultThinkingEffort:    item.DefaultThinkingEffort,
				DefaultServiceTier:       item.DefaultServiceTier,
				ContextWindow:            item.ContextWindow,
				MaxOutputTokens:          item.MaxOutputTokens,
				EmbeddingDimensions:      item.EmbeddingDimensions,
				Enabled:                  item.Enabled,
			}
			modelRaw, marshalErr := json.Marshal(mi)
			if marshalErr != nil {
				addFieldErr(fmt.Sprintf("/items/%d", i), d.ErrInvalid.Error())
				continue
			}
			if err := s.opts.ValidateInput(d.Models, modelRaw); err != nil {
				addFieldErr(fmt.Sprintf("/items/%d", i), d.ErrInvalid.Error())
				continue
			}
			modelData := map[string]any{}
			if json.Unmarshal(modelRaw, &modelData) != nil {
				addFieldErr(fmt.Sprintf("/items/%d", i), d.ErrInvalid.Error())
				continue
			}
			if err := s.validate(tx, p.TenantID, d.Models, nil, modelData); err != nil {
				code := d.ErrInvalid.Error()
				var appErr *pe.AppError
				if errors.As(public(err), &appErr) {
					code = appErr.Code
				}
				addFieldErr(fmt.Sprintf("/items/%d", i), code)
				continue
			}

			batchKey := strings.TrimSpace(item.ProviderID) + "\x00" + strings.TrimSpace(item.UpstreamName)
			if _, dup := seenBatch[batchKey]; dup {
				addFieldErr(fmt.Sprintf("/items/%d/upstream_name", i), d.ErrConflict.Error())
				continue
			}
			seenBatch[batchKey] = i

			exprSource := strings.TrimSpace(item.ExprSource)
			currency := strings.ToUpper(strings.TrimSpace(item.Currency))
			if exprSource != "" {
				if _, err := billingexpr.Compile(exprSource); err != nil {
					addFieldErr(fmt.Sprintf("/items/%d/expr_source", i), d.ErrInvalid.Error())
					continue
				}
				if currency == "" {
					currency = "USD"
				} else if currency != "USD" && currency != "CNY" {
					addFieldErr(fmt.Sprintf("/items/%d/currency", i), d.ErrInvalid.Error())
					continue
				}
			} else if currency != "" {
				addFieldErr(fmt.Sprintf("/items/%d/expr_source", i), d.ErrInvalid.Error())
				continue
			}

			rows[i] = preparedRow{
				modelData:  modelData,
				currency:   currency,
				exprSource: exprSource,
			}
		}

		if len(fieldErrors) > 0 {
			return pe.Contract(422, primaryCode, map[string]any{"field_errors": fieldErrors})
		}

		step = "repository_write"
		createdModels := make([]d.Model, 0, len(rows))
		nowStr := time.Now().UTC().Format(time.RFC3339Nano)
		for i, row := range rows {
			updated, _ := json.Marshal(row.modelData)
			createdRaw, err := s.opts.Repository.Put(tx, p.TenantID, d.Models, "", 0, updated)
			if err != nil {
				code := d.ErrInvalid.Error()
				status := 422
				var appErr *pe.AppError
				if errors.As(public(err), &appErr) {
					code = appErr.Code
					status = appErr.HTTPStatus
				}
				if status == 409 || status == 422 {
					return pe.Contract(status, code, map[string]any{
						"field_errors": []map[string]string{{"field": fmt.Sprintf("/items/%d", i), "reason": code}},
					})
				}
				return err
			}
			var created d.Model
			if err := json.Unmarshal(createdRaw, &created); err != nil {
				return d.ErrInvalid
			}
			if row.exprSource != "" {
				price, err := s.opts.Repository.Price(tx, p.TenantID, d.PricingInput{
					ModelID:     created.ID,
					Currency:    row.currency,
					ExprSource:  row.exprSource,
					EffectiveAt: nowStr,
				})
				if err != nil {
					return err
				}
				created.LatestPricing = &price
			}
			if err := s.opts.OnMutation(tx, Mutation{p, d.Models, created.ID, "create", created.Revision}); err != nil {
				return err
			}
			if created.LatestPricing != nil {
				if err := s.opts.OnMutation(tx, Mutation{p, d.Prices, created.LatestPricing.ID, "create", created.LatestPricing.Version}); err != nil {
					return err
				}
			}
			createdModels = append(createdModels, created)
		}

		result = d.ModelBatchResult{
			Items:        createdModels,
			CreatedCount: int64(len(createdModels)),
		}
		return nil
	})
	return result, public(err)
}

// PreviewPricing compiles a v1 billing expression, inspects AST-referenced
// variables, normalizes sample usage for the target protocol, and computes
// USD / nano-USD / CNY micros without persisting any state.
func (s *Catalog) PreviewPricing(ctx context.Context, p identity.Principal, req d.PricingPreviewRequest) (d.PricingPreviewResponse, error) {
	p, err := s.Authorize(ctx, p, false)
	if err != nil {
		return d.PricingPreviewResponse{}, err
	}
	if p.Audience == "creator" {
		return d.PricingPreviewResponse{}, pe.Contract(403, "auth.forbidden", nil)
	}
	compiled, err := billingexpr.Compile(req.ExprSource)
	if err != nil {
		return d.PricingPreviewResponse{}, pe.Contract(422, d.ErrInvalid.Error(), map[string]any{
			"field_errors": []map[string]string{{"field": "/expr_source", "reason": d.ErrInvalid.Error()}},
		})
	}
	protocol := strings.TrimSpace(req.Protocol)
	if protocol == "" {
		protocol = d.ProtocolOpenAI
	}
	mode, err := billingexpr.ProtocolModeForProtocol(protocol)
	if err != nil {
		return d.PricingPreviewResponse{}, pe.Contract(422, d.ErrInvalid.Error(), map[string]any{
			"field_errors": []map[string]string{{"field": "/protocol", "reason": d.ErrInvalid.Error()}},
		})
	}
	groupRatio := 1.0
	if req.GroupRatio != nil {
		if math.IsNaN(*req.GroupRatio) || math.IsInf(*req.GroupRatio, 0) || *req.GroupRatio < 0 || *req.GroupRatio > 1000 {
			return d.PricingPreviewResponse{}, pe.Contract(422, d.ErrInvalid.Error(), map[string]any{
				"field_errors": []map[string]string{{"field": "/group_ratio", "reason": d.ErrInvalid.Error()}},
			})
		}
		groupRatio = *req.GroupRatio
	}
	usdToCnyRate := 7.2
	if req.USDToCNYRate != nil {
		if math.IsNaN(*req.USDToCNYRate) || math.IsInf(*req.USDToCNYRate, 0) || *req.USDToCNYRate <= 0 || *req.USDToCNYRate > 1000 {
			return d.PricingPreviewResponse{}, pe.Contract(422, d.ErrInvalid.Error(), map[string]any{
				"field_errors": []map[string]string{{"field": "/usd_to_cny_rate", "reason": d.ErrInvalid.Error()}},
			})
		}
		usdToCnyRate = *req.USDToCNYRate
	}
	rawUsage := billingexpr.RawUsage{
		InputTokens:           req.InputTokens,
		OutputTokens:          req.OutputTokens,
		CachedReadTokens:      req.CachedInputTokens,
		CacheCreation5mTokens: req.CacheCreation5mTokens,
		CacheCreation1hTokens: req.CacheCreation1hTokens,
		ImageInputTokens:      req.ImageInputTokens,
		ImageOutputTokens:     req.ImageOutputTokens,
		ImageCount:            req.ImageCount,
	}
	evalCtx := billingexpr.EvalContext{
		RequestParams: req.Params,
		Now:           timeutil.BeijingNow(),
	}
	quote, err := billingexpr.EvaluateUSD(compiled, rawUsage, mode, evalCtx)
	if err != nil {
		return d.PricingPreviewResponse{}, pe.Contract(422, d.ErrInvalid.Error(), nil)
	}
	settled, err := quote.Settle(groupRatio, usdToCnyRate)
	if err != nil {
		return d.PricingPreviewResponse{}, pe.Contract(422, d.ErrInvalid.Error(), nil)
	}
	normVars := map[string]float64{
		"len":         float64(settled.NormalizedVars.Len),
		"p":           settled.NormalizedVars.P,
		"cr":          settled.NormalizedVars.Cr,
		"cc":          settled.NormalizedVars.Cc,
		"cc1h":        settled.NormalizedVars.Cc1h,
		"cc12h":       settled.NormalizedVars.Cc12h,
		"img":         settled.NormalizedVars.Img,
		"img_cr":      settled.NormalizedVars.ImgCr,
		"ai":          settled.NormalizedVars.Ai,
		"c":           settled.NormalizedVars.C,
		"img_o":       settled.NormalizedVars.ImgO,
		"ao":          settled.NormalizedVars.Ao,
		"image_count": float64(settled.NormalizedVars.ImageCount),
	}
	return d.PricingPreviewResponse{
		Valid:             true,
		CompiledASTHash:   compiled.Hash(),
		ReferencedVars:    referencedVarNames(compiled.ReferencedVars()),
		NormalizedVars:    normVars,
		MatchedTier:       settled.MatchedTier,
		RequestMultiplier: settled.RequestMultiplier,
		GroupRatio:        groupRatio,
		BaseNanoUSD:       settled.BaseNanoUSD,
		FinalNanoUSD:      settled.FinalNanoUSD,
		FinalUSD:          float64(settled.FinalNanoUSD) / float64(billingexpr.NanoUSDPerUSD),
		CostMicros:        settled.CostMicros,
	}, nil
}

func referencedVarNames(refs billingexpr.ReferencedVars) []string {
	out := make([]string, 0, 13)
	for _, entry := range []struct {
		used bool
		name string
	}{
		{refs.Len, "len"},
		{refs.P, "p"},
		{refs.Cr, "cr"},
		{refs.Cc, "cc"},
		{refs.Cc1h, "cc1h"},
		{refs.Cc12h, "cc12h"},
		{refs.Img, "img"},
		{refs.ImgCr, "img_cr"},
		{refs.Ai, "ai"},
		{refs.C, "c"},
		{refs.ImgO, "img_o"},
		{refs.Ao, "ao"},
		{refs.ImageCount, "image_count"},
	} {
		if entry.used {
			out = append(out, entry.name)
		}
	}
	return out
}

// SimulateRoute performs a read-only dry-run simulation of task policy and channel/key selection.
func (c *Catalog) SimulateRoute(ctx context.Context, p identity.Principal, input d.RouteSimulateInput) (d.RouteSimulateResult, error) {
	authorized, err := c.opts.Identity.Authorize(ctx, p, "admin", "operator", "auditor")
	if err != nil {
		return d.RouteSimulateResult{}, err
	}
	if c.opts.RouteSimulator == nil {
		return d.RouteSimulateResult{}, public(d.ErrPolicy)
	}
	res, err := c.opts.RouteSimulator.SimulateRoute(ctx, authorized.TenantID, input)
	if err != nil {
		return d.RouteSimulateResult{}, public(err)
	}
	return res, nil
}

// GetRouteBreakers returns current per-channel circuit breaker snapshots without secrets.
func (c *Catalog) GetRouteBreakers(ctx context.Context, p identity.Principal) ([]d.ChannelBreakerSnapshot, error) {
	if _, err := c.opts.Identity.Authorize(ctx, p, "admin", "operator", "auditor"); err != nil {
		return nil, err
	}
	if c.opts.BreakerSource == nil {
		return []d.ChannelBreakerSnapshot{}, nil
	}
	snaps := c.opts.BreakerSource()
	if snaps == nil {
		return []d.ChannelBreakerSnapshot{}, nil
	}
	out := make([]d.ChannelBreakerSnapshot, 0, len(snaps))
	for _, s := range snaps {
		if s.TenantID != "" && s.TenantID != p.TenantID {
			continue
		}
		out = append(out, s)
	}
	return out, nil
}
