"""Independent tool contract for each positive case. Order of parallel reads is irrelevant."""
from collections import Counter

TOPICS = {"cancel": "SIM-CANCEL-01", "fill": "SIM-FILL-01", "conservation": "SIM-CASH-01"}
LABELS = {"lookup_order":"查订单", "reconcile_cash":"核对账本", "cancel":"撤单规则",
          "fill":"成交规则", "conservation":"守恒规则"}
REASONS = {"required":"必要调用", "optional":"允许补充", "duplicate":"重复读取", "unneeded":"题目不需要",
           "unknown":"未知工具", "arguments":"参数不符", "error":"执行失败", "output":"返回对象不符"}


def validate_policy(case):
    topics = [case["topic"]] if "topic" in case else []
    topics += case.get("also_require", []) + case.get("allow", [])
    if (len(set(topics)) != len(topics) or set(topics) - TOPICS.keys()
            or (topics and (case["status"] != "ok" or "topic" not in case))):
        raise ValueError("规则标注不能重复、缺少主题或指定无效规则 " + case["id"])


def classify(event, order_id):
    """Return normalized identity, parameter validity and an optional blocking error."""
    name, args, out = event["name"], event["args"], event["output"]
    if name == "lookup_rule":
        topic = args.get("topic")
        if not isinstance(topic, str) or topic not in TOPICS or set(args) != {"topic"}:
            return name, False, "arguments"
        key = topic
        matches = out.get("rule_id") == TOPICS[topic]
    elif name in {"lookup_order", "reconcile_cash"}:
        if args != {"order_id": order_id}:
            return name, False, "arguments"
        key = name
        order = out if name == "lookup_order" else out.get("order", {})
        matches = isinstance(order, dict) and order.get("order_id") == order_id
    else:
        return name, False, "unknown"
    if event["ok"] is not True or "error" in out:
        return key, True, "error"
    return key, True, None if matches else "output"


def assess(case, gold, events):
    if case["status"] != "ok":
        return None
    validate_policy(case)
    required = ["lookup_order"]
    if "topic" in case:
        required += [case["topic"], *case.get("also_require", []), "reconcile_cash"]
    optional = case.get("allow", [])
    seen, steps = set(), []
    for event in events:
        key, valid, reason = classify(event, gold["order_id"])
        if reason is None:
            if key in seen:
                reason = "duplicate"
            elif key in required:
                reason = "required"
            elif key in optional:
                reason = "optional"
            else:
                reason = "unneeded"
            seen.add(key)
        steps.append({"key":key, "reason":reason, "args_ok":valid})
    missing = [key for key in required if key not in seen]
    counts = Counter(s["reason"] for s in steps)
    useful = counts["required"] + counts["optional"]
    return {"required":required, "optional":optional, "missing":missing, "steps":steps,
            "correct":not missing and useful == len(events),
            "covered":counts["required"], "useful":useful,
            "valid_args":sum(s["args_ok"] for s in steps), "duplicates":counts["duplicate"]}


def describe(route):
    issues = ["缺少" + LABELS[k] for k in route["missing"]]
    for index, step in enumerate(route["steps"], 1):
        if step["reason"] not in {"optional","required"}:
            issues.append(f"第 {index} 次{REASONS[step['reason']]}")
    return "，".join(issues) or "已完成必要调用，参数和返回对象匹配，未发现重复或无关读取"


def aggregate(routes):
    calls = sum(len(r["steps"]) for r in routes)
    targets = sum(len(r["required"]) for r in routes)
    def metric(field, total):
        return {"hit":sum(r[field] for r in routes),"total":total}
    return {"precision":metric("useful", calls), "recall":metric("covered", targets),
            "arguments":metric("valid_args", calls), "duplicates":metric("duplicates", calls),
            "by_reason":dict(Counter(s["reason"] for r in routes for s in r["steps"]))}


def teaching_examples():
    """Seven controlled traces. They never enter the evaluation denominator."""
    oid = "O-000001"
    lookup = dict(name="lookup_order", args={"order_id":oid}, ok=True, output={"order_id":oid})
    cash = dict(name="reconcile_cash", args={"order_id":oid}, ok=True, output={"order":{"order_id":oid}})
    def rule(topic):
        return dict(name="lookup_rule", args={"topic":topic}, ok=True, output={"rule_id":TOPICS[topic]})
    cancel = rule("cancel")
    case = dict(id="lesson", status="ok", topic="cancel", allow=["conservation"])
    examples = [
        ("正确调用", [lookup, cancel, cash], "查清订单、找到撤单依据，再核对资金。"),
        ("重复查单", [lookup, lookup, cancel, cash], "三个必要步骤都做了，但第二次查同一快照没有增加证据。"),
        ("漏掉对账", [lookup, cancel], "两次调用都合理，但缺少资金流水证据。"),
        ("查错订单", [dict(lookup,args={"order_id":"O-000002"}), cancel, cash], "工具名正确，订单号错误。当前订单的查单步骤仍然缺失。"),
        ("选错规则", [lookup, rule("fill"), cash], "本例要求解释撤单。只查成交规则无法说明撤单释放的依据。"),
        ("补充守恒规则", [lookup, cancel, rule("conservation"), cash], "这里允许补充守恒依据。两次规则检索的主题不同，各自提供有用证据。"),
        ("返回对象不符", [lookup, dict(cancel,output={"rule_id":TOPICS["fill"]}), cash], "传入撤单主题，返回成交规则。参数正确仍需检查工具结果。"),
    ]
    return [dict(title=title, note=note, events=events, route=assess(case,{"order_id":oid},events))
            for title,events,note in examples]
