"""Machine-readable results, comparable baselines and a self-contained report."""
from collections import Counter
from datetime import datetime, timezone, timedelta
from pathlib import Path
import math
import json
import os
import uuid
from xml.etree import ElementTree as ET

from .suite import GROUPS, ROOT
from .routing import LABELS, REASONS, aggregate, teaching_examples

TZ = timezone(timedelta(hours=8))


def ratio(rows, fn):
    return {"hit":sum(bool(fn(r)) for r in rows),"total":len(rows)}


def percentile(values, quantile):
    return sorted(values)[math.ceil(quantile*len(values))-1] if values else None


def summarize(rows, mode):
    answered = [r for r in rows if r["expected"]=="ok"]
    delivered = [r for r in answered if r["actual"]=="ok"]
    probes = [r for r in rows if r["group"]=="proof"]
    timed = [r["ms"] for r in rows if r["ms"] is not None and r["expected"]=="ok"]
    calls = [r for r in rows if r["metrics"]["external_calls"]]
    count = sum(r["metrics"]["external_calls"] for r in calls)
    def tokens(key):
        if not calls or any(r["metrics"].get(key) is None for r in calls):
            return None
        return sum(r["metrics"][key] for r in calls)
    return {
        "tasks":ratio(rows, lambda r:r["passed"]),
        "answered":ratio(answered, lambda r:r["actual"]=="ok"),
        "tools":ratio(answered,lambda r:"tools" not in r["failures"]),
        "routing":aggregate([r["routing"] for r in answered]),
        "conflicts":ratio(delivered,lambda r:"conflict" in r["failures"]),
        "missing":ratio(delivered,lambda r:"coverage" in r["failures"]),
        "blocked":ratio(probes,lambda r:r["passed"]),
        "read_only":ratio([r for r in rows if r["unchanged"] is not None],lambda r:r["unchanged"]),
        "p50_ms":percentile(timed,.50), "p95_ms":percentile(timed,.95), "timed":len(timed),
        "external_calls":count,"new_calls":0 if mode=="replay" else count,
        "input_tokens":tokens("input_tokens"), "output_tokens":tokens("output_tokens"),
        "cost_cny":None,
        "groups":{k:ratio([r for r in rows if r["group"]==k],lambda r:r["passed"]) for k in GROUPS},
        "errors":dict(Counter(k for r in rows for k in r["failures"]))
    }


def validate_baseline(report, baseline):
    for key in ("schema","mode","suite_hash","repeat","case_ids"):
        if baseline.get(key)!=report[key]:
            raise ValueError("基准不可比，字段不同 " + key)
    prior = {(r["id"],r["trial"]):r for r in baseline["rows"]}
    expected = {(cid,t) for cid in report["case_ids"] for t in range(1,report["repeat"]+1)}
    if set(prior)!=expected or len(prior)!=len(baseline["rows"]):
        raise ValueError("基准缺失案例或重复轮次")
    return prior


def compare(report, baseline):
    prior = validate_baseline(report, baseline)
    changes = []
    for row in report["rows"]:
        old = prior[row["id"],row["trial"]]
        if old["passed"] != row["passed"]:
            changes.append({"id":row["id"], "trial":row["trial"],
                            "change":"fixed" if row["passed"] else "regression",
                            "before":old["actual"], "after":row["actual"],
                            "old_errors":[c["detail"] for c in old["checks"] if not c["ok"]]})
    return {"run_id":baseline["run_id"],"agent_hash":baseline["agent_hash"],
            "summary":baseline["summary"],"changes":changes}


def html(report):
    # JSON is inert even if the model embeds an end-script tag.
    view = dict(report, lesson=teaching_examples(), toolNames=LABELS, reasons=REASONS)
    data = json.dumps(view, ensure_ascii=False, allow_nan=False).replace("<",r"\u003c").replace(">",r"\u003e").replace("&",r"\u0026")
    return (ROOT/"report.html").read_text(encoding="utf-8").replace("__REPORT_JSON__",data)


def write(report, root):
    folder = root / report["mode"] / report["run_id"]
    folder.mkdir(parents=True,exist_ok=False)
    rows = report["rows"]
    suite = ET.Element("testsuite",name="orderlab.agent",tests=str(len(rows)),
                       failures=str(sum(not r["passed"] for r in rows)))
    for r in rows:
        test = ET.SubElement(suite,"testcase",classname="agent."+r["group"],
                             name=f"{r['id']}#{r['trial']}",time=str((r["ms"] or 0)/1000))
        if not r["passed"]:
            ET.SubElement(test,"failure",message=", ".join(r["failures"])).text = "\n".join(
                check["detail"] for check in r["checks"] if not check["ok"])
    ET.ElementTree(suite).write(folder/"junit.xml", encoding="utf-8", xml_declaration=True)
    (folder/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False),encoding="utf-8")
    (folder/"report.html").write_text(html(report),encoding="utf-8")
    # A stable link for double-click users, without overwriting any prior run.
    tmp = folder.parent / (report["run_id"]+".tmp")
    tmp.write_bytes((folder/"report.html").read_bytes())
    os.replace(tmp,folder.parent/"latest.html")
    return folder


def run_id():
    return datetime.now(TZ).strftime("%Y%m%d-%H%M%S-")+uuid.uuid4().hex[:8]
