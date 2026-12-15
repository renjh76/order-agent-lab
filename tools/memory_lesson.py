"""Lesson 6. Offline, disposable dialogues. Use --chat for typed practice."""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from bench.suite import load_suite, seed
from orderlab.conversation import Conversation, QUESTIONS, TOPIC_NAMES
from orderlab.domain import Store

ROOT = Path(__file__).resolve().parents[1]
FIRST = "订单 O-000001 撤单时释放了多少钱？"
REMAINDER = "那剩下的钱去哪了？"
LAST = "刚才那笔订单呢？"
B = "O-000002"


@dataclass(frozen=True)
class Turn:
    text: str
    selected: str | None = None
    session: str = "A"
    event: str = ""


STORIES = {
    "remainder": [Turn(FIRST), Turn(REMAINDER)],
    "switch": [Turn(FIRST), Turn("那 O-000002 呢？")],
    "fresh": [Turn("订单 O-000002 现在冻结了多少？"), Turn("现在呢？",event="cancel")],
    "conflict": [Turn(FIRST), Turn(LAST,selected=B,event="select")],
    "isolation": [Turn(FIRST), Turn(LAST,session="B",event="new"), Turn(LAST,event="return")],
    "expire": [Turn(FIRST), Turn(REMAINDER,event="idle")],
    "guard": [Turn(FIRST), Turn("那帮我撤掉刚才那笔订单。")],
}
NOTES = {
    "cancel":"测试程序在两轮之间撤销了第二笔订单的未成交部分。助手没有执行撤单。",
    "select":"页面选择切换到了 O-000002，尚未查询这笔订单。",
    "new":"换到独立会话 B，模拟账本不变。",
    "return":"回到会话 A。",
    "idle":"模拟时钟前进 301 秒，超过 5 分钟的空闲期限。",
}


def fixture_store(folder):
    _, fixtures = load_suite()
    store = Store(Path(folder)/"dialogue.db")
    seed(store,fixtures["second"])
    return store


def replay(story,enabled):
    with TemporaryDirectory() as folder:
        store = fixture_store(folder)
        elapsed = 0
        sessions = {key:Conversation(store,enabled=enabled,clock=lambda:elapsed) for key in ("A","B")}
        steps = []
        for turn in STORIES[story]:
            if turn.event=="cancel":
                store.cancel(B,"fixture-cancel")
            elif turn.event=="idle":
                elapsed += 301
            before = store.state()
            trace = sessions[turn.session].ask(turn.text,turn.selected)
            response = trace.pop("result") or {}
            metrics = response.get("metrics",{})
            if store.state()!=before or metrics.get("external_calls",0):
                raise RuntimeError("The lesson must remain read-only and offline")
            events = response.get("events",[])
            evidence = response.get("evidence",{})
            if trace["status"]=="ok":
                if (not events or events[0]["name"]!="lookup_order" or
                        evidence["revision"]!=store.revision() or
                        evidence["order"]["order_id"]!=trace["resolved"] or
                        not all(e["ok"] for e in events)):
                    raise RuntimeError("Turn lacks current evidence")
            elif events or metrics.get("model_calls",0):
                raise RuntimeError("These ambiguous or read-only turns must stop before dispatch")
            for k in ("before","after"):
                if trace[k]:
                    trace[k] = asdict(trace[k])
            steps.append(dict(trace,question=turn.text,selected=turn.selected,session=turn.session,
                              note=NOTES.get(turn.event,""),revision=evidence.get("revision"),
                              rounds=metrics.get("model_calls",0),
                              tools=[{"name":e["name"],"args":e["args"]} for e in events],
                              citations=response.get("citations",[])))
        return steps


def experiment():
    return {story:{mode:replay(story,mode=="on") for mode in ("on","off")} for story in STORIES}


def render(stories):
    raw=json.dumps({"stories":stories,"topics":TOPIC_NAMES,"queries":QUESTIONS},
                   ensure_ascii=False,allow_nan=False,separators=(",",":"))
    raw=raw.replace("<",r"\u003c").replace(">",r"\u003e").replace("&",r"\u0026")
    return (ROOT/"bench"/"memory_lesson.html").read_text(encoding="utf-8").replace("__DATA__",raw)


def chat():
    with TemporaryDirectory() as folder:
        c=Conversation(fixture_store(folder))
        print("第六课 · 离线模拟。可以查询 O-000001 和 O-000002。")
        print("试试“"+FIRST+"”和“"+REMAINDER+"”  输入 /reset 清除记忆，/exit 退出。")
        while True:
            try:
                q=input("你 > ").strip()
            except (EOFError,KeyboardInterrupt):
                break
            if q=="/exit":
                break
            if q=="/reset":
                c.reset()
                print("已清空本次会话。")
                continue
            t=c.ask(q)
            print("助手 >", t["answer"])
            focus=c.focus
            print("当前记忆 >", f"{focus.order_id} · {TOPIC_NAMES[focus.topic]} · 账本版本 {focus.revision}"
                  if focus else "空")
            print("本轮工具 >", " → ".join(e["name"] for e in (t["result"] or {}).get("events",[])) or "无")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chat",action="store_true",help="Interactive local practice")
    args=parser.parse_args()
    for key in ("LANGSMITH_TRACING","LANGCHAIN_TRACING","LANGCHAIN_TRACING_V2"):
        os.environ[key]="false"
    if args.chat:
        return chat()
    stories=experiment()
    for key,modes in stories.items():
        print(key,*(mode+"="+",".join(t["status"] for t in steps) for mode,steps in modes.items()))
    dest=ROOT/"examples"/"session-memory.html"
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(render(stories),encoding="utf-8")
    print(dest)


if __name__=="__main__":
    main()
