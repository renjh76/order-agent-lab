import json

from playwright.sync_api import expect

from tools.trace_lesson import experiment, render


def test_trace_uses_matching_replies_and_only_reveals_cash_after_reconciliation():
    data = experiment()
    normal, skipped = data["normal"], data["skip"]
    pairs = [p for t in normal["turns"] for p in t["pairs"]]
    assert len({p["request"]["id"] for p in pairs}) == len(pairs) == 4
    for pair in pairs:
        assert pair["request"]["id"] == pair["reply"]["tool_call_id"]
        assert pair["request"]["name"] == pair["reply"]["name"]
    assert [p["request"]["args"]["topic"] for p in pairs[1:3]] == ["cancel", "conservation"]
    assert all("cancel_released" not in p["reply"]["content"] for p in pairs[:3])
    assert pairs[3]["reply"]["content"]["cancel_released"] == "600.00"
    assert normal["answer"] == skipped["turns"][-1]["answer"]
    assert skipped["missing"] == ["reconcile_cash"]
    assert skipped["status"] == "ungrounded" and skipped["answer"] != normal["answer"]


def test_interactive_lesson_shows_both_branches_without_network(browser,tmp_path):
    path = tmp_path / "lesson.html"
    path.write_text(render(experiment()),encoding="utf-8")
    page = browser.new_page(viewport={"width":390,"height":844})
    try:
        page.goto(path.as_uri())
        page.locator("#next").click()
        expect(page.locator(".pair")).to_have_count(2)
        page.locator("summary").first.click()
        pairs = json.loads(page.locator("pre").first.inner_text())
        assert pairs[1]["reply"]["content"]["rule_id"] == "SIM-CASH-01"
        page.locator("#next").click()
        expect(page.locator(".pair")).to_contain_text("1000.00 = 392.00 + 8.00 + 600.00 + 0.00")
        page.locator("#next").click()
        expect(page.locator("#meters")).to_contain_text("通过")
        page.locator("#skip").click()
        expect(page.locator("#rounds button")).to_have_count(3)
        expect(page.locator(".notice")).to_contain_text("缺少 reconcile_cash")
        page.locator("#normal").click()
        expect(page.locator("#rounds button")).to_have_count(4)
        expect(page.locator(".notice")).to_contain_text("放行")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    finally:
        page.close()
