"""Rebuild the Function Calling lesson from two isolated, offline executions.

Run from the project directory with python -m tools.trace_lesson.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from langchain_core.messages import AIMessage, ToolMessage

from bench.suite import load_suite, seed
from orderlab import __version__
from orderlab.agent import Assistant, ScriptedModel
from orderlab.domain import Store

ROOT = Path(__file__).resolve().parents[1]


class LessonModel:
    """Observe only the normalized calls and the tool messages actually returned."""

    def __init__(self, case, reuse_answer=None):
        self.model = ScriptedModel(case["question"], case["selected"])
        self.reuse_answer = reuse_answer
        self.cursor = 0
        self.turns = []
        self.pending = {}

    def bind_tools(self, tools):
        self.model.bind_tools(tools)
        self.schemas = {t.name: {"description": t.description,
                                 "input": t.args_schema.model_json_schema()} for t in tools}
        return self

    def invoke(self, messages):
        # Only consume the previous round. LangChain passes the entire history.
        for msg in messages[self.cursor:]:
            if isinstance(msg, ToolMessage):
                pair = self.pending.pop(msg.tool_call_id)
                if msg.name != pair["request"]["name"]:
                    raise ValueError("Mismatched tool reply")
                pair["reply"] = {"tool_call_id": msg.tool_call_id, "name": msg.name,
                                 "content": json.loads(msg.content)}
        if self.pending:
            raise ValueError("Tool response missing")
        self.cursor = len(messages)
        response = self.model.invoke(messages)
        if self.reuse_answer is not None and [t["name"] for t in response.tool_calls] == ["reconcile_cash"]:
            # Inject an identical candidate answer without sending a cash request.
            response = AIMessage(content=self.reuse_answer)
        entries = []
        for call in response.tool_calls:
            pair = {"request": dict(call)}
            self.pending[call["id"]] = pair
            entries.append(pair)
        self.turns.append({"pairs": entries, "answer": response.content})
        return response


def run_case(case, fixture, reuse_answer=None):
    with TemporaryDirectory() as tmp:
        store = Store(Path(tmp) / "trace.db")
        seed(store, fixture)
        before = store.state()
        model = LessonModel(case, reuse_answer)
        r = Assistant(store, mode="offline", model=model).ask(case["question"], case["selected"])
        if store.state() != before or r["metrics"]["external_calls"] or model.pending:
            raise RuntimeError("Trace must be complete, local and read only")
        return {
            "turns": model.turns, "schemas": model.schemas,
            "rounds": r["metrics"]["model_calls"], "calls": r["metrics"]["tool_calls"],
            "status": r["status"], "answer": r["answer"], "missing": r.get("missing_tools", []),
        }


def experiment():
    cases, fixtures = load_suite()
    c = next(x for x in cases if x["id"] == "cash-recheck")
    fixture = fixtures[c["fixture"]]
    ok = run_case(c, fixture)
    skip = run_case(c, fixture, ok["answer"])
    if (ok["status"] != "ok" or skip["status"] != "ungrounded"
            or skip["missing"] != ["reconcile_cash"]
            or ok["turns"][:2] != skip["turns"][:2]
            or ok["turns"][-1]["answer"] != skip["turns"][-1]["answer"]
            or [len(t["pairs"]) for t in ok["turns"]] != [1, 2, 1, 0]
            or [len(t["pairs"]) for t in skip["turns"]] != [1, 2, 0]):
        raise RuntimeError("Assistant behavior changed. Review the experiment before publishing.")
    return {"question":c["question"], "version":__version__, "normal":ok, "skip":skip}


def render(data):
    text = json.dumps(data, ensure_ascii=False, allow_nan=False)
    text = text.replace("<", r"\u003c").replace(">", r"\u003e").replace("&", r"\u0026")
    return (ROOT / "bench" / "trace_lesson.html").read_text(encoding="utf-8").replace("__TRACE__", text)


def main():
    for key in ("LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING"):
        os.environ[key] = "false"
    data = experiment()
    for mode in ("normal", "skip"):
        r = data[mode]
        print(mode, r["status"], r["rounds"], "rounds,", r["calls"], "tool calls", r["missing"])
    dest = ROOT / "examples" / "function-calling.html"
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(render(data), encoding="utf-8")
    print(dest)


if __name__ == "__main__":
    main()
