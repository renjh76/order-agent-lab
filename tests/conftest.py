from pathlib import Path
import json
import os
import re
import threading

import pytest

from orderlab import agent, config
from orderlab.domain import Store
from orderlab.server import make_server

ARTIFACTS = Path(__file__).resolve().parents[1] / 'artifacts'


@pytest.fixture(autouse=True)
def offline_only(monkeypatch, tmp_path):
    """Never load workstation credentials or spend API budget in pytest."""
    monkeypatch.setattr(config, 'ROOT', tmp_path)
    monkeypatch.delenv('DEEPSEEK_API_KEY', raising=False)
    monkeypatch.delenv('DEEPSEEK_MODEL', raising=False)
    def reject_provider(*args, **kwargs):
        pytest.fail('Use a fake provider in automated tests')
    monkeypatch.setattr(agent, 'live_model', reject_provider)


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path/'test.db')


@pytest.fixture
def service(store):
    server = make_server(store)
    thread = threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    yield f'http://127.0.0.1:{server.server_port}', store
    server.shutdown()
    thread.join(timeout=5)
    server.server_close()


@pytest.fixture(scope='session')
def browser():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        channel = os.getenv('ORDERLAB_BROWSER_CHANNEL','msedge' if os.name=='nt' else '')
        browser = p.chromium.launch(headless=True, **({'channel':channel} if channel else {}))
        yield browser
        browser.close()


@pytest.fixture
def ui(browser, service, request):
    url, store = service
    context = browser.new_context(viewport={'width':1440,'height':1100},locale='zh-CN')
    context.tracing.start(screenshots=True,snapshots=True,sources=True)
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(url)
    yield page,url,store
    folder = ARTIFACTS/'browser'
    folder.mkdir(parents=True,exist_ok=True)
    name = re.sub(r'[^a-zA-Z0-9_-]','_',request.node.name)
    page.screenshot(path=str(folder/f'{name}.png'),full_page=True)
    context.tracing.stop(path=str(folder/f'{name}.zip'))
    (folder/f'{name}-state.json').write_text(json.dumps(store.state(),ensure_ascii=False,indent=2),encoding='utf-8')
    context.close()
    assert not errors, errors
