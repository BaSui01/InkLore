// Package infrastructure provides PostgreSQL and deployment adapters for frozen LLM ports.
package infrastructure

import (
	"InkLore/internal/llm/billingexpr"
	d "InkLore/internal/llm/domain"
	"InkLore/internal/platform/scope"
	"InkLore/internal/platform/uow"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type Store struct{ manager *uow.Manager }

func NewStore(manager *uow.Manager) (*Store, error) {
	if manager == nil {
		return nil, errors.New("llm: UoW required")
	}
	return &Store{manager}, nil
}
func (s *Store) LockCatalog(ctx context.Context, tenant string) error {
	db, err := s.manager.Require(ctx)
	if err != nil {
		return err
	}
	return db.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "llm.catalog:"+tenant).Error
}
func table(kind d.Kind) string {
	switch kind {
	case d.Providers:
		return "llm_providers"
	case d.Models:
		return "llm_models"
	case d.Channels:
		return "llm_channels"
	case d.Keys:
		return "llm_keys"
	case d.Policies:
		return "llm_task_policies"
	case d.Prices:
		return "llm_pricing_revisions"
	case d.Usages:
		return "llm_usage_records"
	}
	return ""
}
func projection(kind d.Kind) string {
	switch kind {
	case d.Models:
		return "(to_jsonb(t)-'tenant_id'-'deleted_at') || jsonb_build_object('channel_count', (SELECT count(*) FROM llm_channel_models cm JOIN llm_channels c ON c.tenant_id=cm.tenant_id AND c.id=cm.channel_id WHERE cm.tenant_id=t.tenant_id AND cm.model_id=t.id AND cm.deleted_at IS NULL AND c.deleted_at IS NULL), 'latest_pricing', (SELECT (to_jsonb(pr)-'tenant_id') FROM llm_pricing_revisions pr WHERE pr.tenant_id=t.tenant_id AND pr.model_id=t.id ORDER BY (pr.channel_id IS NULL) DESC, (pr.protocol IS NULL) DESC, pr.version DESC LIMIT 1))"
	case d.Channels:
		return "(to_jsonb(t)-'tenant_id'-'deleted_at') || jsonb_build_object('model_ids', coalesce((SELECT jsonb_agg(DISTINCT m.model_id) FROM llm_channel_models m WHERE m.tenant_id=t.tenant_id AND m.channel_id=t.id AND m.deleted_at IS NULL), '[]'::jsonb), 'models', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'channel_id', m.channel_id, 'model_id', m.model_id, 'protocol', COALESCE(NULLIF(m.protocol, ''), t.protocol), 'upstream_model', m.upstream_model, 'priority', m.priority, 'weight', m.weight, 'enabled', m.enabled)) FROM llm_channel_models m WHERE m.tenant_id=t.tenant_id AND m.channel_id=t.id AND m.deleted_at IS NULL), '[]'::jsonb))"
	case d.Keys:
		return "(to_jsonb(t)-'tenant_id'-'deleted_at'-'secret_kind'-'secret_locator'-'secret_version'-'encrypted_secret') || jsonb_build_object('protocols', coalesce((SELECT jsonb_agg(kp.protocol ORDER BY kp.created_at ASC, kp.protocol ASC) FROM llm_key_protocols kp WHERE kp.tenant_id=t.tenant_id AND kp.key_id=t.id), '[]'::jsonb), 'model_ids', coalesce((SELECT jsonb_agg(km.model_id ORDER BY km.created_at ASC, km.model_id ASC) FROM llm_key_models km WHERE km.tenant_id=t.tenant_id AND km.key_id=t.id), '[]'::jsonb), 'secret_ref', jsonb_build_object('kind',t.secret_kind,'locator',CASE WHEN t.secret_kind='env' AND t.secret_locator ~ '^[A-Z_][A-Z0-9_]*$' THEN t.secret_locator ELSE '****' END,'version',t.secret_version))"
	case d.Policies:
		return "(to_jsonb(t)-'tenant_id'-'deleted_at') || (to_jsonb(v)-'id'-'tenant_id'-'policy_id'-'created_at'-'updated_at')"
	case d.Usages:
		return "(to_jsonb(t)-'tenant_id'-'actor_user_id'-'secret_version') || jsonb_build_object('adjustment_micros',coalesce((SELECT sum(a.delta_micros) FROM llm_usage_adjustments a WHERE a.tenant_id=t.tenant_id AND a.usage_id=t.id),0))"
	default:
		return "to_jsonb(t)-'tenant_id'-'deleted_at'"
	}
}
func from(kind d.Kind) string {
	value := table(kind) + " t"
	if kind == d.Policies {
		value += " JOIN llm_task_policy_versions v ON v.tenant_id=t.tenant_id AND v.id=t.current_version_id"
	}
	return value
}
func alive(kind d.Kind) string {
	if kind == d.Prices || kind == d.Usages {
		return ""
	}
	return " AND t.deleted_at IS NULL"
}
func normalize(kind d.Kind, raw []byte) (json.RawMessage, error) {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil {
		return nil, d.ErrInvalid
	}
	for _, key := range []string{"created_at", "updated_at", "effective_at"} {
		if value, ok := obj[key].(string); ok {
			t, err := time.Parse(time.RFC3339Nano, value)
			if err != nil {
				return nil, d.ErrInvalid
			}
			obj[key] = t.UTC().Format(time.RFC3339Nano)
		}
	}
	if kind == d.Keys {
		if ref, ok := obj["secret_ref"].(map[string]any); ok {
			if loc, ok := ref["locator"].(string); ok {
				if ref["kind"] != "env" || !envNameRegex.MatchString(loc) {
					ref["locator"] = MaskSecret(loc)
				}
			}
		}
	}
	return json.Marshal(obj)
}
func (s *Store) Get(ctx context.Context, tenant string, kind d.Kind, id string) (json.RawMessage, error) {
	if table(kind) == "" {
		return nil, d.ErrInvalid
	}
	db, err := s.manager.DB(ctx)
	if err != nil {
		return nil, err
	}
	var raw []byte
	err = db.Raw("SELECT ("+projection(kind)+")::text FROM "+from(kind)+" WHERE t.tenant_id=? AND t.id=?"+alive(kind), tenant, id).Row().Scan(&raw)
	if err != nil {
		return nil, dbError(err)
	}
	return normalize(kind, raw)
}
func (s *Store) List(ctx context.Context, tenant string, kind d.Kind, q d.ListQuery) ([]json.RawMessage, error) {
	if table(kind) == "" || q.Limit < 1 || q.Limit > 101 {
		return nil, d.ErrInvalid
	}
	db, err := s.manager.DB(ctx)
	if err != nil {
		return nil, err
	}
	column := "updated_at"
	if kind == d.Usages || kind == d.Prices {
		column = "created_at"
	}
	query := "SELECT (" + projection(kind) + ")::text FROM " + from(kind) + " WHERE t.tenant_id=?" + alive(kind)
	args := []any{tenant}
	if q.BeforeID != "" {
		query += " AND (t." + column + ",t.id)<(?::timestamptz,?::uuid)"
		args = append(args, q.BeforeTime, q.BeforeID)
	}
	if q.ParentID != "" {
		if kind != d.Prices && kind != d.Usages {
			return nil, d.ErrInvalid
		}
		query += " AND t.model_id=?"
		args = append(args, q.ParentID)
	}
	if kind == d.Prices && q.ChannelID != "" {
		query += " AND t.channel_id=?"
		args = append(args, q.ChannelID)
	}
	if kind == d.Usages {
		if q.ChannelID != "" {
			query += " AND t.channel_id=?"
			args = append(args, q.ChannelID)
		}
		if q.Status != "" {
			query += " AND t.status=?"
			args = append(args, q.Status)
		}
		if q.DateFrom != "" {
			query += " AND t.business_date>=?::date"
			args = append(args, q.DateFrom)
		}
		if q.DateTo != "" {
			query += " AND t.business_date<=?::date"
			args = append(args, q.DateTo)
		}
	}
	query += " ORDER BY t." + column + " DESC,t.id DESC LIMIT ?"
	args = append(args, q.Limit)
	rows, err := db.Raw(query, args...).Rows()
	if err != nil {
		return nil, dbError(err)
	}
	defer func() { _ = rows.Close() }()
	out := []json.RawMessage{}
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		value, err := normalize(kind, raw)
		if err != nil {
			return nil, err
		}
		out = append(out, value)
	}
	return out, rows.Err()
}
func columns(kind d.Kind) []string {
	switch kind {
	case d.Providers:
		return strings.Fields("code title protocol enabled")
	case d.Models:
		return strings.Fields("provider_id vendor upstream_name title description tags metadata model_type capabilities supported_thinking_efforts supported_service_tiers default_thinking_effort default_service_tier context_window max_output_tokens embedding_dimensions enabled")
	case d.Channels:
		return strings.Fields("provider_id protocol model_id title base_url upstream_model priority weight rpm concurrency enabled")
	case d.Keys:
		return strings.Fields("channel_id title secret_kind secret_locator secret_version encrypted_secret fingerprint weight rpm concurrency enabled health")
	}
	return nil
}
func (s *Store) Put(ctx context.Context, tenant string, kind d.Kind, id string, expected int64, raw json.RawMessage) (json.RawMessage, error) {
	cols := columns(kind)
	if len(cols) == 0 {
		return nil, d.ErrInvalid
	}
	db, err := s.manager.Require(ctx)
	if err != nil {
		return nil, err
	}
	if kind == d.Models {
		obj := map[string]any{}
		if json.Unmarshal(raw, &obj) != nil {
			return nil, d.ErrInvalid
		}
		if v, _ := obj["vendor"].(string); strings.TrimSpace(v) == "" {
			return nil, d.ErrInvalid
		}
		if v, _ := obj["model_type"].(string); !d.IsValidModelType(v) {
			return nil, d.ErrCapability
		}
		if efforts, ok := obj["supported_thinking_efforts"].([]any); !ok || len(efforts) == 0 {
			return nil, d.ErrCapability
		}
		if v, _ := obj["default_thinking_effort"].(string); !d.IsValidThinkingEffort(v) {
			return nil, d.ErrCapability
		}
		if tiers, ok := obj["supported_service_tiers"].([]any); !ok || len(tiers) == 0 {
			return nil, d.ErrCapability
		}
		if v, _ := obj["default_service_tier"].(string); !d.IsValidServiceTier(v) {
			return nil, d.ErrCapability
		}
		if obj["description"] == nil {
			obj["description"] = ""
		}
		if obj["tags"] == nil {
			obj["tags"] = []string{}
		}
		if obj["metadata"] == nil {
			obj["metadata"] = map[string]any{}
		}
		delete(obj, "max_input_tokens")
		raw, _ = json.Marshal(obj)
	}
	if kind == d.Channels {
		obj := map[string]any{}
		if json.Unmarshal(raw, &obj) != nil {
			return nil, d.ErrInvalid
		}
		proto, _ := obj["protocol"].(string)
		if !d.IsValidChannelProtocol(proto) {
			return nil, d.ErrInvalid
		}
		obj["protocol"] = strings.ToLower(strings.TrimSpace(proto))
		raw, _ = json.Marshal(obj)
	}
	var (
		hasKeyModelIDs  bool
		keyModelIDs     []string
		hasKeyProtocols bool
		keyProtocols    []string
	)
	if kind == d.Keys {
		obj := map[string]any{}
		if json.Unmarshal(raw, &obj) != nil {
			return nil, d.ErrInvalid
		}
		ref, ok := obj["secret_ref"].(map[string]any)
		if !ok {
			return nil, d.ErrInvalid
		}
		secretKind, _ := ref["kind"].(string)
		loc, _ := ref["locator"].(string)
		version, _ := ref["version"].(string)
		if err := d.ValidateSecretRef(d.SecretRef{Kind: secretKind, Locator: loc, Version: version}); err != nil {
			return nil, err
		}
		obj["secret_kind"] = secretKind
		obj["secret_locator"] = loc
		obj["secret_version"] = version
		rawProtos, exists := obj["protocols"]
		if !exists || rawProtos == nil {
			return nil, d.ErrInvalid
		}
		arr, ok := rawProtos.([]any)
		if !ok || len(arr) == 0 {
			return nil, d.ErrInvalid
		}
		seenProto := make(map[string]bool, len(arr))
		for _, item := range arr {
			ps, ok := item.(string)
			if !ok {
				return nil, d.ErrInvalid
			}
			normProto := strings.ToLower(strings.TrimSpace(ps))
			if !d.IsValidChannelProtocol(normProto) {
				return nil, d.ErrInvalid
			}
			if !seenProto[normProto] {
				seenProto[normProto] = true
				keyProtocols = append(keyProtocols, normProto)
			}
		}
		if len(keyProtocols) == 0 {
			return nil, d.ErrInvalid
		}
		hasKeyProtocols = true
		if rawMids, exists := obj["model_ids"]; exists {
			hasKeyModelIDs = true
			if rawMids != nil {
				arr, ok := rawMids.([]any)
				if !ok {
					return nil, d.ErrInvalid
				}
				seenMid := make(map[string]bool, len(arr))
				for _, item := range arr {
					mid, ok := item.(string)
					if !ok || strings.TrimSpace(mid) == "" {
						return nil, d.ErrInvalid
					}
					trimmed := strings.TrimSpace(mid)
					if !seenMid[trimmed] {
						seenMid[trimmed] = true
						keyModelIDs = append(keyModelIDs, trimmed)
					}
				}
			}
		}
		delete(obj, "protocol")
		delete(obj, "protocols")
		delete(obj, "model_ids")
		delete(obj, "secret_ref")
		delete(obj, "api_key")
		if _, hasEnc := obj["encrypted_secret"]; !hasEnc {
			obj["encrypted_secret"] = ""
		}
		raw, _ = json.Marshal(obj)
	}
	tbl := table(kind)
	if id == "" {
		id = uuid.NewString()
		query := "INSERT INTO " + tbl + " (id,tenant_id," + strings.Join(cols, ",") + ") SELECT ?::uuid,?::uuid," + strings.Join(cols, ",") + " FROM jsonb_populate_record(NULL::" + tbl + ",?::jsonb)"
		if err = db.Exec(query, id, tenant, string(raw)).Error; err != nil {
			return nil, dbError(err)
		}
	} else {
		setters := []string{}
		for _, col := range cols {
			if kind == d.Keys && col == "encrypted_secret" {
				setters = append(setters, "encrypted_secret=CASE WHEN coalesce(v.encrypted_secret,'')='' THEN t.encrypted_secret ELSE v.encrypted_secret END")
				continue
			}
			setters = append(setters, col+"=v."+col)
		}
		result := db.Exec("UPDATE "+tbl+" t SET "+strings.Join(setters, ",")+",revision=t.revision+1,updated_at=clock_timestamp() FROM jsonb_populate_record(NULL::"+tbl+",?::jsonb) v WHERE t.tenant_id=? AND t.id=? AND t.revision=? AND t.deleted_at IS NULL", string(raw), tenant, id, expected)
		if result.Error != nil {
			return nil, dbError(result.Error)
		}
		if result.RowsAffected != 1 {
			return nil, d.ErrConflict
		}
	}
	if kind == d.Channels {
		if err := syncChannelModels(db, tenant, id, raw); err != nil {
			return nil, dbError(err)
		}
	}
	if kind == d.Keys && hasKeyModelIDs {
		if err := syncKeyModels(db, tenant, id, keyModelIDs); err != nil {
			return nil, dbError(err)
		}
	}
	if kind == d.Keys && hasKeyProtocols {
		if err := syncKeyProtocols(db, tenant, id, keyProtocols); err != nil {
			return nil, dbError(err)
		}
	}
	return s.Get(ctx, tenant, kind, id)
}

func syncKeyProtocols(db *gorm.DB, tenant, keyID string, protocols []string) error {
	if err := db.Exec("DELETE FROM llm_key_protocols WHERE tenant_id = ? AND key_id = ?", tenant, keyID).Error; err != nil {
		return err
	}
	baseTime := time.Now().UTC()
	for i, proto := range protocols {
		createdAt := baseTime.Add(time.Duration(i) * time.Microsecond)
		if err := db.Exec(
			"INSERT INTO llm_key_protocols (tenant_id, key_id, protocol, created_at) VALUES (?::uuid, ?::uuid, ?, ?) ON CONFLICT DO NOTHING",
			tenant, keyID, proto, createdAt,
		).Error; err != nil {
			return err
		}
	}
	return nil
}

func syncKeyModels(db *gorm.DB, tenant, keyID string, modelIDs []string) error {
	if err := db.Exec("DELETE FROM llm_key_models WHERE tenant_id = ? AND key_id = ?", tenant, keyID).Error; err != nil {
		return err
	}
	for _, mid := range modelIDs {
		if err := db.Exec(
			"INSERT INTO llm_key_models (tenant_id, key_id, model_id) VALUES (?::uuid, ?::uuid, ?::uuid) ON CONFLICT DO NOTHING",
			tenant, keyID, mid,
		).Error; err != nil {
			return err
		}
	}
	return nil
}

func syncChannelModels(db *gorm.DB, tenant, channelID string, raw json.RawMessage) error {
	var input struct {
		Protocol      string                       `json:"protocol"`
		ModelID       string                       `json:"model_id"`
		ModelIDs      []string                     `json:"model_ids"`
		Models        []d.ChannelModelBindingInput `json:"models"`
		UpstreamModel string                       `json:"upstream_model"`
		Priority      int64                        `json:"priority"`
		Weight        int64                        `json:"weight"`
		Enabled       bool                         `json:"enabled"`
	}
	if err := json.Unmarshal(raw, &input); err != nil {
		return err
	}
	defaultProto := strings.ToLower(strings.TrimSpace(input.Protocol))

	type modelItem struct {
		modelID       string
		protocol      string
		upstreamModel string
		priority      int64
		weight        int64
		enabled       bool
	}

	targetModels := make([]modelItem, 0)
	seen := make(map[string]bool)
	seenModelID := make(map[string]bool)

	for _, m := range input.Models {
		bindProto := strings.ToLower(strings.TrimSpace(m.Protocol))
		if bindProto == "" {
			bindProto = defaultProto
		}
		dedupKey := m.ModelID + "|" + bindProto
		if m.ModelID != "" && !seen[dedupKey] {
			seen[dedupKey] = true
			seenModelID[m.ModelID] = true
			upModel := m.UpstreamModel
			if upModel == "" {
				upModel = input.UpstreamModel
			}
			p := input.Priority
			if m.Priority != nil {
				p = *m.Priority
			}
			w := input.Weight
			if m.Weight != nil {
				w = *m.Weight
			}
			en := input.Enabled
			if m.Enabled != nil {
				en = *m.Enabled
			}
			targetModels = append(targetModels, modelItem{
				modelID:       m.ModelID,
				protocol:      bindProto,
				upstreamModel: upModel,
				priority:      p,
				weight:        w,
				enabled:       en,
			})
		}
	}

	for _, mid := range input.ModelIDs {
		dedupKey := mid + "|" + defaultProto
		if mid != "" && !seenModelID[mid] && !seen[dedupKey] {
			seen[dedupKey] = true
			seenModelID[mid] = true
			targetModels = append(targetModels, modelItem{
				modelID:       mid,
				protocol:      defaultProto,
				upstreamModel: input.UpstreamModel,
				priority:      input.Priority,
				weight:        input.Weight,
				enabled:       input.Enabled,
			})
		}
	}

	if input.ModelID != "" {
		dedupKey := input.ModelID + "|" + defaultProto
		if !seenModelID[input.ModelID] && !seen[dedupKey] {
			seen[dedupKey] = true
			seenModelID[input.ModelID] = true
			targetModels = append(targetModels, modelItem{
				modelID:       input.ModelID,
				protocol:      defaultProto,
				upstreamModel: input.UpstreamModel,
				priority:      input.Priority,
				weight:        input.Weight,
				enabled:       input.Enabled,
			})
		}
	}

	if len(targetModels) == 0 {
		if input.Models != nil || input.ModelIDs != nil {
			if err := db.Exec("DELETE FROM llm_channel_models WHERE tenant_id = ? AND channel_id = ?", tenant, channelID).Error; err != nil {
				return err
			}
		}
		return nil
	}

	keepKeys := make([]string, 0, len(targetModels))
	for _, tm := range targetModels {
		keepKeys = append(keepKeys, tm.modelID+"|"+tm.protocol)
	}
	if err := db.Exec("DELETE FROM llm_channel_models WHERE tenant_id = ? AND channel_id = ? AND (model_id::text || '|' || COALESCE(protocol, '')) NOT IN (?)", tenant, channelID, keepKeys).Error; err != nil {
		return err
	}

	for _, tm := range targetModels {
		w := tm.weight
		if w < 1 {
			w = 100
		}
		var protoArg any
		if tm.protocol != "" {
			protoArg = tm.protocol
		}
		if err := db.Exec(`
			INSERT INTO llm_channel_models (tenant_id, channel_id, model_id, protocol, upstream_model, priority, weight, enabled, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, clock_timestamp())
			ON CONFLICT (tenant_id, channel_id, model_id, COALESCE(protocol, ''))
			DO UPDATE SET upstream_model = EXCLUDED.upstream_model,
			              priority = EXCLUDED.priority,
			              weight = EXCLUDED.weight,
			              enabled = EXCLUDED.enabled,
			              deleted_at = NULL,
			              updated_at = clock_timestamp()
		`, tenant, channelID, tm.modelID, protoArg, tm.upstreamModel, tm.priority, w, tm.enabled).Error; err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) Delete(ctx context.Context, tenant string, kind d.Kind, id string, expected int64) error {
	if len(columns(kind)) == 0 && kind != d.Policies {
		return d.ErrInvalid
	}
	db, err := s.manager.Require(ctx)
	if err != nil {
		return err
	}
	// Guard immutable versions even if a caller bypasses the Catalog service.
	// This runs in the existing mutation transaction.
	if kind == d.Policies {
		used, err := s.InUse(ctx, tenant, kind, id)
		if err != nil {
			return err
		}
		if used {
			return d.ErrInUse
		}
	}
	execChecked := func(sql string, args ...any) error {
		res := db.Exec(sql, args...)
		if res.Error != nil {
			return dbError(res.Error)
		}
		return nil
	}
	if kind == d.Models {
		for _, stmt := range []struct {
			sql  string
			args []any
		}{
			{"DELETE FROM llm_channel_models WHERE tenant_id=? AND model_id=?", []any{tenant, id}},
			{"DELETE FROM llm_pricing_revisions WHERE tenant_id=? AND model_id=?", []any{tenant, id}},
			{"DELETE FROM llm_keys WHERE tenant_id=? AND channel_id IN (SELECT id FROM llm_channels WHERE tenant_id=? AND model_id=?)", []any{tenant, tenant, id}},
			{"DELETE FROM llm_channels WHERE tenant_id=? AND model_id=?", []any{tenant, id}},
			{"UPDATE llm_task_policies SET current_version_id=NULL WHERE tenant_id=? AND current_version_id IN (SELECT id FROM llm_task_policy_versions WHERE tenant_id=? AND primary_model_id=?)", []any{tenant, tenant, id}},
			{"DELETE FROM llm_task_policy_versions WHERE tenant_id=? AND primary_model_id=?", []any{tenant, id}},
			{"DELETE FROM llm_task_policies WHERE tenant_id=? AND current_version_id IS NULL AND id NOT IN (SELECT policy_id FROM llm_task_policy_versions WHERE tenant_id=?)", []any{tenant, tenant}},
		} {
			if err := execChecked(stmt.sql, stmt.args...); err != nil {
				return err
			}
		}
	} else if kind == d.Channels {
		for _, stmt := range []struct {
			sql  string
			args []any
		}{
			{"DELETE FROM llm_channel_models WHERE tenant_id=? AND channel_id=?", []any{tenant, id}},
			{"DELETE FROM llm_keys WHERE tenant_id=? AND channel_id=?", []any{tenant, id}},
		} {
			if err := execChecked(stmt.sql, stmt.args...); err != nil {
				return err
			}
		}
	} else if kind == d.Providers {
		for _, stmt := range []struct {
			sql  string
			args []any
		}{
			{"DELETE FROM llm_channel_models WHERE tenant_id=? AND channel_id IN (SELECT id FROM llm_channels WHERE tenant_id=? AND provider_id=?)", []any{tenant, tenant, id}},
			{"DELETE FROM llm_keys WHERE tenant_id=? AND channel_id IN (SELECT id FROM llm_channels WHERE tenant_id=? AND provider_id=?)", []any{tenant, tenant, id}},
			{"DELETE FROM llm_channels WHERE tenant_id=? AND provider_id=?", []any{tenant, id}},
			{"DELETE FROM llm_pricing_revisions WHERE tenant_id=? AND model_id IN (SELECT id FROM llm_models WHERE tenant_id=? AND provider_id=?)", []any{tenant, tenant, id}},
			{"UPDATE llm_task_policies SET current_version_id=NULL WHERE tenant_id=? AND current_version_id IN (SELECT v.id FROM llm_task_policy_versions v JOIN llm_models m ON m.tenant_id=v.tenant_id AND m.id=v.primary_model_id WHERE m.tenant_id=? AND m.provider_id=?)", []any{tenant, tenant, id}},
			{"DELETE FROM llm_task_policy_versions WHERE tenant_id=? AND primary_model_id IN (SELECT id FROM llm_models WHERE tenant_id=? AND provider_id=?)", []any{tenant, tenant, id}},
			{"DELETE FROM llm_task_policies WHERE tenant_id=? AND current_version_id IS NULL AND id NOT IN (SELECT policy_id FROM llm_task_policy_versions WHERE tenant_id=?)", []any{tenant, tenant}},
			{"DELETE FROM llm_models WHERE tenant_id=? AND provider_id=?", []any{tenant, id}},
		} {
			if err := execChecked(stmt.sql, stmt.args...); err != nil {
				return err
			}
		}
	} else if kind == d.Policies {
		for _, stmt := range []struct {
			sql  string
			args []any
		}{
			{"UPDATE llm_task_policies SET current_version_id=NULL WHERE tenant_id=? AND id=?", []any{tenant, id}},
			{"DELETE FROM llm_task_policy_versions WHERE tenant_id=? AND policy_id=?", []any{tenant, id}},
		} {
			if err := execChecked(stmt.sql, stmt.args...); err != nil {
				return err
			}
		}
	}
	result := db.Exec("DELETE FROM "+table(kind)+" WHERE tenant_id=? AND id=? AND revision=?", tenant, id, expected)
	if result.Error != nil {
		return dbError(result.Error)
	}
	if result.RowsAffected != 1 {
		return d.ErrConflict
	}
	return nil
}
func (s *Store) InUse(ctx context.Context, tenant string, kind d.Kind, id string) (bool, error) {
	db, err := s.manager.DB(ctx)
	if err != nil {
		return false, err
	}
	if kind == d.Policies {
		// Serialize deletion with CreateRun's FOR SHARE on the policy head.
		// Within Catalog.Delete's UoW this lock remains held until commit.
		var lockedID string
		if err := db.Raw("SELECT id::text FROM llm_task_policies WHERE tenant_id=? AND id=? FOR UPDATE", tenant, id).Row().Scan(&lockedID); err != nil {
			return false, dbError(err)
		}
	}
	var query string
	switch kind {
	case d.Providers:
		query = "SELECT EXISTS(SELECT 1 FROM llm_models WHERE tenant_id=? AND provider_id=?)"
	case d.Models:
		query = "SELECT EXISTS(SELECT 1 FROM llm_channels WHERE tenant_id=? AND model_id=? UNION ALL SELECT 1 FROM llm_task_policies p JOIN llm_task_policy_versions v ON v.tenant_id=p.tenant_id AND v.id=p.current_version_id WHERE p.tenant_id=? AND (v.primary_model_id=? OR ?::uuid=ANY(v.fallback_model_ids)))"
	case d.Channels:
		query = "SELECT EXISTS(SELECT 1 FROM llm_keys WHERE tenant_id=? AND channel_id=?)"
	case d.Keys:
		query = "SELECT EXISTS(SELECT 1 FROM llm_reservations WHERE tenant_id=? AND key_id=? AND status IN ('reserved','dispatched'))"
	case d.Policies:
		// Reference pins live in the LLM-owned ledger that Agent populates
		// through the application boundary; querying Agent-owned private
		// tables here would create a forbidden llm -> agent dependency.
		query = "SELECT EXISTS(SELECT 1 FROM llm_task_policy_versions v " +
			"WHERE v.tenant_id=? AND v.policy_id=? AND (" +
			"EXISTS(SELECT 1 FROM llm_reservations r WHERE r.tenant_id=v.tenant_id AND r.policy_version_id=v.id AND r.status IN ('reserved','dispatched')) " +
			"OR EXISTS(SELECT 1 FROM llm_policy_version_references ref WHERE ref.tenant_id=v.tenant_id AND ref.policy_version_id=v.id)))"
	default:
		return false, d.ErrInvalid
	}
	args := []any{tenant, id}
	if kind == d.Models {
		args = append(args, tenant, id, id)
	}
	var used bool
	err = db.Raw(query, args...).Row().Scan(&used)
	return used, dbError(err)
}
func dbError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) || err.Error() == "sql: no rows in result set" {
		return d.ErrNotFound
	}
	type sqlstate interface{ SQLState() string }
	var state sqlstate
	if errors.As(err, &state) {
		switch state.SQLState() {
		case "23505":
			return d.ErrConflict
		case "23503":
			return d.ErrInUse
		case "23514", "22P02":
			return d.ErrInvalid
		}
	}
	return errors.New("llm: persistence operation failed")
}

func (s *Store) Publish(ctx context.Context, tenant, id string, expected int64, input d.PolicyInput) (d.Policy, error) {
	var out d.Policy
	if !d.ValidPolicyTaskKinds(input.TaskKinds) {
		return out, d.ErrInvalid
	}
	db, err := s.manager.Require(ctx)
	if err != nil {
		return out, err
	}
	version := int64(1)
	if id == "" {
		id = uuid.NewString()
		err = db.Exec("INSERT INTO llm_task_policies(id,tenant_id,task_key,title,enabled) VALUES (?::uuid,?::uuid,?,?,?)", id, tenant, input.TaskKey, input.Title, input.Enabled).Error
		if err != nil {
			return out, dbError(err)
		}
	} else {
		var old d.Policy
		raw, err := s.Get(ctx, tenant, d.Policies, id)
		if err != nil {
			return out, err
		}
		if json.Unmarshal(raw, &old) != nil {
			return out, d.ErrInvalid
		}
		if old.Revision != expected {
			return out, d.ErrConflict
		}
		if old.TaskKey != input.TaskKey {
			return out, d.ErrInvalid
		}
		version = old.Version + 1
		if version > 2147483647 {
			return out, d.ErrInvalid
		}
	}
	versionID := uuid.NewString()
	raw, _ := json.Marshal(input)
	err = db.Exec("INSERT INTO llm_task_policy_versions(id,tenant_id,policy_id,version,primary_model_id,fallback_model_ids,max_output_tokens,temperature,timeout_seconds,max_retries,required_capabilities,output_mode,task_kinds) SELECT ?::uuid,?::uuid,?::uuid,?,primary_model_id,fallback_model_ids,max_output_tokens,temperature,timeout_seconds,max_retries,required_capabilities,output_mode,task_kinds FROM jsonb_populate_record(NULL::llm_task_policy_versions,?::jsonb)", versionID, tenant, id, version, string(raw)).Error
	if err != nil {
		return out, dbError(err)
	}
	rev := expected
	if rev == 0 {
		rev = 1
	}
	next := rev + 1
	if expected == 0 {
		next = 1
	}
	result := db.Exec("UPDATE llm_task_policies SET current_version_id=?::uuid,title=?,enabled=?,revision=?,updated_at=clock_timestamp() WHERE tenant_id=? AND id=? AND revision=? AND deleted_at IS NULL", versionID, input.Title, input.Enabled, next, tenant, id, rev)
	if result.Error != nil {
		return out, dbError(result.Error)
	}
	if result.RowsAffected != 1 {
		return out, d.ErrConflict
	}
	value, err := s.Get(ctx, tenant, d.Policies, id)
	if err != nil {
		return out, err
	}
	err = json.Unmarshal(value, &out)
	return out, err
}
func (s *Store) Price(ctx context.Context, tenant string, input d.PricingInput) (d.Pricing, error) {
	var out d.Pricing
	currency := strings.ToUpper(strings.TrimSpace(input.Currency))
	if currency != "USD" && currency != "CNY" {
		return out, d.ErrInvalid
	}
	compiled, err := billingexpr.Compile(input.ExprSource)
	if err != nil {
		return out, d.ErrInvalid
	}
	if input.InputMicrosPerMillion < 0 || input.InputMicrosPerMillion > d.MaxPrice ||
		input.OutputMicrosPerMillion < 0 || input.OutputMicrosPerMillion > d.MaxPrice ||
		input.CacheMicrosPerMillion < 0 || input.CacheMicrosPerMillion > d.MaxPrice {
		return out, d.ErrInvalid
	}
	db, err := s.manager.Require(ctx)
	if err != nil {
		return out, err
	}
	var channelParam any
	if input.ChannelID != nil {
		if trimmed := strings.TrimSpace(*input.ChannelID); trimmed != "" {
			channelParam = trimmed
		}
	}
	var protocolParam any
	if input.Protocol != nil {
		if trimmed := strings.ToLower(strings.TrimSpace(*input.Protocol)); trimmed != "" {
			if !d.IsValidChannelProtocol(trimmed) {
				return out, d.ErrInvalid
			}
			protocolParam = trimmed
		}
	}
	var current time.Time
	if err = db.Raw("SELECT clock_timestamp()").Row().Scan(&current); err != nil {
		return out, dbError(err)
	}
	effective, err := time.Parse(time.RFC3339Nano, input.EffectiveAt)
	if err != nil || effective.Before(current.Add(-60*time.Second)) {
		return out, d.ErrPricingConflict
	}
	var version int64
	err = db.Raw(`SELECT coalesce(max(version),0)+1
		FROM llm_pricing_revisions
		WHERE tenant_id=? AND model_id=?
		  AND channel_id IS NOT DISTINCT FROM ?::uuid
		  AND protocol IS NOT DISTINCT FROM ?::text`,
		tenant, input.ModelID, channelParam, protocolParam).Row().Scan(&version)
	if err != nil {
		return out, dbError(err)
	}
	if version > 2147483647 {
		return out, d.ErrInvalid
	}
	id := uuid.NewString()
	err = db.Exec(
		`INSERT INTO llm_pricing_revisions(
			id, tenant_id, model_id, channel_id, protocol, version, currency,
			expr_source, compiled_ast_hash,
			input_micros_per_million, output_micros_per_million, cache_micros_per_million,
			effective_at
		) VALUES (?::uuid, ?::uuid, ?::uuid, ?::uuid, ?::text, ?, ?, ?, ?, ?, ?, ?, ?::timestamptz)`,
		id, tenant, input.ModelID, channelParam, protocolParam, version, currency,
		compiled.Source(), compiled.Hash(),
		input.InputMicrosPerMillion, input.OutputMicrosPerMillion, input.CacheMicrosPerMillion,
		effective.UTC().Format(time.RFC3339Nano),
	).Error
	if err != nil {
		return out, dbError(err)
	}
	value, err := s.Get(ctx, tenant, d.Prices, id)
	if err != nil {
		return out, err
	}
	err = json.Unmarshal(value, &out)
	return out, err
}

// SecretBinding is deployment metadata, never a credential value.
type SecretBinding struct {
	ProviderID string      `json:"provider_id"`
	Ref        d.SecretRef `json:"ref"`
}

// Resolve returns an owned byte slice that this adapter clears after use.
type SecretOptions struct {
	Bindings  []SecretBinding
	Endpoints map[string][]string
	Pepper    []byte
	Resolve   func(context.Context, SecretBinding) ([]byte, error)
}
type Secrets struct {
	bindings  map[SecretBinding]bool
	endpoints map[string]map[string]bool
	pepper    []byte
	resolve   func(context.Context, SecretBinding) ([]byte, error)
}

func NewSecrets(o SecretOptions) (*Secrets, error) {
	if o.Resolve == nil {
		return nil, d.ErrSecret
	}
	s := &Secrets{bindings: map[SecretBinding]bool{}, endpoints: map[string]map[string]bool{}, pepper: append([]byte{}, o.Pepper...), resolve: o.Resolve}
	for _, binding := range o.Bindings {
		ref := binding.Ref
		if !scope.ValidID(binding.ProviderID) || d.ValidateSecretRef(ref) != nil {
			return nil, d.ErrSecret
		}
		s.bindings[binding] = true
	}
	for protocol, urls := range o.Endpoints {
		for _, endpoint := range urls {
			u, err := url.Parse(endpoint)
			if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && u.Scheme != "http") {
				return nil, d.ErrInvalid
			}
			if s.endpoints[protocol] == nil {
				s.endpoints[protocol] = map[string]bool{}
			}
			s.endpoints[protocol][endpoint] = true
		}
	}
	return s, nil
}

func isLocalOrPrivateHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if sh, _, err := net.SplitHostPort(h); err == nil {
		h = sh
	}
	if h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]" || strings.HasSuffix(h, ".local") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return ip.IsLoopback() || ip.IsPrivate()
	}
	return false
}

func (s *Secrets) ValidateEndpoint(protocol, endpoint string) error {
	if s == nil {
		return d.ErrInvalid
	}
	if s.endpoints[protocol] != nil && s.endpoints[protocol][endpoint] {
		return nil
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return d.ErrInvalid
	}
	if u.Scheme == "https" || (u.Scheme == "http" && isLocalOrPrivateHost(u.Host)) {
		return nil
	}
	return d.ErrInvalid
}
func (s *Secrets) Fingerprint(ctx context.Context, provider string, ref d.SecretRef) (string, error) {
	binding := SecretBinding{provider, ref}
	if s == nil || len(s.pepper) < 32 || d.ValidateSecretRef(ref) != nil {
		return "", d.ErrSecret
	}
	if !s.bindings[binding] {
		return "", d.ErrSecret
	}
	secret, err := s.resolve(ctx, binding)
	if err != nil || len(secret) == 0 {
		return "", d.ErrSecret
	}
	defer clear(secret)
	mac := hmac.New(sha256.New, s.pepper)
	mac.Write([]byte(provider))
	mac.Write([]byte{0})
	mac.Write(secret)
	return hex.EncodeToString(mac.Sum(nil)), nil
}

// SealSecret encrypts a raw API key for database secret_store persistence.
func (s *Secrets) SealSecret(_ context.Context, provider string, plaintext string) (string, string, error) {
	if s == nil {
		return "", "", d.ErrSecret
	}
	return EncryptKeySecret(provider, plaintext)
}

// WithSecret restricts plaintext to a synchronous driver callback. Drivers must
// enforce TLS and disable redirects. Callback error text is never propagated.
func (s *Secrets) WithSecret(ctx context.Context, provider string, ref d.SecretRef, fn func([]byte) error) error {
	binding := SecretBinding{provider, ref}
	if s == nil || fn == nil || d.ValidateSecretRef(ref) != nil {
		return d.ErrSecret
	}
	if !s.bindings[binding] {
		return d.ErrSecret
	}
	secret, err := s.resolve(ctx, binding)
	if err != nil || len(secret) == 0 {
		return d.ErrSecret
	}
	defer clear(secret)
	return fn(secret)
}
