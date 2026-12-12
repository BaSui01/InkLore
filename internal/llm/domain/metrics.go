package domain

// ChannelBreakerSnapshot 是按渠道聚合的熔断快照（供 /metrics 与诊断接口抓取）。
//
// 默认错误仅作用于「模型 + 渠道 + 密钥」（OpenModels），只有在密钥欠费/鉴权拒绝
// （OpenKeys）或整个 BaseURL 网络/网关不可达（BaseURLOpen）时才扩大熔断范围。
type ChannelBreakerSnapshot struct {
	TenantID string `json:"tenant_id,omitempty"`
	Channel  string
	// Keys 是该渠道已登记熔断状态的密钥数；OpenKeys 是当前整把密钥不可用的数量。
	Keys       int
	OpenKeys   int
	TripsTotal uint64
	// Scope 标示当前生效的最高熔断作用域：closed / model_key / key / base_url / mixed。
	Scope       string `json:"scope,omitempty"`
	OpenModels  int    `json:"open_models,omitempty"`
	BaseURL     string `json:"base_url,omitempty"`
	BaseURLOpen bool   `json:"base_url_open,omitempty"`
}
