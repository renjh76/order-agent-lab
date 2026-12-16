"""A stateless LangGraph turn for the local API. Prior amounts never become input."""
from __future__ import annotations

import os
import re
from pathlib import Path
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from typing import TypedDict

from langgraph.graph import END, START, StateGraph

from .agent import Assistant, referenced_orders, requests_trade
from .conversation import COMMAND, OTHER_ORDER, ORDERLIKE, QUESTIONS, topic_of
from .domain import DomainError
from .retrieval import RuleIndex, select
from .rulebook import CHUNKS, SOURCE_HASH

FOLLOW = re.compile(r"^(?:那|那么)?(?:现在|这笔|这笔订单|这单|它|刚才那笔|再查一次|重新算一下|再算一次|现在怎么样)?(?:呢|吗)?[?？。！!]*$")
OUTSIDE = re.compile(r"银行卡|提现|转账|给我推荐|多久到账|开户|预测|分红|开盘|所有订单|明天涨")
TTL = 300


class Turn(TypedDict, total=False):
    question: str
    selected: str | None
    previous: str | None
    resolved: str
    focus: dict
    inherited: bool
    hits: list
    stop: dict
    reply: dict
    trace: list


def refused(status, answer):
    return dict(status=status, answer=answer, events=[], citations=[], mode="guard",
                metrics=dict(external_calls=0, model_calls=0, tool_calls=0, input_tokens=0,
                             output_tokens=0, duration_ms=0, estimated_cost_cny=0))


def build_graph(store, runs, mode="offline", *, clock=lambda: datetime.now(timezone.utc)):
    """Compile once per local service. Only state passed by invoke belongs to this turn."""
    # Dense retrieval is opt-in, and loads only verified local weights.
    dense = None
    if os.getenv("ORDERLAB_BGE_DIR"):
        from .dense import DenseRuleIndex
        dense = DenseRuleIndex(Path(os.environ["ORDERLAB_BGE_DIR"]))

    def guard(t):
        q = t["question"]
        text = re.sub(r"\s+", "", q)
        ids = referenced_orders(q)
        selected = t.get("selected")
        stop = None
        if requests_trade(q) or COMMAND.search(text):
            stop = refused("read_only", "仅能核对模拟订单，不能执行交易。")
        elif OTHER_ORDER.search(text) or len(ids)>1 or (ids and selected and selected not in ids):
            stop = refused("clarification", "一次只能查询当前选中的一笔订单。")
        elif any(token.upper() not in ids for token in ORDERLIKE.findall(q)):
            stop = refused("clarification", "请检查订单号后重试。")
        elif OUTSIDE.search(text):
            stop = refused("clarification", "模拟规则没有这项信息。可查成交、撤单、费用或资金流水。")
        elif not selected and not ids:
            stop = refused("clarification", "请先选定订单。")
        return dict(stop=stop, selected=selected or next(iter(ids),None), trace=["guard"])

    def context(t):
        q, oid = t["question"], t["selected"]
        previous = t.get("previous")
        follow = bool(FOLLOW.fullmatch(re.sub(r"\s+", "", q))) and bool(re.search(r"现在|呢|再查|再算|重新算",q))
        old = None
        if follow and previous:
            try:
                prior = runs.get(previous)
                at = datetime.fromisoformat(prior["completed_at"])
                if (prior["kind"]=="assistant" and prior["status"]=="ok" and prior["order_id"]==oid
                        and 0 <= (clock()-at).total_seconds() < TTL):
                    old = prior["result"].get("focus")
            except (DomainError, TypeError, ValueError, KeyError):
                pass
        trace = t["trace"]+["resolve"]
        if follow and (not old or old.get("topic") not in QUESTIONS or old.get("order_id") != oid):
            return dict(stop=refused("clarification","追问需要同一订单五分钟内的成功记录，请重新说明核验项目。"), trace=trace)
        topic = old["topic"] if follow else topic_of(q)
        if not topic and not re.search(r"订单|股数|规则|限价|费用|税费|佣金|手续费|买入|对账|明细",q):
            return dict(stop=refused("clarification","请说明要核验的订单状态、退款或资金。"),trace=trace)
        topic = topic or ("cash" if re.search(r"费用|税费|佣金|手续费|对账",q) else "status")
        resolved = QUESTIONS[topic] if follow else q
        return dict(resolved=resolved, inherited=follow,
                    focus=dict(order_id=oid,topic=topic,prior_revision=old.get("revision") if follow else None), trace=trace)

    def retrieve(t):
        if dense:
            ranks = dense.rank(t["resolved"][:300])
        else:
            with closing(sqlite3.connect(":memory:")) as conn:
                ranks = RuleIndex(conn).rank(t["resolved"][:300])
        hits = [dict(id=h["id"], rule_id=CHUNKS[h["id"]]["rule_id"], text=CHUNKS[h["id"]]["text"],
                     score=round(h["score"],5)) for h in select(ranks,k=2,threshold=.63 if dense else .14)]
        return dict(hits=hits,trace=t["trace"]+["retrieve"])

    def execute(t):
        result=Assistant(store, mode=mode).ask(t["resolved"],t["selected"],rule_context=t["hits"])
        return dict(reply=result,trace=t["trace"]+["execute"])

    def verify(t):
        trace=t["trace"]+["verify"]
        if t.get("stop"):
            return dict(reply={**t["stop"],"trace":trace},trace=trace)
        r=t["reply"]
        evidence=r.get("evidence",{})
        revision=evidence.get("revision")
        if r["status"]=="ok" and (evidence.get("order",{}).get("order_id")!=t["selected"] or revision!=store.revision()):
            r.update(status="stale_evidence",answer="订单已发生变化，请重新查询。")
        if r["status"]=="ok":
            r["focus"]={**t["focus"],"revision":revision}
        if r["status"]=="ok" and t["hits"]:
            for hit in t["hits"]:
                if hit["rule_id"] not in r["citations"]:
                    r["citations"].append(hit["rule_id"])
            if mode=="offline":
                r["answer"]+="\n相关模拟规则\n"+"\n".join(f'[{h["id"]}] {h["text"]}' for h in t["hits"])
        r.update(trace=trace,inherited=t["inherited"],retrieved=t["hits"],rule_hash=SOURCE_HASH,
                 retrieval="bge" if dense else "tfidf",
                 revision_changed=t["inherited"] and t["focus"]["prior_revision"]!=revision)
        return dict(reply=r,trace=trace)

    g=StateGraph(Turn)
    for name,fn in (("guard",guard),("resolve",context),("retrieve",retrieve),("execute",execute),("verify",verify)):
        g.add_node(name,fn)
    g.add_edge(START,"guard")
    g.add_conditional_edges("guard",lambda t:"verify" if t.get("stop") else "resolve",["verify","resolve"])
    g.add_conditional_edges("resolve",lambda t:"verify" if t.get("stop") else "retrieve",["verify","retrieve"])
    g.add_edge("retrieve","execute")
    g.add_edge("execute","verify")
    g.add_edge("verify",END)
    return g.compile()
