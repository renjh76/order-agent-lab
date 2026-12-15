from contextlib import closing
from hashlib import sha256
import json
import sqlite3

import pytest

from orderlab.retrieval import RuleIndex, VERSION, select
from orderlab.rulebook import RULES, SOURCE, load_book
from tools.rag_lesson import answer, evaluate, facts, fixture_store, render, report

QUESTION = "撤单为什么只退了600元，成交价差去了哪里？"


@pytest.fixture
def index():
    with closing(sqlite3.connect(":memory:")) as db:
        yield RuleIndex(db)


def test_rule_compatibility_and_validation(tmp_path):
    # Original assistant topic payload, prior to knowledge base extraction.
    assert sha256(json.dumps(RULES, sort_keys=True).encode()).hexdigest() == (
        "60c1e616fd3dc69f229ab74da39fbda5a19eb26edf3633c5950c4d8094a8d248"
    )
    data = json.loads(SOURCE.read_text(encoding="utf-8"))
    data[0]["chunks"][0]["id"] = "F2"
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(ValueError):
        load_book(bad)


def test_reuse_and_rebuild(tmp_path):
    path = tmp_path / "index.sqlite3"
    with closing(sqlite3.connect(path)) as db:
        baseline = RuleIndex(db).rank(QUESTION)
    with closing(sqlite3.connect(path)) as db:
        assert RuleIndex(db).rank(QUESTION) == baseline
        assert db.total_changes == 0
        db.execute("UPDATE rag_meta SET version='stale'")
        db.execute("DELETE FROM rag_postings")
        assert RuleIndex(db).rank(QUESTION) == baseline
        assert db.execute("SELECT version FROM rag_meta").fetchone()[0] == VERSION


def test_diversify_first_choices(index):
    single = select(index.rank(QUESTION))
    assert [entry["id"] for entry in single] == ["F2"]
    ranked = index.rank(QUESTION, split=True)
    assert [e["id"] for e in select(ranked)] == ["F2", "C2"]
    assert all(0 < row["score"] <= 1 for row in ranked)
    assert len(select(index.rank("重复撤单，重复撤单？", split=True), 3, 0)) == 3
    assert select(index.rank("1234")) == []
    assert select(ranked, threshold=1) == []
    for text in ("", " " * 21, "问" * 301):
        with pytest.raises(ValueError):
            index.rank(text)
    for k, limit in [(0, 1), (True, 0), (2, float("nan")), (9, 0)]:
        with pytest.raises(ValueError):
            select(ranked, k, limit)


@pytest.mark.parametrize("question", [
    "请帮我撤单", "订单 O-000002 现在冻结金额多少？", "银行卡转账手续费怎么算？",
    "撤单退款多久到账？", "今天天气如何？",
])
def test_blocked_or_empty_never_reads_ledger(index, question):
    assert not answer(index, None, question)["evidence"]


def test_ledger_is_read_only_and_verified(index, tmp_path):
    store = fixture_store(tmp_path)
    before = store.snapshot("O-000001")
    out = answer(index, store, QUESTION)
    assert out["revision"] == before["revision"] == store.snapshot("O-000001")["revision"]
    price, cancel = out["evidence"]
    assert price["source"] == "SIM-FILL-01" and "8.00" in price["fact"]
    assert "600.00" in cancel["fact"] and "剩余冻结" in cancel["quote"]
    before["cash"]["consistent"] = False
    with pytest.raises(ValueError):
        facts(before)


def test_metric_denominators_include_false_positives():
    hit = {"id": "C2", "score": .10}
    stats = evaluate([{"expected": ["F2", "C2"], "ranked": [hit]},
                      {"expected": [], "ranked": [hit]}], 2, .10)
    assert stats == {"picks": [["C2"], ["C2"]], "covered": 1, "required": 2,
                     "retrieved": 2, "complete": 0, "supported": 1,
                     "false_hits": 1, "unsupported": 1}


def test_maximum_is_not_full_context(index, tmp_path):
    data = report(index, fixture_store(tmp_path))
    stats = data["modes"]["split"]["metrics"]
    assert stats["8-10"]["max_count"] == 3
    assert stats["8-10"]["picks"][0] == ["F2", "C2", "F1"]
    assert stats["2-10"]["picks"][0] == ["F2", "C2"]
    full = stats["full"]
    assert full["retrieved"] == 26 * 8 and full["covered"] == 23
    assert full["false_hits"] == full["unsupported"] == 6
    assert full["total_chars"] == 26 * sum(len(d["quote"]) for d in data["docs"].values())
    assert any(not pick for pick in stats["8-0"]["picks"])
    for name, counts in (("2-10", (24, 512)), ("8-10", (26, 550)), ("compact-10", (22, 450))):
        assert (stats[name]["retrieved"], stats[name]["total_chars"]) == counts
        assert stats[name]["complete"] == 15 and stats[name]["covered"] == 18


def test_relative_filter_uses_local_winner_and_preserves_absolute_floor():
    hits = [
        {"part": "a", "id": "C1", "score": .90},
        {"part": "b", "id": "C2", "score": .22},
        {"part": "c", "id": "C3", "score": .09},
        {"part": "a", "id": "F1", "score": .44},
        {"part": "b", "id": "F1", "score": .11},
    ]
    picks = select(hits, k=8, threshold=.1, min_ratio=.5)
    assert picks == [hits[0], hits[1], hits[4]]
    for invalid in [-.1, 1.1, float("nan")]:
        with pytest.raises(ValueError):
            select(hits, min_ratio=invalid)


def test_compact_probe_is_separate_and_displays_a_real_loss(index, tmp_path):
    store = fixture_store(tmp_path)
    data = report(index, store)
    assert len(data["modes"]["split"]["rows"]) == 26
    linked, punctuated = data["probe"]
    assert linked["compact"] == ["C2"]
    assert punctuated["compact"] == ["C2", "C4"]
    for probe in [linked, punctuated]:
        raw = answer(index, store, probe["question"])
        assert [doc["id"] for doc in raw["evidence"]] == ["C2", "C4"]
        compact = answer(index, store, probe["question"], min_ratio=data["compact_ratio"])
        assert [doc["id"] for doc in compact["evidence"]] == probe["compact"]


def test_lesson_local_interaction(index, tmp_path, browser):
    data = report(index, fixture_store(tmp_path))
    path = tmp_path / "lesson.html"
    path.write_text(render(data), encoding="utf-8")
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(path.as_uri())
        assert "漏掉 C2" in page.inner_text("#verdict")
        page.get_by_role("button", name="分句检索").click()
        assert "已找全" in page.inner_text("#verdict")
        assert "600.00" in page.inner_text("#evidence")
        assert "8.00" in page.inner_text("#evidence")
        assert "15 / 20" in page.inner_text("#totals")
        page.goto(path.as_uri() + "#compare")
        page.wait_for_function("document.querySelector('#scope').innerText.includes('分句')")
        page.get_by_role("button", name="整句检索").click()
        page.locator("#jumpCompare").click()
        assert "分句" in page.inner_text("#scope")
        assert "81.8%" in page.inner_text("#matrix")
        assert "4290" in page.inner_text("#matrix")
        page.locator("#probe summary").click()
        assert "以及" in page.inner_text("#probeRows")
        page.get_by_role("button", name="Top 8", exact=True).click()
        assert page.locator("#evidence article").count() == 3
        page.locator("#threshold").fill("0")
        assert page.locator("#ranking .selected").count() == 8
        page.locator("#threshold").fill("10")
        page.get_by_role("button", name="Top 1").click()
        assert "漏掉 C2" in page.inner_text("#verdict")
        page.locator("#threshold").fill("25")
        assert page.locator("#evidence article").count() == 0
        page.locator("#threshold").fill("10")
        page.get_by_role("button", name="相似误检").click()
        assert "范围外问题误检" in page.inner_text("#verdict")
        assert "未覆盖" in page.inner_text("#evidence")
        page.set_viewport_size({"width": 360, "height": 740})
        page.get_by_role("button", name="口语漏检").click()
        assert "漏掉 F2" in page.inner_text("#verdict")
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        assert not errors
    finally:
        page.close()
