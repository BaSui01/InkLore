package domain

// ChannelBreakerSnapshot 是按渠道聚合的密钥级熔断快照（供 /metrics 抓取，INK-056）。
type ChannelBreakerSnapshot struct {
	Channel string
	// Keys 是该渠道已登记熔断状态的密钥数；OpenKeys 是当前处于 Open 的数量。
	Keys       int
	OpenKeys   int
	TripsTotal uint64
}
