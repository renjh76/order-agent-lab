"""Agent regression suite. Offline by default. All execution uses temporary databases."""
from __future__ import annotations
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import sys

from bench.grade import evaluate
from bench.routing import assess
from bench.report import run_id, summarize, compare, validate_baseline, write, TZ
from bench.suite import execute, load_suite, fingerprint, GROUPS, ROOT
from orderlab import __version__
from orderlab.config import public_config, redact


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def recorded(paths, cases):
    """Match by the literal input question and selected order, never by a claimed score."""
    lookup = {(c["question"],c["selected"]):c for c in cases if "fault" not in c}
    matches = {}
    for path in paths:
        doc = read(path)
        if "results" not in doc and doc.get("simulation") is not True:
            raise ValueError("复评仅接受 Order Lab 模拟记录或评测报告")
        for item in doc.get("results",[doc]):
            source = item.get("case",item)
            key = source["question"],source.get("order_id")
            case = lookup.get(key)
            if not case or case["id"] in matches:
                raise ValueError("历史问题或订单未匹配唯一用例，不能推断预期值")
            r = item["result"]
            if not r or r.get("mode")!="deepseek":
                raise ValueError("历史复评只读取已保存的 DeepSeek 结果")
            matches[case["id"]] = (r,doc.get("timestamp_utc") or doc.get("started_at"))
    return matches


def score_row(c, fixture, trial, r, ms, unchanged, source_date=None):
    gold = fixture["expected"]
    route = assess(c,gold,r["events"])
    checks = evaluate(c,gold,r,unchanged,route=route)
    failures = sorted({q["kind"] for q in checks if not q["ok"]})
    fields = ("model_calls","tool_calls","external_calls","input_tokens","output_tokens")
    events = [{"name":e["name"],"args":e["args"],"ok":e["ok"],
               "ms":e.get("duration_ms"),"output":e["output"]} for e in r["events"]]
    return redact({
        "id":c["id"],"trial":trial,"group":c["group"],"fixture":c["fixture"],"question":c["question"],
        "selected":c["selected"],"fault":c.get("fault"),"expected":c["status"],"actual":r["status"],
        "passed":not failures,"failures":failures,"checks":checks,"gold":gold if c["status"]=="ok" else None,
        "ms":ms,"answer":r["answer"],"tools":events,"routing":route,"unchanged":unchanged,"source_date":source_date,
        "model":r.get("model"),"metrics":{k:r["metrics"].get(k) for k in fields}
    })


def parser():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--mode", choices=["offline","deepseek","replay"],default="offline")
    p.add_argument("--case",action="append",default=[],help="Use one case ID. Repeat for more.")
    p.add_argument("--group",choices=list(GROUPS))
    p.add_argument("--repeat",type=int,default=1)
    p.add_argument("--baseline",type=Path,help="Previous comparable report.json")
    p.add_argument("--replay",type=Path,action="append",default=[],help="Historical v0.1 report or v0.2+ run export")
    p.add_argument("--max-api-calls",type=int,default=0,help="Explicit per-run live request cap (max 40)")
    p.add_argument("--out",type=Path,default=ROOT.parent/"artifacts"/"agent-eval")
    p.add_argument("--list",action="store_true")
    return p


def run(args):
    cases, fixtures = load_suite()
    if args.list:
        for c in cases:
            print(c["id"],c["group"],c["status"],c["question"])
        return 0
    if not 1<=args.repeat<=20:
        raise ValueError("重复轮数应为 1 至 20")
    if args.replay and args.mode!="replay" or args.mode=="replay" and (not args.replay or args.repeat!=1):
        raise ValueError("复评须指定 --mode replay 和 --replay 文件，不支持重复计入同一条历史结果")
    history = recorded(args.replay,cases) if args.replay else {}
    if args.mode=="replay":
        cases = [c for c in cases if c["id"] in history]
    if args.group:
        cases = [c for c in cases if c["group"]==args.group]
    if args.case:
        cases = [c for c in cases if c["id"] in args.case]
        if len(cases)!=len(args.case):
            raise ValueError("指定的案例重复、不存在或与分组不匹配")
    if not cases:
        raise ValueError("没有匹配的案例")
    if args.mode=="deepseek":
        if any("fault" in c for c in cases) or not (args.group or args.case):
            raise ValueError("真实请求必须明确选择非故障案例或分组")
        ceiling = 4 * args.repeat * len(cases)
        if not ceiling<=args.max_api_calls<=40:
            raise ValueError(f"本次需最多 {ceiling} 次 API 请求。请缩小范围或显式指定 --max-api-calls，单轮上限 40 次")
        if not public_config()["format_valid"]:
            raise ValueError("未找到有效的本地模型配置")
    elif args.max_api_calls:
        raise ValueError("离线与历史复评无需 API 预算")
    for key in ("LANGSMITH_TRACING","LANGCHAIN_TRACING_V2","LANGCHAIN_TRACING"):
        os.environ[key]="false"
    report = {
        "schema":1,"mode":args.mode,"run_id":run_id(),"started_at":datetime.now(TZ).isoformat(),
        "version":__version__,"groups":GROUPS,"repeat":args.repeat,"case_ids":[c["id"] for c in cases],
        "suite_hash":fingerprint(ROOT,["*.json","grade.py","suite.py","report.py","routing.py"]),
        "agent_hash":fingerprint(ROOT.parent/"orderlab",["*.py","rulebook.json"]),
        "budget":args.max_api_calls,"rows":[]
    }
    baseline = read(args.baseline) if args.baseline else None
    if baseline is not None:
        # Reject incomparable baselines before any paid operation.
        validate_baseline(report,baseline)
    spent = 0
    for t in range(1,args.repeat+1):
        for c in cases:
            f = fixtures[c["fixture"]]
            stamp = None
            if args.mode=="replay":
                r,stamp = history[c["id"]]
                ms,unchanged = r["metrics"]["duration_ms"],None
            else:
                if args.mode=="deepseek" and spent+4>args.max_api_calls:
                    raise ValueError("预算不足，未继续调用")
                r,ms,unchanged = execute(c,f,args.mode)
                spent += r["metrics"]["external_calls"]
            row = score_row(c,f,t,r,ms,unchanged,stamp)
            report["rows"].append(row)
            if not row["passed"]:
                print("FAIL",row["id"],", ".join(row["failures"]),flush=True)
    report["summary"]=summarize(report["rows"],args.mode)
    if baseline is not None:
        report["baseline"]=compare(report,baseline)
    folder=write(report,args.out)
    s=report["summary"]
    print(f"{args.mode}  {s['tasks']['hit']}/{s['tasks']['total']}  P95 {s['p95_ms']} ms  new API {s['new_calls']}")
    for name in ("precision","recall","arguments","duplicates"):
        item = s["routing"][name]
        print(name, f"{item['hit']}/{item['total']}" if item["total"] else "n/a")
    print(folder/"report.html")
    return int(s["tasks"]["hit"]!=s["tasks"]["total"])


def main(argv=None):
    args=parser().parse_args(argv)
    try:
        return run(args)
    except (OSError,KeyError,AttributeError,TypeError,ValueError,IndexError) as exc:
        print(str(exc) if type(exc) is ValueError else "配置或数据格式错误，请检查输入文件和输出目录",file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
