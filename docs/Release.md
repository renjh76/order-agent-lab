## Order Lab v1.7.0 · 双模型配对实验与多轮追问修复

- [可靠性实测](https://order-lab-replay.fanghao378077.chatgpt.site/ops#reliability)展示 12 道自拟题和 30 次真实请求，包含逐题核验步骤、费用、延迟与故障处理。查看和导出不调用模型。
- v1.6 实测中，Flash、Pro 原始规划各命中 6/12；单遍回放各通过 9/12，补查 K2 后协作各通过 10/12。纯规则协作也通过 10/12。
- v1.7 修复了成交均价追问继承多余状态的情况。修复后的 12/12 来自旧输出离线回放，三道题的模型输入已有变化。
- [实验方法与限制](https://github.com/renjh76/order-agent-lab/blob/v1.7.0/docs/Reliability-v1.7.md) · [复现脚本](https://github.com/renjh76/order-agent-lab/blob/v1.7.0/cloud/bench/reliability.mjs)。附件包括本次实测、离线回归和历史报告，以及 SHA256SUMS。
