# Order Lab v1.11 · 复合意图与任务规划

[体验工作台](https://order-lab-replay.fanghao378077.chatgpt.site/#compound) · [逐题对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#composite) · [首测约定](Composite-protocol.md)

## 用一笔订单理解执行顺序

在模拟账户中以 12 元委托买入 50 股，再分别以 11 元成交 20 股、以 10 元成交 5 股。选择这笔订单，输入“先算实际成交均价，再核对初始冻结款的去向，另查平台服务费。”

| 核验项 | 计算依据 | 预期答案 |
| --- | --- | --- |
| 成交均价 | 两次成交合计 270 元，成交 25 股 | 10.80 元/股 |
| 释放金额 | 已成交部分按限价冻结 300 元，实际支出 270 元，尚未撤单 | 价差释放 30 元，撤单释放 0 元 |
| 初始冻结款去向 | 成交支出、未成交部分和已释放金额 | 600 元 = 270 元 + 300 元 + 30 元 |
| 平台服务费 | 模拟规则 C4 | 0 元 |

任务清单列出 7 项，其中包含计算需要的基础数据。点击“追加股数与费用”后，保留上一问、加入股数并合并重复的费用项，共 8 项。同一次请求对每单只读取一次成交明细。换账户、换订单范围或超过五分钟时，要求先明确核验范围。

## 实现和边界

- [规划器](../cloud/src/compound.js) 根据中文分句、别名与排除指令收集明确要求。依赖图只允许内置的七个核验项与三个派生计算。按依赖顺序展开并去重，若用户排除了计算所需的依据则先澄清。
- [账本与复核](../cloud/src/team.js) 在同一版本的模拟快照上执行。先从订单计算，再由独立逻辑遍历流水核对。模型只可建议只读核验项，不能直接写入金额或交易。已确定的任务可本地完成，按需策略跳过付费请求。
- [回答交付](../cloud/src/planner.js) 检查计划对应的工具、规则、计算与回答片段。缺失片段最多从已核验快照重新生成一次，持续缺失或内容不符则停止。缺项与篡改通过[受控故障注入](../cloud/bench/compound-contract.mjs)验证。若用户的意图从未被识别为任务，交付检查无法凭空发现它。
- [离线导出校验](../tools/verify_export.py) 检查任务、依赖顺序、工具调用、费用和账本计算。历史导出兼容。此检查用于验证数据内部一致性，无法证明记录来源或阻止人为重写整个文件。

## 按同一口径比较

| 24 道新题 | v1.10.0 | v1.11 首测 | 修复后同题回放 |
| --- | ---: | ---: | ---: |
| 并列提问 | 8/10 | 10/10 | 10/10 |
| 派生计算 | 4/6 | 6/6 | 6/6 |
| 排除指令 | 1/3 | 1/3 | 3/3 |
| 追加追问 | 0/2 | 2/2 | 2/2 |
| 澄清和拒绝 | 2/3 | 3/3 | 3/3 |
| 严格通过 | **15/24** | **22/24** | **24/24** |

首测增加 7 道通过，旧版通过的题没有退化。首测中 N2 “不算手续费”仍输出费用，N3 “不限价，只问……”仍输出限价。前者需要区分排除指令与“不算手续费吗？”这类提问。后者里的“不限价”本身有歧义，修复只在后文明确限定查询范围时生效。两题均保留在首测失败记录中。

[意图卡与预先约定](https://github.com/renjh76/order-agent-lab/commit/0605f53) 在先。[封存问法与旧版基线](https://github.com/renjh76/order-agent-lab/commit/12b562a) 后固定[首测实现](https://github.com/renjh76/order-agent-lab/commit/b99b79c)，再保留[首测差异](https://github.com/renjh76/order-agent-lab/commit/9bc688f)。开发者指定意图，独立 DeepSeek V4 Pro 会话一次改写 24 道中文题，输入 512、输出 492 tokens。两个版本均在本地内存账本上禁用模型答题，比较规则规划与消费端代码的变化。样本为定向合成题，部分意图与历史题相似，结论不适用于真实流量或模型能力排名。

[上一批 32 题](../cloud/bench/holdout-current.json) 在本版按需路径通过 32/32，其中 6 道是上轮遗留问题。还检查了 32 份按请求摘要复用的 Flash 返回。该组题已参与开发，单独计分，不与新题合并。

## 复核方法

在仓库根目录使用 Node.js 24 执行下列命令，均不需要密钥。

```sh
cd cloud
node build.mjs
node bench/compound-contract.mjs
node bench/composite-author.mjs
node bench/composite.mjs
node bench/holdout.mjs --replay
node bench/holdout.mjs --current
```

[基线](../cloud/bench/composite-baseline.json)、[首测](../cloud/bench/composite-results.json)和[回放](../cloud/bench/composite-regression.json)使用相同的[题目](../cloud/bench/composite-questions.json)和[评分标准](../cloud/bench/holdout-score.mjs)。当前 CI 校验历史记录摘要、逐题执行当前版本并核对回放结果。首测应使用当时的代码复验，当前版本无法重新获得首次见题的条件。
