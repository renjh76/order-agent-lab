## Order Lab v1.14.0 · 读数异常、重算与安全停止

[试用双单纠错](https://order-lab-replay.fanghao378077.chatgpt.site/#recovery) · [查看配对测试](https://order-lab-replay.fanghao378077.chatgpt.site/ops#recovery) · [设计与复现](https://github.com/renjh76/order-agent-lab/blob/v1.14.0/docs/Recovery-v1.14.md)

- 只读工具缺失时可改查一次同版快照。派生金额错误时按原始成交重新计算，再由流水复核。
- 原始证据矛盾、重复失败、核验中账本变化都会停止回答。保存时检查版本和会话，避免旧结果进入成功记录。
- 工作台和问答追踪显示纠错动作。导出支持独立核验。公开站点的默认模型额度不变，独立 FastAPI 示例保持原流程。
- 在 30 组受控配对试验中，对照组完成 7 组，启用恢复后完成 20 组。13 组可恢复故障全部修复，10 组应停止样本全部拦截。对照组是同版本检测后停止策略，模型响应由本地程序模拟。无新增真实模型实验。

附件 recovery-results.json 为本次对照记录。其余附件包括早期版本的离线与真实模型实验，具体版本见各报告。
