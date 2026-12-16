# Order Lab · 公共模拟工作台

[访问工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)　·　[回放 v0.6.0 的固定样例](https://order-lab-replay.fanghao378077.chatgpt.site/replay)

### v1.6 协作核算

[协作评测](https://order-lab-replay.fanghao378077.chatgpt.site/ops#team)展示常规任务和交接故障两组结果。构建后使用 `node bench/team.mjs` 验证，默认不会请求真实模型。[实验说明](../docs/Team-v1.6.md)

### v1.5 按需检索

[检索对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#retrieval)对比三种检索配置。执行 `node build.mjs` 后运行 `node bench/scope.mjs --inspect` 可以查看检索选项、计划与补充依据。此项使用独立内存账本与模拟接口。[方法及局限](../docs/Retrieval-v1.5.md)

### v1.4 运行监控

[我的操作](https://order-lab-replay.fanghao378077.chatgpt.site/ops)展示当前账户最近 24 小时内最多 120 条指标。部署时按顺序应用 drizzle 目录下的 0000 与 0001 迁移。已有 0000 时仅追加 0001。使用 Node 24 执行 `npm test` 可以离线验证监控、并发写入与 96 条真实模型记录。[复现步骤、付费限制及测量边界](../docs/Operations-v1.4.md)

### 请求链路

- 浏览器生成一个随机体验凭证，保存在当前浏览器的站点存储。服务端按凭证摘要划分模拟账本。同一浏览器的不同标签页共享账户。请勿分享凭证或输入真实交易信息。
- 每笔委托、成交或撤单都必须带请求编号和账本版本。重复请求核对指纹后返回原订单编号与最新账户快照。新写入用版本条件更新处理并发。余额以分保存，每笔变动后分别重算订单与账户。针对单次短时体验，每个账户上限 100 条流水、60 次问答，界面列出最近 12 条问答。
- 账本从首次委托起有效 24 小时。过期后停止返回，后续流量触发清理。重置删除该账户的订单与问答，不退还模型额度。浏览器存储清除后无法找回账户。
- 规则核验完全在服务端执行。开启模型后，把问题、模拟订单状态、上一轮相关核验项和本轮命中的规则发给 DeepSeek，模型返回白名单内的核验项。服务端按只读订单、规则与资金核对结果组装答复。云端限定一次模型请求，本机 LangChain 多轮实验单独评测。模型超时、无效计划、预算用尽时显示原因并回退。
- 北京时间每日限额按匿名凭证与可用的网络标识共同约束。共用出口的访客可能共用限制。每人每天 5 次、全站每天 30 次、累计 150 次，通过 D1 单条条件插入先占额度，失败的尝试也会占用。历史回看和示例不触发模型。保留匿名计数以实现总量封顶，跨日清理访客及网络摘要。
- 只接收模拟数据，不支持真实资金、真实下单、托管或清算。JSON 供独立核算，不提供签名或来源证明。

### 双单比较与恢复

点击「试试双单示例」或手动选择对比订单。服务端按同一版账本检查两单，每单核对一次资金，账户余额只展示一次。选中两单后，只有相同主单、对比订单和访客的成功记录能被追问引用。变更范围后需重新发问。

[场景题和参考答案](https://order-lab-replay.fanghao378077.chatgpt.site/scenarios) · [执行逻辑及测试说明](../docs/Agent-v1.3.md)

### 多轮与评测

当提问需要上下文时，Worker 根据当前访客、订单号和前一条成功问答编号查找 5 分钟内的核验项。历史金额不传入模型。重新读取当前版本的订单、成交与资金明细，展示检索结果和补充规则。选择历史记录时可查看旧版快照。

[模型评测](https://order-lab-replay.fanghao378077.chatgpt.site/evaluation) 在构建时读取固定的合成订单实验记录。查看页面、运行测试和回放不发起真实模型请求。详见[混合检索与同题对照](../docs/Agent-v1.2.md)和[首轮实验](https://order-lab-replay.fanghao378077.chatgpt.site/evaluation/v1-1)。

### 本地复现

在 cloud 目录下使用 Node.js 24，内置 SQLite 适配器使用临时内存数据库，无需密钥。运行以下命令，打开终端输出的本地网址。

```sh
npm test
npm start
```

从仓库根目录运行下列命令，独立复算工作台输出的 JSON。

```sh
cd cloud
node build.mjs
node check.mjs ../snapshot.json
cd ..
python -m tools.verify_export snapshot.json
```

生产构建使用 Worker ESM 入口 dist/server/index.js，绑定 D1 名为 DB，部署前按顺序应用 drizzle 中的 SQL。托管项目标识不入库。可选服务端密钥 DEEPSEEK_API_KEY 只配置在托管平台，未配置时仅开放规则核验。GitHub Actions 做构建和回归，站点发布独立执行。
