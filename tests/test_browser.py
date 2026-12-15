from playwright.sync_api import expect


def test_order_lifecycle_and_assistant_ui(ui):
    page,url,store=ui
    page.locator('#submit-order').click()
    expect(page.locator('#available')).to_have_text('9000.00')
    page.locator('#fill-order').click()
    expect(page.locator('#available')).to_have_text('9008.00')
    expect(page.locator('#frozen')).to_have_text('600.00')
    page.locator('#cancel-order').click()
    expect(page.locator('#available')).to_have_text('9608.00')
    expect(page.locator('#frozen')).to_have_text('0.00')
    page.locator('#cancel-order').click()
    expect(page.locator('#available')).to_have_text('9608.00')
    assert len(store.state()['ledger'])==3
    expect(page.locator('#orders')).to_contain_text('部分成交后撤单')
    page.locator('#ask').click()
    expect(page.locator('#answer')).to_contain_text('600.00')
    expect(page.locator('#answer')).to_contain_text('392.00')
    expect(page.locator('#mode')).to_contain_text('非大模型')
    assert page.request.get(url+'/api/state').json()['account']['available']=='9608.00'


def test_insufficient_funds_is_visible_and_no_order_created(ui):
    page,url,store=ui
    page.locator('#quantity').fill('1001')
    page.locator('#submit-order').click()
    expect(page.locator('#notice')).to_have_text('可用资金不足')
    expect(page.locator('#available')).to_have_text('10000.00')
    assert store.state()['orders']==[]


def test_mobile_layout_and_clarification(ui):
    page,url,store=ui
    page.set_viewport_size({'width':390,'height':844})
    page.locator('#ask').click()
    expect(page.locator('#answer')).to_contain_text('请先选择订单')
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    expect(page.locator('h1')).to_be_visible()
