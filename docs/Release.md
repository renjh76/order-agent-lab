## Order Lab v1.9.0 · Agent 追踪与运行监控

- 从[工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)的问答结果进入[单次追踪](https://order-lab-replay.fanghao378077.chatgpt.site/ops#live)，查看模型规划、账本复算、独立复核和结果保存耗时。
- 按当前账户统计业务完成、模型计划有效率、P95、已知费用和接管情况。读取失败时保留上一次快照，后台暂停刷新。
- 新增 10 条合成故障演练记录和维护者日志汇总命令。附件 trace-demo.json 来自模拟时钟与预设返回，与真实模型实验分开。查看与导出均不消耗模型额度。
- [指标与排查说明](https://github.com/renjh76/order-agent-lab/blob/v1.9.0/docs/Observability-v1.9.md) · [离线验证](https://github.com/renjh76/order-agent-lab/blob/v1.9.0/cloud/bench/observability.mjs) · [既有路由对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#routing)
