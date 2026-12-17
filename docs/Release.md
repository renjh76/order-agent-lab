## Order Lab v1.11.0 · 复合意图与动态任务规划

[打开工作台](https://order-lab-replay.fanghao378077.chatgpt.site/#compound) · [查看逐题结果](https://order-lab-replay.fanghao378077.chatgpt.site/ops#composite) · [评测方法](https://github.com/renjh76/order-agent-lab/blob/v1.11.0/docs/Composite-v1.11.md)

- 一次核验成交均价、初始冻结款去向和费用。任务清单显示每项依据、需要的前置数据以及从上轮继承的内容。
- 支持同账户、同订单范围内的追加追问。缺失回答片段最多本地补全一次，复核失败时停止输出。导出记录支持离线校验任务依赖。
- 24 道定向合成题的规则路径对照中，旧版通过 15 道，新版首次通过 22 道，随后修复两项排除指令并在同题回放中通过 24 道。旧版 32 道回归题单列。
- 附件包含复合问题题卡、问法、旧版基线、首测、回放和旧题本版回归记录。可使用 SHA256SUMS 核验。
