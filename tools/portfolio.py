"""Build the offline work sample using only known synthetic fixtures and a fresh evaluation."""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory

from orderlab import __version__
from orderlab.runs import RunManager
from orderlab.showcase import SINGLE, sample
from orderlab.retrieval import RuleIndex
from tools import agent_eval, rag_lesson
from tools.verify_export import verify

ROOT = Path(__file__).resolve().parents[1]
CASES = (
    ("一次成交", SINGLE),
    ("分两次成交", ((10, "9.50"), (30, "9.90"))),
    ("成交 60 股", ((60, "9.70"),)),
)


def scenario(label, fills):
    with TemporaryDirectory() as temp:
        store = sample(temp, fills)
        record = dict(RunManager(store).get("demo-audit"), simulation=True, schema_version=2)
        verify(record)
        good = store.state()
    with TemporaryDirectory() as temp:
        bad = sample(temp, fills, inject=True).state()
    if not good["checks"]["cash_conserved"] or bad["checks"]["cash_conserved"]:
        raise ValueError("Fault injection did not separate the two cases")
    return {"label": label, "record": record, "injected": {
        "available": bad["account"]["available"], "released": bad["ledger"][0]["available_delta"],
        "drift": bad["checks"]["cash_drift"]}}


def evidence(out):
    for var in ("LANGCHAIN_TRACING", "LANGCHAIN_TRACING_V2", "LANGSMITH_TRACING"):
        os.environ[var] = "false"
    with TemporaryDirectory() as temp:
        evaluation = Path(temp) / "evaluation"
        if agent_eval.main(["--mode", "offline", "--baseline", str(ROOT / "bench/reference/v04.json"),
                            "--out", str(evaluation)]):
            raise RuntimeError("Agent regression failed")
        path, = evaluation.glob("offline/*/report.json")
        report = json.loads(path.read_text(encoding="utf-8"))
        if report["summary"]["new_calls"] or report["version"] != __version__:
            raise ValueError("Expected a local evaluation for this version")
        out.mkdir(exist_ok=True, parents=True)
        for name in ("report.json", "report.html", "junit.xml"):
            (out / name).write_bytes(path.with_name(name).read_bytes())
        with closing(sqlite3.connect(":memory:")) as db:
            rag = rag_lesson.report(RuleIndex(db), rag_lesson.fixture_store(temp))
    by_group = []
    for group, label in report["groups"].items():
        rows = [r for r in report["rows"] if r["group"] == group]
        by_group.append({"label": label, "n": len(rows), "hits": sum(r["passed"] for r in rows),
                         "questions": [r["question"] for r in rows]})
    metrics = rag["modes"]["split"]["metrics"]
    return {"version": __version__, "date": report["started_at"][:10], "groups": by_group,
            "cases": [scenario(label, fills) for label, fills in CASES],
            "rag": {key: {k: row[k] for k in ("complete", "supported", "covered", "retrieved",
                                              "false_hits", "unsupported")}
                    for key, row in metrics.items() if key in ("2-10", "8-10", "full")}}


def render(data):
    html = (ROOT / "bench/portfolio.html").read_text(encoding="utf-8")
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return html.replace("__DATA__", payload.replace("<", r"\u003c"))


def main():
    out = ROOT / "artifacts" / "portfolio"
    data = evidence(out)
    examples = ROOT / "examples"
    examples.mkdir(exist_ok=True)
    (examples / "portfolio.html").write_text(render(data), encoding="utf-8")
    (examples / "agent-eval.html").write_bytes((out / "report.html").read_bytes())
    print(f"Portfolio v{data['version']} · {len(data['cases'])} verified ledgers · examples/portfolio.html")


if __name__ == "__main__":
    main()
