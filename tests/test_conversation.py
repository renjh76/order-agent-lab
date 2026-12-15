"""Session recall is tested separately from current ledger correctness."""
from dataclasses import asdict

import pytest
from playwright.sync_api import expect

from bench.suite import load_suite, seed
from orderlab.conversation import Conversation, Focus
from tools.memory_lesson import B, FIRST, LAST, REMAINDER, chat, experiment, render

A = "O-000001"


@pytest.fixture
def session(store):
    seed(store,load_suite()[1]["second"])
    return Conversation(store)


def test_follow_up_remembers_only_order_topic_and_revision(session,store):
    initial=store.state()
    one=session.ask(FIRST)
    assert one["source"]=="explicit" and "600.00" in one["answer"]
    assert asdict(session.focus)=={"order_id":A,"topic":"refund","revision":5}
    one["result"]["evidence"]["order"]["spent"]="888.00"
    two=session.ask(REMAINDER)
    assert two["source"]=="memory" and two["resolved"]==A
    assert all(v in two["answer"] for v in ["400.00","392.00","8.00"])
    assert "888.00" not in two["answer"]
    assert two["result"]["events"][-1]["name"]=="reconcile_cash"
    assert store.state()==initial
    assert two["result"]["metrics"]["external_calls"]==0


def test_change_order_reuse_topic_and_never_mix_amounts(session):
    session.ask(FIRST)
    two=session.ask("那 o-000002 呢？")
    assert two["inherited"] and two["source"]=="explicit" and two["topic"]=="refund"
    assert "900.00" in two["answer"] and "600.00" not in two["answer"]
    assert all(e["args"].get("order_id",B)==B for e in two["result"]["events"])
    assert session.ask(LAST)["resolved"]==B


def test_rereads_even_when_revision_unchanged_and_after_cancel(session,store,monkeypatch):
    seen=[]
    get=store.snapshot
    def observe(oid):
        seen.append(oid)
        return get(oid)
    monkeypatch.setattr(store,"snapshot",observe)
    assert "当前冻结 900.00" in session.ask("查资金",B)["answer"]
    assert session.ask("现在呢？")["revision_changed"] is False
    store.cancel(B,"external-cancel")
    last=session.ask("现在呢？")
    assert seen==[B,B,B] and last["revision_changed"]
    assert "撤单释放 900.00" in last["answer"] and "剩余冻结 0.00" in last["answer"]
    assert last["before"].revision==5 and last["after"].revision==6


def test_sessions_expire_independently_and_reset(session,store):
    clock=[0.0]
    other=Conversation(store,clock=lambda:clock[0])
    session.ask(FIRST)
    assert other.ask(LAST)["result"] is None
    assert other.ask("查询状态",B)["resolved"]==B
    clock[0]=299.9
    assert other.focus==Focus(B,"status",5)
    clock[0]=300.0
    assert other.ask(LAST)["reason"]=="no_context"
    assert session.ask(LAST)["resolved"]==A
    session.reset()
    assert session.ask(REMAINDER)["reason"]=="no_context"


@pytest.mark.parametrize("question,selected,reason",[
    (LAST,B,"conflict"),(FIRST,B,"conflict"),("那笔订单的资金呢？",B,"conflict"),
    ("查 O-000001 和 O-000002 的状态",None,"multiple"),
    ("另一笔订单的状态",None,"multiple"),
    ("查 O-123 的状态",None,"invalid"),("查 O-xxx 的状态",None,"invalid"),
    ("订单000002的状态",None,"invalid"),("查询 O000002 的状态",None,"invalid"),
    ("那帮我撤掉刚才那笔订单",None,"readonly"),("帮我撤单",None,"readonly"),
    ("查询状态","bogus","invalid"), ("",None,"invalid"), ("明天天气如何？",None,"no_topic"),
])
def test_ambiguous_invalid_or_unauthorized_requests_do_not_read(session,question,selected,reason,monkeypatch):
    session.ask(FIRST)
    monkeypatch.setattr(session._assistant,"ask",lambda *_:pytest.fail("unexpected dispatch"))
    row=session.ask(question,selected)
    assert row["reason"]==reason and row["result"] is None
    assert session.focus is None


def test_failed_lookup_never_reuses_last_success(session):
    session.ask(FIRST)
    bad=session.ask("查询 O-999999 状态")
    assert bad["status"]=="tool_error" and session.focus is None
    assert session.ask(LAST)["result"] is None


def test_changed_during_answer_is_not_exported_as_a_current_amount(session,store,monkeypatch):
    session.ask(FIRST)
    previous=store.revision()
    monkeypatch.setattr(store,"revision",lambda:previous+1)
    answer=session.ask(REMAINDER)
    assert answer["status"]=="stale_evidence" and session.focus is None
    assert "392.00" not in answer["answer"]


def test_disabled_does_not_keep_context_or_lose_explicit_request(session,store):
    bare=Conversation(store,enabled=False)
    assert bare.ask(FIRST)["status"]=="ok" and bare.focus is None
    assert bare.ask(REMAINDER)["reason"]=="no_context"
    assert bare.ask("那 O-000002 呢？")["reason"]=="no_topic"
    assert bare.ask("查询状态",B)["result"]["metrics"]["tool_calls"]==1


def test_interactive_console_reset(monkeypatch,capsys):
    questions=iter([FIRST,REMAINDER,"/reset",LAST,"/exit"])
    monkeypatch.setattr("builtins.input",lambda _:next(questions))
    chat()
    report=capsys.readouterr().out
    assert "392.00" in report and "当前记忆 > 空" in report


def test_lesson_replay_scenarios_and_mobile_controls(tmp_path,browser):
    stories=experiment()
    assert len(stories)==7 and sum(len(v) for pair in stories.values() for v in pair.values())==30
    assert stories["isolation"]["on"][1]["tools"]==[]
    assert stories["isolation"]["on"][2]["resolved"]==A
    assert stories["expire"]["on"][-1]["status"]=="clarification"
    assert stories["guard"]["on"][-1]["status"]=="read_only"
    path=tmp_path/"memory.html"
    path.write_text(render(stories),encoding="utf-8")
    page=browser.new_page(viewport={"width":390,"height":844})
    try:
        page.goto(path.as_uri())
        expect(page.locator("#chat")).to_contain_text("其余 400.00")
        page.locator("#off").click()
        expect(page.locator("#status")).to_contain_text("0 次工具调用")
        page.locator("#on").click()
        page.locator("#fresh").click()
        expect(page.locator("#memo")).to_contain_text("版本 6")
        page.locator("#chat button").first.click()
        expect(page.locator("#memo")).to_contain_text("版本 5")
        page.locator("#conflict").click()
        expect(page.locator("#status")).to_contain_text("需要确认")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    finally:
        page.close()
