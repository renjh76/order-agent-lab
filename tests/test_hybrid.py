"""Frozen retrieval records are checked offline, without weights or API traffic."""
import pytest

from orderlab.hybrid import expand, search
from tools.blind_retrieval import read


def test_cross_runtime_snapshots():
    previous = read("cloud/bench/stress.json")
    for dataset in [read("cloud/bench/blind.json")["methods"], *previous.values()]:
        for r in dataset["rerank"]["rows"]:
            assert [h["id"] for h in search(r["question"])] == r["predicted"]
    for r in read("cloud/bench/recheck.json"):
        q = expand(r["question"])
        assert ([h["id"] for h in search(q)] if q else []) == r["after"]


def test_vocabularies_match():
    for which in ["intent_signals", "query_terms", "rulebook"]:
        assert read(f"cloud/src/{which}.json") == read(f"orderlab/{which}.json")


@pytest.mark.parametrize("question, ids", [
    ("平台费是另付的吗？",["C4"]),
    ("我不小心双击取消，之前的退款会再算一次吗？",["C3"]),
    ("实际成交价的上限是多少，少花的会退吗？",["F1","F2"]),
    ("怎么逐笔核对流水？",["K2"]),
    ("请问银行卡提现费用是多少？",[]),
    ("信用卡的手续费有折扣吗？",[]),
    ("这个发票税点是多少？",[]),
])
def test_topic_examples(question, ids):
    q = expand(question)
    actual = {h["id"] for h in search(q)} if q else set()
    assert actual == set(ids)
