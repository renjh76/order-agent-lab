from fastapi.testclient import TestClient
import pytest
from orderlab.asgi import create_app
from tools.verify_export import verify


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ORDERLAB_MODE", "offline")
    with TestClient(create_app(tmp_path/"api.db")) as c:
        yield c


def test_lifecycle(client):
    assert client.get("/api/ready").json()["ok"]
    assert client.get("/").status_code == 200
    data = dict(symbol="DEMO", quantity=100, limit_price="10.00", request_id="test-a")
    oid = client.post("/api/orders", json=data).json()["order_id"]
    assert client.post("/api/orders", json=data).json()["order_id"] == oid
    assert client.post(f"/api/orders/{oid}/fills", json=dict(quantity=40, price="9.80", request_id="test-b")).is_success
    assert client.post(f"/api/orders/{oid}/cancel", json=dict(request_id="test-c")).is_success
    state = client.get("/api/state").json()
    assert state["account"]["available"] == "9608.00" and len(state["ledger"]) == 3
    message = dict(request_id="test-q", question="请核对资金", order_id=oid)
    assert client.post("/api/assistant", json=message).json()["status"] == "ok"
    assert client.post("/api/assistant", json=message).json()["replayed"]
    assert "392.00" in verify(client.get("/api/runs/test-q/export").json())


def test_local_boundary(client):
    assert client.post("/api/orders", json={}, headers={"origin":"https://example.org"}).status_code == 403
    assert client.post("/api/orders", content="not json").status_code == 415
    assert client.get("/api/state", headers={"host":"example.org"}).status_code == 400
    assert client.get("/api/health").json()["mode"] == "offline"
