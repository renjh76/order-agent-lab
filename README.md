# Order Lab · 模拟订单核验与只读 AI 助手

**v1.16.0**　Cloudflare Workers · D1 · Python 3.12 · FastAPI · SQLite · LangGraph · LangChain · pytest · Playwright

[**在线体验**](https://order-lab-replay.fanghao378077.chatgpt.site/) · [**运行监控**](https://order-lab-replay.fanghao378077.chatgpt.site/ops) · [**真实模型评测**](https://order-lab-replay.fanghao378077.chatgpt.site/ops#models) · [交易逻辑](orderlab/domain.py) · [只读工具](orderlab/agent.py) · [评测题库](bench/cases.json) · [MIT](LICENSE)

按限价 10 元买入 100 股，冻结 1,000 元。40 股以 9.80 元成交，撤单时只退 600 元。成交支出 392 元，另外 8 元在成交时已经释放。Order Lab 把这笔账落实到逐笔流水，让助手引用证据解释金额，并支持脱离服务独立复算。

## 看过解释后，你能自己算对下一单吗？

[两笔撤单练习](https://order-lab-replay.fanghao378077.chatgpt.site/learn) · [汇总自愿反馈](https://order-lab-replay.fanghao378077.chatgpt.site/learn#report) · [试用与指标说明](docs/Lesson.md)

先算一单，按流水区分成交退回的价差与撤单解冻，再用不同的股数和价格独立复算。两题均由模拟账本构建，不读取访客账户，也不调用模型。参与者可自愿复制结果码，复盘页在本地统计换题表现并导出汇总。此练习检验固定解释下的理解情况，不能用来宣称真实模型的准确率或转化提升。

## v1.16 · 关掉页面后，订单核验还能完成吗？

[试用后台任务](https://order-lab-replay.fanghao378077.chatgpt.site/#queue) · [查看 20 组调度回放](https://order-lab-replay.fanghao378077.chatgpt.site/ops#queue) · [执行协议与复现](docs/Queue-v1.16.md)

试用双单示例，点「提交三项核验」，看到已保存后即可关闭页面。再次使用同一浏览器访问，查看资金去向、成交均价和释放金额。D1 负责保存进度，服务端并行处理最多两项，浏览器只查询状态。原来的「分步核验」仍支持逐批查看依赖。

后台任务只读模拟账本，使用确定性规则。单次后台调度有时间预算，账本变化后等待确认，意外中断可从检查点接管。公网没有常驻轮询进程。20 项测试覆盖并发、优先级、故障、取消与隔离，包含 15 份成功写入的答案，独立校验还排除了 10 份异常回执。

## v1.15 · 核对到一半，订单又成交了怎么办？

[试用分步核验](https://order-lab-replay.fanghao378077.chatgpt.site/#workflow) · [查看 20 项回放](https://order-lab-replay.fanghao378077.chatgpt.site/ops#workflow) · [执行协议与复现](docs/Workflow-v1.15.md)

在工作台运行双单示例，创建任务，点两次「下一步」再刷新。已核对的明细会保留。此时给第二单增加一笔成交，原任务会暂停。选择「按新账本重规划」，可查看每一项的来源版本、哪些结果可以复用，以及为什么账户资金需要重新核对。

分步核验使用确定性规则，浏览器按批请求，D1 保存进度。关闭页面后不再发起新批次。每个模拟账户保留一个任务，最长 30 分钟。20 项隔离测试中，14 项完成核验，6 项按预期停止或失效。未新增真实模型调用。

## v1.14 · 算错一分钱，助手能自己发现吗？

[试用双单纠错](https://order-lab-replay.fanghao378077.chatgpt.site/#recovery) · [查看 30 组对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#recovery) · [设计与复现](docs/Recovery-v1.14.md)

如果模型选错核验项，助手会按问题范围修正计划。若计算草稿把 612 元除以 60 股写成 10.21 元，助手会核对流水、从原始成交重算，再复核 10.20 元。工具返回其他订单的成交或核验中出现新成交时，助手会停止回答。

在同版本配对试验中，13 组可恢复故障全部修复，10 组必须停止的场景全部拦截。使用合成数据和模拟模型响应，纠错未追加模型请求。这组结果不代表线上恢复率。

## v1.13 · 隔了一轮，原来的问题还能按最新成交重算吗？

[试用对话记忆](https://order-lab-replay.fanghao378077.chatgpt.site/#memory) · [查看 41 项回归](https://order-lab-replay.fanghao378077.chatgpt.site/ops#memory) · [设计与验证](docs/Memory-v1.13.md)

先问均价，再问手续费，模拟成交后输入“回到上上问”。当前订单的成交明细决定新答案。条件题会重新判断分支。还可以手动保存常用核验项，下次换单时输入“按我的偏好核对，不看手续费”。

- 同一模拟账户、同一订单组合下，单次读取最近四轮的结构化摘要，每轮独立保留 5 分钟的引用资格。
- 本机偏好需主动保存、主动使用，可随时清除，30 天后失效。只保存核验项目和版本、时间信息。
- 41 个固定场景中，25 次完成核验、13 次澄清、3 次拒绝，均符合预期。CI 对全部 25 份有效导出再做独立复算。这是 Worker 的确定性回归，未使用付费推理。

## v1.12 · 先查条件，再选核验项

[工作台](https://order-lab-replay.fanghao378077.chatgpt.site/#react) · [三组逐题回放](https://order-lab-replay.fanghao378077.chatgpt.site/ops#react) · [设计、复现与限制](docs/React-v1.12.md)

试问“如果有成交，就算成交均价，否则只查当前冻结。”同一问题在不同订单上会走不同路径。R7 展示了摘要探针不可用时模型改查流水的过程。模型只选择受限动作，金额由本地账本复算。

| 10 道定向合成题 | 最终通过 | 模型提议命中 | Flash 请求 | 输入与输出 tokens |
| --- | ---: | ---: | ---: | ---: |
| 本地规则 | 10/10 | — | 0 | 0 |
| 多步 Flash | 10/10 | 9/9 | 17 | 4,108 |
| 混合规划 | 10/10 | 7/7 | 7 | 1,744 |

模型提议按实际请求过模型的题计分，包含固定依赖展开。混合规划相比多步 Flash 少发 10 次请求。题目由开发者设计，每个组合只运行一次，三组共享本地校验。结果支持保留免费默认路径，无法证明模型提升了泛化表现。

## v1.11 · 一句话里问了三件事，助手能答全吗？

[试试复合问答](https://order-lab-replay.fanghao378077.chatgpt.site/#compound) · [逐题对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#composite) · [计算示例与复现](docs/Composite-v1.11.md)

运行双单示例，选择“均价、资金去向与费用”并查询，再点“追加股数与费用”。任务清单会标出本次新增项、从上一问继承的内容和各项计算依据。成交明细按订单复用，金额由账本复算。

24 道新合成题使用同一规则路径对照。旧版严格通过 **15/24**，新版首测 **22/24**。两道失败题都多答了用户排除的内容。修复后同题回放 **24/24**。这组数据只衡量本次定向样本。

## v1.10 · 换一种说法，助手还能核对正确吗？

[查看 32 道新问法](https://order-lab-replay.fanghao378077.chatgpt.site/ops#holdout) · [方法与局限](docs/Holdout-v1.10.md) · [首测原始记录](cloud/bench/holdout-results.json) · [离线回放](cloud/bench/holdout-regression.json)

在提前封存的合成问法上，按需 Flash 首测严格通过 **19/32**。修复跨账户请求、缺少比较对象和多轮追问后，同题回放通过 **26/32**。新增 7 项通过都来自共用逻辑。报告默认展示仍未通过的 6 题，可以对照用户原话、模型规划和最终遗漏项。复核不消耗模型额度。

## v1.9 · 模型超时了，为什么界面显示成功？

[打开 Agent 追踪](https://order-lab-replay.fanghao378077.chatgpt.site/ops#live) · [指标与排查说明](docs/Observability-v1.9.md) · [故障测试](cloud/bench/observability.mjs) · [维护者汇总](cloud/bench/agent-health.mjs)

点击「查看故障演练」，打开 `demo-09`。模型超时后规则接管，独立复核通过，HTTP 仍然是 200。追踪页把业务完成、模型计划有效率和回退分开统计，能从告警查到每个阶段的耗时、用量和复核结果。演练使用 10 条模拟记录，不占模型额度。

运行工作台的双单示例，点「查看本次问答追踪」即可查看自己的记录。页面仅展示当前模拟账户的数据。维护者可另行汇总脱敏的 Worker 事件。

## v1.8 · 哪些问题值得调用模型？

[在线切换四种策略](https://order-lab-replay.fanghao378077.chatgpt.site/ops#routing) · [方法与失败分析](docs/Routing-v1.8.md) · [题库](cloud/bench/route-cases.json) · [逐题结果](cloud/bench/route-results.json) · [离线复现](cloud/bench/routing.mjs)

工作台默认只使用规则。开启模型后，按需 Flash 可直接跳过核验项明确的查询。遇到“多少钱暂时动不了”这类口语问题时，模型帮助选取核验项，账本负责计算。复合口语问题可另选 Pro。按需、固定、自适应和混合模式每问最多请求一次模型。多步 Flash 最多请求三次。导出记录可查看实际路径与回退原因。

用 15 次真实请求回放 12 道自拟题，按需 Flash 与固定 Flash 均通过 11/12，模型调用从 12 次降到 6 次，按峰时费率估算费用低约 49%。允许 Pro 后通过 12/12。差异来自一道把单笔成交支出误判成账户资金核对的题目。仅 3 道题做了双模型对照，尚不能推断线上收益。

## v1.7 · 更换模型和增加复核，哪个更有用？

[看逐题实测](https://order-lab-replay.fanghao378077.chatgpt.site/ops#reliability) · [方法与失败分析](docs/Reliability-v1.7.md) · [提前固定的题目](cloud/bench/reliability-cases.json) · [复跑脚本](cloud/bench/reliability.mjs)

用 12 道合成问题对照 DeepSeek Flash、Pro 与纯规则，另选 3 题重复测试，共 30 次真实调用。两个模型的原始规划均命中 6 道，单遍回放通过 9 道，独立复核补齐 D1 的资金守恒依据后通过 10 道。纯规则加复核同样通过 10 道。两种模型都没有解决追问多带出状态的问题。

修正计算目标与默认步骤的优先级后，规则和两个模型的旧输出在同题回放中均通过 12 道。3 道题的输入已有变化，结果只用于回归。CI 复跑原始采样与修复后的检查，默认不请求外部模型。

## v1.6 · 协作核算与独立复核

在[工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)运行双单示例，点「资金去向与均价」再查询。两笔委托最初冻结 1,600 元，支出 612 元，仍冻结 360 元，释放 628 元。展开轨迹可以看到调度器如何分配任务、补查规则和核验流水。

- 规划、检索、账本、复核、调度五个角色在同一 Worker 中协作。多步模式下规划最多请求三次模型，账本和复核分别从订单汇总与逐笔流水计算。缺项最多补查一次，金额、来源或版本冲突时停止回答。
- [协作评测](https://order-lab-replay.fanghao378077.chatgpt.site/ops#team)中，24 道自拟任务原版通过 8 道，新增计算后的单遍和协作流程均通过 24 道。另测 9 类人为故障，协作流程补齐 2 类并拦截 7 类。主对照采用免费规则模式。
- [实验与局限](docs/Team-v1.6.md) · [分工与复核](cloud/src/team.js) · [编排](cloud/src/planner.js) · [故障注入与同题对照](cloud/bench/team.mjs)

## v1.5 · 问题里有四个主题时，检索漏了什么？

在[工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)运行撤单示例，选择「同时核对四项规则」并查询。展开执行轨迹，可以分开查看检索命中与账本核验时补充的规则。再试「不用说手续费，只想看撤单退款」，观察问题范围如何变化。

[检索对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#retrieval)中，40 道自拟压力题的规则集合完整命中从 20 道提高到 40 道。只放宽返回数量时命中 29 道。另测历史题从 85/88 变为 86/88。压力题用于调试，不代表线上准确率。[实验方法与失败案例](docs/Retrieval-v1.5.md)

## v1.4 · 核对模型选择、运行成本与并发写入

运行双单示例后，在[我的操作](https://order-lab-replay.fanghao378077.chatgpt.site/ops)查看当前账户的请求耗时、规则回退、计划修正、模型用量与预估费用。重复提交时可以核对是否复用了原结果。

- [模型对照](https://order-lab-replay.fanghao378077.chatgpt.site/ops#models)展示 32 道合成题的 96 次真实 API 调用。Flash 原提示词、Flash 精简提示词、V4 Pro 原提示词分别准确选中 28、31、26 题的全部核验项。经过服务端规则校正，三组均通过 32 题。可展开 B07 查看多选如何被纠正。
- [并发测试](https://order-lab-replay.fanghao378077.chatgpt.site/ops#load)覆盖 4,608 次本地 HTTP 请求。另测 12 个相同委托同时提交，验证只记账一次。内存 SQLite 数据不代表公网 D1 容量。
- [复现与限制](docs/Operations-v1.4.md) · [结果采集](cloud/src/telemetry.js) · [离线回放](cloud/bench/matrix.mjs) · [自动发布](.github/workflows/release.yml)

## v1.3 · 让助手同时核对两笔订单

[运行工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)里的「试试双单示例」，确认后工作台会创建两笔模拟订单，助手只负责比较两单的成交支出和剩余冻结。第一单支出 392 元，第二单支出 220 元，前者多 172 元。两单共冻结 360 元。可以展开执行轨迹，逐步核对订单、规则和成交，再导出两单 JSON。

- 依据提问范围选择只读步骤，核验模型计划，必要时修正漏选或多选。账本读取遇到暂时性错误最多重试一次。付费请求不自动重试。
- 只在当前浏览器主动选择的两笔模拟订单之间比较。在 5 分钟内追问“那现在呢？”会沿用话题，按最新账本重算。
- [24 道自拟场景与参考答案](https://order-lab-replay.fanghao378077.chatgpt.site/scenarios)均通过离线规则回归。将 v1.2 留存的 24 条混合检索模型选择交给新版回放，22 条通过。两个分数均来自已知样本，未重新请求模型。

[设计与复现](docs/Agent-v1.3.md) · [规划与执行](cloud/src/planner.js) · [故障模拟](cloud/bench/planning.mjs) · [双单离线复算](tools/verify_export.py)

## v1.2 · 检索更准，答复也会更好吗？

在 48 道预先固定的合成检索题上，TF-IDF 完整命中 34 道，加入词组匹配和意图重排序后命中 48 道。用另外 24 道订单问题逐题对照，每题分别调用两次 DeepSeek Flash。**检索返回规则的题数从 14 道增加到 18 道，最终答复仍各通过 21 道。** 两组都在同样的三道题上失分，包括两道评分有争议的题。

换成更口语化的短问题，重排序首次只命中 9/24。补充口语表达和业务范围检查后，同题回放命中 23/24。这批题参与了修正，不能代表新问题的效果。

[逐题比较](https://order-lab-replay.fanghao378077.chatgpt.site/evaluation) · [实验设计与局限](docs/Agent-v1.2.md) · [48 次调用记录](cloud/bench/paired.json) · [检索实验](cloud/bench/blind.json)

## v1.1 · 从一次多答看模型评测

“两笔各自多少钱成交，返还的差额算在哪里？” 首轮 DeepSeek Flash 实测中，三组配置都额外选择了撤单退款。账本金额正确，答复范围仍然超出了问题。现在助手把成交价差和撤单释放分开处理，分别列出每笔成交的支出。

- **首次实测**　8 道相同的问题，3 组配置，每组 7/8，合计 21/24。实测记录保留原始核验项、答复、耗时与用量。
- **修正后回放**　把同一批原始核验项送入更新后的程序，24/24 通过。回放使用已知的失败样本，不能估计新问题的通过率。
- **检索实验**　26 道开发题选阈值，16 道留出题检验。关键词、TF-IDF、BGE 分别完整命中 6、5、8 道。三组均包含 4 道正确拒答。

[逐题对照和费用](https://order-lab-replay.fanghao378077.chatgpt.site/evaluation/v1-1) · [实验过程与复现](docs/Agent-v1.1.md) · [原始实测记录](cloud/bench/results.json) · [LangGraph 节点](orderlab/workflow.py)

## 在线操作

打开 [模拟交易工作台](https://order-lab-replay.fanghao378077.chatgpt.site/)，点击「运行撤单示例」，或自行提交一笔限价委托、分笔成交，再撤销剩余数量。示例执行真实的模拟账本写入，默认使用免费规则核验。可选 DeepSeek 分析问题。金额和价格由服务端从订单、成交记录、流水复算。下载的 JSON 可交给 `python -m tools.verify_export 文件名.json` 独立检查。

**验证追问**　提交 100 股、限价 10 元的买单，询问“当前状态和剩余冻结金额？”。让 40 股按 9.80 元成交，在 5 分钟内点击“那现在呢？”并查询。助手会沿用上次的核验主题，重新读取账本，剩余冻结金额从 1,000 元变为 600 元。换单后不会沿用原订单的上下文。

[云端实现及使用边界](cloud/README.md) · [旧版回放和故障示例](https://order-lab-replay.fanghao378077.chatgpt.site/replay) · [自动化测试](https://github.com/renjh76/order-agent-lab/actions)

| 运行方式 | 技术与职责 |
| --- | --- |
| 公共工作台 | Worker + D1。匿名浏览器隔离，限额 5 次/访客/日、30 次/全站/日，累计 150 次。 |
| Python 本地服务 | FastAPI + SQLite + LangGraph + LangChain，保留单笔实验界面。双单功能在工作台或本地 Node 服务中体验。在本机运行完整工具调用实验，不要作为多人服务公开。 |
| 静态回放 | 浏览器离线展示固定测试样例，不调用模型。 |

## 其他体验方式

| 目标 | 入口 | 运行条件 |
| --- | --- | --- |
| 看项目和故障案例 | [交互作品页](examples/portfolio.html) | 下载后用浏览器打开，可离线切换 3 组样例、导出 JSON |
| 查看评测依据 | [58 题 Agent 回归](examples/agent-eval.html) · [规则检索实验](examples/rag.html) | 两份独立的本地 HTML 报告 |
| 实际操作模拟账户 | Windows 双击 `体验作品.cmd` | 本机 Python 3.12，首次安装依赖需联网。使用全新临时库，无需密钥 |

源码包解压后先打开 `examples/portfolio.html`。选择“分两次成交”，再点“故障复现”。两次成交的价差分别为 5 元和 3 元。错误版本把原委托金额整笔退回，导致多退 400 元。切到“成交 60 股”，观察差额如何变化。故障注入只用于隔离实验。

## 一笔订单如何被复核

```mermaid
flowchart LR
    A[模拟委托 / 成交 / 撤单] --> B[SQLite 写事务]
    B --> C[订单与逐笔流水]
    C --> D[按订单重建预期流水]
    C --> E[只读工具]
    D --> E
    F[模拟规则] --> E
    E --> G[证据校验与回答]
    G --> H[快照导出与独立复算]
```

**可复现实验**　用 10,000 元初始资金运行 [撤单故障注入](tools/bug_experiment.py)。在隔离环境中关闭守恒校验，误退整笔冻结金额会让余额达到 10,008 元。恢复保护并按剩余冻结额退款后，余额为 9,608 元。

**验证范围**　v0.6.0 曾在 Windows、Python 3.12 和 Edge 下运行 232 项测试，另有 58 道离线行为评测。可在 [Actions](https://github.com/renjh76/order-agent-lab/actions) 查看 Linux 运行结果。评测使用合成订单及固定离线适配器，真实模型效果需单独测量。

## 本地部署

安装 Docker 后，在仓库根目录运行 `docker compose up --build -d`。浏览器访问 [本地模拟器](http://127.0.0.1:8767) 或 [FastAPI 接口文档](http://127.0.0.1:8767/docs)。停止用 `docker compose down`，默认保留名为 labdata 的卷。仅绑定本机，默认全离线，未挂载工作站密钥。需要换端口时只改 compose.yaml 中的宿主端口。

不使用 Docker 时，安装下方依赖后可运行 `python -m uvicorn orderlab.asgi:create_app --factory --host 127.0.0.1 --port 8767`。默认账本是 data/api.db，与原桌面版分开。

建议在新目录中使用 Python 3.12 和锁定依赖。Windows PowerShell 可执行以下命令。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.lock.txt
.\.venv\Scripts\python.exe -m orderlab.showcase --open
```

macOS / Linux 使用 `python3.12 -m venv .venv` 和 `.venv/bin/python`。还可以在独立环境安装打包好的 wheel 并运行 `orderlab-demo --open`。wheel 包含应用、页面与规则，实验和测试脚本随源码提供。

演示服务仅监听 127.0.0.1，自动选择空闲端口。打开时已选中一笔核验完成的订单，可展开证据、新建委托、模拟成交和撤单。Ctrl+C 停止服务并清理临时库。可选参数 `--port 8770 --idle-minutes 180` 固定端口并设置空闲退出。访问相同地址下的 `/api/health` 查看服务版本与模式，`/api/ready` 检查账本与静态文件，异常时返回 503。

**模式边界**　专用演示入口固定离线。另一个入口 `启动演示.cmd` 使用持久库和自动模式，已有模型配置时可能调用 DeepSeek 并产生费用。分享时只发作品页或发布包，切勿打包工作目录、密钥、真实记录或数据库。应用采用单用户本机设计，不能直接将写接口开放给公网。

## 工程设计

- **交易模拟**　`orderlab/domain.py` 使用 Decimal 校验、整数分存储和 SQLite 写事务。请求编号防重放，同编号不同参数返回冲突，换编号重复撤单也不会重复记账。
- **证据核验**　`orderlab/audit.py` 以订单和成交明细重建预期流水，区分账户总额与逐单归属。JSON 包含当时的快照，可核对计算一致性，未提供数字签名。
- **只读助手**　`orderlab/agent.py` 用 LangChain 定义查单、查规则、对账三类工具。交易接口不暴露给模型。助手有调用预算、证据校验与过期提示。离线适配器用于测试，完整应用可选 DeepSeek。
- **测试与评测**　`tests/` 覆盖业务、HTTP、并发、故障和浏览器行为。58 道独立回归题覆盖 6 类任务，使用固定题库与临时账本。通过数不代表线上模型准确率。
- **检索实验**　`orderlab/retrieval.py` 使用 TF-IDF 和 SQLite 对 8 个规则片段排序。26 道开发题用于对比阈值和 Top-K，FastAPI 与公共工作台都把匹配到的规则加入当轮上下文。本地可选经校验的 BGE ONNX 模型。

## 验证与复现

下列命令在源码根目录、已安装锁定依赖的虚拟环境内运行。Windows 浏览器测试默认使用 Edge。其他平台先执行 `python -m playwright install chromium`。

```text
python -m pip check
python -m tools.verify_export examples/cash-demo.json
python -m pytest -q
python -m tools.agent_eval --mode offline --baseline bench/reference/v04.json
python -m tools.bug_experiment
python -m tools.portfolio
```

可将第一条核验命令中的路径换成作品页下载的任一 JSON。校验器使用 Python 标准库。返回码 0 代表账本一致，1 代表数据冲突或格式错误，2 表示证据不足。作品页生成器每次使用临时库，重跑 58 道回归及独立检索实验，刷新静态页面。

详见[使用与实验手册](docs/使用与实验手册.md)和[评测设计](docs/Agent自动化评测.md)。本项目由 AI 辅助开发，所有账户与交易都是模拟数据，不涉及实际券商、交易路由或清算交收。
