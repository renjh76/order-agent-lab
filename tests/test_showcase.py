from contextlib import contextmanager
import json
from pathlib import Path
import threading
from urllib.error import HTTPError
from urllib.request import urlopen

import pytest
from playwright.sync_api import expect

from orderlab import __version__, config, server
from orderlab.showcase import sample
from tools.verify_export import verify


@contextmanager
def running(store):
    with server.make_server(store, showcase=True) as app:
        thread = threading.Thread(target=app.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{app.server_port}"
        finally:
            app.shutdown()
            thread.join(timeout=5)


def test_demo_is_offline_and_non_destructive(tmp_path, monkeypatch):
    def disallow(*args, **kwargs):
        raise AssertionError("offline demo read model credentials")

    monkeypatch.setattr(config, "settings", disallow)
    store = sample(tmp_path)
    with pytest.raises(FileExistsError):
        sample(tmp_path)
    with pytest.raises(ValueError):
        server.make_server(store, mode="auto", showcase=True)
    with running(store) as url:
        with urlopen(url+"/api/ready") as response:
            status = json.load(response)
        assert status["ok"] and status["mode"] == "offline" and status["version"] == __version__
        with urlopen(url+"/api/config") as response:
            assert not json.load(response)["configured"]
        with urlopen(url+"/api/runs/demo-audit/export") as response:
            assert "600.00" in verify(json.load(response))
        with _probe(url) as response:
            assert json.load(response)["status"] == "offline"
    assert store.revision() == 3


def _probe(url):
    from urllib.request import Request
    return urlopen(Request(url+"/api/connection-check", data=b'{"request_id":"probe"}',
                           headers={"Content-Type": "application/json"}))


@pytest.mark.parametrize("broken", ["ledger", "assets"])
def test_ready_catches_broken_deployments(tmp_path, monkeypatch, broken):
    store = sample(tmp_path, inject=broken=="ledger")
    if broken == "assets":
        monkeypatch.setattr(server, "WEB", tmp_path)
    with running(store) as url:
        with urlopen(url+"/api/health") as response:
            assert json.load(response)["ok"]
        with pytest.raises(HTTPError) as error:
            urlopen(url+"/api/ready")
        assert error.value.code == 503
        result = json.load(error.value)
        assert not result["ok"]
        assert not result["ledger_consistent" if broken == "ledger" else "web_assets"]


def test_demo_starts_with_verified_run(tmp_path, browser):
    with running(sample(tmp_path)) as url:
        page = browser.new_page()
        try:
            page.goto(url)
            expect(page.locator("#answer-context")).to_contain_text("示例回放")
            expect(page.locator("#available")).to_have_text("9608.00")
            expect(page.locator("#audit-summary")).to_contain_text("3 条")
            page.locator("#submit-order").click()
            expect(page.locator("#available")).to_have_text("8608.00")
            expect(page.locator("#fact-card")).to_be_hidden()
            expect(page.locator("#export-run")).to_be_hidden()
            expect(page.locator("#answer")).to_contain_text("新委托已选中")
            page.get_by_role("button", name="O-000001", exact=True).click()
            page.locator(".history-open").click()
            expect(page.locator("#facts")).to_contain_text("600.00")
        finally:
            page.close()


def test_portfolio_offline_replays_and_exports(browser):
    page = browser.new_page(offline=True)
    errors, external = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: external.append(req.url) if req.url.startswith("http") else None)
    try:
        page.goto((Path(__file__).resolve().parents[1]/"examples/portfolio.html").as_uri())
        expect(page.locator("#version")).to_contain_text(__version__)
        for i, (spent, released, drift) in enumerate([("392.00","600.00","400.00"),
                                                       ("392.00","600.00","400.00"),
                                                       ("582.00","400.00","600.00")]):
            page.locator("#choices button").nth(i).click()
            expect(page.locator("#spent")).to_have_text(spent)
            expect(page.locator("#refund")).to_have_text(released)
            with page.expect_download() as info:
                page.locator("#download").click()
            record = json.loads(info.value.path().read_text(encoding="utf-8"))
            assert released in verify(record)
            assert record["result"]["metrics"]["external_calls"] == 0
            page.locator("[data-view=fault]").click()
            expect(page.locator("#drift")).to_have_text("+"+drift)
            page.locator("[data-view=agent]").click()
        page.set_viewport_size({"width": 360, "height": 800})
        page.locator("[data-view=tests]").click()
        expect(page.locator("#score")).to_contain_text("58 / 58")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert not errors and not external
    finally:
        page.close()
