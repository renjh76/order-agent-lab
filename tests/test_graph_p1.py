from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient
import pytest
from orderlab.asgi import create_app
from orderlab.runs import RunManager
from orderlab.workflow import build_graph
from tools.verify_export import verify


@pytest.fixture
def api(tmp_path,monkeypatch):
    monkeypatch.delenv("ORDERLAB_BGE_DIR", raising=False)
    monkeypatch.setenv("ORDERLAB_MODE","offline")
    with TestClient(create_app(tmp_path/"turn.db")) as c:
        for n in (1,2):
            c.post("/api/orders",json=dict(request_id=f"seed-{n}",symbol="DEMO",quantity=100,limit_price="10.00")).raise_for_status()
        yield c


def turn(c,question,request_id="a",oid="O-000001",old=None):
    return c.post("/api/assistant",json=dict(order_id=oid,question=question,request_id=request_id,previous_run_id=old))


def test_fresh_turn_and_old_snapshot(api):
    one=turn(api,"核对资金守恒").json()
    assert one["trace"]==["guard","resolve","retrieve","execute","verify"]
    assert one["status"]=="ok" and one["retrieved"]
    api.post("/api/orders/O-000001/fills",json=dict(request_id="f",quantity=40,price="9.8")).raise_for_status()
    two=turn(api,"那现在呢？","b",old="a").json()
    assert two["revision_changed"] and two["inherited"] and two["evidence"]["order"]["spent"]=="392.00"
    assert "392.00" in verify(api.get("/api/runs/b/export").json())
    assert one["evidence"]["order"]["spent"]=="0.00"
    assert turn(api,"那现在呢？","b",old="a").json()["replayed"]
    assert turn(api,"那现在呢？","b",old="another").status_code==409


def test_cross_order_context_is_rejected(api):
    assert turn(api,"成交多少股").json()["status"]=="ok"
    r=turn(api,"那现在呢？","b","O-000002","a").json()
    assert r["status"]=="clarification" and r["metrics"]["external_calls"]==0


@pytest.mark.parametrize("q",["帮我撤单","订单 O-000002 的状态","那现在呢","银行卡多久到账？","请撤销这笔订单","订单O-123的资金"])
def test_guard_before_provider(api,q):
    r=turn(api,q).json()
    assert r["status"] in {"clarification","read_only"} and "execute" not in r["trace"]


def test_expired_focus(store):
    oid=store.submit("DEMO",100,"10","s")["order_id"]
    mgr=RunManager(store)
    now=[datetime.now(timezone.utc)]
    graph=build_graph(store,mgr,clock=lambda:now[0])
    first=mgr.execute("s1",kind="assistant",question="订单状态",order_id=oid,mode="offline",model="demo",
        invoke=lambda q:graph.invoke(dict(question=q,selected=oid))["reply"])
    assert first["status"]=="ok"
    now[0]+=timedelta(minutes=6)
    r=graph.invoke(dict(question="它呢？",selected=oid,previous="s1"))["reply"]
    assert r["status"]=="clarification"
