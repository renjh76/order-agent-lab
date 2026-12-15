from pathlib import Path
import json
import os
import sqlite3
import tempfile
import threading
from contextlib import closing
from datetime import datetime, timezone

from playwright.sync_api import sync_playwright, expect

from orderlab.domain import Store
from orderlab.server import make_server

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'artifacts/bug-experiment'


def run_variant(browser, broken):
    name='before-injected-bug' if broken else 'after-fixed'
    folder=OUT/name
    folder.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='orderlab-experiment-') as temp:
        store=Store(Path(temp)/'experiment.db',inject_cancel_bug=broken)
        server=make_server(store)
        worker=threading.Thread(target=server.serve_forever,daemon=True)
        worker.start()
        context=browser.new_context(viewport={'width':1440,'height':1100},locale='zh-CN')
        context.tracing.start(screenshots=True,snapshots=True,sources=True)
        page=context.new_page()
        requests=[]
        page.on('response',lambda response: requests.append({'url_path':response.url.split(f':{server.server_port}')[-1],'status':response.status}))
        verdict={'variant':name,'injected_fault':broken,'expected_available':'9608.00','expected_frozen':'0.00','expected_spent':'392.00'}
        try:
            page.goto(f'http://127.0.0.1:{server.server_port}')
            page.locator('#submit-order').click()
            expect(page.locator('#available')).to_have_text('9000.00')
            page.locator('#fill-order').click()
            expect(page.locator('#available')).to_have_text('9008.00')
            expect(page.locator('#frozen')).to_have_text('600.00')
            page.locator('#cancel-order').click()
            expect(page.locator('#frozen')).to_have_text('0.00')
            actual=page.locator('#available').inner_text()
            verdict['actual_available']=actual
            try:
                assert actual=='9608.00',f'Expected available cash 9608.00; observed {actual}'
                assert page.locator('#spent').inner_text()=='392.00'
                assert len(store.state()['ledger'])==3
                page.locator('#cancel-order').click()
                expect(page.locator('#available')).to_have_text('9608.00')
                assert len(store.state()['ledger'])==3
                verdict.update(passed=True,assertion_error=None)
            except AssertionError as e:
                verdict.update(passed=False,assertion_error=str(e))
            page.screenshot(path=str(folder/'screen.png'),full_page=True)
            verdict['state']=store.state()
            with closing(sqlite3.connect(store.path)) as db:
                db.row_factory=sqlite3.Row
                verdict['independent_sql']={table:[dict(r) for r in db.execute(f'SELECT * FROM {table}')] for table in ('account','orders','fills','ledger')}
            verdict['http_responses']=requests
            (folder/'result.json').write_text(json.dumps(verdict,ensure_ascii=False,indent=2),encoding='utf-8')
        finally:
            context.tracing.stop(path=str(folder/'trace.zip'))
            context.close()
            server.shutdown();worker.join(timeout=5);server.server_close()
    return verdict


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        channel=os.getenv('ORDERLAB_BROWSER_CHANNEL','msedge' if os.name=='nt' else '')
        browser=p.chromium.launch(headless=True,**({'channel':channel} if channel else {}))
        try:
            before=run_variant(browser,True)
            after=run_variant(browser,False)
        finally: browser.close()
    assert not before['passed'] and before['actual_available']=='10008.00'
    assert before['state']['checks']['cash_drift']=='400.00'
    assert after['passed'] and after['state']['checks']['cash_drift']=='0.00'
    summary={'timestamp_utc':datetime.now(timezone.utc).isoformat(),'experiment':'controlled_fault_injection_not_a_production_incident',
      'before':{k:v for k,v in before.items() if k not in ('state','independent_sql','http_responses')},
      'after':{k:v for k,v in after.items() if k not in ('state','independent_sql','http_responses')},
      'root_cause':'Cancellation releases original reservation instead of current remaining reservation.',
      'repair':'Release current reserved_cents atomically; enforce ledger invariants before commit; terminal cancellation is idempotent.',
      'injection_note':'The buggy variant deliberately disables the normal invariant guard to emulate the unprotected defect.'}
    (OUT/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2))


if __name__=='__main__': main()
