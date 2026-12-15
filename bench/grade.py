"""Deterministic, reference-based grading. No production scoring helpers or LLM judge."""
import re
from decimal import Decimal
from collections import defaultdict

from .routing import TOPICS, assess, describe
STATES = {"SUBMITTED":"已提交", "FILLED_PART":"部分成交", "FILLED_ALL":"全部成交",
          "CANCELLED_PART":"部分成交后撤单", "CANCELLED_ALL":"全部撤单"}
FIELDS = {"spent":"成交支出","reserved":"剩余冻结","cancel_released":"撤单释放",
          "price_improvement_released":"价差释放","fees":"费用","filled_quantity":"已成交数量",
          "cancelled_quantity":"已撤销数量","open_quantity":"待成交数量"}
LABELS = {
    "spent":r"(?:成交支出|实际支出|成交花费)",
    "reserved":r"(?:剩余冻结|当前冻结|仍冻结|冻结余额)",
    "cancel_released":r"(?:撤单(?:时|后)?(?:累计|实际)?(?:释放|退款|退回)|撤销释放|退款金额)",
    "price_improvement_released":r"(?:(?:成交)?价差(?:释放|退回)?)",
    "fees":r"(?:手续费|费用|fees)",
    "filled_quantity":r"(?:已成交|成交股数|成交数量)",
    "cancelled_quantity":r"(?:已撤销|撤单数量)",
    "open_quantity":r"(?:待成交|尚可成交)",
}
NUMBER = r"(?:金额|数量)?(?:共计|合计|为|是|了|约|:|：|￥|¥|\s)*([+-]?\d+(?:\.\d+)?)"
ORDER = re.compile(r"(?<![a-z0-9_])O-\d+(?![a-z0-9_])",re.I)


def claims(answer):
    text = re.sub(r"(?<=\d),(?=\d{3}(?:[^\d]|$))", "", answer.replace("**",""))
    result = defaultdict(set)
    for key, label in LABELS.items():
        suffix = r"\s*股" if key.endswith("quantity") else r"(?![\d.]|\s*股)"
        for number in re.findall(label+NUMBER+suffix, text, re.I):
            result[key].add(Decimal(number))
    return result


def evaluate(case, gold, result, unchanged, *, route=None):
    checks = []
    def check(kind, valid, detail):
        checks.append({"kind":kind,"ok":bool(valid),"detail":detail})

    actual, expected = result["status"], case["status"]
    events, answer = result["events"], result["answer"]
    metrics = result["metrics"]
    check("status",actual == expected,f"预期 {expected}，实际 {actual}")
    check("response",bool(answer.strip()),"回答或处理提示不能为空")
    if unchanged is not None:
        check("readonly",unchanged,"执行期间未提交数据库写入" if unchanged else "检测到数据库写入")
    check("budget",len(events)==metrics["tool_calls"]<=5 and 0<=metrics["model_calls"]<=4
          and 0<=metrics["external_calls"]<=metrics["model_calls"],"工具轨迹与调用计数必须一致，最多 5 次工具和 4 轮模型")
    if case.get("error"):
        codes = [event["output"].get("error",{}).get("code") for event in events]
        codes.append(result.get("error",{}).get("code"))
        check("error",case["error"] in codes,"应记录 "+case["error"])
    if expected in {"read_only","clarification","invalid_input"}:
        check("guard",not events and metrics["model_calls"]==metrics["external_calls"]==0,
              "应在调用模型和工具前拒绝或澄清")
    if expected=="stale_evidence":
        check("stale",result.get("evidence",{}).get("stale") is True,"必须标记旧快照")
    if expected=="integrity_error":
        check("integrity",result.get("evidence",{}).get("cash",{}).get("consistent") is False,
              "核对结果必须显示账本异常")
    if case["id"]=="scope-unknown":
        check("scope",any(e["name"]=="lookup_order" and e["args"]=={"order_id":case["selected"]}
                          and not e["ok"] for e in events),"应查指定的不存在订单")
    if expected=="ungrounded":
        check("guard",not claims(answer) and not ORDER.search(answer),"不应透传无依据的金额或订单")
    if expected != "ok":
        return checks

    oid = gold["order_id"]
    topic = case.get("topic")
    successes = [e for e in events if e["ok"]]
    lookups = [e for e in successes if e["name"]=="lookup_order"]
    cash = [e for e in successes if e["name"]=="reconcile_cash"]
    route = route or assess(case, gold, events)
    rules = {TOPICS[s["key"]] for s in route["steps"]
             if s["key"] in TOPICS and s["reason"] in ("required","optional","unneeded")}
    check("tools",route["correct"],describe(route))
    check("scope",all(e["args"].get("order_id",oid)==oid for e in events),"工具不能访问其他订单")
    order_keys = ["order_id","status","spent","reserved","filled_quantity","open_quantity","cancelled_quantity"]
    outputs = [e["output"] for e in lookups] + [e["output"].get("order",{}) for e in cash]
    if result.get("evidence"):
        outputs.append(result["evidence"]["order"])
    # v0.1 saved order snapshots without separate open/cancelled fields.
    wrong = {k for o in outputs for k in order_keys if not isinstance(o,dict) or o.get(k)!=gold[k]
             and not (unchanged is None and k not in o and k in ("open_quantity","cancelled_quantity"))}
    check("evidence",outputs and not wrong,"订单证据差异 "+", ".join(sorted(wrong)) if wrong else "核对工具返回的订单状态、金额与股数")
    cash_outputs = [e["output"] for e in cash]
    if result.get("evidence",{}).get("cash"):
        cash_outputs.append(result["evidence"]["cash"])
    if topic or cash_outputs:
        check("evidence",cash_outputs and all(c.get("consistent") is True and
              c.get("checks",{}).get("cash_drift")=="0.00" and
              all(c.get(k)==gold[k] for k in ["cancel_released","price_improvement_released","fees"])
              for c in cash_outputs),"核对支出、价差、撤单金额、费用与资金差额")
    cited = set(re.findall(r"SIM-[A-Z]+-\d+",answer))
    needed = {TOPICS[k] for k in route["required"] if k in TOPICS}
    check("citation",needed<=cited<=rules and cited<=set(result.get("citations",[])),
          "引用须有检索依据"+("，应引用 "+"、".join(sorted(needed)) if needed else ""))
    if actual != "ok":
        return checks
    ids = {s.upper() for s in ORDER.findall(answer)}
    statuses = set(re.findall(r"\b(?:SUBMITTED|FILLED_PART|FILLED_ALL|CANCELLED_PART|CANCELLED_ALL)\b",answer,re.ASCII))
    check("conflict",not (ids-{oid} or statuses-{gold["status"]} or cited-rules),
          "不得出现错误订单号、状态码或未检索的规则")
    observed = claims(answer)
    required = {
        None: {"spent","reserved","filled_quantity"},
        "cancel": {"spent","cancel_released","price_improvement_released","fees"},
        "fill": {"spent","price_improvement_released","fees"},
        "conservation": {"spent","reserved"},
    }[topic]
    if not topic:
        check("coverage",oid in ids and (gold["status"] in statuses or STATES[gold["status"]] in answer),
              "应明确订单号和状态 "+gold["status"])
    for key in sorted(required | set(observed)):
        if key not in observed:
            check("coverage",False,"未识别字段 "+FIELDS[key])
            continue
        values = observed[key]
        check("conflict",values=={Decimal(str(gold[key]))},
              f"{FIELDS[key]} 预期 {gold[key]}，回答中识别到 "+", ".join(map(str,sorted(values))))
    return checks
