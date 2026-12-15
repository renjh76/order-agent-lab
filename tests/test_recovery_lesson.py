"""Regression checks on the bounded offline exercise, including its stop conditions."""
from copy import deepcopy

from playwright.sync_api import expect
import pytest

from bench.suite import load_suite, seed
from orderlab.agent import Assistant
from tools.recovery_lesson import RecoveryLab, experiment, propose, render, verified


@pytest.fixture(scope="module")
def traces():
    return experiment()


@pytest.mark.parametrize("fault,action,tool,args",[
    ("timeout","retry","reconcile_cash",{"order_id":"O-000001"}),
    ("argument","correct","lookup_rule",{"topic":"cancel"}),
    ("wrong_tool","supplement","lookup_rule",{"topic":"cancel"}),
    ("wrong_topic","supplement","lookup_rule",{"topic":"cancel"}),
])
def test_only_one_targeted_repair(traces,fault,action,tool,args):
    baseline, repaired, tight = (traces[fault][s] for s in ("off","on","tight"))
    assert baseline["status"] == tight["status"] != "ok"
    assert tight["decision"]=="budget" and tight["rounds"]==3
    assert baseline["events"]==tight["events"]==repaired["events"][:4]
    assert (repaired["status"],repaired["rounds"],repaired["calls"])==("ok",4,5)
    assert repaired["decision"]==action
    last=repaired["events"][-1]
    assert (last["turn"],last["name"],last["args"],last["ok"])==(3,tool,args,True)
    assert len({e["id"] for e in repaired["events"]})==5
    assert "392.00 + 8.00 + 600.00 + 0.00" in repaired["answer"]
    assert {"SIM-CASH-01","SIM-CANCEL-01"} <= set(
        e["output"].get("rule_id") for e in repaired["events"] if e["ok"])
    if fault in ("timeout","argument","wrong_tool"):
        assert repaired["issues"]==["tools"]


def test_correcting_arguments_differs_from_repeating_the_request(traces):
    arg = traces["argument"]["on"]["events"]
    assert arg[1]["args"]=={"topic":"refund"} and arg[1]["output"]["error"]["code"]=="INVALID_TOOL_ARGUMENTS"
    timeout=traces["timeout"]["on"]["events"]
    assert timeout[-1]["args"]==timeout[-2]["args"]
    assert timeout[-2]["output"]["error"]["code"]=="TOOL_TIMEOUT"
    assert all(e["ok"] for e in traces["wrong_tool"]["off"]["events"])


def test_no_retry_over_scope_and_no_success_after_two_timeouts(traces):
    scope=traces["scope"]["on"]
    assert (scope["calls"],scope["decision"])==(4,"none")
    assert scope["events"][-1]["output"]["error"]["code"]=="ORDER_SCOPE_MISMATCH"
    persistent=traces["persistent"]["on"]
    assert (persistent["calls"],persistent["rounds"])==(5,4)
    assert [e["ok"] for e in persistent["events"]]==[True,True,True,False,False]
    for run in [scope,persistent]:
        assert run["status"]=="tool_error" and "600" not in run["answer"]
    assert all(r["calls"]==4 and r["status"]=="ok" for r in traces["clean"].values())


def test_a_success_flag_alone_cannot_resolve_a_failure(traces,store):
    events=deepcopy(traces["timeout"]["on"]["events"])
    policy=("O-000001",("cancel","conservation"))
    assert verified(events,*policy)
    assert Assistant(store)._has_unresolved_error(events)
    events[-1]["output"]["checks"]["cash_drift"]="1.00"
    assert not verified(events,*policy)
    events[-1]=deepcopy(events[0])
    assert not verified(events,*policy)
    events=deepcopy(traces["argument"]["on"]["events"])
    events[-1]["output"]["rule_id"]="SIM-FILL-01"
    assert not verified(events,*policy)
    events[1]["output"]["error"]["code"]="UNKNOWN_TOOL"
    assert propose(events[:4],*policy) is None


def test_no_dispatch_if_tool_budget_is_used_up(store):
    cases,fixtures=load_suite()
    case=next(c for c in cases if c["id"]=="cash-recheck")
    seed(store,fixtures[case["fixture"]])
    a=RecoveryLab(store,case,"timeout",limit=4)
    result=a.ask(case["question"],case["selected"])
    assert len(result["events"])==4 and result["status"]=="tool_error"
    assert a.model.decision=="budget"


def test_browser_can_compare_same_fault_with_and_without_repair(tmp_path,browser,traces):
    path=tmp_path/"lesson.html"
    path.write_text(render(traces),encoding="utf-8")
    page=browser.new_page(viewport={"width":390,"height":844})
    try:
        page.goto(path.as_uri())
        page.locator("#argument").click()
        expect(page.locator("#result")).to_contain_text("把 refund 改为 cancel")
        page.locator("#off").click()
        expect(page.locator("#trace")).not_to_contain_text("lookup_rule(cancel)")
        page.locator("#tight").click()
        expect(page.locator("#result")).to_contain_text("只剩最后一轮")
        page.locator("#on").click()
        page.locator("#persistent").click()
        expect(page.locator("#result")).to_contain_text("已重试一次")
        page.locator("#scope").click()
        expect(page.locator("#result")).to_contain_text("不自动改订单号")
        page.locator("#raw summary").click()
        expect(page.locator("#raw pre")).to_contain_text("ORDER_SCOPE_MISMATCH")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    finally:
        page.close()
