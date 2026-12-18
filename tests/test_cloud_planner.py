"""Run the actual Node Worker on ephemeral SQLite. Never use the deployed database."""
from collections import deque
import copy
import json
from pathlib import Path
import shutil
import subprocess
from threading import Thread

import pytest
from playwright.sync_api import expect
from tools.verify_export import verify

CLOUD = Path(__file__).resolve().parents[1] / "cloud"


@pytest.fixture(scope="module")
def cloud():
    if not shutil.which("node") or not (CLOUD / "build.mjs").is_file():
        pytest.skip("Requires full source checkout and Node.js 24")
    subprocess.run(["node", "build.mjs"], cwd=CLOUD, check=True, timeout=30)
    app = subprocess.Popen(["node", "local.mjs"], cwd=CLOUD, stdout=subprocess.PIPE, text=True)
    try:
        url = app.stdout.readline().strip().removeprefix("Local: ")
        assert url.startswith("http://127.0.0.1:")
        # The Worker logs one structured event per ask. Drain the pipe even on a small Windows buffer.
        drain = Thread(target=deque, args=(app.stdout, 0), daemon=True)
        drain.start()
        yield url
    finally:
        app.terminate()
        app.wait(timeout=10)


@pytest.mark.parametrize("width", [320, 375, 1280])
def test_lesson_local_trial(cloud, browser, tmp_path, width):
    context = browser.new_context(viewport={"width": width, "height": 820})
    page = context.new_page()
    page.set_default_timeout(4500)
    errors, calls = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda req: calls.append(req.url))
    try:
        page.goto(cloud + "/learn")
        assert page.locator("#confirmGuess").is_disabled()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.evaluate("document.querySelector('#progress').offsetHeight < 50")
        first = page.locator(".big").inner_text()
        page.locator("input[value=t]").check()
        page.locator("#confirmGuess").click()
        page.reload()
        expect(page.locator("#reason")).to_contain_text("两次退回")
        expect(page.locator("#proof")).to_contain_text(first)
        page.locator("#next").click()
        assert first != page.locator(".big").inner_text()
        page.locator("input[value=c]").check()
        page.locator("#confirmGuess").click()
        page.get_by_role("button", name="成交价差").click()
        page.evaluate("Object.defineProperty(navigator, 'clipboard', {value:undefined})")
        page.locator("#copy").click()
        code = page.locator("#receiptCode").input_value()
        assert code.endswith("tc20")
        page.locator("#restart").click()
        page.locator("input[value=u]").check()
        page.locator("#confirmGuess").click()
        page.locator("#next").click()
        page.locator("input[value=f]").check()
        page.locator("#confirmGuess").click()
        page.locator("#copy").click()
        retry = page.locator("#receiptCode").input_value()
        assert retry.endswith("uf01")
        page.locator('a[href="/learn#report"]').click()
        page.locator("#codes").fill("\n".join([code, code, retry, "<svg/onload=alert(1)>"]))
        page.locator("#analyze").click()
        expect(page.locator("#counts")).to_contain_text("有效 1 轮，重复 1 行，无效 1 行，冲突 0 轮，重练 1 轮")
        expect(page.locator(".metric").nth(2)).to_contain_text("100.0%")
        with page.expect_download() as download:
            page.locator("#saveCsv").click()
        out = tmp_path / "trial.csv"
        download.value.save_as(out)
        csv = out.read_text(encoding="utf-8-sig")
        assert "首题未答对，换题答对,1,1,1.0000" in csv and code not in csv
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator("#clear").click()
        assert not page.locator("#saveCsv").is_visible()
        assert not errors
        assert not [u for u in calls if "/api/" in u]
        assert page.evaluate("localStorage.getItem('ol.key')") is None
    finally:
        context.close()


@pytest.mark.parametrize("width", [375, 1280])
def test_pair_workbench(cloud, browser, tmp_path, width):
    context = browser.new_context(viewport={"width": width, "height": 810}, locale="zh-CN")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(6000)
    try:
        page.goto(cloud)
        expect(page.locator("#verified")).to_contain_text("资金守恒")
        page.locator("#examplePair").click()
        page.locator("#accept").click()
        expect(page.locator("#reply")).to_contain_text("支出合计 612.00")
        expect(page.locator("#routeNote")).to_contain_text("未消耗额度")
        expect(page.locator("#routeOptions")).to_be_hidden()
        expect(page.locator("#peer")).to_have_value("O-000002")
        expect(page.locator("#path")).to_contain_text("两单已核对")
        page.locator("#answer summary").click()
        expect(page.locator("#evidence")).to_contain_text("比较两单")
        expect(page.locator("#evidence")).to_contain_text("模型请求 0 次")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as download:
            page.locator("#export").click()
        export = tmp_path / "pair.json"
        download.value.save_as(export)
        data = json.loads(export.read_text(encoding="utf8"))
        assert "两单合计支出 612.00" in verify(data)
        for key in ("different_revision", "total", "leader", "duplicate_id", "second_order", "omitted"):
            tampered = copy.deepcopy(data)
            comparison = tampered["result"]["comparison"]
            if key == "different_revision":
                comparison["evidence"]["revision"] += 1
            elif key == "total":
                comparison["totals"]["spent"] = "611.99"
            elif key == "leader":
                comparison["leaders"]["reserved"]["order_id"] = "O-000001"
            elif key == "duplicate_id":
                comparison["evidence"]["audit"]["ledger"][0]["id"] = 1
            elif key == "omitted":
                tampered["result"].pop("comparison")
            else:
                comparison["evidence"]["audit"]["fills"][0]["price"] = "9.50"
            with pytest.raises(ValueError):
                verify(tampered)
        page.locator("#teamPrompt").click()
        page.locator("#ask").click()
        expect(page.locator("#reply")).to_contain_text("成交均价 10.20 元")
        expect(page.locator("#reply")).to_contain_text("合计释放 628.00 元")
        expect(page.locator("#reply")).to_contain_text("初始冻结 1600.00 元")
        expect(page.locator("#path")).to_contain_text("补查后通过")
        expect(page.locator("#evidence .teamTrail")).to_contain_text("从 5 条流水独立复算")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as team_download:
            page.locator("#export").click()
        team = json.loads(team_download.value.path().read_text(encoding="utf8"))
        assert "两单合计支出 612.00" in verify(team)
        for name, field in [("average", "price"), ("allocation", "initial"), ("released", "total")]:
            edited = copy.deepcopy(team)
            edited["result"]["derived"][name][field] = "0.01"
            with pytest.raises(ValueError):
                verify(edited)
        edited = copy.deepcopy(team)
        edited["result"]["answer"] = edited["result"]["answer"].replace("10.20", "10.40")
        with pytest.raises(ValueError):
            verify(edited)
        page.locator("#question").fill("两笔加起来多少？")
        page.locator("#ask").click()
        expect(page.locator("#clarify")).to_contain_text("哪一项")
        page.locator("#clarify button").first.click()
        page.locator("#ask").click()
        expect(page.locator("#path")).to_contain_text("已拆解 1 项")
        page.locator("#follow").click()
        page.locator("#ask").click()
        expect(page.locator("#context")).to_contain_text("沿用原话题")
        page.reload()
        expect(page.locator("#peer")).to_have_value("O-000002")
        expect(page.locator("#reply")).to_contain_text("612.00")
        page.locator("#peer").select_option("")
        expect(page.locator("#answer")).to_be_hidden()
        page.locator("#multiRules").click()
        expect(page.locator("#question")).to_have_value("请列出手续费、最高买入价、成交价差和撤单退款。")
        page.locator("#ask").click()
        expect(page.locator("#evidence .ruleTrace")).to_contain_text("规则检索 · 4 条")
        expect(page.locator("#evidence .ruleTrace")).to_contain_text("C4 费用")
        expect(page.locator("#reply")).to_contain_text("600.00")
        page.locator("#question").fill("不用说手续费，只想看撤单退款。")
        page.locator("#ask").click()
        expect(page.locator("#evidence .ruleTrace")).to_contain_text("已跳过 1 段")
        expect(page.locator("#reply")).not_to_contain_text("手续费")
        page.locator(".cases").click()
        expect(page.locator("details")).to_have_count(24)
        page.locator("#pair summary").first.click()
        expect(page.locator("#pair details").first).to_contain_text("612.00")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.goto(cloud + "/ops")
        expect(page.locator("#historyTable")).to_contain_text("问答")
        page.locator('[data-op="ask"]').click()
        expect(page.locator("#historyTable")).not_to_contain_text("提交委托")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as metrics_download:
            page.locator("#save").click()
        metrics = metrics_download.value.path().read_text(encoding="utf8")
        assert "O-00000" not in metrics and "两笔" not in metrics
        assert json.loads(metrics)["records"]
        assert not any(r["external"] for r in json.loads(metrics)["records"])
        page.locator('.switch [href="#load"]').click()
        expect(page.locator("#load")).to_contain_text("4,608")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator('.switch [href="#models"]').click()
        expect(page.locator("#models details")).to_have_count(32)
        expect(page.locator("#models")).to_contain_text("31/32")
        page.locator("#models details summary").last.click()
        expect(page.locator("#models details").last.locator("table")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator('.switch [href="#retrieval"]').click()
        expect(page.locator("#scopeCases details")).to_have_count(10)
        expect(page.locator("#retrieval")).to_contain_text("40 / 40")
        page.locator("#cohort").select_option("H")
        expect(page.locator("#scopeCases details")).to_have_count(2)
        page.locator("#cohort").select_option("all")
        expect(page.locator("#scopeCases details")).to_have_count(40)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as retrieval_download:
            page.locator("#save").click()
        report = json.loads(retrieval_download.value.path().read_text(encoding="utf8"))
        assert [r["correct"] for r in report["overall"]] == [20, 29, 40]
        page.locator('.switch [href="#team"]').click()
        expect(page.locator("#team")).to_contain_text("24 / 24")
        expect(page.locator("#teamCases details")).to_have_count(24)
        page.locator("#teamGroup").select_option("A")
        expect(page.locator("#teamCases details")).to_have_count(8)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as team_metrics:
            page.locator("#save").click()
        stats = json.loads(team_metrics.value.path().read_text(encoding="utf8"))
        assert [r["passed"] for r in stats["summary"]] == [8, 24, 24]
        assert len(stats["team"]) == 9
        page.locator('.switch [href="#reliability"]').click()
        panel = page.locator("#reliability")
        expect(panel).to_contain_text("30 次")
        expect(panel).to_contain_text("10 / 12")
        expect(panel).to_contain_text("12 / 12")
        expect(panel).to_contain_text("缺 K2")
        assert panel.locator(".scroll").first.evaluate("el => el.scrollWidth <= el.clientWidth")
        expect(panel).to_contain_text("0.004425")
        expect(page.locator("#reliabilityCases details")).to_have_count(12)
        for group, size in [("fail", 2), ("M", 4), ("delta", 1), ("guard", 6)]:
            page.locator("#reliabilityFilter").select_option(group)
            expect(page.locator("#reliabilityCases details")).to_have_count(size)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as reliability_download:
            page.locator("#save").click()
        paired = json.loads(reliability_download.value.path().read_text(encoding="utf8"))
        assert paired["sample"]["mode"] == "live"
        assert len(paired["sample"]["rows"]) == 30
        assert paired["regression"]["calls"] == 0
        page.locator('.switch [href="#routing"]').click()
        expect(page.locator("#routeStats")).to_contain_text("49.0%")
        expect(page.locator("#routeCases details")).to_have_count(12)
        page.locator("#routeChoice").select_option("adaptive")
        expect(page.locator("#routeStats")).to_contain_text("12 / 12")
        expect(page.locator("#routeStats")).to_contain_text("15.0%")
        page.locator("#routeGroup").select_option("change")
        expect(page.locator("#routeCases details")).to_have_count(1)
        expect(page.locator("#routeCases")).to_contain_text("P2")
        expect(page.locator("#routeCases")).to_contain_text("Pro · 通过")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as routes:
            page.locator("#save").click()
        route_report = json.loads(routes.value.path().read_text(encoding="utf8"))
        assert len(route_report["report"]["samples"]) == 15
        assert [x["calls"] for x in route_report["report"]["summary"]] == [0, 12, 6, 6]
        assert all(x["calls"] == 0 for x in paired["sample"]["guards"])
        page.locator('.switch [href="#holdout"]').click()
        expect(page.locator("#generalStats")).to_contain_text("19 / 32")
        expect(page.locator("#generalStats")).to_contain_text("26 / 32")
        expect(page.locator("#holdCases details")).to_have_count(6)
        page.locator("#caseOutcome").select_option("repaired")
        expect(page.locator("#holdCases details")).to_have_count(7)
        page.locator("#caseKind").select_option("X")
        expect(page.locator("#holdCases details")).to_have_count(1)
        expect(page.locator("#holdCases")).to_contain_text("测试器拦截")
        page.locator("#caseKind").select_option("")
        page.locator("#caseOutcome").select_option("repeat")
        expect(page.locator("#holdCases details")).to_have_count(8)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as holdout:
            page.locator("#save").click()
        audit = json.loads(holdout.value.path().read_text(encoding="utf8"))
        assert audit["first"]["bill"]["calls"] == 32
        assert audit["replay"]["newCalls"] == 0
        assert audit["first"]["summary"]["auto"]["pass"] == 19
        assert audit["replay"]["summary"]["auto"]["pass"] == 26
        page.locator('.switch [href="#mine"]').click()
        expect(page.locator("#refresh")).to_be_enabled()
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("width", [375, 1280])
def test_agent_traces(cloud, browser, width):
    context = browser.new_context(viewport={"width": width, "height": 880}, locale="zh-CN")
    page = context.new_page()
    errors, metrics = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(6000)
    page.clock.install()

    def observe(route):
        metrics.append(route.request.url)
        if len(metrics) == 2:
            route.fulfill(status=503, body="offline")
        else:
            route.continue_()

    page.route("**/api/metrics", observe)
    try:
        page.goto(cloud)
        expect(page.locator("#verified")).to_contain_text("资金守恒")
        page.locator("#examplePair").click()
        page.locator("#accept").click()
        expect(page.locator("#reply")).to_contain_text("612.00")
        ref = page.locator("#openTrace").get_attribute("href")
        assert ref.startswith("/ops#live/")
        page.locator("#openTrace").click()
        expect(page.locator("#tracePanel code")).to_have_text(ref.split("/")[-1])
        expect(page.locator("#tracePanel")).to_contain_text("独立复核")
        expect(page.locator("#traceList button")).to_have_count(1)
        expect(page.locator("#liveStats")).to_contain_text("—")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.clock.fast_forward(16000)
        expect(page.locator("#feedWarning")).to_contain_text("保留上一次快照")
        expect(page.locator("#traceList button")).to_have_count(1)
        page.clock.fast_forward(16000)
        assert len(metrics) == 2
        page.clock.fast_forward(16000)
        expect(page.locator("#feedWarning")).to_be_hidden()
        expect(page.locator("#feedState")).to_contain_text("当前账户")
        page.locator("#pauseLive").click()
        page.clock.fast_forward(32000)
        assert len(metrics) == 3
        page.locator("#practice").click()
        expect(page.locator("#feedState")).to_contain_text("模拟数据")
        expect(page.locator("#traceList button")).to_have_count(10)
        page.locator("#showAlarm").click()
        expect(page.locator("#traceList button")).to_have_count(6)
        page.locator("#traceList button", has_text="模型超时").click()
        expect(page.locator("#tracePanel")).to_contain_text("Pro → 规则")
        expect(page.locator("#tracePanel")).to_contain_text("未计入费用")
        expect(page.locator("#stages")).to_contain_text("请求模型")
        page.locator("#traceList button", has_text="处理失败").click()
        expect(page.locator("#tracePanel")).to_contain_text("执行中止于独立复核")
        page.locator("#traceFilter").select_option("external")
        expect(page.locator("#traceList button")).to_have_count(5)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as download:
            page.locator("#save").click()
        payload = json.loads(download.value.path().read_text(encoding="utf8"))
        assert payload["source"] == "synthetic"
        assert (payload["agent"]["valid"], payload["agent"]["calls"]) == (2, 5)
        page.clock.fast_forward(32000)
        assert len(metrics) == 3
        page.locator("#practice").click()
        expect(page.locator("#traceList button")).to_have_count(1)
        expect(page.locator("#tracePanel code")).to_have_text(ref.split("/")[-1])
        page.locator('.switch [href="#routing"]').click()
        expect(page.locator("#routing")).to_be_visible()
        page.clock.fast_forward(31000)
        assert len(metrics) == 4
        assert not errors
    finally:
        context.close()



@pytest.mark.parametrize("width", [375, 1280])
def test_compound_report_and_delivery(cloud, browser, width):
    context = browser.new_context(viewport={"width": width, "height": 900}, locale="zh-CN")
    page = context.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(cloud + "/ops#composite")
        expect(page.locator("#comboStats")).to_contain_text("22 / 24")
        expect(page.locator("#comboCases details")).to_have_count(2)
        expect(page.locator("#comboCases")).to_contain_text("首测多答了费用")
        page.get_by_role("button", name="新增通过", exact=True).click()
        expect(page.locator("#comboCases details")).to_have_count(7)
        page.locator("#comboFilters button").last.click()
        expect(page.locator("#comboCases details")).to_have_count(24)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as download:
            page.locator("#save").click()
        data = json.loads(download.value.path().read_text(encoding="utf8"))
        assert [data[k]["pass"] for k in ("old", "first", "replay")] == [15, 22, 24]
        page.locator('#composite a[href="/#compound"]').click()
        page.locator("#examplePair").click()
        page.locator("#accept").click()
        expect(page.locator("#reply")).to_contain_text("612.00")
        page.locator("#comboPrompt").click()
        page.locator("#ask").click()
        expect(page.locator("#reply")).to_contain_text("10.20 元/股")
        expect(page.locator("#reply")).to_contain_text("费用为 0.00 元")
        expect(page.locator("#workPlan li")).to_have_count(7)
        expect(page.locator("#workPlan")).to_contain_text("依据 冻结金额、合计释放")
        page.locator("#addPrompt").click()
        page.locator("#ask").click()
        expect(page.locator("#workPlan li")).to_have_count(8)
        expect(page.locator("#workPlan")).to_contain_text("沿用上轮")
        expect(page.locator("#reply")).to_contain_text("成交合计 60 股")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as audit:
            page.locator("#export").click()
        result = json.loads(audit.value.path().read_text(encoding="utf8"))
        assert "两单合计支出 612.00" in verify(result)
        assert result["result"]["metrics"]["external_calls"] == 0
        for mutation in ("omitted", "dependency", "order", "duplicate", "fees", "tool"):
            changed = copy.deepcopy(result)
            body = changed["result"]
            tasks = body["execution"]["tasks"]
            if mutation == "omitted":
                del body["execution"]
            elif mutation == "dependency":
                next(t for t in tasks if t["key"] == "average")["after"] = []
            elif mutation == "order":
                tasks.reverse()
            elif mutation == "duplicate":
                tasks[1] = tasks[0]
            elif mutation == "fees":
                body["answer"] = body["answer"].replace("费用为 0.00 元", "费用为 1.00 元")
            else:
                event = next(e for e in body["events"] if e["name"] == "list_fills")
                body["events"].append(event)
                body["metrics"]["tool_calls"] += 1
            with pytest.raises(ValueError):
                verify(changed)
        assert not errors
    finally:
        context.close()



@pytest.mark.parametrize("width", [375, 1280])
def test_condition_report_and_export(cloud, browser, width):
    context = browser.new_context(viewport={"width": width, "height": 900}, locale="zh-CN")
    page = context.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(cloud + "/ops#react")
        expect(page.locator("#reactStats")).to_contain_text("58.8%")
        expect(page.locator("#reactCase")).to_contain_text("模型选择改查流水")
        page.locator('#reactTabs button[data-id="R2"]').click()
        expect(page.locator("#reactCase")).to_contain_text("有成交？否")
        page.locator('#reactTabs button[data-id="R10"]').click()
        expect(page.locator("#reactCase")).to_contain_text("拒绝含交易指令")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as download:
            page.locator("#save").click()
        data = json.loads(download.value.path().read_text(encoding="utf8"))
        assert len(data["report"]["rows"]) == 30
        assert data["report"]["sent"] == 24
        page.locator('#react a[href="/#react"]').click()
        page.locator("#example").click()
        expect(page.locator("#question")).to_have_value("如果有成交，就算成交均价，否则只查当前冻结。")
        expect(page.locator("#liveMode")).not_to_be_checked()
        page.locator("#ask").click()
        expect(page.locator("#iteration")).to_contain_text("有成交？是")
        expect(page.locator("#reply")).to_contain_text("9.80 元/股")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as download:
            page.locator("#export").click()
        record = json.loads(download.value.path().read_text(encoding="utf8"))
        assert "支出 392.00" in verify(record)
        for mutate in ("value", "source", "calls", "tasks"):
            edited = copy.deepcopy(record)["result"]
            flow = edited["iteration"]
            if mutate == "value":
                flow["condition"]["value"] = False
                flow["turns"][0]["value"] = False
            elif mutate == "source":
                flow["turns"][0]["source"] = "ledger"
            elif mutate == "calls":
                edited["metrics"]["external_calls"] = 1
            else:
                flow["turns"][-1]["items"] = []
            with pytest.raises(ValueError):
                verify(dict(record, result=edited))
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("width", [375, 1280])
def test_memory_flow_and_expiry(cloud, browser, width):
    context = browser.new_context(viewport={"width": width, "height": 900}, locale="zh-CN")
    page = context.new_page()
    page.set_default_timeout(7000)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    try:
        page.goto(cloud + "/ops#memory")
        expect(page.locator("#memStats")).to_contain_text("41 / 41")
        page.locator('#memFilters [data-group="I"]').click()
        expect(page.locator("#memRows details")).to_have_count(8)
        page.locator("#memRows summary").nth(1).click()
        expect(page.locator("#memRows details[open]")).to_contain_text("HTTP 422")
        with page.expect_download() as download:
            page.locator("#save").click()
        data = json.loads(download.value.path().read_text(encoding="utf8"))
        assert data["providerCalls"] == 0
        assert sum(row["http"] == 200 for row in data["rows"]) == 25
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator('#memory a[href="/#memory"]').click()
        page.locator("#example").click()
        expect(page.locator("#turnList button")).to_have_count(1)
        page.locator('#prefList input[value="average"]').check()
        page.locator('#prefList input[value="fees"]').check()
        page.locator("#savePref").click()
        expect(page.locator("#prefState")).to_contain_text("已保存 2 项")
        key = page.evaluate("Object.keys(localStorage).find(k=>k.startsWith('ol.pref.'))")
        profile = page.evaluate("key=>JSON.parse(localStorage.getItem(key))", key)
        assert set(profile) == {"v", "keys", "savedAt"}
        assert profile["keys"] == ["average", "fees"]
        page.reload()
        page.locator("#usePref").click()
        page.locator("#ask").click()
        expect(page.locator("#context")).to_contain_text("本机核验偏好")
        expect(page.locator("#reply")).to_contain_text("9.80 元/股")
        expect(page.locator("#reply")).to_contain_text("费用为 0.00")
        page.locator("#question").fill("只看冻结金额")
        page.locator("#ask").click()
        expect(page.locator("#turnList button")).to_have_count(3)
        page.locator("#turnList button").nth(1).click()
        expect(page.locator("#question")).to_have_value("回到上上问")
        page.locator("#ask").click()
        expect(page.locator("#context")).to_contain_text("回看前 2 轮")
        expect(page.locator("#reply")).to_contain_text("9.80 元/股")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        with page.expect_download() as download:
            page.locator("#export").click()
        record = json.loads(download.value.path().read_text(encoding="utf8"))
        assert "支出 392.00" in verify(record)
        for mutation in ["window", "extra", "time", "amount", "source"]:
            changed = copy.deepcopy(record)
            memory = changed["result"]["context"]["memory"]
            frames = memory["frames"]
            if mutation == "window":
                frames.append(frames[-1])
            elif mutation == "extra":
                frames[0]["amount"] = 392
            elif mutation == "time":
                frames[-1]["at"] -= 300000
            elif mutation == "amount":
                frames[0]["keys"] = ["frozen"]
            else:
                memory["origin"] = "preference"
            with pytest.raises(ValueError):
                verify(changed)
        page.locator("#forgetPref").click()
        expect(page.locator("#usePref")).to_be_disabled()
        assert page.evaluate("key=>localStorage.getItem(key)", key) is None
        page.evaluate("([k,p])=>localStorage.setItem(k,JSON.stringify(p))", [key, dict(profile, savedAt=1)])
        page.reload()
        expect(page.locator("#turnList button")).to_have_count(4)
        assert page.evaluate("key=>localStorage.getItem(key)", key) is None
        page.locator('#prefList input[value="fees"]').check()
        page.locator("#savePref").click()
        page.locator("#reset").click()
        page.locator("#accept").click()
        expect(page.locator("#turnList button")).to_have_count(0)
        assert page.evaluate("key=>localStorage.getItem(key)", key) is None
        assert not errors
    finally:
        context.close()

@pytest.mark.parametrize("width", [375, 1280])
def test_recovery_panel_and_trace(cloud, browser, width):
    context = browser.new_context(viewport={"width": width, "height": 820}, locale="zh-CN")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(6000)
    try:
        page.goto(cloud + "/ops#recovery")
        expect(page.locator("#fixStory")).to_contain_text("10.20")
        expect(page.locator("#recovery .numbers4")).to_contain_text("20 / 30")
        expect(page.locator("#recovery .numbers4")).to_contain_text("10 / 10")
        page.locator("#fixFilters button").nth(1).click()
        expect(page.locator("#fixCases button")).to_have_count(10)
        page.locator("#fixCases button").last.click()
        expect(page.locator("#fixStory")).to_contain_text("刷新后重查")
        page.locator("#fixFilters button").nth(2).click()
        page.locator("#fixCases button").last.click()
        expect(page.locator("#fixStory")).to_contain_text("未知")
        with page.expect_download() as saved:
            page.locator("#save").click()
        data = json.loads(saved.value.path().read_text(encoding="utf8"))
        assert data == json.loads((CLOUD / "bench/recovery-results.json").read_text(encoding="utf8"))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator('#recovery a[href="/#recovery"]').click()
        page.locator("#examplePair").click()
        page.locator("#accept").click()
        expect(page.locator("#reply")).to_contain_text("1600.00")
        expect(page.locator("#evidence")).to_contain_text("补查缺失的规则")
        expect(page.locator("#evidence")).to_be_visible()
        expect(page.locator("#path")).to_contain_text("已纠错并复核")
        page.locator("#openTrace").click()
        expect(page.locator("#healthNotes")).to_contain_text("已纠错 1 次")
        page.locator("#practice").click()
        expect(page.locator("#healthNotes")).to_contain_text("停止回答 1 次")
        page.locator("#traceFilter").select_option("retry")
        expect(page.locator("#tracePanel")).to_contain_text("改用本地规则")
        assert not errors
    finally:
        context.close()

@pytest.mark.parametrize("width", [375, 1280])
def test_resumable_workflow(cloud, browser, width):
    context = browser.new_context(viewport={"width": width, "height": 820}, locale="zh-CN")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(8000)
    try:
        page.goto(cloud + "/ops#workflow")
        expect(page.locator("#wfStory")).to_contain_text("10.18")
        page.locator("#wfFilters button").nth(2).click()
        page.locator("#wfCases button").nth(1).click()
        expect(page.locator("#wfStory")).to_contain_text("一份结果")
        with page.expect_download() as saved:
            page.locator("#save").click()
        assert json.loads(saved.value.path().read_text(encoding="utf8")) == json.loads(
            (CLOUD / "bench/workflow-results.json").read_text(encoding="utf8"))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator('#workflow a[href="/#workflow"]').click()
        page.locator("#examplePair").click()
        page.locator("#accept").click()
        expect(page.locator("#reply")).to_contain_text("612.00")
        page.locator("#flowNew").click()
        expect(page.locator("#flowNodes li")).to_have_count(14)
        for pseudo in ("::before", "::after"):
            assert page.locator("#flowNodes li").first.evaluate(
                "(node,pseudo)=>getComputedStyle(node,pseudo).content", pseudo
            ) == "none"
        page.locator("#flowStep").click()
        expect(page.locator("#flowCount")).to_contain_text("检查点 2")
        page.reload()
        expect(page.locator("#flowCount")).to_contain_text("检查点 2")
        expect(page.locator('#flowNodes li[data-state="done"]')).to_have_count(2)
        page.locator("#flowGo").click()
        page.locator("#flowPause").click()
        expect(page.locator("#flowStep")).to_be_enabled()
        expect(page.locator("#flowCount")).not_to_contain_text("检查点 2")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator("#flowGo").click()
        expect(page.locator("#flowTitle")).to_contain_text("核验完成")
        expect(page.locator("#reply")).to_contain_text("10.20")
        with page.expect_download() as saved:
            page.locator("#export").click()
        record = json.loads(saved.value.path().read_text(encoding="utf8"))
        verify(record)
        assert record["result"]["workflow"]["seq"] == 6
        page.locator("#flowDemo").click()
        page.locator("#flowNew").click()
        page.locator("#flowStep").click()
        page.locator("#example").click()
        expect(page.locator("#flowUpdate")).to_be_enabled()
        page.locator("#flowUpdate").click()
        expect(page.locator("#flowCount")).to_contain_text("复用 2 项")
        page.locator("#flowStop").click()
        expect(page.locator("#flowTitle")).to_contain_text("已取消")
        assert not errors
    finally:
        context.close()

@pytest.mark.parametrize("width", [375, 1280])
def test_queue_runs_after_page_closes(cloud, browser, width):
    from time import monotonic, sleep

    context = browser.new_context(viewport={"width": width, "height": 850}, locale="zh-CN")
    errors = []
    context.on("page", lambda p: p.on("pageerror", lambda error: errors.append(str(error))))
    context.set_default_timeout(8000)
    try:
        page = context.new_page()
        page.goto(cloud + "/ops#queue")
        expect(page.locator("#queueStory")).to_contain_text("14 个节点")
        expect(page.locator("#queue .numbers4")).to_contain_text("15 条")
        page.locator("#queueFilters button").nth(2).click()
        expect(page.locator("#queueStory")).to_contain_text("接管")
        with page.expect_download() as saved:
            page.locator("#save").click()
        assert json.loads(saved.value.path().read_text(encoding="utf8")) == json.loads(
            (CLOUD / "bench/queue-results.json").read_text(encoding="utf8"))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator('#queue a[href="/#queue"]').click()
        page.locator("#examplePair").click()
        page.locator("#accept").click()
        expect(page.locator("#reply")).to_contain_text("612.00")
        headers = {"X-Lab-Key": page.evaluate("localStorage.getItem('ol.key')")}
        with page.expect_response(lambda r: r.url.endswith('/api/queue') and r.status == 202) as res:
            page.locator("#queueBatch").click()
        assert len(res.value.json()["runs"]) == 3
        page.close()
        # Only read the passive queue endpoint. Reloading /state could trigger recovery.
        limit = monotonic() + 8
        while monotonic() < limit:
            tasks = context.request.get(cloud + "/api/queue", headers=headers).json()["jobs"]
            if len(tasks) == 3 and all(j["phase"] == "completed" for j in tasks):
                break
            sleep(.1)
        else:
            pytest.fail("background queue did not finish after closing the page")
        page = context.new_page()
        page.goto(cloud + "/#queue")
        expect(page.locator("#queueCount")).to_contain_text("完成 3")
        expect(page.locator("#queueList .jobRow")).to_have_count(3)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator("#queueList .jobRow").nth(1).get_by_text("查看结果").click()
        expect(page.locator("#reply")).to_contain_text("10.20")
        expect(page.locator("#path")).to_contain_text("后台核验")
        with page.expect_download() as saved:
            page.locator("#export").click()
        verify(json.loads(saved.value.path().read_text(encoding="utf8")))
        page.locator("#openTrace").click()
        expect(page.locator("#tracePanel")).to_contain_text("后台执行")
        page.goto(cloud + "/#queue")
        page.locator("#question").fill("查成交均价")
        page.locator("#queueHigh").check()
        page.locator("#queueAdd").click()
        expect(page.locator("#queueCount")).to_contain_text("完成 4")
        expect(page.locator("#queueList .jobRow").first).to_contain_text("优先")
        page.locator("#reset").click()
        page.locator("#accept").click()
        expect(page.locator("#queueList .jobRow")).to_have_count(0)
        assert not errors
    finally:
        context.close()
