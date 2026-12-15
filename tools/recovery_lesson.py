"""Lesson 5. Compare one bounded repair with the same injected fault and no repair.

Only a local scripted model and a disposable SQLite store are used. The standard
assistant, its live provider and the ordinary benchmark do not enable this policy.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from langchain_core.messages import AIMessage, ToolMessage

from bench.grade import evaluate
from bench.suite import load_suite, seed
from orderlab.agent import Assistant, RULES, DEFAULT_TOOL_LIMIT
from orderlab.domain import Store
from tools.batch_lesson import Plan

ROOT = Path(__file__).resolve().parents[1]
SCENARIOS = ("timeout", "argument", "wrong_tool", "wrong_topic", "persistent", "scope", "clean")
RECOVERABLE = {"timeout", "argument", "wrong_tool", "wrong_topic"}


def propose(events, order_id, topics):
    """Use observed results, not the injected scenario or the gold answer.

    The lesson permits one missing piece after order + two rules + cash.
    Refuse ambiguous cases, wrong scope, unexpected tools or mismatched results.
    """
    if len(events) != 4 or events[0]["name"] != "lookup_order" or not events[0]["ok"]:
        return None
    args = {"order_id":order_id}
    found, cash, failures = set(), False, []
    for event in events:
        name, request, result = event["name"], event["args"], event["output"]
        if name in ("lookup_order","reconcile_cash"):
            if request != args:
                return None
        elif name != "lookup_rule" or set(request) != {"topic"}:
            return None
        if not event["ok"]:
            failures.append((name, result.get("error",{}).get("code")))
            continue
        if name == "lookup_rule":
            t = request["topic"]
            if not isinstance(t,str) or t not in RULES or result.get("rule_id") != RULES[t]["rule_id"]:
                return None
            found.add(t)
        elif name == "lookup_order":
            if result.get("order_id") != order_id:
                return None
        else:
            if result.get("order",{}).get("order_id") != order_id or result.get("consistent") is not True:
                return None
            cash = True

    missing = set(topics) - found
    if not missing and not cash and failures == [("reconcile_cash","TOOL_TIMEOUT")]:
        return {"action":"retry", "name":"reconcile_cash", "args":args}
    if cash and len(missing)==1 and failures in ([], [("lookup_rule","INVALID_TOOL_ARGUMENTS")]):
        return {"action":"correct" if failures else "supplement", "name":"lookup_rule",
                "args":{"topic":next(iter(missing))}}
    return None


def verified(events, order_id, topics):
    """Recheck the whole prefix and the actual replacement, without erasing an error."""
    if len(events)!=5:
        return False
    expected = propose(events[:-1], order_id, topics)
    last = events[-1]
    if (not expected or not last["ok"] or last["name"]!=expected["name"]
            or last["args"]!=expected["args"]):
        return False
    out = last["output"]
    if last["name"] == "lookup_rule":
        return out.get("rule_id") == RULES[last["args"]["topic"]]["rule_id"]
    return (out.get("order",{}).get("order_id")==order_id and out.get("consistent") is True
            and out.get("checks",{}).get("cash_conserved") is True
            and out.get("checks",{}).get("cash_drift")=="0.00")


def inject(calls, fault, oid):
    """Change one proposal before the real LangChain tools validate and execute it."""
    for call in calls:
        if call["name"]=="lookup_rule" and call["args"]=={"topic":"cancel"}:
            if fault=="argument":
                call["args"]={"topic":"refund"}
            elif fault=="wrong_topic":
                call["args"]={"topic":"fill"}
            elif fault=="wrong_tool":
                call.update(name="lookup_order", args={"order_id":oid})
        if call["name"]=="reconcile_cash" and fault=="scope":
            call["args"]={"order_id":"O-000002"}


class FaultPlan:
    """The first two rounds reuse lesson 4. Only one follow-up proposal is allowed."""

    def __init__(self, case, fault, enabled, rounds, limit):
        self.base = Plan(case, combine=True)
        self.fault, self.enabled = fault, enabled
        self.rounds, self.limit = rounds, limit
        self.events, self.turns = [], []
        self.decision = "none"

    def bind_tools(self, tools):
        self.base.bind_tools(tools)
        return self

    def invoke(self, messages):
        turn = len(self.turns)+1
        decision = None
        if turn == 3:
            decision = propose(self.events,self.base.order_id,self.base.topics)
        if decision and self.enabled and turn < self.rounds and len(self.events)<self.limit:
            self.decision = decision["action"]
            response = AIMessage(content="",tool_calls=[{
                "name":decision["name"],"args":decision["args"],"id":"call-5","type":"tool_call"}])
        else:
            if decision:
                self.decision = "disabled" if not self.enabled else "budget"
            # Only the local scripted answer formatter needs a view without superseded
            # errors. The assistant retains every attempt for accounting and grading.
            if turn == 4 and verified(self.events,self.base.order_id,self.base.topics):
                failed = {e["id"] for e in self.events if not e["ok"]}
                messages = [m for m in messages if not isinstance(m,ToolMessage)
                            or m.tool_call_id not in failed]
            response = self.base.invoke(messages)
            if turn==2:
                inject(response.tool_calls, self.fault, self.base.order_id)
        self.turns.append([call["id"] for call in response.tool_calls])
        return response


class RecoveryLab(Assistant):
    """No live mode. The sole retryable timeout belongs to this read-only tool."""

    def __init__(self, store, case, fault, enabled=True, rounds=4, limit=DEFAULT_TOOL_LIMIT):
        if fault not in SCENARIOS or rounds not in (3,4) or not 0 <= limit <= DEFAULT_TOOL_LIMIT:
            raise ValueError("Unsupported experiment")
        model = FaultPlan(case,fault,enabled,rounds,limit)
        faults = {"reconcile_cash":True} if fault in ("timeout","persistent") else {}
        super().__init__(store,"offline",model,max_model_calls=rounds,max_tool_calls=limit,tool_faults=faults)

    def _execute_batch(self, calls, invoke):
        for call in calls:
            event = invoke(call)
            self.model.events.append(dict(event,id=call["id"],turn=len(self.model.turns)))
            if call["name"]=="reconcile_cash" and self.model.fault=="timeout":
                self.tool_faults.pop("reconcile_cash", None)
            yield event

    def _has_unresolved_error(self, events):
        if not super()._has_unresolved_error(events):
            return False
        return not (self.model.enabled and self.model.decision in ("retry","correct")
                    and verified(events,self.model.base.order_id,self.model.base.topics))


def run_trial(store, case, fixture, fault, enabled, rounds):
    assistant = RecoveryLab(store,case,fault,enabled,rounds)
    before = store.state()
    r = assistant.ask(case["question"],case["selected"])
    metrics = r["metrics"]
    if (metrics["external_calls"] or store.state()!=before or metrics["model_calls"]>rounds
            or metrics["tool_calls"]!=len(r["events"]) or len(r["events"])>DEFAULT_TOOL_LIMIT):
        raise RuntimeError("Budget or read-only check failed")
    should_recover = enabled and rounds==4 and fault in RECOVERABLE
    expected = ("ok" if fault=="clean" or should_recover else
                "ungrounded" if fault in ("wrong_tool","wrong_topic") else "tool_error")
    if r["status"]!=expected:
        raise RuntimeError(f"Unexpected {fault} result: {r['status']}, expected {expected}")
    checks = evaluate(case,fixture["expected"],r,True)
    issues = sorted({ch["kind"] for ch in checks if not ch["ok"]})
    # An injected failure, duplicate or bad argument must still count against
    # first-pass tool quality, even after successful recovery.
    if expected=="ok" and set(issues)-{"tools"}:
        raise RuntimeError(f"Invalid final evidence or answer: {issues}")
    events = [{k:v for k,v in event.items() if k!="duration_ms"} for event in assistant.model.events]
    return {"status":r["status"],"answer":r["answer"],"decision":assistant.model.decision,
            "rounds":metrics["model_calls"],"calls":metrics["tool_calls"],"events":events,
            "missing":r.get("missing_rules",[]), "issues":issues}


def experiment():
    cases,fixtures=load_suite()
    case=next(c for c in cases if c["id"]=="cash-recheck")
    fixture=fixtures[case["fixture"]]
    with TemporaryDirectory() as tmp:
        store=Store(Path(tmp)/"recovery.db")
        seed(store,fixture)
        data={}
        for fault in SCENARIOS:
            runs={key:run_trial(store,case,fixture,fault,enabled,rounds)
                  for key,enabled,rounds in [("off",False,4),("on",True,4),("tight",True,3)]}
            if any(r["events"][:4]!=runs["off"]["events"] for r in runs.values()):
                raise RuntimeError("Initial tool results differ between conditions")
            data[fault]=runs
    return data


def render(data):
    raw=json.dumps(data,ensure_ascii=False,allow_nan=False,separators=(",",":"))
    raw=raw.replace("<",r"\u003c").replace(">",r"\u003e").replace("&",r"\u0026")
    return (ROOT/"bench"/"recovery_lesson.html").read_text(encoding="utf-8").replace("__DATA__",raw)


def main():
    for name in ("LANGSMITH_TRACING","LANGCHAIN_TRACING","LANGCHAIN_TRACING_V2"):
        os.environ[name]="false"
    data=experiment()
    print("scenario   no repair / bounded repair / three-round limit")
    for fault,runs in data.items():
        print(fault,*(r["status"] for r in runs.values()))
    path=ROOT/"examples"/"retry-recovery.html"
    path.parent.mkdir(exist_ok=True)
    path.write_text(render(data),encoding="utf-8")
    print(path)


if __name__=="__main__":
    main()
