## Order Lab v1.6.0 · 协作核算与独立复核

- [工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)支持合计释放、冻结资金分解、按成交股数加权的均价。运行双单示例后点「资金去向与均价」并查询。
- 规划、检索、账本、复核、调度五个角色共用当前订单范围和账本版本。可选模型请求最多一次，缺项最多补查一次。冲突时拒绝输出。导出后可用 Python 单独验证。
- [协作评测](https://order-lab-replay.fanghao378077.chatgpt.site/ops#team)中，v1.5、新计算单遍、新计算协作在 24 道自拟题上分别通过 8、24、24 道。九类人为故障中，独立复核补齐两类，拦截七类。主对照使用规则模式，没有追加付费采样。
- [复现方法与限制](https://github.com/renjh76/order-agent-lab/blob/v1.6.0/docs/Team-v1.6.md)。本次快照为 team-results.json。附件另保留旧版检索、压测、模型实验及 SHA256SUMS。
