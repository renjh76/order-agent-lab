## Order Lab v1.10.0 · Agent 留出评测与追问修复

[逐题对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#holdout) · [评测说明与复现](https://github.com/renjh76/order-agent-lab/blob/v1.10.0/docs/Holdout-v1.10.md) · [运行监控](https://order-lab-replay.fanghao378077.chatgpt.site/ops#live)

- 32 条首次使用的合成问法，按需 Flash 首测严格通过 19/32。修复后同题离线回放通过 26/32，仍有 6 条单项或复合问题未通过。两个分数分开展示，均不能直接推算线上准确率。
- 追问沿用同账户、同订单范围内的有效上下文，并依据最新成交复算。缺少比较对象时先澄清，查询其他账户时拒绝。
- 预选 8 题各采样 3 次，6 题原始规划一致，5 题每次都严格通过。查看逐题报告及离线复核不调用模型。
- 新增 holdout-deck、holdout-questions、holdout-results、holdout-regression 四份 JSON，分别保存意图与评分要求、独立改写的问法、首测与复测结果、修复后回放结果。下载后可按 SHA256SUMS 校验。
