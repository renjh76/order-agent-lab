from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from collections import defaultdict
from contextlib import contextmanager
from decimal import Decimal
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .audit import replay


class DomainError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        self.code, self.message, self.status = code, message, status
        super().__init__(message)


def cents(value: Any) -> int:
    if isinstance(value, bool) or not re.fullmatch(r"\d{1,8}(?:\.\d{1,2})?", str(value)):
        raise DomainError("INVALID_PRICE", "金额须为最多两位小数的正数")
    amount = Decimal(str(value))
    if not Decimal("0") < amount <= Decimal("1000000"):
        raise DomainError("INVALID_PRICE", "价格必须大于 0 且不超过 1,000,000")
    return int(amount * 100)


def money(value: int) -> str:
    return str((Decimal(value) / 100).quantize(Decimal("0.00")))


def quantity(value: Any) -> int:
    if type(value) is not int or not 1 <= value <= 1_000_000:
        raise DomainError("INVALID_QUANTITY", "数量须为 1 至 1,000,000 的整数")
    return value


def order_number(value: str) -> int:
    if not isinstance(value, str) or not re.fullmatch(r"O-\d{6,10}", value):
        raise DomainError("INVALID_ORDER_ID", "订单号格式为 O-000001")
    return int(value[2:])


def public_order(row: sqlite3.Row) -> dict:
    return {
        "order_id": f"O-{row['id']:06d}", "symbol": row["symbol"],
        "quantity": row["quantity"], "filled_quantity": row["filled_quantity"],
        "remaining_quantity": row["quantity"] - row["filled_quantity"],
        "limit_price": money(row["limit_cents"]), "status": row["status"],
        "reserved": money(row["reserved_cents"]), "spent": money(row["spent_cents"]),
        "open_quantity": row["quantity"]-row["filled_quantity"] if row["status"] in ("SUBMITTED", "FILLED_PART") else 0,
        "cancelled_quantity": row["quantity"]-row["filled_quantity"] if row["status"].startswith("CANCELLED") else 0,
    }


SCHEMA = """
CREATE TABLE IF NOT EXISTS account (
 id INTEGER PRIMARY KEY CHECK(id=1), initial_cents INTEGER NOT NULL,
 available_cents INTEGER NOT NULL CHECK(available_cents>=0),
 frozen_cents INTEGER NOT NULL CHECK(frozen_cents>=0),
 spent_cents INTEGER NOT NULL CHECK(spent_cents>=0)
);
CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT NOT NULL,
 quantity INTEGER NOT NULL CHECK(quantity>0), limit_cents INTEGER NOT NULL CHECK(limit_cents>0),
 filled_quantity INTEGER NOT NULL DEFAULT 0 CHECK(filled_quantity>=0 AND filled_quantity<=quantity),
 reserved_cents INTEGER NOT NULL CHECK(reserved_cents>=0),
 spent_cents INTEGER NOT NULL DEFAULT 0 CHECK(spent_cents>=0),
 status TEXT NOT NULL CHECK(status IN ('SUBMITTED','FILLED_PART','FILLED_ALL','CANCELLED_PART','CANCELLED_ALL'))
);
CREATE TABLE IF NOT EXISTS fills (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id),
 quantity INTEGER NOT NULL, price_cents INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id),
 event TEXT NOT NULL, available_delta INTEGER NOT NULL, frozen_delta INTEGER NOT NULL,
 spent_delta INTEGER NOT NULL, request_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
 request_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, response TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS fills_by_order ON fills(order_id,id);
CREATE INDEX IF NOT EXISTS ledger_by_order ON ledger(order_id,id);
"""


class Store:
    """One simulated account. Integer cents in SQLite, Decimal at the boundary.

    inject_cancel_bug is used ONLY for the recorded mutation experiment.
    Normal writes check conservation before commit; the injected version
    deliberately bypasses that check to demonstrate detection from the UI.
    """

    def __init__(self, path: Path | str, *, inject_cancel_bug: bool = False):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.inject_cancel_bug = inject_cancel_bug
        with self._connection() as c:
            c.execute("PRAGMA journal_mode=WAL")
            c.executescript(SCHEMA)
            c.execute("INSERT OR IGNORE INTO account VALUES (1,1000000,1000000,0,0)")

    @contextmanager
    def _connection(self):
        c = sqlite3.connect(self.path, timeout=3, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        try:
            yield c
        finally:
            c.close()

    @contextmanager
    def _read(self):
        with self._connection() as c:
            c.execute("BEGIN")
            try:
                yield c
            finally:
                c.rollback()

    @staticmethod
    def _get(c, order_id):
        row = c.execute("SELECT * FROM orders WHERE id=?", (order_number(order_id),)).fetchone()
        if row is None:
            raise DomainError("ORDER_NOT_FOUND", "未找到该模拟订单", 404)
        return row

    @staticmethod
    def _checks(c) -> dict:
        a = c.execute("SELECT * FROM account WHERE id=1").fetchone()
        # Global sums can balance even if cash is attributed to the wrong order.
        # Read each table once, preserving the event order within each order.
        fills, entries = defaultdict(list), defaultdict(list)
        fill_total = reserved = spent = 0
        available_delta = frozen_delta = spent_delta = 0
        for oid, qty, price in c.execute("SELECT order_id,quantity,price_cents FROM fills ORDER BY id"):
            fills[oid].append((qty, price))
            fill_total += qty * price
        for oid, event, av, fr, sp in c.execute(
            "SELECT order_id,event,available_delta,frozen_delta,spent_delta FROM ledger ORDER BY id"
        ):
            entries[oid].append((event, av, fr, sp))
            available_delta += av
            frozen_delta += fr
            spent_delta += sp
        orders_ok = entries_ok = True
        for row in c.execute("SELECT * FROM orders"):
            oid = row["id"]
            reserved += row["reserved_cents"]
            spent += row["spent_cents"]
            actual = entries.pop(oid, [])
            try:
                expected = replay(row["quantity"], row["limit_cents"], fills.pop(oid, []),
                                  row["status"].startswith("CANCELLED"))
            except ValueError:
                orders_ok = entries_ok = False
                continue
            if actual != expected.entries:
                entries_ok = False
            if (row["status"], row["filled_quantity"], row["reserved_cents"], row["spent_cents"]) != (
                expected.status, expected.filled, expected.reserved, expected.spent
            ):
                orders_ok = False
        drift = a["available_cents"] + a["frozen_cents"] + a["spent_cents"] - a["initial_cents"]
        return {
            "cash_conserved": drift == 0,
            "order_totals_match": (reserved, spent) == (a["frozen_cents"], a["spent_cents"]),
            "ledger_matches": (a["initial_cents"]+available_delta, frozen_delta, spent_delta) == (
                a["available_cents"], a["frozen_cents"], a["spent_cents"]),
            "order_ledger_matches": entries_ok and not entries,
            "fills_match": fill_total == a["spent_cents"] and not fills,
            "order_reserves_match": orders_ok,
            "cash_drift": money(drift),
        }

    def _command(self, request_id: str, payload: dict, action):
        if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", request_id):
            raise DomainError("INVALID_REQUEST_ID", "请求编号须为 1 至 80 位字母、数字或 ._:-")
        fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
        with self._connection() as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                cached = c.execute("SELECT * FROM requests WHERE request_id=?", (request_id,)).fetchone()
                if cached:
                    if cached["payload_hash"] != fingerprint:
                        raise DomainError("IDEMPOTENCY_CONFLICT", "同一请求编号不能用于不同操作或参数", 409)
                    result = json.loads(cached["response"])
                else:
                    result = action(c)
                    if not self.inject_cancel_bug:
                        check = self._checks(c)
                        if not all(v for k,v in check.items() if k != "cash_drift"):
                            raise DomainError("INVARIANT_VIOLATION", "账本校验失败，操作已回滚", 409)
                    c.execute("INSERT INTO requests VALUES (?,?,?)", (request_id, fingerprint, json.dumps(result)))
                c.commit()
                return result
            except Exception:
                c.rollback()
                raise

    @staticmethod
    def _event(c, order_id, event, available, frozen, spent, request_id):
        c.execute("UPDATE account SET available_cents=available_cents+?, frozen_cents=frozen_cents+?, spent_cents=spent_cents+? WHERE id=1", (available,frozen,spent))
        c.execute("INSERT INTO ledger (order_id,event,available_delta,frozen_delta,spent_delta,request_id) VALUES (?,?,?,?,?,?)", (order_id,event,available,frozen,spent,request_id))

    def submit(self, symbol, qty, price, request_id):
        if not isinstance(symbol, str) or not re.fullmatch(r"[A-Z][A-Z0-9]{0,9}", symbol):
            raise DomainError("INVALID_SYMBOL", "模拟标的须为 1 至 10 位大写字母或数字")
        q, p = quantity(qty), cents(price)
        def action(c):
            reserve = q*p
            if c.execute("SELECT available_cents FROM account WHERE id=1").fetchone()[0] < reserve:
                raise DomainError("INSUFFICIENT_FUNDS", "可用资金不足", 409)
            cursor = c.execute("INSERT INTO orders(symbol,quantity,limit_cents,reserved_cents,status) VALUES(?,?,?,?,'SUBMITTED')", (symbol,q,p,reserve))
            oid = cursor.lastrowid
            self._event(c, oid, "RESERVE", -reserve, reserve, 0, request_id)
            return public_order(self._get(c, f"O-{oid:06d}"))
        return self._command(request_id, {"op":"submit","symbol":symbol,"qty":q,"price":p}, action)

    def fill(self, order_id, qty, price, request_id):
        q, p = quantity(qty), cents(price)
        def action(c):
            row = self._get(c, order_id)
            if row["status"] not in ("SUBMITTED", "FILLED_PART"):
                raise DomainError("ORDER_CLOSED", "已关闭订单不能继续成交", 409)
            if q > row["quantity"]-row["filled_quantity"]:
                raise DomainError("OVERFILL", "成交数量不能超过剩余委托数量", 409)
            if p > row["limit_cents"]:
                raise DomainError("PRICE_ABOVE_LIMIT", "买入成交价不能高于限价", 409)
            spent, frozen = q*p, q*row["limit_cents"]
            filled = row["filled_quantity"]+q
            status = "FILLED_ALL" if filled == row["quantity"] else "FILLED_PART"
            c.execute("UPDATE orders SET filled_quantity=?,spent_cents=spent_cents+?,reserved_cents=reserved_cents-?,status=? WHERE id=?", (filled,spent,frozen,status,row["id"]))
            c.execute("INSERT INTO fills(order_id,quantity,price_cents) VALUES (?,?,?)", (row["id"],q,p))
            self._event(c, row["id"], "FILL", frozen-spent, -frozen, spent, request_id)
            return public_order(self._get(c, order_id))
        return self._command(request_id, {"op":"fill","order_id":order_id,"qty":q,"price":p}, action)

    def cancel(self, order_id, request_id):
        def action(c):
            row = self._get(c, order_id)
            if row["status"] in ("CANCELLED_PART", "CANCELLED_ALL"):
                return public_order(row)  # new request id also cannot release twice
            if row["status"] == "FILLED_ALL":
                raise DomainError("ORDER_CLOSED", "全部成交的订单不能撤销", 409)
            remaining = row["reserved_cents"]
            # Deliberate mutant: original reservation instead of remaining reserve.
            released = row["quantity"]*row["limit_cents"] if self.inject_cancel_bug else remaining
            status = "CANCELLED_PART" if row["filled_quantity"] else "CANCELLED_ALL"
            c.execute("UPDATE orders SET status=?,reserved_cents=0 WHERE id=?", (status,row["id"]))
            self._event(c, row["id"], "CANCEL", released, -remaining, 0, request_id)
            return public_order(self._get(c, order_id))
        return self._command(request_id, {"op":"cancel","order_id":order_id}, action)

    def get_order(self, order_id):
        with self._read() as c:
            return public_order(self._get(c, order_id))

    def state(self):
        with self._read() as c:
            a = c.execute("SELECT * FROM account WHERE id=1").fetchone()
            return {
                "account": {k: money(a[k+"_cents"]) for k in ("initial","available","frozen","spent")},
                "orders": [public_order(r) for r in c.execute("SELECT * FROM orders ORDER BY id DESC")],
                "ledger": [{"id":r["id"],"order_id":f"O-{r['order_id']:06d}","event":r["event"],
                  "available_delta":money(r["available_delta"]),"frozen_delta":money(r["frozen_delta"]),
                  "spent_delta":money(r["spent_delta"])} for r in c.execute("SELECT * FROM ledger ORDER BY id DESC")],
                "checks": self._checks(c),
                "revision": c.execute('SELECT COALESCE(MAX(id),0) FROM ledger').fetchone()[0],
            }

    def reconcile(self, order_id):
        return self.snapshot(order_id)["cash"]

    def revision(self):
        with self._read() as c:
            return c.execute('SELECT COALESCE(MAX(id),0) FROM ledger').fetchone()[0]

    def snapshot(self, order_id):
        """All evidence for a question comes from one SQLite read transaction."""
        with self._read() as c:
            row = self._get(c, order_id)
            a = c.execute('SELECT * FROM account WHERE id=1').fetchone()
            rows = c.execute('SELECT * FROM ledger WHERE order_id=? ORDER BY id', (row['id'],)).fetchall()
            fills = c.execute('SELECT id,quantity,price_cents FROM fills WHERE order_id=? ORDER BY id',
                              (row['id'],)).fetchall()
            checks = self._checks(c)
            order = public_order(row)
            cash = {'order': order,
                    'cancel_released': money(sum(r['available_delta'] for r in rows if r['event']=='CANCEL')),
                    'price_improvement_released': money(sum(r['available_delta'] for r in rows if r['event']=='FILL')),
                    'fees': '0.00', 'assumptions': '本模拟器不计费用、汇率和交收；价差在成交时释放。',
                    'checks': checks, 'consistent': all(v for k,v in checks.items() if k!='cash_drift'),
                    'sources': [f'orders:{order_id}', f'ledger:{order_id}', f'fills:{order_id}', 'account:1']}
            return {'order': order, 'cash': cash,
                    'account': {k:money(a[k+'_cents']) for k in ('initial','available','frozen','spent')},
                    'fills': [{'id':r['id'], 'order_id':order_id, 'quantity':r['quantity'],
                               'price':money(r['price_cents'])} for r in fills],
                    'ledger': [{'id':r['id'], 'order_id':order_id, 'event':r['event'],
                                **{k:money(r[k]) for k in ('available_delta','frozen_delta','spent_delta')}} for r in rows],
                    'revision': c.execute('SELECT COALESCE(MAX(id),0) FROM ledger').fetchone()[0],
                    'captured_at': datetime.now(timezone.utc).isoformat()}
