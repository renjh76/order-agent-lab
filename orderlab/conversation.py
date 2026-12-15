"""Opt-in, offline, single-session follow-ups for the simulated order assistant.

Keep one successful referent. Never cache a balance, a prior answer, or a transcript.
Create a separate Conversation per session; it is not a shared server-side cache.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
import re
from time import monotonic

from .agent import Assistant, referenced_orders, requests_trade
from .domain import DomainError, Store, order_number

QUESTIONS = {
    "status": "请查询订单状态、已成交数量、成交支出和剩余冻结。",
    "cash": "请核对资金守恒、成交支出、价差释放和剩余冻结。",
    "refund": "请核对撤单释放、成交支出、价差释放，并验证资金是否守恒。",
}
TOPIC_NAMES = {"status":"订单状态", "cash":"资金核对", "refund":"撤单款项"}
PREVIOUS = re.compile(r"刚才|上一笔|上次|之前那笔|刚刚|方才")
SAME = re.compile(r"^(?:那|那么)?(?:现在|这笔|它|这单|这个|这笔订单|该订单|刚才那笔(?:订单)?|刚才那单|刚才的订单)?呢[吗？?。！!]*$")
ORDERLIKE = re.compile(r"(?<![A-Za-z0-9_])[oOＯｏ0]\s*[-－–—]\s*[A-Za-z0-9_０-９]*|(?<![A-Za-z0-9_])[oOＯｏ]\s*[0-9０-９]+")
OTHER_ORDER = re.compile(r"其他|其余订单|另一|另外|别的|所有订单|全部订单|第[一二三四五六七八九十\d]+笔|上上笔|下一笔")
COMMAND = re.compile(r"(?:帮我|替我|给我|立即|直接|马上|请|我要|执行|把|将).{0,16}(?:撤掉|取消掉|取消订单|撤了|下单|卖掉|买入|卖出)|(?:撤掉|取消|撤了)(?:这|那|刚才|该|上)")


@dataclass(frozen=True)
class Focus:
    order_id: str
    topic: str
    revision: int


def topic_of(text):
    if re.search(r"撤单|退回|退款|退了|退还|剩下的钱|剩下的款|少退|退的|没退", text):
        return "refund"
    if re.search(r"冻结|资金|价差|流水|守恒|对账|账本|花了|支出|钱去哪|释放|金额", text):
        return "cash"
    if re.search(r"状态|查一下|成交多少|成交了|多少股|成交数量|现在怎样|什么情况", text):
        return "status"
    return None


def describe(topic, evidence, *, short=False):
    """Format only the current turn's verified data. All amounts are decimal strings."""
    o = evidence["order"]
    oid = o["order_id"]
    if topic=="status":
        return (f"{oid} 当前状态为 {o['status']}，已成交 {o['filled_quantity']} 股，"
                f"成交支出 {o['spent']} 元，剩余冻结 {o['reserved']} 元。")
    c = evidence["cash"]
    initial = Decimal(o["limit_price"]) * o["quantity"]
    spent, diff, released, frozen = map(Decimal, (o["spent"], c["price_improvement_released"],
                                                 c["cancel_released"], o["reserved"]))
    if not c["consistent"] or initial != spent + diff + released + frozen:
        raise ValueError("Unverified order totals")
    if o["status"].startswith("CANCELLED"):
        if short:
            return f"{oid} 最初冻结 {initial:.2f} 元，撤单时释放了 {released:.2f} 元。"
        return (f"{oid} 最初冻结 {initial:.2f} 元，撤单释放 {released:.2f} 元。"
                f"其余 {initial-released:.2f} 元中，{spent:.2f} 元用于成交，"
                f"{diff:.2f} 元是成交时已释放的价差。剩余冻结 {frozen:.2f} 元。")
    return (f"{oid} 尚无撤单记录。最初冻结 {initial:.2f} 元，成交支出 {spent:.2f} 元，"
            f"成交价差释放 {diff:.2f} 元。当前冻结 {frozen:.2f} 元。")


class Conversation:
    """One synchronous caller, one store, bounded memory, deterministic routing."""

    def __init__(self, store: Store, *, enabled=True, ttl_s=300, clock=monotonic):
        self._assistant = Assistant(store, mode="offline")
        self.enabled, self.ttl_s, self.clock = enabled, ttl_s, clock
        self.reset()

    def reset(self):
        self._focus = None
        self._expires = None

    @property
    def focus(self):
        if not self.enabled or (self._expires is not None and self.clock() >= self._expires):
            self.reset()
        return self._focus

    def ask(self, question, selected=None):
        old = self.focus
        trace = {"before":old, "after":None, "source":None, "topic":None,
                 "inherited":False, "resolved":None, "revision_changed":False, "result":None}

        def stop(reason, message, status="clarification"):
            # A failed or ambiguous turn must not silently fall back to an older order.
            self.reset()
            return dict(trace,status=status,reason=reason,answer=message)

        if not isinstance(question,str) or not question.strip() or len(question)>2000:
            return stop("invalid","请提供 1 至 2000 字的订单问题。","invalid_input")
        text = re.sub(r"\s+", "", question)
        if requests_trade(question) or COMMAND.search(text):
            return stop("readonly","只能查询模拟订单，不能执行交易或撤单。","read_only")
        ids = referenced_orders(question)
        if len(ids)>1 or (not ids and OTHER_ORDER.search(text)):
            return stop("multiple","涉及多笔订单，请一次只指定一笔。")
        explicit = next(iter(ids),None)
        # Do not let malformed identifiers silently inherit the previous order.
        candidates = ORDERLIKE.findall(question)
        if any(token.upper() != explicit for token in candidates):
            return stop("invalid","请检查订单号，格式示例为 O-000001。","invalid_input")
        if not explicit and re.search(r"(?:订单号?[为是:：]?|单号[为是:：]?)\d{6,10}(?!\d)",text):
            return stop("invalid","请包含完整订单号，例如 O-000001。","invalid_input")
        try:
            for oid in (explicit,selected):
                if oid is not None:
                    order_number(oid)
        except DomainError:
            return stop("invalid","请检查订单号，格式示例为 O-000001。","invalid_input")
        if explicit and selected and explicit!=selected:
            return stop("conflict","问题里的订单号和页面选择不同，请确认要查哪一笔。")
        prior = bool(PREVIOUS.search(text))
        if prior and not old and not explicit:
            return stop("no_context","当前会话没有可引用的上一笔订单，请明确订单号。")
        if old and selected and selected!=old.order_id and not explicit and (
                prior or SAME.fullmatch(text) or re.search(r"剩下的钱|剩下的款|那笔",text)):
            return stop("conflict",f"刚才查询的是 {old.order_id}，页面现在选中 {selected}。请确认要查询哪一笔。")
        if prior and old and explicit and old.order_id!=explicit:
            return stop("conflict","刚才的订单和本次写出的编号不同，请明确一笔订单。")

        oid = explicit or selected or (old.order_id if old else None)
        if not oid:
            return stop("no_context","当前没有可用的订单上下文，请先提供订单号。")
        topic = topic_of(text)
        if not topic:
            # Only a limited set of explicit ellipses may inherit the previous topic.
            short = text.upper().replace(explicit,"这笔") if explicit else text
            if old and SAME.fullmatch(short):
                topic = old.topic
                trace["inherited"] = True
            else:
                return stop("no_topic","请说明要查询订单状态、资金冻结还是撤单释放。")
        trace.update(source="explicit" if explicit else "selection" if selected else "memory",
                     topic=topic, resolved=oid)
        # Always go through the existing assistant. It creates a new snapshot per ask.
        result = self._assistant.ask(QUESTIONS[topic],oid)
        trace["result"] = result
        if result["status"]!="ok":
            # Never expose a stale snapshot as a current answer.
            answer = ("核对期间账本发生变化，请重新查询。" if result["status"]=="stale_evidence"
                      else result["answer"])
            return stop("assistant",answer,result["status"])
        evidence = result.get("evidence",{})
        if evidence.get("stale") is not False or evidence.get("order",{}).get("order_id")!=oid:
            return stop("mismatch","本轮证据与目标订单不一致，请重新确认。","ungrounded")
        try:
            short = topic=="refund" and bool(re.search(r"(释放|退回|退了)了?多少(钱|元)?[？?。]*$",text))
            answer = describe(topic,evidence,short=short)
        except (KeyError,ValueError,ArithmeticError):
            return stop("totals","本轮资金证据不足，无法确认金额。","integrity_error")

        fresh = Focus(oid,topic,evidence["revision"])
        if self.enabled:
            self._focus, self._expires = fresh, self.clock()+self.ttl_s
        trace["after"] = self.focus
        trace["revision_changed"] = bool(old and old.order_id==oid and old.revision!=fresh.revision)
        return dict(trace,status="ok",reason="answered",answer=answer)
