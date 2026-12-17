## Order Lab v1.13.0 · 对话记忆与核验偏好

[体验对话记忆](https://order-lab-replay.fanghao378077.chatgpt.site/#memory) · [查看 41 个场景](https://order-lab-replay.fanghao378077.chatgpt.site/ops#memory) · [方法与限制](https://github.com/renjh76/order-agent-lab/blob/v1.13.0/docs/Memory-v1.13.md)

- 支持回到同一订单范围内最近四轮的任意一问。每轮有五分钟引用窗口，条件题重新判断，金额重新计算。
- 勾选常用核验项并保存后，可在当前浏览器主动调用。支持临时增减项目、覆盖偏好和清除。30 天到期。
- 41 项固定场景测试全部符合预期，包括 25 次有效核验、13 次澄清、3 次拒绝。全程未请求付费模型。独立 Python 校验器复算全部 25 份有效导出。
- 补充测试脚本在 5 种订单状态下遍历全部 1,023 种非空偏好组合，共 5,115 组，独立于 41 项对话回归计数。
- 附件新增 memory-results.json。使用 SHA256SUMS 可核验所有公开实验文件。
