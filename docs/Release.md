## Order Lab v1.16.0 · 异步核验与后台调度

[试用后台任务](https://order-lab-replay.fanghao378077.chatgpt.site/#queue) · [查看 20 组调度回放](https://order-lab-replay.fanghao378077.chatgpt.site/ops#queue) · [执行协议与复现](https://github.com/renjh76/order-agent-lab/blob/v1.16.0/docs/Queue-v1.16.md)

- 新增单项提交与三项批量核验。提交成功后由 Worker 推进任务，关闭页面不影响已获得的后台执行时间。支持优先处理、暂停、继续、取消及按新账本重规划。
- 每账户最多 4 项活动任务、2 项并发。原子领取、8 秒租约、版本检查与事务提交共同防止旧执行器覆盖新结果。进度在 D1 保存，模型预算保持不变。
- 本次 queue-results.json 覆盖 20 组隔离调度测试。15 份完成记录通过独立核验，10 份异常回执均被拒绝。其他附件沿用各自实验版本。
- 仅云端 Worker 和配套本地演示新增后台任务。采用本地规则，不调用付费模型。公网依靠提交和后续请求触发调度，未配置常驻定时巡检。
