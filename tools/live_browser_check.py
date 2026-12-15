"""One paid, real-model browser round trip against this local demo."""
from pathlib import Path
import argparse
import json
import os
import re
import tempfile
import threading
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
from orderlab.domain import Store
from orderlab.server import make_server
from tools.evaluate import seed

ROOT=Path(__file__).resolve().parents[1]


def check(url):
    target=urlsplit(url)
    if target.hostname!='127.0.0.1' or target.scheme!='http':
        raise SystemExit('Only this local loopback demo is supported.')
    out=ROOT/'artifacts/live-browser'
    out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        channel=os.getenv('ORDERLAB_BROWSER_CHANNEL','msedge' if os.name=='nt' else '')
        browser=p.chromium.launch(headless=True,**({'channel':channel} if channel else {}))
        context=browser.new_context(viewport={'width':1440,'height':1100},locale='zh-CN')
        context.tracing.start(screenshots=True,snapshots=True,sources=True)
        page=context.new_page()
        try:
            page.goto(url)
            expect(page.locator('#mode')).to_have_text('DeepSeek · 真实模型')
            expect(page.locator('#selected-id')).to_have_text('O-000001')
            with page.expect_response(lambda r:r.url.endswith('/api/assistant'),timeout=60000) as pending:
                page.locator('#ask').click()
            result=pending.value.json()
            expect(page.locator('#answer')).to_contain_text('600',timeout=10000)
            assert result['status']=='ok' and result['mode']=='deepseek'
            assert result['metrics']['external_calls']>0
            assert {'lookup_order','lookup_rule','reconcile_cash'}.issubset({e['name'] for e in result['events']})
            assert re.search(r'(?<!\d)8(?:\.0+)?(?!\d)',result['answer']), 'Price improvement must be explained'
            assert re.search(r'(费用|手续费|税费).{0,15}(0|零|不计|没有)',result['answer']), 'Zero fee assumption must be stated'
            assert '含费用/成交价差异' not in result['answer']
            page.screenshot(path=str(out/'desktop.png'),full_page=True)
            page.set_viewport_size({'width':390,'height':844})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            page.screenshot(path=str(out/'mobile.png'),full_page=True)
            (out/'result.json').write_text(json.dumps({'passed':True,'response':result},ensure_ascii=False,indent=2),encoding='utf-8')
            print(json.dumps({'passed':True,'metrics':result['metrics']},ensure_ascii=False))
        finally:
            context.tracing.stop(path=str(out/'trace.zip'))
            context.close();browser.close()


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--url')
    args=parser.parse_args()
    if args.url:
        check(args.url)
        return
    # Temporary in-process service, always shut down at the end of this check.
    with tempfile.TemporaryDirectory(prefix='orderlab-live-ui-') as temp:
        store=Store(Path(temp)/'demo.db');seed(store)
        server=make_server(store,mode='deepseek')
        worker=threading.Thread(target=server.serve_forever,daemon=True)
        worker.start()
        try:
            check(f'http://127.0.0.1:{server.server_port}')
        finally:
            server.shutdown();worker.join(timeout=5);server.server_close()


if __name__=='__main__':main()
