import json
from playwright.sync_api import expect


def test_lost_order_response_survives_refresh_and_retries_same_request(ui):
    page,url,store=ui
    captured=[]
    def drop_after_commit(route):
        captured.append(route.request.post_data_json['request_id'])
        assert route.fetch().status==200
        route.abort('failed')
    page.route('**/api/orders',drop_after_commit,times=1)
    page.locator('#submit-order').click()
    expect(page.locator('#pending-request')).to_be_visible()
    assert len(store.state()['orders'])==1
    page.reload()
    expect(page.locator('#pending-request')).to_be_visible()
    with page.expect_response(lambda r:r.url.endswith('/api/orders')) as response:
        page.locator('#retry-request').click()
    assert response.value.request.post_data_json['request_id']==captured[0]
    expect(page.locator('#pending-request')).to_be_hidden()
    expect(page.locator('#available')).to_have_text('9000.00')
    assert len(store.state()['orders'])==1 and len(store.state()['ledger'])==1


def test_lost_answer_response_replays_history_without_new_run(ui):
    page,url,store=ui
    page.locator('#submit-order').click()
    expect(page.locator('#available')).to_have_text('9000.00')
    def drop_after_answer(route):
        assert route.fetch().status==200
        route.abort('failed')
    page.route('**/api/assistant',drop_after_answer,times=1)
    page.locator('#question').fill('请查询订单状态')
    page.locator('#ask').click()
    expect(page.locator('#pending-request')).to_be_visible()
    first=page.request.get(url+'/api/runs').json()['runs'][0]
    page.reload()
    expect(page.locator('#pending-request')).to_be_visible()
    page.locator('#retry-request').click()
    expect(page.locator('#answer-context')).to_contain_text('已返回原结果')
    history=page.request.get(url+'/api/runs').json()['runs']
    assert len(history)==1 and history[0]['id']==first['id']
    expect(page.locator('#facts')).to_contain_text('1000.00')
    with page.expect_download() as download:
        page.locator('#export-run').click()
    record=json.loads(open(download.value.path(),encoding='utf-8').read())
    assert record['run_id']==first['id'] and record['result']['evidence']['order']['quantity']==100


def test_multiple_orders_have_scoped_ledger_and_persistent_history(ui):
    page,url,store=ui
    page.locator('#submit-order').click();expect(page.locator('#available')).to_have_text('9000.00')
    page.locator('#question').fill('订单状态')
    page.locator('#ask').click();expect(page.locator('#answer')).to_contain_text('SUBMITTED')
    page.locator('#symbol').fill('SECOND');page.locator('#quantity').fill('10')
    page.locator('#submit-order').click();expect(page.locator('#available')).to_have_text('8900.00')
    expect(page.locator('#ledger tr')).to_have_count(1)
    expect(page.locator('#ledger')).to_contain_text('O-000002')
    expect(page.locator('#answer-context')).to_contain_text('证据已过期')
    page.get_by_role('button',name='O-000001',exact=True).click()
    expect(page.locator('#ledger')).to_contain_text('O-000001')
    expect(page.locator('#run-history .history-open')).to_have_count(1)
    page.reload()
    expect(page.locator('#run-history .history-open')).to_have_count(1)
    page.locator('.history-open').click()
    expect(page.locator('#answer-context')).to_contain_text('历史记录')
    page.locator('#order-search').fill('SECOND')
    expect(page.locator('#orders tr')).to_have_count(1)
    page.locator('#order-filter').select_option('CANCELLED_ALL')
    expect(page.locator('#empty')).to_contain_text('没有符合筛选条件')
    page.locator('#ledger-scope').select_option('all')
    expect(page.locator('#ledger tr')).to_have_count(2)
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')


def test_offline_connection_check_and_history_are_accessible(ui):
    page,url,store=ui
    page.locator('#check-connection').click()
    expect(page.locator('#config-message')).to_contain_text('不会发起模型 API 请求')
    page.locator('#history-scope').select_option('all')
    expect(page.locator('.history-open .history-question')).to_have_text('连接检查')
    expect(page.locator('#budget')).to_contain_text('今日调用 0 / 40')


def test_history_replay_brings_saved_result_into_view_without_post(ui):
    page,url,store=ui
    page.locator('#submit-order').click()
    expect(page.locator('#available')).to_have_text('9000.00')
    page.locator('#question').fill('请查询订单状态')
    page.locator('#ask').click()
    expect(page.locator('#answer')).to_contain_text('SUBMITTED')
    original=page.locator('#answer').inner_text()
    expect(page.locator('.history-open')).to_have_count(1)
    calls=[]
    page.on('request',lambda req:calls.append(req.method) if '/api/' in req.url else None)
    for width,target in [(840,'.footnote'),(1366,'.history-action'),(390,'.history-question')]:
        page.set_viewport_size({'width':width,'height':560})
        page.reload()
        row=page.locator('.history-open')
        row.evaluate("el=>el.scrollIntoView({block:'start'})")
        row.locator(target).click()
        context=page.locator('#answer-context')
        expect(context).to_contain_text('回放未调用模型')
        expect(context).to_be_focused()
        expect(context).to_be_in_viewport()
        expect(page.locator('#facts')).to_be_in_viewport()
        expect(page.locator('#answer')).to_have_text(original)
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert calls and set(calls)=={'GET'}
    assert len(page.request.get(url+'/api/runs').json()['runs'])==1
