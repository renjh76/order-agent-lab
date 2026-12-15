"""Lesson 4 checks scheduling properties, never a machine-specific speed threshold."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event, get_ident

from playwright.sync_api import expect
import pytest

from bench.suite import load_suite, seed
from tools.batch_lesson import LessonAssistant, STRATEGIES, experiment, render


@pytest.fixture
def sample(store):
    cases,fixtures=load_suite()
    c=next(c for c in cases if c["id"]=="cash-recheck")
    seed(store,fixtures[c["fixture"]])
    return c


@pytest.mark.parametrize("plan",STRATEGIES)
def test_same_answer_with_three_round_budget_only_when_combined(store,sample,plan):
    before=store.state()
    with ThreadPoolExecutor(2) as pool:
        a=LessonAssistant(store,sample,plan,pool,{},max_model_calls=3)
        r=a.ask(sample["question"],sample["selected"])
    assert r["metrics"]["model_calls"]==3
    assert r["metrics"]["tool_calls"]==4
    assert r["metrics"]["external_calls"]==0
    assert r["status"]==("budget_exceeded" if plan=="current" else "ok")
    assert store.state()==before


def test_thread_order_and_no_account_tool_on_worker(store,sample):
    # Force the second look-up to finish before the first one. No sleep-based assertions.
    joined=Event()
    finished=[]
    main_thread=get_ident()
    def invoke(call):
        if call["name"]=="reconcile_cash":
            assert get_ident()==main_thread
            return "ledger"
        topic=call["args"]["topic"]
        assert get_ident()!=main_thread
        if topic=="cancel":
            assert joined.wait(5)
        finished.append(topic)
        if topic=="conservation":
            joined.set()
        return topic
    calls=[{"name":"lookup_rule","args":{"topic":t}} for t in ("cancel","conservation")]
    calls.append({"name":"reconcile_cash","args":{"order_id":sample["selected"]}})
    with ThreadPoolExecutor(2) as pool:
        a=LessonAssistant(store,sample,"parallel",pool,{})
        assert list(a._execute_batch(calls,invoke))==["cancel","conservation","ledger"]
    assert finished==["conservation","cancel"]


@pytest.mark.parametrize("budget",[0,1,2,3])
def test_admission_before_execution(store,sample,budget):
    with ThreadPoolExecutor(2) as pool:
        a=LessonAssistant(store,sample,"parallel",pool,{},max_tool_calls=budget)
        r=a.ask(sample["question"],sample["selected"])
    assert r["status"]=="budget_exceeded"
    assert r["error"]["code"]=="TOOL_CALL_LIMIT"
    assert len(r["events"])==budget==r["metrics"]["tool_calls"]
    assert [e["name"] for e in r["events"]]==["lookup_order","lookup_rule","lookup_rule"][:budget]
    assert (a.timing is not None)==(budget==3)


def test_rule_failure_is_not_accepted(store,sample):
    with ThreadPoolExecutor(2) as pool:
        a=LessonAssistant(store,sample,"parallel",pool,{},tool_faults={"lookup_rule":True})
        r=a.ask(sample["question"],sample["selected"])
    assert r["status"]=="tool_error"
    assert [e["ok"] for e in r["events"]]==[True,False,False,True]


def test_interactive_schedule_report(browser,tmp_path):
    d=experiment(local_n=1,slow_n=1)
    p=tmp_path/"batch.html"
    p.write_text(render(d),encoding="utf-8")
    page=browser.new_page(viewport={"width":390,"height":844})
    try:
        page.goto(p.as_uri())
        for mode in ("slow","local"):
            page.locator("#"+mode).click()
            expect(page.locator("#"+mode)).to_have_attribute("aria-pressed","true")
            expect(page.locator(".run")).to_have_count(3)
            expect(page.locator(".bar")).to_have_count(6)
            expect(page.locator("#takeaway")).to_contain_text("1 次并发实验")
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    finally:
        page.close()
