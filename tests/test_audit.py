"""Regression cases for matching the right money to the right order."""
import json
from urllib.request import urlopen

import pytest
from langchain_core.messages import AIMessage

from orderlab.agent import Assistant
from orderlab.domain import DomainError
from tests.test_http import post
from tests.test_p0_evidence import Sequence, call, full_cash_query
from tools.verify_export import MissingEvidence, main, verify


def sample(store):
    oid = store.submit("FIRST", 100, "10", "s")["order_id"]
    store.fill(oid, 10, "9.50", "f1")
    store.fill(oid, 30, "9.90", "f2")
    store.cancel(oid, "c")
    return oid


def test_swapped_ledger_fails_even_when_account_balances(store):
    first = store.submit("FIRST", 100, "10", "a")["order_id"]
    store.submit("OTHER", 40, "10", "b")
    with store._connection() as c:
        c.execute("UPDATE ledger SET order_id=3-order_id")
    before = store.state()
    checks = before["checks"]
    assert checks["cash_conserved"] and checks["ledger_matches"]
    assert checks["cash_drift"] == "0.00" and not checks["order_ledger_matches"]
    assert Assistant(store).ask("核对资金", first)["status"] == "integrity_error"
    with pytest.raises(DomainError) as error:
        store.cancel(first, "c")
    assert error.value.code == "INVARIANT_VIOLATION" and store.state() == before


def test_one_cent_shift_within_an_order_is_detected(store):
    oid = sample(store)
    with store._connection() as c:
        c.execute("""UPDATE ledger SET available_delta=available_delta+
                     CASE WHEN id=2 THEN 1 ELSE -1 END WHERE id IN (2,3)""")
    checks = store.reconcile(oid)["checks"]
    assert checks["cash_conserved"] and checks["ledger_matches"] and not checks["order_ledger_matches"]


@pytest.mark.parametrize("sql", [
    "UPDATE orders SET status='SUBMITTED'",
    "UPDATE fills SET price_cents=1100",
    "UPDATE fills SET quantity=0",
    "UPDATE ledger SET event='CANCEL' WHERE event='FILL'",
])
def test_invalid_state_or_entries_do_not_pass(store, sql):
    oid = store.submit("FIRST", 100, "10", "s")["order_id"]
    store.fill(oid, 40, "9.80", "f")
    with store._connection() as c:
        c.execute(sql)
    assert not store.reconcile(oid)["consistent"]


@pytest.mark.parametrize("question", ["查订单O-000002的状态", "查o-000002", "O-000001和O-000002对比"])
def test_chinese_scope_conflict_stops_before_any_model_call(store, question):
    oid = sample(store)
    result = Assistant(store, model=Sequence([])).ask(question, oid)
    assert result["status"] == "clarification"
    assert result["metrics"]["model_calls"] == 0 and not result["events"]


@pytest.mark.parametrize("content", [
    "请查看订单O-000002的结果。", "状态为 FILLED_ALL", "参考 SIM-OTHER-01。", "撤单释放金额为 1000 元。",
    "成交支出：398.00元", "价差释放 0 元", "手续费为 8 元", "",
])
def test_completed_tools_cannot_justify_conflicting_answers(store, content):
    oid = sample(store)
    model = Sequence([full_cash_query(oid), AIMessage(content=content)])
    r = Assistant(store, model=model).ask("请核对资金", oid)
    assert r["status"] == "ungrounded" and r["answer"] != content
    assert r["evidence"]["cash"]["consistent"]


def test_wrong_rule_and_incomplete_response_are_not_accepted(store):
    oid = sample(store)
    model = Sequence([call("lookup_order", {"order_id": oid}), call("lookup_rule", {"topic":"fill"}),
                      call("reconcile_cash", {"order_id":oid}), AIMessage(content="已核对")])
    assert Assistant(store, model=model).ask("撤单释放金额", oid)["status"] == "ungrounded"
    truncated = Sequence([full_cash_query(oid), AIMessage(content="不完整", response_metadata={"finish_reason":"length"})])
    assert Assistant(store, model=truncated).ask("核对资金", oid)["status"] == "ungrounded"


def test_status_lookup_alone_cannot_assert_reconciliation(store):
    oid = sample(store)
    model = Sequence([call("lookup_order", {"order_id": oid}), AIMessage(content="资金守恒，账本一致")])
    assert Assistant(store, model=model).ask("查询状态", oid)["status"] == "ungrounded"


def test_export_is_pinned_to_original_revision_and_excludes_other_orders(service, tmp_path):
    url, store = service
    oid = sample(store)
    store.submit("OTHER", 10, "10", "s2")
    payload = {"request_id":"audit-1", "question":"查订单"+oid+"的撤单资金"}
    code, original = post(url, "/api/assistant", payload)
    assert code == 200 and original["status"] == "ok"
    assert original["citations"] == list(dict.fromkeys(original["citations"]))
    with urlopen(url+"/api/runs?order_id="+oid) as response:
        assert len(json.load(response)["runs"]) == 1
    endpoint = url+"/api/runs/audit-1"
    with urlopen(endpoint+"/export") as response:
        data = response.read()
    record = json.loads(data)
    proof = record["result"]["evidence"]["audit"]
    assert len(proof["fills"]) == 2 and len(proof["ledger"]) == 4
    assert "OTHER" not in str(record) and "O-000002" not in str(record)
    assert "request_id" not in str(proof)
    assert record["order_id"] == oid and proof["account"]["frozen"] == "100.00"
    store.cancel("O-000002", "c2")
    with urlopen(endpoint+"/export") as response:
        assert response.read() == data
    with urlopen(endpoint) as response:
        assert json.load(response)["current_revision"] > record["result"]["evidence"]["revision"]
    assert post(url, "/api/assistant", payload)[1]["replayed"]
    path = tmp_path/"audit.json"
    path.write_bytes(data)
    assert main([str(path)]) == 0
    del record["result"]["evidence"]["audit"]
    with pytest.raises(MissingEvidence):
        verify(record)
    path.write_text(json.dumps(record), encoding="utf-8")
    assert main([str(path)]) == 2
    path.write_text('{"id":1,"id":2}', encoding="utf-8")
    assert main([str(path)]) == 1


@pytest.mark.parametrize("change", [
    lambda a: a["fills"][0].update(price="9.51"),
    lambda a: a["ledger"][-1].update(available_delta="500.00"),
    lambda a: a["ledger"].reverse(),
    lambda a: a["fills"][0].update(order_id="O-000002"),
    lambda a: a["account"].update(available="0.00"),
    lambda a: a["ledger"].pop(),
])
def test_verifier_detects_inconsistent_export(store, change):
    oid = sample(store)
    result = Assistant(store).ask("请核对资金守恒", oid)
    record = dict(schema_version=2, simulation=True, result=result, order_id=oid, status="ok")
    assert oid in verify(record)
    change(result["evidence"]["audit"])
    with pytest.raises(ValueError):
        verify(record)


def test_empty_request_id_is_not_replaced_with_a_random_paid_request(service):
    url, _ = service
    status, response = post(url, "/api/assistant", {"request_id":"", "question":"状态"})
    assert status == 400 and response["error"]["code"] == "INVALID_REQUEST_ID"


def test_reading_history_is_possible_during_an_uncommitted_write(service):
    url, store = service
    with store._connection() as c:
        c.execute("BEGIN IMMEDIATE")
        try:
            with urlopen(url+"/api/runs", timeout=2) as response:
                assert json.load(response)["runs"] == []
        finally:
            c.rollback()
