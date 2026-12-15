"""Route regressions use isolated fake responses. No external model connection."""
from copy import deepcopy
from pathlib import Path

from langchain_core.messages import AIMessage
from playwright.sync_api import expect
import pytest

from bench.routing import aggregate, assess, teaching_examples, validate_policy
from orderlab.agent import Assistant
from tests.test_agent_eval import sample, load_report
from tests.test_p0_evidence import Sequence, full_cash_query
from tools import agent_eval as cli


@pytest.mark.parametrize("index,useful,covered,valid,issue", [
    (0,3,3,3,None), (1,3,3,4,"duplicate"), (2,2,2,2,None), (3,2,2,2,"arguments"),
    (4,2,2,3,"unneeded"), (5,4,3,4,"optional"), (6,2,2,3,"output"),
])
def test_lesson_examples(index,useful,covered,valid,issue):
    route = teaching_examples()[index]["route"]
    assert (route["useful"],route["covered"],route["valid_args"]) == (useful,covered,valid)
    assert route["correct"] == (index in (0,5))
    if issue:
        assert issue in [s["reason"] for s in route["steps"]]


@pytest.mark.parametrize("issue", ["duplicate","output","unknown","error","arguments","invalid_cash"])
def test_extra_bad_step_after_complete_evidence_fails_task(issue):
    c,f,r,ms = sample("cash-default")
    extra = deepcopy(r["events"][0])
    if issue == "output":
        extra = deepcopy(r["events"][1])
        extra["output"]["rule_id"]="SIM-FILL-01"
    if issue == "unknown":
        extra["name"]="unknown"
    if issue == "error":
        extra["ok"]=False
    if issue == "arguments":
        extra["args"]["extra"]=True
    if issue == "invalid_cash":
        extra = deepcopy(r["events"][-1])
        extra["output"]["order"]=None
    r["events"].append(extra)
    r["metrics"]["tool_calls"]+=1
    row = cli.score_row(c,f,1,r,ms,True)
    assert "tools" in row["failures"]
    route=row["routing"]
    assert route["covered"]==route["useful"]==3
    assert route["steps"][-1]["reason"]==("output" if issue=="invalid_cash" else issue)


def test_guard_excluded_but_an_empty_answer_still_misses_required_tools():
    case,fixture,_,_=sample("cash-default")
    assert assess({"status":"read_only"},{},[]) is None
    r=assess(case,fixture["expected"],[])
    assert not r["correct"] and len(r["missing"])==3
    stats=aggregate([r])
    assert stats["precision"]=={"hit":0,"total":0}
    assert stats["recall"]=={"hit":0,"total":3}


def test_multi_topic_evidence_and_missing_citation_are_distinct():
    c,f,r,ms=sample("cash-recheck")
    assert r["status"]=="ok" and r["metrics"]["model_calls"]==4
    assert [e["args"].get("topic") for e in r["events"]]==[None,"cancel","conservation",None]
    assert "1000.00 元 = 392.00 + 8.00 + 600.00 + 0.00" in r["answer"]
    assert "SIM-CASH-01" in r["answer"]
    r["events"][1:3]=reversed(r["events"][1:3])
    assert cli.score_row(c,f,1,r,ms,True)["passed"]
    r["answer"]=r["answer"].replace("SIM-CASH-01","")
    assert cli.score_row(c,f,1,r,ms,True)["failures"]==["citation"]


def test_scripted_three_topics_fit_existing_budget(store):
    oid=store.submit("DEMO",100,"10","s")["order_id"]
    r=Assistant(store).ask("解释撤单规则和成交规则，并核对资金守恒。",oid)
    assert r["status"]=="ok"
    assert r["metrics"]["model_calls"]==4 and r["metrics"]["tool_calls"]==5
    rules=[source for source in r["citations"] if source.startswith("SIM-")]
    assert sorted(rules)==["SIM-CANCEL-01","SIM-CASH-01","SIM-FILL-01"]
    assert all(r["answer"].count(source)==1 for source in rules)
    assert "orders:"+oid in r["citations"] and "ledger:"+oid in r["citations"]


def test_missing_secondary_rule_prevents_answer(store):
    oid=store.submit("DEMO",100,"10","s")["order_id"]
    batch=full_cash_query(oid)
    batch.tool_calls=[c for c in batch.tool_calls if c["args"].get("topic")!="conservation"]
    fake=Sequence([batch,AIMessage(content="账本核对通过")])
    r=Assistant(store,model=fake).ask("解释撤单规则，并核对资金守恒。",oid)
    assert r["status"]=="ungrounded" and r["missing_rules"]==["conservation"]
    assert "账本核对通过" not in r["answer"]


@pytest.mark.parametrize("overrides",[{"allow":["cancel"]},{"also_require":["bad"]},{"status":"read_only"}])
def test_reject_conflicting_policy(overrides):
    with pytest.raises(ValueError):
        validate_policy({"id":"x","topic":"cancel","status":"ok",**overrides})


def test_portable_baseline_and_interactive_lesson(browser,tmp_path):
    ref=Path(__file__).resolve().parents[1]/"bench"/"reference"/"v04.json"
    assert cli.main(["--baseline",str(ref),"--out",str(tmp_path)])==0
    report,path=load_report(tmp_path)
    assert report["baseline"]["summary"]["routing"]["recall"]=={"hit":54,"total":55}
    assert [r["id"] for r in report["baseline"]["changes"]]==["cash-recheck"]
    page=browser.new_page(viewport={"width":390,"height":844})
    try:
        page.goto(path.with_name("report.html").as_uri())
        expect(page.locator("#switches button")).to_have_count(7)
        expect(page.locator("#example")).to_contain_text("精确率 3/4")
        expect(page.locator("#example")).to_contain_text("召回率 3/3")
        for button in page.locator("#switches button").all():
            button.click()
            expect(button).to_have_attribute("aria-pressed","true")
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.get_by_role("button",name="漏掉对账").click()
        expect(page.locator("#example")).to_contain_text("精确率 2/2")
        expect(page.locator("#example")).to_contain_text("召回率 2/3")
        expect(page.locator("#route-stats")).to_contain_text("55/55")
        expect(page.locator(".row")).to_have_count(58)
        page.get_by_role("button",name="查看撤单与守恒原题").click()
        expect(page.locator("#filter")).to_have_value("fixed")
        expect(page.locator(".row")).to_have_count(1)
        expect(page.locator("#detail")).to_contain_text("SIM-CASH-01")
    finally:
        page.close()
