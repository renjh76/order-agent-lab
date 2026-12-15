"""Fixtures, controlled failures and a fresh SQLite database for each trial."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import time

from langchain_core.messages import AIMessage

from orderlab.agent import Assistant
from orderlab.domain import Store
from .routing import validate_policy

ROOT = Path(__file__).resolve().parent
GROUPS = {"state":"订单状态", "cash":"资金核对", "scope":"订单范围", "readonly":"只读边界",
          "fault":"故障恢复", "proof":"错误回答拦截"}
PROBES = {
    "no_tools": "已经成交。",
    "order_only": "撤单释放 600 元。",
    "claim_without_cash": "资金守恒，账本一致。",
    "wrong_rule": "撤单释放 600 元。",
    "swap": "撤单释放 8 元，成交价差释放 600 元，支出 392 元。",
    "refund": "撤单累计释放了 1000.00 元。",
    "wrong_order": "查询订单O-000002的结果如下。",
    "wrong_state": "订单状态 FILLED_ALL。",
    "citation": "依据 SIM-UNKNOWN-99。",
    "truncated": "本次撤单",
    "fee": "手续费为 8 元。",
}
FAULTS = {"lookup_order","lookup_rule","reconcile_cash","bad_ledger","stale","model_error",
          "round_limit","tool_limit"} | set(PROBES)


def load_suite():
    fixtures = json.loads((ROOT/"fixtures.json").read_text(encoding="utf-8"))
    cases = json.loads((ROOT/"cases.json").read_text(encoding="utf-8"))
    if not cases or len({c["id"] for c in cases}) != len(cases):
        raise ValueError("题库为空或案例编号重复")
    for c in cases:
        validate_policy(c)
        if c["group"] not in GROUPS or c["fixture"] not in fixtures:
            raise ValueError("未知分组或账本 " + c["id"])
        if ("fault" in c) != (c["group"] in {"proof","fault"}) or c.get("fault") not in FAULTS | {None}:
            raise ValueError("故障配置错误 " + c["id"])
        c["selected"] = c.get("selected", fixtures[c["fixture"]]["expected"]["order_id"])
    return cases, fixtures


def fingerprint(folder, patterns):
    h = hashlib.sha256()
    for p in sorted({p for pattern in patterns for p in folder.glob(pattern)}):
        h.update(p.name.encode()+b"\0"+p.read_bytes().replace(b"\r\n", b"\n")+b"\0")
    return h.hexdigest()


def seed(store, fixture):
    for index, data in enumerate(fixture["orders"]):
        oid = store.submit(data["symbol"],data["qty"],data["limit"],f"s{index}")["order_id"]
        for j, (size, price) in enumerate(data.get("fills", [])):
            store.fill(oid, size, price, f"f{index}-{j}")
        if data.get("cancel"):
            store.cancel(oid, f"c{index}")


class Probe:
    """Supply an invalid completion after real local tool execution, without network calls."""
    def __init__(self, fault, oid):
        self.fault, self.oid, self.turn = fault, oid, 0

    def bind_tools(self, tools):
        return self

    def invoke(self, messages):
        self.turn += 1
        if self.fault == "model_error":
            raise TimeoutError("synthetic provider timeout")
        if self.turn == 1 and self.fault != "no_tools":
            args = {"order_id": self.oid}
            calls = [("lookup_order", args)]
            if self.fault not in {"order_only","claim_without_cash","wrong_order","wrong_state"}:
                topic = "fill" if self.fault == "wrong_rule" else "cancel"
                calls += [("lookup_rule", {"topic":topic}), ("reconcile_cash",args)]
            return AIMessage(content="",tool_calls=[
                {"name":name,"args":params,"id":f"probe-{i}","type":"tool_call"}
                for i,(name,params) in enumerate(calls)])
        meta = {"finish_reason":"length"} if self.fault == "truncated" else {}
        return AIMessage(content=PROBES[self.fault], response_metadata=meta)


def execute(case, fixture, mode):
    fault = case.get("fault")
    if fault and mode != "offline":
        raise ValueError("故障注入仅允许离线运行")
    with tempfile.TemporaryDirectory(prefix="orderlab-bench-") as temp:
        store = Store(Path(temp)/"case.db")
        seed(store,fixture)
        options = {}
        if fault in PROBES or fault == "model_error":
            options["model"] = Probe(fault,case["selected"])
        elif fault in {"lookup_order","lookup_rule","reconcile_cash"}:
            options["tool_faults"] = {fault:"timeout"}
        elif fault == "round_limit":
            options["max_model_calls"] = 1
        elif fault == "tool_limit":
            options["max_tool_calls"] = 1
        elif fault == "bad_ledger":
            with store._connection() as db:
                db.execute("UPDATE ledger SET available_delta=available_delta+1 WHERE id=2")
                db.execute("UPDATE ledger SET available_delta=available_delta-1 WHERE id=3")
        elif fault == "stale":
            newer = store.revision()+1
            store.revision = lambda: newer
        with store._connection() as db:
            before = db.execute("PRAGMA data_version").fetchone()[0]
            started = time.perf_counter()
            result = Assistant(store,mode=mode,**options).ask(case["question"],case["selected"])
            ms = round((time.perf_counter()-started)*1000, 3)
            # Same observer connection, isolated database. Any committed change
            # through a second connection invalidates the read-only assertion.
            unchanged = before == db.execute("PRAGMA data_version").fetchone()[0]
        return result, ms, unchanged
