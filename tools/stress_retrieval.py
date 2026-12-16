"""Post-hoc challenge set. Distinct from the sealed model-generated samples."""
import argparse
import json
from pathlib import Path
from orderlab.hybrid import DATA
from tools.blind_retrieval import rows, metric, read, ROOT


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache",type=Path,default=ROOT/"artifacts/bge")
    ap.add_argument("--output",type=Path,default=ROOT/"artifacts/stress.json")
    args=ap.parse_args()
    out={}
    for name,file in [("previous","bench/retrieval/holdout.json"),("stress","bench/round2/stress.json")]:
        cases=list(rows(read(file),args.cache))
        out[name]={}
        for method,threshold in dict(tfidf=.14,bge=.63,**DATA["thresholds"]).items():
            score=metric(cases,method,threshold)
            out[name][method]=score
            print(name,method,score["correct"],score["supported_exact"],score["abstained"],score["f1"])
    args.output.parent.mkdir(exist_ok=True,parents=True)
    args.output.write_text(json.dumps(out,ensure_ascii=False,indent=2)+"\n",encoding="utf8")


if __name__=="__main__":
    main()
