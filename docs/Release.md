## Order Lab v1.8.0 · 按需调用模型与逐题成本对照

- [工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)默认使用规则。开启模型后可选按需 Flash、复合问题可用 Pro 或固定 Flash。每次查询至多一次模型请求，导出可核对选路和回退原因。
- [路由实验](https://order-lab-replay.fanghao378077.chatgpt.site/ops#routing)展示 12 道自拟题的逐题结果。复用 15 次真实请求回放，固定 Flash 和按需 Flash 均通过 11/12，调用从 12 次降至 6 次，按峰时费率估算费用降低约 49%。允许使用 Pro 的策略通过 12/12，只有 3 道题做了双模型对照。
- [实验方法与失败分析](https://github.com/renjh76/order-agent-lab/blob/v1.8.0/docs/Routing-v1.8.md) · [离线复现](https://github.com/renjh76/order-agent-lab/blob/v1.8.0/cloud/bench/routing.mjs)。附件含本次路由报告、历史报告和 SHA256SUMS。费用及通过率仅适用于本轮样本。
