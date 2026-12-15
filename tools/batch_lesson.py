"""Offline lesson 4. Run with python -m tools.batch_lesson from the project root."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter_ns, sleep

from langchain_core.messages import AIMessage, ToolMessage

from bench.grade import evaluate
from bench.suite import load_suite, seed
from orderlab.agent import Assistant, ScriptedModel
from orderlab.domain import Store

ROOT = Path(__file__).resolve().parents[1]
STRATEGIES = ("current", "batch", "parallel")
RULES = ("cancel", "conservation")
DELAY = {"cancel": 80, "conservation": 40}


class Plan(ScriptedModel):
    """For the experimental schedules, request reconciliation alongside both rules."""

    def __init__(self, case, combine):
        super().__init__(case["question"], case["selected"])
        self.combine = combine
        self.turns = []
        self.replies = []

    def invoke(self, messages):
        response = super().invoke(messages)
        calls = list(response.tool_calls)
        # The scripted model has already received a successful order lookup.
        if self.combine and calls and all(c["name"] == "lookup_rule" for c in calls):
            calls.append({"name":"reconcile_cash", "args":{"order_id":self.order_id},
                          "id":f"call-{len(calls)+2}", "type":"tool_call"})
            response = AIMessage(content="", tool_calls=calls)
        self.turns.append([c["args"].get("topic", c["name"]) for c in calls])
        if not calls:
            self.replies = [(m.tool_call_id, m.name, json.loads(m.content))
                            for m in messages if isinstance(m, ToolMessage)]
        return response


class LessonAssistant(Assistant):
    """Time only the two independent reads together. SQLite stays on the caller thread."""

    def __init__(self, store, case, strategy, pool, delays, **options):
        if strategy not in STRATEGIES:
            raise ValueError("Unknown strategy")
        super().__init__(store, "offline", Plan(case, strategy != "current"), **options)
        self.pool = pool if strategy == "parallel" else None
        self.delays = delays
        self.timing = None

    def _execute_batch(self, calls, invoke):
        if len(calls) < 2 or any(c["name"] != "lookup_rule" or c["args"] != {"topic":topic}
                                  for c,topic in zip(calls[:2],RULES)):
            yield from super()._execute_batch(calls, invoke)
            return

        def timed(call):
            start = perf_counter_ns()
            delay = self.delays.get(call["args"]["topic"], 0)
            if delay:
                sleep(delay / 1000)
            event = invoke(call)
            return event, start, perf_counter_ns()

        origin = perf_counter_ns()
        if self.pool is None:
            pair = list(map(timed, calls[:2]))
        else:
            # Submit both before waiting. map returns results in input order.
            pair = list(self.pool.map(timed, calls[:2]))
        end = perf_counter_ns()
        self.timing = {"ms":(end-origin)/1e6,
                       "spans":[[(a-origin)/1e6,(b-origin)/1e6] for _,a,b in pair]}
        for event, _, _ in pair:
            yield event
        yield from super()._execute_batch(calls[2:], invoke)


def one(store, case, fixture, strategy, pool, delays):
    assistant = LessonAssistant(store, case, strategy, pool, delays)
    start = perf_counter_ns()
    r = assistant.ask(case["question"], case["selected"])
    total = (perf_counter_ns()-start)/1e6
    events = r["events"]
    checks = evaluate(case, fixture["expected"], r, None)
    if any(not c["ok"] for c in checks) or r["metrics"]["external_calls"]:
        raise RuntimeError(f"{strategy} failed a check: {[c['kind'] for c in checks if not c['ok']]}")
    replies = [(f"call-{i}", e["name"], e["output"]) for i,e in enumerate(events, 1)]
    if assistant.model.replies != replies or assistant.timing is None:
        raise RuntimeError("A reply was missing or associated with the wrong request")
    turns = assistant.model.turns
    if [len(t) for t in turns] != ([1,2,1,0] if strategy=="current" else [1,3,0]):
        raise RuntimeError("Unexpected plan. Revisit lesson 4.")
    evidence = (r["status"], r["answer"], r["citations"], replies)
    return turns, {**assistant.timing, "full_ms":total}, evidence


def experiment(local_n=45, slow_n=15):
    cases, fixtures = load_suite()
    case = next(c for c in cases if c["id"]=="cash-recheck")
    fixture = fixtures[case["fixture"]]
    data = {"plans":{}, "profiles":{}, "delays":DELAY, "id":case["id"]}
    reference = None
    with TemporaryDirectory() as tmp, ThreadPoolExecutor(max_workers=2) as pool:
        store = Store(Path(tmp)/"lesson.db")
        seed(store, fixture)
        before = store.state()
        for name, delays, n in [("local",{},local_n), ("slow",DELAY,slow_n)]:
            rows = {s:[] for s in STRATEGIES}
            # Warm every path once. Rotate which schedule runs first.
            for i in range(-1,n):
                offset = i % len(STRATEGIES)
                for s in STRATEGIES[offset:] + STRATEGIES[:offset]:
                    turns, sample, evidence = one(store, case, fixture, s, pool, delays)
                    if reference is None:
                        reference = evidence
                    if evidence != reference:
                        raise RuntimeError("Answer, references or tool results differ")
                    data["plans"][s] = turns
                    if i>=0:
                        rows[s].append(sample)
            data["profiles"][name] = rows
        if store.state()!=before:
            raise RuntimeError("Simulation data changed")
    return data


def render(data):
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",",":"))
    raw = raw.replace("<",r"\u003c").replace(">",r"\u003e").replace("&",r"\u0026")
    return (ROOT/"bench"/"batch_lesson.html").read_text(encoding="utf-8").replace("__DATA__",raw)


def main():
    for name in ("LANGSMITH_TRACING","LANGCHAIN_TRACING","LANGCHAIN_TRACING_V2"):
        os.environ[name]="false"
    data = experiment()
    for profile, groups in data["profiles"].items():
        for s, samples in groups.items():
            print(profile, s, len(samples), "rule / full ms",
                  *(round(median(r[k] for r in samples),3) for k in ("ms","full_ms")))
    dest = ROOT/"examples"/"batch-vs-parallel.html"
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(render(data), encoding="utf-8")
    print(dest)


if __name__ == "__main__":
    main()
