## Order Lab v1.5.0 · 按需检索与证据追踪

- [工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)新增「同时核对四项规则」。按提问选择最多四条规则，区分检索命中与核验补充，识别明确排除的话题。
- [检索对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#retrieval)展示 40 道合成压力题。原版、仅放宽上限和按需检索分别完整命中 20、29、40 道。历史回归通过 86/88，三主题顺序验证通过 112/112。分组包含相似题和已知题，结果仅衡量规则选择。
- [复现说明与限制](https://github.com/renjh76/order-agent-lab/blob/v1.5.0/docs/Retrieval-v1.5.md)记录仍未命中的历史问题和调试过程。本版没有追加付费模型采样。
- 附件 scope-results.json 是本轮检索快照。load-results.json 与 matrix-results.json 保留 v1.4 的本地压测和模型实验，另附 SHA256SUMS。
