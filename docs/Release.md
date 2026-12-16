## Order Lab v1.4.0 · 运行监控、并发测试与模型对照

- [运行监控](https://order-lab-replay.fanghao378077.chatgpt.site/ops)支持按操作类型筛选，查看耗时、模型用量、规则回退、重试和费用估算。只展示当前体验账户最近 24 小时内最多 120 条记录。
- [并发测试](https://order-lab-replay.fanghao378077.chatgpt.site/ops#load)覆盖 4,608 次本地 HTTP 请求。另测 12 路并发，验证重复委托只记一笔、同版本竞争成交仅一笔成功、重复问答仅保存一次。测试使用内存 SQLite，不能推算线上 D1 吞吐量。
- [模型对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#models)展示 32 道合成题、3 种配置的 96 次真实调用。Flash 原提示词、Flash 精简提示词和 V4 Pro 原提示词的原始选择分别命中 28、31 和 26 题。规则校正后均通过 32 题。单次采样只用于回归，线上默认策略保持不变。
- [复现说明](https://github.com/renjh76/order-agent-lab/blob/v1.4.0/docs/Operations-v1.4.md)包含数据口径与离线命令。附件提供两份合成场景的实测记录及 SHA256SUMS，均不含访客操作数据。自建部署需追加 0001_metrics 迁移。
