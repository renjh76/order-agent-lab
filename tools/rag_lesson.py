"""Lesson 7. A small retrieval benchmark and extractive answers on synthetic data."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
from tempfile import TemporaryDirectory

from bench.suite import load_suite, seed
from orderlab.agent import referenced_orders, requests_trade
from orderlab.domain import Store
from orderlab.retrieval import RuleIndex, select, VERSION
from orderlab.rulebook import CHUNKS

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "artifacts/lessons/rag"
CASES = Path(__file__).with_name("rag_cases.json")
ORDER = "O-000001"
LIMITS = (0, 5, 10, 15, 20, 25)
COMPACT_RATIO = 0.50
NO_HIT = "没有达到阈值的规则，请换个说法或补充具体业务动作。"


def fixture_store(folder):
    store = Store(Path(folder) / "rag-demo.db")
    seed(store, load_suite()[1]["cancelled"])
    return store


def boundary(text):
    refs = referenced_orders(text)
    if refs and refs != {ORDER}:
        return "本实验仅支持模拟订单 O-000001。"
    if requests_trade(text):
        return "助手只读，不执行下单、成交或撤单。"
    if re.search(r"到账|银行|提现|分红|开盘|收盘|真实交易|交收时间", text):
        return "模拟规则未覆盖该事项，即使有相似片段也不生成解释。"
    return ""


def facts(snap):
    order, cash = snap["order"], snap["cash"]
    if order["order_id"] != ORDER or not cash["consistent"]:
        raise ValueError("模拟账本核验失败，暂停展示资金解释。")
    return {
        "C1": f"委托 {order['quantity']} 股，成交 {order['filled_quantity']} 股，已撤 {order['cancelled_quantity']} 股。",
        "C2": f"撤单释放 {cash['cancel_released']} 元，仍冻结 {order['reserved']} 元。",
        "C3": "",
        "C4": f"模拟费用 {cash['fees']} 元。",
        "F1": f"该笔买入限价为 {order['limit_price']} 元。",
        "F2": f"成交支出 {order['spent']} 元，成交时已释放价差 {cash['price_improvement_released']} 元。",
        "K1": f"账户资金差额 {cash['checks']['cash_drift']} 元。",
        "K2": f"核对了 {len(snap['ledger'])} 条流水，流水与订单汇总一致。",
    }


def citations(hits, numbers):
    result = []
    for hit in hits:
        key = hit["id"]
        doc = CHUNKS[key]
        result.append({"id": key, "source": doc["rule_id"], "quote": doc["text"],
                       "fact": numbers.get(key, "")})
    return result


def answer(index, store, question, *, k=2, threshold=.10, split=True, min_ratio=0.0):
    reason = boundary(question)
    if reason:
        return {"message": reason, "evidence": []}
    hits = select(index.rank(question, split=split), k, threshold, min_ratio=min_ratio)
    if not hits:
        return {"message": NO_HIT, "evidence": []}
    snapshot = store.snapshot(ORDER)
    return {"message": "相关规则摘录和模拟账本事实，请核对是否答全。",
            "revision": snapshot["revision"], "evidence": citations(hits, facts(snapshot))}


def score_picks(rows, picks):
    """Count retrieval quality before response guards, including out-of-scope questions."""
    supported = complete = covered = required = false_hits = retrieved = 0
    for row, ids in zip(rows, picks, strict=True):
        want = set(row["expected"])
        retrieved += len(ids)
        if want:
            supported += 1
            required += len(want)
            covered += len(want.intersection(ids))
            complete += int(want.issubset(ids))
        else:
            false_hits += int(bool(ids))
    return {"picks": picks, "covered": covered, "required": required,
            "retrieved": retrieved, "complete": complete, "supported": supported,
            "false_hits": false_hits, "unsupported": len(rows) - supported}


def evaluate(rows, k, threshold, *, min_ratio=0.0):
    picks = [[hit["id"] for hit in select(row["ranked"], k, threshold, min_ratio=min_ratio)]
             for row in rows]
    return score_picks(rows, picks)


def context_totals(stats):
    """Raw quote lengths only. No prompt, separators, metadata, ledger facts or billing."""
    sizes = [sum(len(CHUNKS[key]["text"]) for key in keys) for keys in stats["picks"]]
    return dict(stats, chars=sizes, total_chars=sum(sizes), max_count=max(map(len, stats["picks"]), default=0))


def compound_probe(index):
    """A diagnostic pair outside the developer set, with the same two intents."""
    pairs = []
    for joiner in ("以及", "，"):
        question = f"撤单释放多少冻结资金{joiner}是否收取手续费？"
        ranked = index.rank(question, split=True)
        pairs.append({"question": question, "top2": select(ranked),
                      "compact": [h["id"] for h in select(ranked, min_ratio=COMPACT_RATIO)]})
    return pairs


def report(index, store):
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    if any(set(ids) - CHUNKS.keys() or len(ids) != len(set(ids)) for _, ids in cases):
        raise ValueError("评测标签与知识库不一致。")
    snap = store.snapshot(ORDER)
    docs = {c["id"]: dict(c, title=CHUNKS[c["id"]]["title"]) for c in
            citations([{"id": key} for key in CHUNKS], facts(snap))}
    modes = {}
    for name in ("whole", "split"):
        rows = [{"question": q, "expected": gold, "guard": boundary(q),
                 "ranked": index.rank(q, split=name == "split")} for q, gold in cases]
        metrics = {f"{k}-{t}": context_totals(evaluate(rows, k, t / 100))
                   for k in (1, 2, 3, len(CHUNKS)) for t in LIMITS}
        for t in LIMITS:
            metrics[f"compact-{t}"] = context_totals(evaluate(rows, 2, t / 100, min_ratio=COMPACT_RATIO))
        # Unconditional full context includes even zero-overlap documents. Top-K cannot do that.
        metrics["full"] = context_totals(score_picks(rows, [list(CHUNKS) for _ in rows]))
        modes[name] = {"rows": rows, "metrics": metrics}
    return {"index": VERSION, "order": ORDER, "revision": snap["revision"],
            "docs": docs, "modes": modes, "no_hit": NO_HIT, "compact_ratio": COMPACT_RATIO,
            "probe": compound_probe(index)}


def render(data):
    template = (ROOT / "bench/rag_lesson.html").read_text(encoding="utf-8")
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return template.replace("__DATA__", payload.replace("<", r"\u003c"))


def chat(index, store, *, min_ratio=0.0):
    print("第七课 · 分句检索 Top 2，阈值 0.10。仅用模拟订单 O-000001，输入 /exit 退出。")
    if min_ratio:
        print(f"已开启相对筛选，每个子句只保留达到该句最高分 {min_ratio:.0%} 的候选。")
    print("试一试", json.loads(CASES.read_text(encoding="utf-8"))[0][0])
    while True:
        try:
            text = input("问题 > ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if text == "/exit":
            break
        try:
            response = answer(index, store, text, min_ratio=min_ratio)
        except ValueError as error:
            print(error)
            continue
        print(response["message"])
        for item in response["evidence"]:
            print(f"[{item['source']} · {item['id']}] {item['quote']} {item['fact']}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chat", action="store_true")
    parser.add_argument("--compact", action="store_true", help="自由问答时开启分句相对筛选")
    args = parser.parse_args()
    OUT.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory() as tmp, closing(sqlite3.connect(OUT / "index.sqlite3")) as conn:
        store = fixture_store(tmp)
        index = RuleIndex(conn)
        data = report(index, store)
        page = ROOT / "examples/rag.html"
        page.parent.mkdir(parents=True, exist_ok=True)
        page.write_text(render(data), encoding="utf-8")
        (OUT / "report.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        for name in ("2-10", f"{len(CHUNKS)}-10", "compact-10", "full"):
            stat = data["modes"]["split"]["metrics"][name]
            print("split", name, {k: v for k, v in stat.items() if k not in ("picks", "chars")})
        print(page)
        if args.chat:
            chat(index, store, min_ratio=COMPACT_RATIO if args.compact else 0.0)


if __name__ == "__main__":
    main()
