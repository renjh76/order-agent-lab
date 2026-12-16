"""Compare literal matches, sparse vectors and BGE on the same eight passages."""
from __future__ import annotations
import argparse, json, sqlite3
from pathlib import Path
from contextlib import closing
from orderlab.retrieval import RuleIndex
from orderlab.rulebook import CHUNKS, SOURCE_HASH

ROOT=Path(__file__).resolve().parents[1]
from orderlab.dense import REV,embedder

def scores(questions,folder):
    encode=embedder(folder,download=True)
    docs={k:encode(" ".join(d[x] for x in ("title","terms","text"))) for k,d in CHUNKS.items()}
    with closing(sqlite3.connect(":memory:")) as conn:
        sparse=RuleIndex(conn)
        for q,gold in questions:
            vec=encode("为这个句子生成表示以用于检索相关文章："+q)
            dense={k:float(v @ vec) for k,v in docs.items()}
            tf={h["id"]:h["score"] for h in sparse.rank(q)}
            exact={k:sum(len(term) for term in d["terms"].split() if term in q) for k,d in CHUNKS.items()}
            yield q,gold,dict(keyword=exact,tfidf=tf,bge=dense)


def measure(rows,method,cutoff):
    tp=got=need=correct=empty=abstained=0
    results=[]
    for q,gold,ranks in rows:
        ranks=ranks[method]
        top=[k for k in sorted(ranks,key=lambda k:(-ranks[k],k)) if ranks[k]>=cutoff][:2]
        hits=len(set(gold)&set(top))
        tp+=hits;got+=len(top);need+=len(gold);correct+=set(gold)==set(top)
        empty+=not gold;abstained+=not gold and not top
        results.append(dict(question=q,expected=gold,predicted=top))
    return dict(threshold=cutoff,correct=correct,total=len(rows),relevant=need,hits=tp,predicted=got,
                abstained=abstained,outside=empty,f1=round(2*tp/max(1,got+need),4),rows=results)


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--cache",type=Path,default=ROOT/"artifacts"/"bge")
    p.add_argument("--output",type=Path,default=ROOT/"bench"/"reference"/"p1-retrieval.json")
    a=p.parse_args()
    dev=json.loads((ROOT/"tools/rag_cases.json").read_text(encoding="utf8"))
    test=json.loads((ROOT/"bench/retrieval/holdout.json").read_text(encoding="utf8"))
    assert not set(x[0] for x in dev)&set(x[0] for x in test)
    data=list(scores(dev+test,a.cache))
    summary={"model":"Xenova/bge-small-zh-v1.5","revision":REV,"source_hash":SOURCE_HASH,"methods":{}}
    for name in ["keyword","tfidf","bge"]:
        cuts=[1] if name=="keyword" else [n/100 for n in range(1,101)]
        best=max((measure(data[:len(dev)],name,v) for v in cuts),key=lambda s:(s["f1"],s["correct"],s["threshold"]))
        held=measure(data[len(dev):],name,best["threshold"])
        best.pop("rows")
        summary["methods"][name]={"dev":best,"holdout":held}
        print(name,best["threshold"],best["f1"],{k:v for k,v in held.items() if k!="rows"})
    a.output.write_text(json.dumps(summary,ensure_ascii=False,indent=2)+"\n",encoding="utf8")

if __name__=="__main__":main()
