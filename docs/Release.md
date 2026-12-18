## Order Lab v1.15.0 · 分步核验与断点续跑

[试用分步核验](https://order-lab-replay.fanghao378077.chatgpt.site/#workflow) · [查看 20 项回放](https://order-lab-replay.fanghao378077.chatgpt.site/ops#workflow) · [执行协议与复现](https://github.com/renjh76/order-agent-lab/blob/v1.15.0/docs/Workflow-v1.15.md)

- 工作台展示前置依赖、当前批次、证据版本和恢复状态。支持暂停、刷新续跑、取消和逐批推进。
- 账本发生变化时暂停。确认重新规划后，保留未受影响的订单结果，重新核验账户资金和最终答案。两个窗口同时操作时，仅有一个可以提交同一检查点。
- 20 个受控场景中，14 个完成，6 个按预期停止或失效。Python 独立复核 14 份完成记录并拒绝 12 份异常修改。报告见 workflow-results.json，其他附件保留各自原版的实验条件。
- 本次只扩展云端 Worker 的规则执行路径。每账户保留一个任务，最长 30 分钟，关闭页面后不再自动推进。普通问答、付费额度和独立 FastAPI 示例保持原流程。未新增真实模型实验。
