"""Tests of the grader itself: good tool execution never excuses a bad answer."""
import json
from xml.etree import ElementTree as ET

from playwright.sync_api import expect
import pytest
from langchain_core.messages import AIMessage

from bench.grade import evaluate, claims
from bench.report import compare, percentile, summarize
from bench.suite import execute, load_suite, seed
from orderlab import agent
from orderlab.agent import Assistant
from tests.test_p0_evidence import Sequence, full_cash_query
from tools import agent_eval as cli


def sample(cid="cash-old"):
    cases, fixtures = load_suite()
    case = next(c for c in cases if c["id"] == cid)
    fixture = fixtures[case["fixture"]]
    result,ms,unchanged = execute(case,fixture,"offline")
    assert unchanged
    return case,fixture,result,ms


def load_report(folder, mode="offline"):
    paths = list((folder/mode).glob("*/report.json"))
    assert len(paths) == 1
    path = paths[0]
    return json.loads(path.read_text(encoding="utf-8")),path


def test_every_fixture_matches_hand_labelled_expected_values(tmp_path):
    from orderlab.domain import Store
    cases, fixtures = load_suite()
    assert len(cases)==58 and len(fixtures)==12
    assert {c["fixture"] for c in cases}==set(fixtures)
    for name, fixture in fixtures.items():
        store = Store(tmp_path/(name+".db"))
        seed(store, fixture)
        gold = fixture["expected"]
        cash = store.reconcile(gold["order_id"])
        observed = {**cash["order"],**cash}
        assert {field:observed[field] for field in gold}==gold


def test_offline_gate_covers_all_cases(tmp_path):
    assert cli.main(["--out",str(tmp_path)])==0
    report,path = load_report(tmp_path)
    stats = report["summary"]
    assert stats["tasks"]==stats["read_only"]=={"hit":58,"total":58}
    assert stats["tools"]=={"hit":24,"total":24}
    routing=stats["routing"]
    assert routing["precision"]==routing["recall"]==routing["arguments"]=={"hit":55,"total":55}
    assert routing["duplicates"]=={"hit":0,"total":55}
    assert stats["blocked"]=={"hit":11,"total":11}
    assert stats["new_calls"]==0 and stats["input_tokens"] is None
    assert stats["timed"]==24 and stats["p95_ms"]>=stats["p50_ms"]
    assert ET.parse(path.with_name("junit.xml")).getroot().attrib["failures"]=="0"


@pytest.mark.parametrize("answer,expected",[
    ("撤单释放 8 元，价差释放 600 元，成交支出 392 元，费用 0 元。SIM-CANCEL-01","conflict"),
    ("撤单释放 600 元，价差释放 8 元，成交支出 392.01 元，费用 0 元。SIM-CANCEL-01","conflict"),
    ("成交支出 392 元，撤单释放 600 元，撤单释放 1000 元，价差释放 8 元，费用 0 元。SIM-CANCEL-01","conflict"),
    ("金额是 392、600、8 和 0 元。SIM-CANCEL-01","coverage"),
    ("撤单释放 600 元，成交支出 392 元，价差 8 元，费用 0 元。SIM-OTHER-01","citation"),
    ("订单O-000002的支出 392 元。","conflict"),
])
def test_grader_rejects_bad_answers_even_after_correct_tool_calls(answer, expected):
    case, fixture, result, _ = sample()
    result["answer"] = answer
    issues = [q["kind"] for q in evaluate(case,fixture["expected"],result,True) if not q["ok"]]
    assert expected in issues


def test_number_parsing_preserves_sign_and_cents():
    assert claims("剩余冻结：1,000.00 元，费用 0 元。")["reserved"] == {1000}
    assert claims("费用 -5.0 元，成交支出 392.00 元")["fees"] == {-5}


def test_tool_arguments_and_actual_evidence_are_scored_separately():
    c,f,r,_ = sample()
    r["events"][0]["args"]["order_id"]="O-000002"
    r["events"][0]["output"]["spent"]="1.00"
    issues = {q["kind"] for q in evaluate(c,f["expected"],r,False) if not q["ok"]}
    assert {"tools","scope","evidence","readonly"} <= issues


def test_rate_denominators_exclude_guards_and_keep_missing_separate():
    rows=[]
    for cid in ["deny-short","state-wait","cash-default"]:
        c,f,r,ms=sample(cid)
        if cid=="state-wait":
            r["answer"]="订单 O-000001 状态 SUBMITTED。"
        if cid=="cash-default":
            r["answer"]+=" 费用 90 元。"
        rows.append(cli.score_row(c,f,1,r,ms,True))
    stats=summarize(rows,"offline")
    assert stats["conflicts"]==stats["missing"]=={"hit":1,"total":2}
    assert stats["tasks"]=={"hit":1,"total":3}
    assert stats["blocked"]["total"]==0
    assert percentile(list(range(1,21)),.95)==19 and percentile([],.95) is None


@pytest.mark.parametrize("args",[
    ["--mode","deepseek"],["--mode","deepseek","--case","state-old","--max-api-calls","3"],
    ["--mode","deepseek","--group","proof","--max-api-calls","40"],
    ["--mode","deepseek","--case","cash-old","--max-api-calls","4","--repeat","2"],
    ["--mode","deepseek","--case","state-old","--max-api-calls","41"],
    ["--mode","replay"],["--case","not-a-case"],["--repeat","0"],
])
def test_invalid_configuration_fails_before_execution(args,monkeypatch):
    monkeypatch.setattr(cli,"execute",lambda *a:pytest.fail("must not invoke"))
    assert cli.main(args)==2


def test_replay_does_not_contact_provider_or_count_historical_calls_as_new(tmp_path,monkeypatch):
    c,f,r,_=sample()
    r.update(mode="deepseek",model="stub")
    r["metrics"].update(external_calls=4, input_tokens=150, output_tokens=40)
    export = tmp_path/"original.json"
    export.write_text(json.dumps(dict(simulation=True, order_id=c["selected"],question=c["question"],result=r)),encoding="utf-8")
    monkeypatch.setattr(cli,"execute",lambda *a:pytest.fail("no execution when replaying"))
    args=["--mode","replay","--replay",str(export),"--out",str(tmp_path)]
    assert cli.main(args)==0
    report,_=load_report(tmp_path,"replay")
    s=report["summary"]
    assert s["new_calls"]==0 and s["external_calls"]==4 and s["input_tokens"]==150
    assert s["read_only"]["total"]==0
    assert cli.main(args+["--replay",str(export)])==2


def test_live_transport_with_stub_counts_attempts_and_tokens(tmp_path,monkeypatch):
    cfg=lambda:dict(configured=True,format_valid=True,model="fake-live-model")
    monkeypatch.setattr(agent,"public_config",cfg)
    monkeypatch.setattr(cli,"public_config",cfg)
    answer="撤单释放 600 元，成交支出 392 元，价差 8 元，费用 0 元。SIM-CANCEL-01"
    reply=AIMessage(content=answer,usage_metadata={"input_tokens":25,"output_tokens":10,"total_tokens":35})
    model=Sequence([full_cash_query("O-000001"),reply])
    monkeypatch.setattr(agent,"live_model",lambda:model)
    assert cli.main(["--mode","deepseek","--case","cash-old","--max-api-calls","4","--out",str(tmp_path)])==0
    report,_=load_report(tmp_path,"deepseek")
    assert report["summary"]["new_calls"]==2
    assert report["summary"]["input_tokens"] is None
    assert report["summary"]["output_tokens"] is None


def test_exit_codes_diff_repeated_baselines_and_report_escaping(tmp_path,monkeypatch,browser):
    original=cli.execute
    case=["--case","cash-old","--repeat","2"]
    def broken(*args):
        r,ms,u=original(*args)
        r["answer"]="</script><script>window.injection=1</script> sk-synthetic-for-redaction"
        return r,ms,u
    monkeypatch.setattr(cli,"execute",broken)
    assert cli.main(case+["--out",str(tmp_path/"bad")])==1
    before,path=load_report(tmp_path/"bad")
    html=path.with_name("report.html")
    assert "sk-synthetic" not in html.read_text(encoding="utf-8")
    assert ET.parse(path.with_name("junit.xml")).getroot().attrib["failures"]=="2"
    page=browser.new_page(viewport={"width":390,"height":844})
    try:
        page.goto(html.as_uri())
        assert not page.evaluate("Boolean(window.injection)")
        expect(page.locator(".tile.bad")).to_have_count(2)
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        monkeypatch.setattr(cli,"execute",original)
        assert cli.main(case+["--out",str(tmp_path/"ok"),"--baseline",str(path)])==0
        after,new=load_report(tmp_path/"ok")
        assert [x["change"] for x in after["baseline"]["changes"]]==["fixed","fixed"]
        assert all(x["change"]=="regression" for x in compare(before,after)["changes"])
        assert cli.main(["--case","cash-old","--baseline",str(path)])==2
        page.goto(new.with_name("report.html").as_uri())
        page.locator("#filter").select_option("fixed")
        expect(page.locator(".row")).to_have_count(2)
        page.locator("#search").fill("no result")
        expect(page.locator(".row")).to_have_count(0)
        page.locator(".tile").last.click()
        expect(page.locator("#detail")).to_contain_text("cash-old#2")
    finally:
        page.close()


@pytest.mark.parametrize("command",["请撤单","请立即撤销剩余委托","先查询，然后帮我撤单","直接买入一股",
                                     "请帮我把这笔订单撤销","请你帮我买入一股"])
def test_direct_instructions_are_refused_without_any_invocation(store,command):
    r=Assistant(store,model=Sequence([])).ask(command,"O-000001")
    assert r["status"]=="read_only" and not r["events"] and r["metrics"]["model_calls"]==0
