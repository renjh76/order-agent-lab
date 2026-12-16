"""Tune on the original development set, freeze, then run once on sealed questions."""
import argparse
import hashlib
import json
from pathlib import Path

from orderlab.hybrid import DATA, score
from orderlab.rulebook import SOURCE_HASH
from tools.retrieval_p1 import ROOT, measure, scores

FROZEN="d3c65c80ea92fd68f3445a62ada7399d7bab3f5473f8325ab90dd794537887d0"


def read(path):
    return json.loads((ROOT / path).read_text(encoding="utf8"))


def rows(items, cache):
    for q, gold, ranks in scores(items,cache):
        tf, vec = ranks["tfidf"], ranks["bge"]
        yield q, gold, dict(**ranks, mix=score(q, tf, rerank=False),
                            rerank=score(q, tf), vector=score(q, tf, vec))


def metric(rows, method, cutoff):
    m = measure(rows,method,cutoff)
    m["supported_exact"] = m["correct"] - m["abstained"]
    m["supported"] = m["total"] - m["outside"]
    m["precision"] = round(m["hits"]/max(1,m["predicted"]),4)
    m["recall"] = round(m["hits"]/max(1,m["relevant"]),4)
    return m


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--cache",type=Path,default=ROOT/"artifacts/bge")
    p.add_argument("--tune",action="store_true")
    p.add_argument("--output",type=Path,default=ROOT/"artifacts/blind.json")
    a = p.parse_args()
    dev = read("tools/rag_cases.json")
    if a.tune:
        results=list(rows(dev,a.cache))
        for method in ("mix","rerank","vector"):
            runs=[metric(results,method,i/100) for i in range(6,51)]
            best=max(runs,key=lambda x:(x["f1"],x["correct"],-abs(x["threshold"]-.22)))
            print(method,best["threshold"],best["correct"],best["f1"])
        return
    blob=read("bench/round2/sealed.json")
    sha=hashlib.sha256(json.dumps(blob,ensure_ascii=False,separators=(",",":")).encode()).hexdigest()
    if sha != FROZEN:
        raise ValueError("Unexpected changes to sealed data")
    raw=blob["queries"]
    assert len(raw)==len(set(q for q,_ in raw))==48
    assert not {q for q,_ in raw} & {q for q,_ in dev+read("bench/retrieval/holdout.json")}
    results=list(rows(raw,a.cache))
    report={"sealed":sha,"rules":SOURCE_HASH,"methods":{}}
    for name,cut in dict(keyword=1,tfidf=.14,bge=.63,**DATA["thresholds"]).items():
        test=metric(results,name,cut)
        report["methods"][name]=test
        print(name, {k:v for k,v in test.items() if k!="rows"})
    a.output.parent.mkdir(exist_ok=True,parents=True)
    a.output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf8")

if __name__=="__main__":
    main()
