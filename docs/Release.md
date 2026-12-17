## Order Lab v1.12.0 · 条件规划与受限工具调用

[工作台](https://order-lab-replay.fanghao378077.chatgpt.site/#react) · [三组逐题对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#react) · [评测与复现](https://github.com/renjh76/order-agent-lab/blob/v1.12.0/docs/React-v1.12.md)

- 单笔订单支持按是否有成交、是否已撤单和当前是否有冻结选择查询分支。短时追问会重新检查最新快照。
- 选用多步 Flash 时，模型可以选择检查条件、在模拟摘要故障时改查流水，再提议核验项。混合规划先在本地查条件。默认使用本地规则。
- 每次模型请求独立检查额度，验证模型动作和用量。工作台显示执行过程，监控按请求统计有效步骤、耗时及未知用量。离线导出支持复算分支条件。
- 10 道自建合成题，三组均通过 10 道。本地规则、多步 Flash、混合规划分别请求模型 0、17、7 次。样本有限，未观察到准确率优势。
- 附件新增 react-deck.json 和 react-results.json，包含题卡、脱敏动作与逐题计数。可用 SHA256SUMS 核验。
