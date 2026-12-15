"""Small paid browser acceptance. Isolated DB, at most five provider calls."""
from datetime import datetime,timezone
from pathlib import Path
import json
import os
import re
import tempfile
import threading
from playwright.sync_api import sync_playwright,expect
from orderlab.domain import Store
from orderlab.server import make_server
from tools.evaluate import seed

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'artifacts/p0-upgrade/live'


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='orderlab-p0-') as temp:
        store=Store(Path(temp)/'demo.db');seed(store);before=store.state()
        server=make_server(store,mode='deepseek',daily_limit=12)
        worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
        records={}
        try:
            with sync_playwright() as p:
                channel=os.getenv('ORDERLAB_BROWSER_CHANNEL','msedge' if os.name=='nt' else '')
                browser=p.chromium.launch(headless=True,**({'channel':channel} if channel else {}))
                context=browser.new_context(viewport={'width':1440,'height':1100},locale='zh-CN',accept_downloads=True)
                context.tracing.start(screenshots=True,snapshots=True,sources=True)
                page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                url='http://127.0.0.1:'+str(server.server_port)
                try:
                    page.goto(url);expect(page.locator('#mode')).to_have_text('DeepSeek · 真实模型')
                    with page.expect_response(lambda r:r.url.endswith('/api/connection-check'),timeout=30000) as response:
                        page.locator('#check-connection').click()
                    records['connection']=response.value.json()
                    assert records['connection']['status']=='ok', records['connection'].get('error',{}).get('code','Connection check failed')
                    expect(page.locator('#config-message')).to_contain_text('接口调用成功')
                    with page.expect_response(lambda r:r.url.endswith('/api/assistant'),timeout=65000) as response:
                        page.locator('#ask').click()
                    records['answer']=response.value.json();payload=response.value.request.post_data_json
                    answer=records['answer']
                    assert answer['status']=='ok', answer['status']
                    assert answer['metrics']['external_calls']>0
                    assert {e['name'] for e in answer['events']} >= {'lookup_order','lookup_rule','reconcile_cash'}
                    cash=answer['evidence']['cash']
                    assert cash['cancel_released']=='600.00' and cash['price_improvement_released']=='8.00' and cash['fees']=='0.00'
                    for amount in ('600','392','8'):
                        assert re.search(r'(?<!\d)'+amount+r'(?:\.0+)?(?!\d)',answer['answer'].replace(',',''))
                    expect(page.locator('#facts')).to_contain_text('600.00 元')
                    expect(page.locator('#facts')).to_contain_text('已撤销')
                    budget_before=page.request.get(url+'/api/config').json()['budget']
                    records['replay']=page.request.post(url+'/api/assistant',data=payload).json()
                    assert records['replay']['replayed'] is True
                    budget_after=page.request.get(url+'/api/config').json()['budget']
                    assert budget_before==budget_after
                    page.reload();page.locator('#history-scope').select_option('all')
                    expect(page.locator('.history-open')).to_have_count(2)
                    page.locator('.history-open').filter(has_text='部分成交').click()
                    expect(page.locator('#answer-context')).to_contain_text('历史记录')
                    with page.expect_download() as download:page.locator('#export-run').click()
                    download.value.save_as(str(OUT/'run-export.json'))
                    exported=json.loads((OUT/'run-export.json').read_text(encoding='utf-8'))
                    assert exported['run_id']==answer['run_id']
                    page.screenshot(path=str(OUT/'desktop.png'),full_page=True)
                    page.set_viewport_size({'width':390,'height':844})
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                    page.screenshot(path=str(OUT/'mobile.png'),full_page=True)
                    assert not errors and store.state()==before
                    records['checks']={'connection':True,'answer_evidence':True,'replay_no_extra_api':True,'history_after_reload':True,
                                       'json_export':True,'responsive_layout':True,'order_data_unchanged':True,'no_page_errors':True}
                    records['budget']=budget_after
                    records['passed']=True
                finally:
                    context.tracing.stop(path=str(OUT/'trace.zip'));context.close();browser.close()
        finally:
            server.shutdown();worker.join(timeout=5);server.server_close()
            records['timestamp_utc']=datetime.now(timezone.utc).isoformat()
            records['scope']='Small browser acceptance on synthetic data; not an accuracy benchmark or real brokerage test.'
            (OUT/'report.json').write_text(json.dumps(records,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps({'passed':records.get('passed',False),'budget':records.get('budget')},ensure_ascii=False))


if __name__=='__main__':main()
