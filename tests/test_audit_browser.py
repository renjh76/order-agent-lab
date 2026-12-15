from playwright.sync_api import expect


def test_cash_audit_and_empty_filter_do_not_mix_orders(ui):
    page, _, _ = ui
    page.locator('#submit-order').click()
    expect(page.locator('#available')).to_have_text('9000.00')
    page.locator('#fill-order').click()
    expect(page.locator('#available')).to_have_text('9008.00')
    page.locator('#cancel-order').click()
    expect(page.locator('#available')).to_have_text('9608.00')
    page.locator('#ask').click()
    expect(page.locator('#audit-summary')).to_have_text('查看当时流水 · 3 条')
    page.locator('#audit-summary').click()
    expect(page.locator('#audit-entries li')).to_have_count(3)
    expect(page.locator('#audit-entries')).to_contain_text('成交 40 股 × 9.80 元')
    expect(page.locator('#audit-account')).to_contain_text('9608.00')
    page.set_viewport_size({'width':390, 'height':780})
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.locator('#order-search').fill('NOMATCH')
    expect(page.locator('#history-empty')).to_contain_text('请先选择订单')
    expect(page.locator('.history-open')).to_have_count(0)
    expect(page.locator('#fact-card')).to_be_hidden()
    expect(page.locator('#export-run')).to_be_hidden()
    page.locator('#history-scope').select_option('all')
    expect(page.locator('.history-open')).to_have_count(1)
    page.locator('.history-open').click()
    expect(page.locator('#answer-context')).to_contain_text('与当前选中订单不同')


def test_history_sees_external_change_without_replacing_the_snapshot(ui):
    page, _, store = ui
    page.locator('#submit-order').click()
    expect(page.locator('#available')).to_have_text('9000.00')
    page.locator('#ask').click()
    expect(page.locator('.history-open')).to_have_count(1)
    store.fill('O-000001', 40, '9.8', 'other-tab')
    page.locator('.history-open').click()
    expect(page.locator('#answer-context')).to_contain_text('证据已过期')
    expect(page.locator('#facts')).to_contain_text('1000.00')
    expect(page.locator('#audit-summary')).to_contain_text('1 条')


def test_failed_question_does_not_leave_previous_export_or_evidence(ui):
    page, _, _ = ui
    page.locator('#submit-order').click()
    expect(page.locator('#available')).to_have_text('9000.00')
    page.locator('#ask').click()
    expect(page.locator('#export-run')).to_be_visible()
    page.route('**/api/assistant', lambda route: route.fulfill(
        status=429, json={'error': {'code':'DAILY_BUDGET_EXCEEDED','message':'测试额度用尽'}}))
    page.locator('#ask').click()
    expect(page.locator('#answer')).to_have_text('测试额度用尽')
    expect(page.locator('#export-run')).to_be_hidden()
    expect(page.locator('#fact-card')).to_be_hidden()
    expect(page.locator('#events')).to_be_empty()
    expect(page.locator('#answer-context')).to_be_empty()
